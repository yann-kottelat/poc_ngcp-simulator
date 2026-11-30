// NGCP Structure Simulator — backend (ASP.NET Core minimal API)
//
// This app simulates NGCP (Racing Unleashed's "Commercial Platform" — the
// reference-data master, per ngcp_usecase_manage_country_1.md) doing what
// that document describes: a Data Steward enters a Country + its lounges
// once, and NGCP fans the result out to the downstream systems that consume
// it — here, tcPOS (via the Kumo ERP REST API) and Medusa (via its Admin
// API + a custom orchestration route added to the Medusa project). Racing
// Unleashed's own ownership design (region_ownership_structure_own_franchise_jv.md)
// adds the one thing the generic "Manage Country" use case doesn't cover:
// each physical lounge is a tcPOS Shop stamped with an owning entity (Own /
// Franchisee / Joint Venture) — Medusa has no equivalent concept by design,
// since online orders are always "Own".
//
// Three jobs, one process:
//   1. Kumo proxy   — relays Currency/Vat/Region/RegionTaxes/Location/Shop
//      calls to your real Kumo host (same pattern as the earlier
//      tcpos-region-app: nothing stored, token lives in the browser tab).
//   2. Medusa proxy — relays Admin API calls (regions, tax-regions, and the
//      custom /admin/ngcp/countries route added to the Medusa project) to
//      your running Medusa backend, using an admin JWT obtained via
//      /auth/user/emailpass.
//   3. NGCP ledger  — the one piece that has no real system behind it yet:
//      a small JSON-file-backed store standing in for NGCP's own canonical
//      Country/Lounge records (ngcp_usecase_manage_country_1.md §4), so the
//      wizard has somewhere to record cross-system ids (kumo_region_id,
//      medusa_region_id, ...) and the ownership ledger
//      (region_ownership_structure_own_franchise_jv.md §2.3) that neither
//      Kumo nor Medusa can hold on its own — this file *is* the simulated
//      NGCP master record for the purposes of this tool.
//
// Run in dev:   dotnet run                      (serves the API on :5080; run
//               the frontend's `npm run dev` separately — it proxies /api to
//               this server, see frontend/vite.config.js)
// Run built:    cd frontend && npm run build     (outputs into backend/wwwroot)
//               cd backend  && dotnet run        (serves the built React app
//               AND the API from the same origin, port 5080)

using System.Linq;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Runtime.CompilerServices;
using Microsoft.Data.Sqlite;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddCors(options =>
{
    // The Vite dev server normally runs on :5173 and proxies /api/* here, which
    // in the common case makes this a same-origin call from the browser's
    // perspective and CORS never enters into it. But Vite picks the next free
    // port (5174, 5175, ...) whenever 5173 is already taken — a hardcoded
    // single-origin allow-list broke the moment that happened. Since this is a
    // local dev tool, allow any localhost/127.0.0.1 origin regardless of port
    // rather than trying to keep this list in sync with whichever port Vite
    // grabbed this run.
    options.AddPolicy("frontend-dev", policy => policy
        .SetIsOriginAllowed(origin =>
        {
            if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri)) return false;
            return uri.Host is "localhost" or "127.0.0.1";
        })
        .AllowAnyHeader()
        .AllowAnyMethod());
});

builder.Services.AddHttpClient("kumo", client => { client.Timeout = TimeSpan.FromSeconds(30); });
builder.Services.AddHttpClient("medusa", client => { client.Timeout = TimeSpan.FromSeconds(30); });
builder.Services.AddHttpClient("wond", client => { client.Timeout = TimeSpan.FromSeconds(30); });
builder.Services.AddHttpClient("bookingengine", client => { client.Timeout = TimeSpan.FromSeconds(30); });
builder.Services.AddHttpClient("tcposlab", client => { client.Timeout = TimeSpan.FromSeconds(30); });
// IPv4 FIRST for Odoo (2026-10-06). api-calls.log showed every Odoo call taking ≥ 2.05 s wall-clock —
// a one-record `read` included, and three reads fired together all finishing together 2.1 s later —
// while BookingEngine calls on the same machine took ~0.2 s. That fixed, size-independent cost is the
// signature of Windows' "localhost" fallback: "localhost" resolves to ::1 first, an Odoo listening on
// IPv4 only refuses it, Windows retries the refused SYN for ~2 s before giving up, and only then is
// 127.0.0.1 tried. Odoo's HTTP server closes the connection after every response, so no pooled
// connection ever hides it — every call pays it again. Kestrel (BookingEngine) listens on both
// families, which is why it never showed. Trying the IPv4 addresses first removes the fallback without
// touching the URL — the Host header Odoo sees (and any dbfilter on it) stays exactly as configured.
// Harmless for a remote Odoo (Odoo.sh resolves to IPv4 anyway); an IPv6-only host still works, second.
builder.Services.AddHttpClient("odoo", client => { client.Timeout = TimeSpan.FromSeconds(30); })
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { ConnectCallback = ConnectIPv4FirstAsync });

static async ValueTask<Stream> ConnectIPv4FirstAsync(SocketsHttpConnectionContext context, CancellationToken cancellationToken)
{
    var endPoint = context.DnsEndPoint;
    var addresses = System.Net.IPAddress.TryParse(endPoint.Host.Trim('[', ']'), out var literal)
        ? new[] { literal }
        : await System.Net.Dns.GetHostAddressesAsync(endPoint.Host, cancellationToken);
    Exception? lastError = null;
    foreach (var address in addresses.OrderBy(a => a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork ? 0 : 1))
    {
        var socket = new System.Net.Sockets.Socket(address.AddressFamily, System.Net.Sockets.SocketType.Stream, System.Net.Sockets.ProtocolType.Tcp) { NoDelay = true };
        try
        {
            await socket.ConnectAsync(new System.Net.IPEndPoint(address, endPoint.Port), cancellationToken);
            return new System.Net.Sockets.NetworkStream(socket, ownsSocket: true);
        }
        catch (System.Net.Sockets.SocketException e)
        {
            socket.Dispose();
            lastError = e;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }
    throw lastError ?? new System.Net.Sockets.SocketException((int)System.Net.Sockets.SocketError.HostNotFound);
}

var app = builder.Build();

// --- Push port (2026-11-17; outbox v1 since 2026-11-27) -----------------------------------------------
// Everything else in this app listens on localhost:5080 only (it exposes stored credentials). Odoo's outbox
// delivery job (modules ru_outbox + ru_outbox_product) runs in a Docker container, which reaches this PC from
// OUTSIDE loopback, so the receiver gets its own port bound to all interfaces — and on that port nothing but
// POST /api/outbox/v1 is served (the rest answers 404 before routing or static files run). Every request
// must carry a valid X-RU-Signature (HMAC). NGCP_PUSH_PORT overrides the port; 0 disables it.
var ngcpPushPort = int.TryParse(Environment.GetEnvironmentVariable("NGCP_PUSH_PORT"), out var envPushPort) ? envPushPort : 5081;
const string NgcpPushPath = "/api/outbox/v1";
if (ngcpPushPort > 0)
{
    app.Use(async (ctx, next) =>
    {
        if (ctx.Connection.LocalPort == ngcpPushPort
            && !(HttpMethods.IsPost(ctx.Request.Method) && string.Equals(ctx.Request.Path.Value, NgcpPushPath, StringComparison.Ordinal)))
        {
            ctx.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        await next();
    });
}

app.UseCors("frontend-dev");

// Serves the built React app (frontend/vite.config.js builds straight into
// wwwroot) when it exists; harmless no-op otherwise.
app.UseDefaultFiles();
app.UseStaticFiles();

static object? ParseJsonOrRaw(string text)
{
    if (string.IsNullOrEmpty(text)) return null;
    try
    {
        using var doc = JsonDocument.Parse(text);
        return doc.RootElement.Clone();
    }
    catch (JsonException)
    {
        return text; // upstream didn't return JSON (e.g. an HTML error page)
    }
}

static bool TryBuildTarget(string baseUrl, string relativePath, out Uri target, out string error)
{
    target = null!;
    error = "";
    try
    {
        // Real incident (2026-08-25, Hapio): new Uri(baseUri, relativePath) follows RFC 3986
        // relative-URI resolution, where a relativePath starting with "/" (every caller passes one)
        // REPLACES the base URI's own path from the authority root instead of appending to it. That
        // is invisible for Kumo/Medusa/WOND, whose base URLs are bare domains with no path segment to
        // lose (https://host + /connect/token = https://host/connect/token either way) — but Hapio's
        // base URL is https://eu-central-1.hapio.net/v1, and the old logic silently dropped "/v1",
        // sending every Hapio call to https://eu-central-1.hapio.net/locations instead of
        // https://eu-central-1.hapio.net/v1/locations (confirmed via a live 404 "route locations
        // could not be found"). Fix: plain string concatenation of base (trailing slash trimmed) +
        // path (leading slash ensured) preserves any path segment already in baseUrl, and is exactly
        // equivalent to the old behaviour for the bare-domain case the other three systems use.
        var trimmedBase = baseUrl.TrimEnd('/');
        var suffix = relativePath.StartsWith("/", StringComparison.Ordinal) ? relativePath : "/" + relativePath;
        target = new Uri(trimmedBase + suffix, UriKind.Absolute);
        return true;
    }
    catch (Exception e)
    {
        error = e.Message;
        return false;
    }
}

// --- Plain-text unified API call log -----------------------------------------
// Requested explicitly: ONE file logging every call this app makes to ANY
// upstream API — Kumo, Medusa, AND WOND — not just Kumo, which is all the
// original kumo-calls.log (plus a separate wond-calls.log added later)
// covered. That split had also quietly left every Medusa call unlogged
// entirely, including both Medusa proxies added since — a real gap for
// diagnosing a Medusa-side 400 the same way the Kumo log was built to
// diagnose one. One shared file, method + full target URL + request body +
// response status/body per call, human-readable and easy to copy straight
// into a `curl` command — same shape as the log(s) it replaces, just no
// longer split by system (each line is tagged with which system it was,
// e.g. "[Kumo]"/"[Medusa]"/"[WOND]"/"[Hapio]", so `grep` still isolates one system if
// needed). Lives next to ngcp-store.json in the backend's own directory —
// NOT under version control and NOT shipped in the zip.
//
// Deliberately does NOT log the bearer token actually sent on a proxied call
// (same "never persist the token to disk" posture as before — it only ever
// lives in the browser tab), NOR the plaintext password/client_secret on a
// *token* call (/api/token, /api/medusa/token) — "log every call" doesn't
// mean "write credentials to disk", so those two calls are logged with
// those fields redacted instead of skipped entirely.
//
// Declared up here (before the endpoints that call it) on purpose — see the
// same CS0165 note this replaced: a captured local (apiCallLogPath/Lock)
// must be definitely assigned before the first call site that closes over
// it, in file order, even though the local function itself is hoisted.
//
// Real incident, and the reason this isn't just AppContext.BaseDirectory or
// builder.Environment.ContentRootPath: BOTH of those depend on how the process happens to be
// launched — `dotnet run` from the project folder gives one answer, double-clicking the built .exe
// straight out of bin\Debug\net10.0\ gives another (its working directory defaults to wherever the
// .exe itself sits), and an IDE launch profile with no explicit working directory can land anywhere
// in between. This project has no launchSettings.json pinning a working directory down, so "which
// folder does this resolve to" genuinely varied run to run — which is exactly what "the file is
// sometimes still stored in net10.0" was: not a leftover from before the ContentRootPath fix, but
// that fix itself still being launch-method-dependent. GetBackendProjectDirectory() below sidesteps
// all of that with [CallerFilePath]: the COMPILER bakes in this exact source file's absolute path at
// build time, so it always resolves to the folder Program.cs was compiled from — the backend project
// folder — no matter what the process's working directory or ContentRootPath happen to be at runtime.
static string GetBackendProjectDirectory([CallerFilePath] string sourceFilePath = "")
    => Path.GetDirectoryName(sourceFilePath) ?? AppContext.BaseDirectory;

var apiCallLogPath = Path.Combine(GetBackendProjectDirectory(), "api-calls.log");
var apiCallLogLock = new SemaphoreSlim(1, 1);

// Per explicit instruction ("clean the log on each restart of the
// backend"): this is a fresh-per-run log, not a cumulative one — the old
// kumo-calls.log this replaced had no such reset and had grown to 11MB
// over time. Per a later explicit instruction, the empty file is created
// directly here at startup (File.WriteAllText with an empty string both
// truncates an existing file and creates a brand-new one) rather than
// just deleting the old one and leaving it to whichever endpoint happens
// to log the first call — so api-calls.log always exists, empty, the
// moment the backend finishes starting, instead of only appearing after
// the first Kumo/Medusa/WOND call comes in.
File.WriteAllText(apiCallLogPath, string.Empty);

async Task LogApiCallAsync(string system, string method, Uri target, string? requestBodyText, int status, bool ok, string responseBody)
{
    var sb = new StringBuilder();
    sb.AppendLine(new string('=', 80));
    sb.AppendLine($"{DateTime.UtcNow:O}  [{system}]  {method} {target}");
    if (requestBodyText is not null)
    {
        sb.AppendLine("--- request body ---");
        sb.AppendLine(requestBodyText);
    }
    sb.AppendLine($"--- response ({(ok ? "ok" : "FAILED")}, status {status}) ---");
    sb.AppendLine(responseBody);
    sb.AppendLine();

    await apiCallLogLock.WaitAsync();
    try { await File.AppendAllTextAsync(apiCallLogPath, sb.ToString()); }
    catch (Exception ex)
    {
        // Deliberately swallowed, not rethrown: this runs from the /api/ngcp/* logging middleware
        // AFTER the real response has already been copied back to the browser (see that middleware's
        // own comment) — a failure here must never take down or alter a response that already
        // succeeded. Before this catch existed, a failing file write (most commonly on Windows:
        // api-calls.log held open elsewhere — a text editor, `Get-Content -Wait`, an AV scan — which
        // denies the share mode File.AppendAllTextAsync needs) surfaced as an unhandled exception the
        // middleware would rethrow, which just... vanished from the log's perspective: the browser
        // already had its data, so nothing looked wrong except this file silently never growing.
        // Printed to the console instead so "why is api-calls.log empty" has an actual answer to look
        // at, rather than reproducing the exact silence this is meant to fix.
        Console.Error.WriteLine($"[api-calls.log] could not write a log entry — {ex.GetType().Name}: {ex.Message}");
    }
    finally { apiCallLogLock.Release(); }
}

// --- Also log this app's OWN /api/ngcp/* endpoints into the same file -------
// Per explicit instruction ("log such api calls as well, so we can debug
// better") — everything above only logs the OUTBOUND Kumo/Medusa/WOND proxy
// calls; NGCP's own endpoints (country-reference, currency-reference, every
// ledger CRUD route) never went through LogApiCallAsync at all. That gap is
// exactly why the currency-reference 500 was only visible in this process's
// own console/terminal and not in api-calls.log alongside everything else —
// there was nowhere else to look. Registered as middleware (not inside each
// endpoint by hand) so it automatically covers every current AND future
// /api/ngcp/* route without needing to remember to instrument each one.
// Buffers the response so it can be read and logged without disturbing what
// actually gets sent back to the browser, and reuses the exact same
// LogApiCallAsync/api-calls.log every other system already logs through, so
// this really is "every call this app makes or handles, one file" — the
// system tag is "NGCP" to distinguish it from the outbound Kumo/Medusa/WOND
// entries. An unhandled exception inside the endpoint (the actual failure
// mode that started this) is caught here, logged with its full ToString()
// (message + stack trace) as the response body, then re-thrown so ASP.NET's
// own error handling still runs exactly as it did before this was added.
app.Use(async (context, next) =>
{
    if (!context.Request.Path.StartsWithSegments("/api/ngcp"))
    {
        await next();
        return;
    }

    string? requestBodyText = null;
    if (context.Request.ContentLength > 0 &&
        (context.Request.Method is "POST" or "PUT" or "PATCH" or "DELETE"))
    {
        context.Request.EnableBuffering();
        using var reader = new StreamReader(context.Request.Body, Encoding.UTF8, leaveOpen: true);
        requestBodyText = await reader.ReadToEndAsync();
        context.Request.Body.Position = 0;
    }

    var originalBody = context.Response.Body;
    await using var buffer = new MemoryStream();
    context.Response.Body = buffer;

    Exception? caught = null;
    try { await next(); }
    catch (Exception ex) { caught = ex; }

    buffer.Seek(0, SeekOrigin.Begin);
    var responseBodyText = await new StreamReader(buffer).ReadToEndAsync();
    buffer.Seek(0, SeekOrigin.Begin);
    context.Response.Body = originalBody;
    if (caught is null) await buffer.CopyToAsync(originalBody);

    var status = caught is not null ? 500 : context.Response.StatusCode;
    var target = new Uri($"http://localhost{context.Request.Path}{context.Request.QueryString}");
    await LogApiCallAsync("NGCP", context.Request.Method, target, requestBodyText, status, caught is null && status < 400, caught is not null ? caught.ToString() : responseBodyText);

    if (caught is not null) throw caught;
});

// =============================================================================
// 1. Kumo / tcPOS — auth + narrow proxy (unchanged from tcpos-region-app)
// =============================================================================

// DELETE added so the Lounges step can remove a Shop/Location it created —
// Kumo's own CRUD contract is DELETE /api/erp/1.0/{Entity}/{key}/{concurrencycode}
// (see "Standard CRUD Pattern" in the Kumo API reference), same auth/proxy
// path as every other method here, just previously unused.
var kumoAllowedMethods = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "GET", "POST", "PUT", "PATCH", "DELETE" };
const string KumoPathPrefix = "/api/erp/1.0/";

app.MapPost("/api/token", async (TokenRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your Kumo host, e.g. https://yourhost.example.com)." });
    if (string.IsNullOrWhiteSpace(req.Username) || string.IsNullOrWhiteSpace(req.Password))
        return Results.BadRequest(new { error = "Missing \"username\" or \"password\"." });

    if (!TryBuildTarget(req.BaseUrl, "/connect/token", out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl: {buildError}" });

    var form = new Dictionary<string, string>
    {
        ["grant_type"] = "password",
        ["username"] = req.Username,
        ["password"] = req.Password,
    };
    if (!string.IsNullOrEmpty(req.ClientId)) form["client_id"] = req.ClientId;
    if (!string.IsNullOrEmpty(req.ClientSecret)) form["client_secret"] = req.ClientSecret;
    if (!string.IsNullOrEmpty(req.Scope)) form["scope"] = req.Scope;

    // "Log every call" doesn't mean "write credentials to disk" — redact
    // password/client_secret before this ever reaches LogApiCallAsync.
    var redactedForm = new Dictionary<string, string>(form)
    {
        ["password"] = "***REDACTED***",
    };
    if (redactedForm.ContainsKey("client_secret")) redactedForm["client_secret"] = "***REDACTED***";
    var redactedFormText = string.Join("&", redactedForm.Select(kv => $"{kv.Key}={kv.Value}"));

    var client = httpClientFactory.CreateClient("kumo");
    try
    {
        using var content = new FormUrlEncodedContent(form);
        using var upstreamRequest = new HttpRequestMessage(HttpMethod.Post, target) { Content = content };
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("Kumo token", "POST", target, redactedFormText, (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("Kumo token", "POST", target, redactedFormText, 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

app.MapPost("/api/proxy", async (ProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your Kumo host, e.g. https://yourhost.example.com)." });
    if (string.IsNullOrWhiteSpace(req.Token))
        return Results.BadRequest(new { error = "Missing \"token\" (the Kumo bearer token)." });
    if (string.IsNullOrWhiteSpace(req.Path) || !req.Path.StartsWith(KumoPathPrefix, StringComparison.Ordinal))
        return Results.BadRequest(new { error = $"\"path\" must start with {KumoPathPrefix}" });

    var httpMethod = string.IsNullOrWhiteSpace(req.Method) ? "GET" : req.Method.ToUpperInvariant();
    if (!kumoAllowedMethods.Contains(httpMethod))
        return Results.BadRequest(new { error = $"Method {httpMethod} is not allowed." });

    if (!TryBuildTarget(req.BaseUrl, req.Path, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + path: {buildError}" });

    var client = httpClientFactory.CreateClient("kumo");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(new HttpMethod(httpMethod), target);
        upstreamRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", req.Token);
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        if (httpMethod != "GET" && req.Body is not null)
        {
            var json = req.Body.Value.GetRawText();
            upstreamRequest.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("Kumo", httpMethod, target, req.Body?.GetRawText(), (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("Kumo", httpMethod, target, req.Body?.GetRawText(), 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 2. Medusa — admin auth + narrow proxy
// =============================================================================
//
// Medusa v2 admin auth is POST /auth/user/emailpass with { email, password },
// which returns a JWT used as "Authorization: Bearer <jwt>" on every
// /admin/... call (confirmed against a stock Medusa 2.17.0 project — see
// apps/backend under the Medusa.zip this app was built alongside). Scope is
// kept to /admin/... on purpose, same narrow-surface reasoning as the Kumo
// proxy above.

const string MedusaPathPrefix = "/admin/";
var medusaAllowedMethods = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "GET", "POST", "DELETE" };

app.MapPost("/api/medusa/token", async (MedusaTokenRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your Medusa backend URL, e.g. http://localhost:9000)." });
    if (string.IsNullOrWhiteSpace(req.Email) || string.IsNullOrWhiteSpace(req.Password))
        return Results.BadRequest(new { error = "Missing \"email\" or \"password\" (a Medusa admin user)." });

    if (!TryBuildTarget(req.BaseUrl, "/auth/user/emailpass", out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl: {buildError}" });

    // Redacted before it ever reaches LogApiCallAsync — same "log every call,
    // never the credential" posture as the Kumo token endpoint above.
    var redactedPayloadText = JsonSerializer.Serialize(new { email = req.Email, password = "***REDACTED***" });

    var client = httpClientFactory.CreateClient("medusa");
    try
    {
        var payload = JsonSerializer.Serialize(new { email = req.Email, password = req.Password });
        using var upstreamRequest = new HttpRequestMessage(HttpMethod.Post, target)
        {
            Content = new StringContent(payload, Encoding.UTF8, "application/json"),
        };
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("Medusa token", "POST", target, redactedPayloadText, (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("Medusa token", "POST", target, redactedPayloadText, 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

app.MapPost("/api/medusa/proxy", async (MedusaProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your Medusa backend URL)." });
    if (string.IsNullOrWhiteSpace(req.Token))
        return Results.BadRequest(new { error = "Missing \"token\" (the Medusa admin JWT)." });
    if (string.IsNullOrWhiteSpace(req.Path) || !req.Path.StartsWith(MedusaPathPrefix, StringComparison.Ordinal))
        return Results.BadRequest(new { error = $"\"path\" must start with {MedusaPathPrefix}" });

    var httpMethod = string.IsNullOrWhiteSpace(req.Method) ? "GET" : req.Method.ToUpperInvariant();
    if (!medusaAllowedMethods.Contains(httpMethod))
        return Results.BadRequest(new { error = $"Method {httpMethod} is not allowed." });

    if (!TryBuildTarget(req.BaseUrl, req.Path, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + path: {buildError}" });

    var client = httpClientFactory.CreateClient("medusa");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(new HttpMethod(httpMethod), target);
        upstreamRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", req.Token);
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        if (httpMethod != "GET" && req.Body is not null)
        {
            var json = req.Body.Value.GetRawText();
            upstreamRequest.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        // Previously unlogged entirely — this is the endpoint most likely to
        // need debugging when a Medusa-side call fails, so it gets the same
        // treatment as the Kumo proxy above.
        await LogApiCallAsync("Medusa", httpMethod, target, req.Body?.GetRawText(), (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("Medusa", httpMethod, target, req.Body?.GetRawText(), 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 2b. Medusa Store API — publishable-key proxy, for the cart sidebar
// =============================================================================
//
// Added 2026-08-26 for the Hapio-ticket → Medusa-cart → WOND-checkout feature. Everything under
// §2 above is Medusa's ADMIN API (JWT from an admin user's email/password) — this is Medusa's
// separate STORE API (POST /store/carts and friends), which authenticates completely differently:
// a static "x-publishable-api-key" header, no sign-in exchange at all (same "one static token,
// attached as-is, no /token endpoint" shape as the Hapio proxy below — not Kumo/Medusa admin's
// username+password → session-token shape). This is the cart the sidebar actually holds a pending
// Hapio ticket selection in; it is NOT Medusa's system of record for the sale (WOND/tcPOS is —
// see the "calculateOrder"/"createOrder"/"confirmOrder" WOND methods above) — once "Pay at lounge"
// succeeds, this app clears the cart's line items rather than attempting Medusa's own
// payment-collection/checkout-complete flow, which doesn't apply here (no Medusa payment provider
// is ever involved; the actual sale is created in tcPOS via WOND).
//
// Scoped to /store/... the same narrow-path-prefix reasoning as every other proxy in this file.
// GET/POST/DELETE cover every Store cart call this feature needs (create cart, add/update/delete
// line item, fetch cart) — no PUT/PATCH needed since Medusa's Store cart API uses POST for updates.
const string MedusaStorePathPrefix = "/store/";
var medusaStoreAllowedMethods = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "GET", "POST", "DELETE" };

app.MapPost("/api/medusa-store/proxy", async (MedusaStoreProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your Medusa backend URL)." });
    if (string.IsNullOrWhiteSpace(req.PublishableKey))
        return Results.BadRequest(new { error = "Missing \"publishableKey\" (the Medusa Store API publishable key — see \"Connection settings\" > Medusa)." });
    if (string.IsNullOrWhiteSpace(req.Path) || !req.Path.StartsWith(MedusaStorePathPrefix, StringComparison.Ordinal))
        return Results.BadRequest(new { error = $"\"path\" must start with {MedusaStorePathPrefix}" });

    var httpMethod = string.IsNullOrWhiteSpace(req.Method) ? "GET" : req.Method.ToUpperInvariant();
    if (!medusaStoreAllowedMethods.Contains(httpMethod))
        return Results.BadRequest(new { error = $"Method {httpMethod} is not allowed." });

    if (!TryBuildTarget(req.BaseUrl, req.Path, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + path: {buildError}" });

    var client = httpClientFactory.CreateClient("medusa");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(new HttpMethod(httpMethod), target);
        upstreamRequest.Headers.Add("x-publishable-api-key", req.PublishableKey);
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        if (httpMethod != "GET" && req.Body is not null)
        {
            var json = req.Body.Value.GetRawText();
            upstreamRequest.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("Medusa Store", httpMethod, target, req.Body?.GetRawText(), (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("Medusa Store", httpMethod, target, req.Body?.GetRawText(), 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 3. WOND (Web Order aNd Delivery) — optional, read-only, narrow proxy
// =============================================================================
//
// A genuinely SEPARATE API from Kumo/Medusa — not another Kumo entity, not
// a Medusa route. Confirmed directly against the tcPOS WOND protocol
// document (v1.150) the user supplied: its own host:port, its own RPC-style
// "GET /methodName?param=value" protocol (no OpenAPI/swagger spec of its
// own, unlike Kumo), and its own auth scheme (a proprietary token from
// GET /login, nothing like Kumo's OAuth2 password grant) — see
// wond_api_reference.md §1 "WOND vs Kumo — two different APIs" for the
// full comparison table.
//
// This proxy exists for exactly one reason: two Shop tabs
// (ShopOrderDeliveryDepositTab.jsx / ShopOrderAndDeliveryTab.jsx) have ZERO
// backing anywhere in Kumo (confirmed by an exhaustive sweep — see those
// files' own header comments), but the WOND protocol document shows their
// screenshot fields ARE real, live data — just served by this other API.
// `getShops` (one of WOND's documented "base data" methods, requiring NO
// auth token at all) returns, per Shop: `depositParameters` (isEnabled/
// isMandatory/isModifiable/percentAmount/deleteOrder — matches "Order
// Delivery Deposit"'s Mandatory/Modifiable/Percent amount/Delete Order
// fields almost exactly) and `maxOrderDays`/`connectToShop`/`dateTimeType`/
// `pricelevelByOrderTypeIds` (matches "Order and delivery"'s Maximum day/
// Use Local Shop Service/Delivery date type/Order Types Overrides fields).
//
// **Per WOND's own documentation this is READ-ONLY**: "Writes: Orders,
// customers, prepay only — everything else read-only." So this proxy is
// deliberately GET-only (no PUT/POST/DELETE path exists here at all,
// unlike the Kumo/Medusa proxies above) — the two tabs that call it only
// ever display what comes back, never attempt to save anything through it.
// Editing these values still has to happen in the real Admin.
//
// The allowed-method allow-list below is intentionally narrow (same "only
// what this app actually needs" reasoning as the Kumo/Medusa path-prefix
// checks) — extend it only when a new WOND-backed tab is actually built,
// not preemptively.
//
// Extended 2026-08-26 for the Hapio-ticket → Medusa-cart → WOND-checkout feature: this is this app's
// FIRST use of WOND's write-capable methods ("Writes: Orders, customers, prepay only" — the one carve-
// out the read-only comment above always flagged as the exception, never actually exercised until now).
// - "login" — GET /login?user=...&password=... (§4), gets the session token createOrder/confirmOrder
//   need. Still a GET with query params, so it fits this proxy's existing GET-only shape unchanged.
// - "calculateOrder" — the cart's "Validate" button (§5.2, no auth token needed): runs WOND's full
//   pricing engine in memory, nothing saved, used purely to show computed taxes/totals before checkout.
// - "createOrder" — saves the cart as a WOND order in Draft status, returns its `guid` (§8).
// - "confirmOrder" — the cart's checkout buttons, both of which use `operation=S` ("Ordered" — stays
//   open/recallable at a till, routable to the kitchen; see wond_api_reference.md §6/§8). "Pay online"
//   (added 2026-08-27, revised same day per explicit correction: "The order must stay 'not closed' so I
//   can recall it in the POS to send to the kitchen. Even if paid already") initially used `operation=T`
//   ("Closed", the fully-paid-online path) but that was dropped — a "T" order "cannot be managed on any
//   FrontEnd" afterwards, which broke that requirement. Both checkout buttons now differ only in whether a
//   `payments` query param (a simulated online payment) is attached — same method/allow-list entry either
//   way (lib/cart.js's wondConfirmOrder).
// - "getPayments" — added 2026-08-27 for "Pay online": a §5.1 base-data method (no auth token) returning
//   this deployment's real payment-method catalog, so the operator can pick a correct `paymentDetailId`
//   for the simulated online payment instead of the frontend guessing one (see CartSidebar.jsx's payment-
//   method picker and cart.js's wondGetPayments for the live-testing history behind why this exists).
// - "getOrderTypes" — added 2026-08-27 (round 12), per explicit instruction ("permit to change the
//   ordertype before creating the order"): another §5.1 base-data method (no auth token), returning this
//   deployment's real dynamic order-type catalog so the operator can pick one instead of this app always
//   hardcoding WOND_ORDER_TYPE_ID (see CartSidebar.jsx's order-type picker and cart.js's
//   wondGetOrderTypes).
// Every one of these is still just a method name + a Dictionary<string,string> of query params under
// this proxy's existing generic GET passthrough below — no structural change to the proxy itself was
// needed, only this allow-list.
// - "getLastRefreshTimestamp"/"refreshWondServer" — added 2026-09-01, per explicit instruction ("is
//   there a cache in WOND? add a way to force-refresh it"), in the middle of the GST tax-stacking
//   investigation: wond_api_reference.md §5.1 documents getLastRefreshTimestamp as WOND's own
//   "cache-invalidation timestamp for base data" (a no-auth-token base-data method), and §5.3 lists
//   refreshWondServer ("Force base-data refresh") as an "auth token required" management method — same
//   tier as createOrder/confirmOrder, already allow-listed above. See WondConnectionPanel.jsx's new
//   "Check refresh timestamp"/"Force base-data refresh" buttons and cart.js's
//   wondGetLastRefreshTimestamp/wondRefreshServer for where these are actually called from.
var wondAllowedMethods = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
{
    "getShops", "getVersion", "login", "calculateOrder", "createOrder", "confirmOrder", "getPayments",
    "getOrderTypes", "getLastRefreshTimestamp", "refreshWondServer",
};

app.MapPost("/api/wond/proxy", async (WondProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your WOND host, e.g. http://yourhost.example.com:17777)." });
    if (string.IsNullOrWhiteSpace(req.Method))
        return Results.BadRequest(new { error = "Missing \"method\" (the WOND method name, e.g. getShops)." });
    if (!wondAllowedMethods.Contains(req.Method))
        return Results.BadRequest(new { error = $"Method \"{req.Method}\" is not in this app's allowed WOND method list ({string.Join(", ", wondAllowedMethods)})." });

    var query = req.Params is { Count: > 0 }
        ? "?" + string.Join("&", req.Params.Select(kv => $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value ?? "")}"))
        : "";
    if (!TryBuildTarget(req.BaseUrl, "/" + req.Method + query, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + method: {buildError}" });

    var client = httpClientFactory.CreateClient("wond");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(HttpMethod.Get, target);
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("WOND", "GET", target, null, (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("WOND", "GET", target, null, 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 4. Hapio - REMOVED 2026-09-17
// =============================================================================
// The Hapio proxy (/api/hapio/proxy), its HttpClient and its path allow-list were deleted when every
// booking path in this app moved to BookingEngine. Section 4a below is the only availability-engine
// proxy now.
//
// Its stored connection section ("hapio" in ngcp-store.json) is deliberately NOT deleted: nothing
// reads it any more, and removing a section from a store file that may be shared with an older build
// buys nothing. It can be dropped by hand once no older build is in use.

// =============================================================================
// 4a. BookingEngine — Racing Unleashed's own availability & booking engine
// =============================================================================
//
// Added 2026-09-16. The in-house replacement for the Hapio-derived HapioEngine proxied in section 4
// above, kept ALONGSIDE it rather than replacing it so both engines can run at once and the two
// booking tabs be compared side by side during the migration.
//
// Same shape as the Hapio proxy for the same reasons — a conventional REST API, one static Bearer
// token attached server-side, so one path-prefix-gated passthrough covers everything rather than a
// route per endpoint. Two things genuinely differ:
//
//  1. The vocabulary, which is the whole point of the rewrite: /lounges (not /locations) and
//     /products (not /services). /resources, /bookings and /booking-groups keep their names.
//
//  2. /health replaces /project, and is the only UNAUTHENTICATED endpoint on the engine. It is
//     allow-listed here for diagnostics, but the connection panel deliberately tests with
//     /lounges?per_page=1 instead, because /health would answer "fine" for a wrong or revoked token.
//
// The token never reaches the browser-to-engine path: BookingEngine's tokens are machine-to-machine
// and expected to stay server-side (its 04 §1.2a), which is exactly what this proxy provides.
//
// Nested paths pass through fine as long as they start with one of these prefixes — that covers
// /products/{id}/bookable-slots, /products/{id}/availability-days, /resources/{id}/schedule,
// /products/{id}/lounges, /resources/{id}/products and the rest.
// /resource-groups and /lounge-transfer-times are top-level families the engine gained on
// 2026-09-22: a Resource group is what a Product's requirements point at, and the transfer
// matrix is what stops one instructor being bookable in two cities at once. Neither sits under
// an existing prefix, so leaving them out of this list made them unreachable through the proxy
// while every screen that needed them looked correct.
var bookingEngineAllowedPathPrefixes = new[]
{
    "/health", "/lounges", "/products", "/resources", "/bookings", "/booking-groups",
    "/resource-groups", "/lounge-transfer-times"
};
var bookingEngineAllowedMethods = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "GET", "POST", "PUT", "PATCH", "DELETE" };

app.MapPost("/api/bookingengine/proxy", async (BookingEngineProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (BookingEngine's API base, INCLUDING its /v1 — e.g. http://10.105.0.4:5080/v1)." });
    if (string.IsNullOrWhiteSpace(req.Token))
        return Results.BadRequest(new { error = "Missing \"token\" (a BookingEngine API token from dbo.api_tokens)." });
    if (string.IsNullOrWhiteSpace(req.Path) || !bookingEngineAllowedPathPrefixes.Any(p => req.Path.StartsWith(p, StringComparison.Ordinal)))
        return Results.BadRequest(new { error = $"\"path\" must start with one of: {string.Join(", ", bookingEngineAllowedPathPrefixes)}" });

    var httpMethod = string.IsNullOrWhiteSpace(req.Method) ? "GET" : req.Method.ToUpperInvariant();
    if (!bookingEngineAllowedMethods.Contains(httpMethod))
        return Results.BadRequest(new { error = $"Method {httpMethod} is not allowed." });

    if (!TryBuildTarget(req.BaseUrl, req.Path, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + path: {buildError}" });

    var client = httpClientFactory.CreateClient("bookingengine");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(new HttpMethod(httpMethod), target);
        upstreamRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", req.Token);
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        if (httpMethod != "GET" && req.Body is not null)
        {
            var json = req.Body.Value.GetRawText();
            upstreamRequest.Content = new StringContent(json, Encoding.UTF8, "application/json");
        }

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("BookingEngine", httpMethod, target, req.Body?.GetRawText(), (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("BookingEngine", httpMethod, target, req.Body?.GetRawText(), 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 4b. TcposLabTillApi — read-only direct-DB source for "default virtual till"
// =============================================================================
//
// Added 2026-08-31. Background: `shops.ond_default_vtill_id` (the till WOND/online orders route
// through for a shop) has NO backing in either documented API this app otherwise proxies —
// confirmed this round, not assumed: a diagnostic added to ShopOrderAndDeliveryTab.jsx showed
// Kumo's live `GET /Shops/{id}` returns ZERO fields matching "ond"/"till"/"virtual" on a shop with
// one genuinely configured, and a full pass over WOND's method catalog (wond_api_reference.md)
// turned up no shop-configuration write of any kind — every write-capable WOND method touches an
// order, a table, or a customer, nothing else. So this field only exists in tcPOS's own SQL Server
// database, not in anything reachable via Kumo or WOND.
//
// TcposLabTillApi is a small, separate, purpose-built ASP.NET Core service (not part of this
// project — see its own README.md) that reads directly from the TCPOS_RU_Lab database:
// `dbo.shops.ond_default_vtill_id` joined to `dbo.tills`, flagging whether the target till is
// actually `till_type = 11` ("Virtual till", per the schema's own documented enum) since nothing in
// the schema enforces that the FK target really is a virtual-type till. It is deliberately
// READ-ONLY — no writes, no auth, meant to be called server-side only (no CORS) — so this proxy is
// GET-only, same shape as the WOND proxy above, and nothing in this app ever attempts a write
// through it.
//
// Only three exact paths exist on the real service (see its README) — allow-listed here rather
// than a broad path-prefix like the Hapio proxy, since there's no reason to pass through anything
// this app doesn't already know the shape of.
var tcposLabAllowedExactPaths = new HashSet<string>(StringComparer.Ordinal) { "/health", "/virtual-tills/defaults" };
var tcposLabShopPathRegex = new System.Text.RegularExpressions.Regex(@"^/shops/\d+/default-virtual-till$");

app.MapPost("/api/tcposlab/proxy", async (TcposLabProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (TcposLabTillApi's host, e.g. http://localhost:5090)." });
    if (string.IsNullOrWhiteSpace(req.Path) || !(tcposLabAllowedExactPaths.Contains(req.Path) || tcposLabShopPathRegex.IsMatch(req.Path)))
        return Results.BadRequest(new { error = $"\"path\" must be one of {string.Join(", ", tcposLabAllowedExactPaths)}, or match /shops/{{id}}/default-virtual-till." });

    if (!TryBuildTarget(req.BaseUrl, req.Path, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + path: {buildError}" });

    var client = httpClientFactory.CreateClient("tcposlab");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(HttpMethod.Get, target);
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        await LogApiCallAsync("TcposLabTillApi", "GET", target, null, (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("TcposLabTillApi", "GET", target, null, 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 4c. Odoo — External JSON-2 API proxy (read-only by default; writes allow-listed per model)
// =============================================================================
//
// Added 2026-09-15, per explicit instruction ("add a connection to the Odoo Json 2 API in my NGCP
// app. Then create a tab to list the Odoo products"), with three choices confirmed by a clarifying
// question first: list `product.template` (not product.product), read-only for this first version
// (no writes, no link table yet), and JSON-2 only (no legacy XML-RPC/JSON-RPC fallback) since the
// instance is confirmed Odoo 19 on a Custom plan.
//
// A FIFTH independent upstream, and the odd one out in shape. Kumo/Medusa/WOND/Hapio are all REST-ish
// — a verb plus a resource path. Odoo's JSON-2 API is not REST at all: it is an RPC-over-HTTP wrapper
// around the ORM. Every call is `POST /json/2/<model>/<method>` with one flat JSON object as the body,
// where `ids` and `context` are reserved keys and every other key is passed to the ORM method BY NAME
// (no execute_kw args/kwargs split). See odoo19_json2_api_reference.md, written this same session from
// the official 19.0 documentation source.
//
// So this proxy takes `model` + `method` as their own fields rather than a `path` like the four above,
// and builds the path itself. That is deliberate: it is what lets the allow-list below actually mean
// something. A path-prefix gate (the Hapio approach) would be useless here, because every single Odoo
// call starts with "/json/2" — gating on the prefix would permit `unlink` just as readily as `read`.
//
// Auth: a bearer API key minted in Odoo (Preferences > Account Security > New API Key). There is no
// sign-in step and no token exchange — same "one static credential, used as-is" shape as Hapio's
// project token, so there is no "/api/odoo/token" endpoint here either. Note the key expires: Odoo
// caps API key lifetime at THREE MONTHS, so unlike Hapio's effectively-permanent token this one has to
// be rotated on a schedule; the connection panel says so.
//
// `X-Odoo-Database` is optional in Odoo's own spec (a single-database host, or one resolved by
// dbfilter, can infer it) but is sent whenever configured, since Odoo Online hosts are multi-database.
//
// READ-ONLY BY DEFAULT, enforced here and not merely by convention: the method allow-list below
// contains only non-mutating ORM methods, and they are permitted on ANY model. `create`/`write`/
// `unlink`/`copy` and anything else are rejected by this proxy before a request is ever made, so no UI
// bug, and no future page added on top of this same proxy, can quietly start writing into a live ERP.
// Widening this should be a deliberate, visible edit here — which is exactly the point.
//
// `formatted_read_group` added 2026-09-16 while building the Gift Cards (Odoo) tab. It is not a new
// capability — it is the SAME capability as `read_group`, renamed. Odoo 19 removed `read_group`
// outright: a crawl of this instance's own /doc catalogue found it on 0 of 754 models, while
// `formatted_read_group` (declared `model|readonly` by Odoo itself) is on all 754. So `read_group` in
// this list had silently stopped working — the per-category counts on the Products (Odoo) tab have been
// coming back empty ever since that instance went to 19. Both names are kept so the proxy works against
// a pre-19 instance too; the pages try the new one first and fall back.
var odooAllowedMethods = new HashSet<string>(StringComparer.Ordinal)
{
    "search", "search_read", "search_count", "read", "read_group", "formatted_read_group", "fields_get", "name_search", "default_get",
};

// ANYTHING BEYOND THE READ-ONLY SET: allow-listed PER MODEL, not globally (2026-09-15, second Odoo
// change of the day, per
// "add a new ticket booking with Odoo instead of tcPOS — create a parallel cart using Odoo for
// fiscalization"). Fiscalizing a ticket in Odoo POS genuinely cannot be done read-only: it has to open
// a pos.session and push a pos.order. But widening `odooAllowedMethods` with "create" would have made
// `create` legal on EVERY model in the ERP — res.users included — which is not a trade worth making for
// one page. So writes get their own map, keyed by model, and the pairing is what is checked.
//
// Why each entry is here — nothing is in this map "just in case":
//   pos.session  create                            open a session when the POS has none open
//                set_opening_control               the ONLY thing that actually sets state='opened'.
//                                                  pos.session.create calls action_pos_session_open
//                                                  itself, but that method only seeds the opening cash
//                                                  balance and leaves the session in 'opening_control'
//                                                  (19.0 pos_session.py) — without this second call no
//                                                  order can ever post.
//                post_closing_cash_details         counted cash, required before closing a cash-control
//                                                  session
//                close_session_from_ui             close & post
//   pos.order    sync_from_ui                      THE push method. Renamed from create_from_ui in 18.0
//                                                  and unchanged in 19.0; takes a list of flat order
//                                                  dicts (no {id, data} wrapper — that was <=17).
//                                                  Deliberately used INSTEAD of a raw pos.order/create,
//                                                  which skips payment processing, the paid-state
//                                                  transition, picking creation and invoice generation.
//                                                  Covers BOTH things the booking page does: creating an
//                                                  open unpaid order (state 'draft', for the till to
//                                                  recall and tender) and settling one later by pushing
//                                                  the same uuid back with a payment.
//                action_pos_order_invoice          turn a posted POS order into a customer invoice
//   res.partner  create                            the ticket buyer, when the operator asks for an
//                                                  invoice (Odoo cannot invoice without a partner). Not
//                                                  `write`/`unlink`: this page may add a customer, never
//                                                  modify or remove an existing one.
//
//   pos.config          create, write   the POS Locations tab (2026-09-17). This is the first `write` in
//   product.pricelist   create, write   this map at all, so it is worth being explicit about the shape:
//   product.pricelist.item              the three models are the POS location and the two halves of a
//                                       pricelist, and nothing else moved. A pos.config is configuration
//                                       — it is not a transaction, a ledger entry or a catalogue item —
//                                       and a pricelist is the only place a per-company/per-location
//                                       price can live, so managing one from this app necessarily means
//                                       writing to both. `unlink` is deliberately NOT here for any of the
//                                       three: the tab archives a pricelist (active = false, Odoo's own
//                                       soft delete) and cannot remove a rule at all, which is a visible
//                                       limitation in the UI rather than a silent one.
//
//   pos.order    action_pos_order_cancel, unlink   the Emergency order removal tab (2026-09-18).
//
//                THIS IS THE FIRST `unlink` IN THIS MAP, and it is deliberately the only one. The case
//                for it: this app can now CREATE pos.orders, and an order pushed for a future day by a
//                booking tool is exactly the thing someone needs to take back out when a customer
//                cancels or the booking was a mistake. An app that can write a document and cannot
//                withdraw it forces people into the Odoo back office for a job this tab already knows
//                the context of (which bookings the order was sold against).
//
//                The case for keeping it to this one model: a pos.order is the only document this app
//                creates that Odoo will delete at all. **Odoo's own `unlink` on pos.order refuses any
//                order that is not in state `draft` or `cancel`** — a paid or invoiced order is a fiscal
//                record and stays one, whatever this map says. So the destructive surface here is
//                bounded by Odoo, not merely by this list: the worst case is deleting an unpaid draft
//                order, which is what the tab is for. `action_pos_order_cancel` is allowed alongside it
//                so an order can be cancelled (state = cancel, order kept) rather than erased, which is
//                the better answer whenever anyone might later ask what happened to it.
//
//                `write` was added the same day for ONE repair, and it is worth saying why a `write`
//                follows an `unlink` rather than preceding it. This app briefly set `preset_time` on the
//                orders it pushed — the field looks like a scheduled service time and is actually half
//                of Odoo's preset mechanism, so an order carrying an hour with no `preset_id` behind it
//                CRASHED THE POS CLIENT'S ORDER LIST with an Owl lifecycle error. Orders already in the
//                database needed that one field cleared. The alternative was deleting real orders to fix
//                a screen, which is a worse trade for a lounge that has customers booked on them. The
//                Emergency tab sends exactly `{preset_time: false}` and nothing else; `write` is the
//                narrower of the two powers this model already has.
//
//                Still NOT allowed: `unlink` on anything else — not sale.order, not res.partner, not a
//                pricelist, and above all nothing under account.*. And note `pos.order.refund` is not
//                here either: refunding money is a till operation with fiscal consequences, and doing
//                it from a simulator tab would be the wrong place for it.
//
// Note what is NOT here and should stay out unless there is a concrete reason: `unlink` on any model
// OTHER than pos.order, `write` on anything other than the four configuration models above
// (account.journal and stock.warehouse get `create` and nothing else) — product.template,
// product.product, res.partner and everything under account.* stay read-only from this app — and the
// generic `create` on pos.order (see above).
var odooAllowedModelMethods = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal)
{
    ["pos.session"] = new HashSet<string>(StringComparer.Ordinal) { "create", "set_opening_control", "post_closing_cash_details", "close_session_from_ui" },
    // `unlink` added 2026-09-18 for the Emergency order removal tab — the only unlink in this map; see
    // the block comment above for why it is bounded by Odoo's own draft/cancel rule rather than by this
    // list alone.
    ["pos.order"] = new HashSet<string>(StringComparer.Ordinal) { "sync_from_ui", "action_pos_order_invoice", "action_pos_order_cancel", "unlink", "write" },
    ["res.partner"] = new HashSet<string>(StringComparer.Ordinal) { "create" },
    // Added 2026-09-17 for the POS Locations tab. See the block comment above for why these three and
    // why no `unlink`.
    // Added 2026-09-17 for the Companies tab, which sits immediately before POS Locations because a POS
    // has to belong to a company. NOTE what create CANNOT do here: `res.company.create` makes the record
    // and its partner and nothing else — no chart of accounts, no taxes, no journals. Installing a fiscal
    // localisation runs a server-side loader, not a field write, so it stays a job for Odoo's own UI and
    // no amount of widening this map would change that. The page says so on every create.
    ["res.company"] = new HashSet<string>(StringComparer.Ordinal) { "create", "write" },
    // Added 2026-09-17 with the Companies tab's Readiness panel. CREATE ONLY, no write: the panel exists
    // to fill the two gaps that stop a newly created company being usable — it has no warehouse (Odoo
    // does not make one for a company added after the initial setup) and, until its localisation is
    // installed, no journals. Editing an existing journal or warehouse is a different job with different
    // consequences, so `write` stays off both. `company_id` is readonly on BOTH models, so the company is
    // set through `default_company_id` in the context rather than in the values.
    // Added 2026-09-17 for the Ride Booking tab. CREATE ONLY on both.
    //
    //   sale.order           the booking's money document. Both payment choices produce one: paying at
    //                        the lounge leaves it open for the till to load (pos_sale is installed on
    //                        this instance), paying online attaches a payment link to it. Lines go in
    //                        the same call as `order_line` one2many commands, so sale.order.line needs
    //                        no entry of its own.
    //   payment.link.wizard  THE ONLY ORM-REACHABLE WAY TO TAKE MONEY ONLINE. Odoo's checkout lives in
    //                        web controllers (/payment/...), not in the ORM, so a proxy like this one
    //                        cannot run a payment. What it CAN do is create this wizard against a
    //                        sale.order and read back its computed `link` — a hosted Odoo checkout URL
    //                        the customer opens. The money is then taken by Odoo, through whichever
    //                        payment.provider is enabled, and this app never sees a card number.
    //
    // No `write` on either: a booking creates its document and nothing edits it afterwards from here.
    // `action_confirm` added 2026-09-30 for the "Odoo Ticket Booking — Sales Order" tab: it turns the
    // quotation it just created into a sales order (state 'sale'). It is the workflow button Odoo's own
    // Sales app presses, not a field write, and it only acts on the ids passed. Still no `write` and no
    // `unlink` on sale.order.
    ["sale.order"] = new HashSet<string>(StringComparer.Ordinal) { "create", "action_confirm" },
    ["payment.link.wizard"] = new HashSet<string>(StringComparer.Ordinal) { "create" },
    ["account.journal"] = new HashSet<string>(StringComparer.Ordinal) { "create" },
    ["stock.warehouse"] = new HashSet<string>(StringComparer.Ordinal) { "create" },
    ["pos.config"] = new HashSet<string>(StringComparer.Ordinal) { "create", "write" },
    ["product.pricelist"] = new HashSet<string>(StringComparer.Ordinal) { "create", "write" },
    ["product.pricelist.item"] = new HashSet<string>(StringComparer.Ordinal) { "create", "write" },
    // NOT a write. compute_all runs Odoo's tax engine over a price and returns the numbers; it touches
    // nothing. It is here rather than in the global read-only set for the same reason as everything else
    // in this map: the set above applies to EVERY model, and "compute_all" is a name another model could
    // define to mean something quite different. Added 2026-09-16 so the booking page can stop doing its
    // own VAT arithmetic — `_get_tax_details`, the engine's real entry point, is private and therefore
    // unreachable over JSON-2, which makes compute_all the only public door to it.
    ["account.tax"] = new HashSet<string>(StringComparer.Ordinal) { "compute_all" },
    // Added 2026-10-05 for the "Odoo Ticket Booking — Sales Order" tab's SIMULATED ONLINE CARD PAYMENT,
    // booked as a DOWN PAYMENT on the sales order (frontend/src/lib/odooSaleOrderPrepayment.js). This is
    // the chain Odoo itself runs when a card payment arrives on a sales order
    // (payment.transaction._invoice_sale_orders -> _generate_downpayment_invoices), through its PUBLIC
    // workflow buttons only - the transaction post-processing is private and unreachable over JSON-2:
    //
    //   sale.advance.payment.inv  create + create_invoices   the "Create Invoice > Down payment (fixed
    //                                                         amount)" wizard of a sales order
    //   account.move              action_post                 "Confirm" on the draft down-payment invoice
    //   account.payment.register  create + action_create_payments   "Register Payment" on that invoice
    //
    // Still no `write`, `unlink` or `button_draft` on account.move, and no account.payment entry:
    // nothing here can edit or reverse a posted entry. The two wizards are transient records.
    ["sale.advance.payment.inv"] = new HashSet<string>(StringComparer.Ordinal) { "create", "create_invoices" },
    ["account.move"] = new HashSet<string>(StringComparer.Ordinal) { "action_post" },
    ["account.payment.register"] = new HashSet<string>(StringComparer.Ordinal) { "create", "action_create_payments" },
};

static bool OdooMethodAllowed(HashSet<string> readOnly, Dictionary<string, HashSet<string>> perModel, string model, string method)
    => readOnly.Contains(method) || (perModel.TryGetValue(model, out var allowed) && allowed.Contains(method));
// Odoo model names are dot-separated lowercase identifiers ("res.partner", "product.template"). Pinned
// to that shape so `model` can never be used to reach outside /json/2/<model>/<method> — a value like
// "../../web/session/logout" would otherwise traverse out of the endpoint entirely.
var odooModelRegex = new System.Text.RegularExpressions.Regex(@"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$");

app.MapPost("/api/odoo/proxy", async (OdooProxyRequest req, IHttpClientFactory httpClientFactory) =>
{
    if (string.IsNullOrWhiteSpace(req.BaseUrl))
        return Results.BadRequest(new { error = "Missing \"baseUrl\" (your Odoo instance, e.g. https://mycompany.odoo.com)." });
    if (string.IsNullOrWhiteSpace(req.ApiKey))
        return Results.BadRequest(new { error = "Missing \"apiKey\" (an Odoo API key — Preferences > Account Security > New API Key)." });
    if (string.IsNullOrWhiteSpace(req.Model) || !odooModelRegex.IsMatch(req.Model))
        return Results.BadRequest(new { error = "\"model\" must be an Odoo model name such as product.template." });
    if (string.IsNullOrWhiteSpace(req.Method) || !OdooMethodAllowed(odooAllowedMethods, odooAllowedModelMethods, req.Model, req.Method))
    {
        var extraForModel = odooAllowedModelMethods.TryGetValue(req.Model, out var modelMethods) && modelMethods.Count > 0
            ? $" Also allowed on {req.Model}: {string.Join(", ", modelMethods)}."
            : $" No other methods are allowed on {req.Model}.";
        return Results.BadRequest(new { error = $"\"method\" is not allowed by this proxy. Read-only methods (any model): {string.Join(", ", odooAllowedMethods)}.{extraForModel}" });
    }

    // Odoo's own base URL carries no path, so the JSON-2 prefix is added here rather than asked of the
    // caller — one less thing the frontend can get wrong, and it keeps "baseUrl" meaning the same thing
    // in the connection panel as it does in Odoo's own documentation examples.
    var relativePath = $"/json/2/{req.Model}/{req.Method}";
    if (!TryBuildTarget(req.BaseUrl, relativePath, out var target, out var buildError))
        return Results.BadRequest(new { error = $"Could not build a URL from baseUrl + path: {buildError}" });

    // Always send a JSON object, never an empty body: a JSON-2 method with no parameters still expects
    // `{}`, and Odoo answers a missing/non-object body with a 400 that reads like an auth failure.
    var payload = req.Body?.GetRawText();
    if (string.IsNullOrWhiteSpace(payload) || req.Body?.ValueKind != JsonValueKind.Object) payload = "{}";

    var client = httpClientFactory.CreateClient("odoo");
    try
    {
        using var upstreamRequest = new HttpRequestMessage(HttpMethod.Post, target);
        // Odoo documents this header value in lowercase ("bearer" followed by the key). The HTTP spec
        // makes the scheme case-insensitive, so "Bearer" works too — spelled as documented regardless.
        upstreamRequest.Headers.TryAddWithoutValidation("Authorization", $"bearer {req.ApiKey}");
        upstreamRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        if (!string.IsNullOrWhiteSpace(req.Database))
            upstreamRequest.Headers.TryAddWithoutValidation("X-Odoo-Database", req.Database);
        upstreamRequest.Content = new StringContent(payload, Encoding.UTF8, "application/json");

        using var upstream = await client.SendAsync(upstreamRequest);
        var text = await upstream.Content.ReadAsStringAsync();
        var data = ParseJsonOrRaw(text);

        // Unlike the legacy XML-RPC/JSON-RPC API (which always answered 200 and buried the fault in the
        // body), JSON-2 returns real 4xx/5xx codes, so IsSuccessStatusCode alone is a trustworthy
        // verdict here. Its error body is { name, message, arguments, context, debug } — `debug` is a
        // full Python traceback, which is why LogApiCallAsync's response text is the only place it
        // lands, same as every other upstream's raw response.
        await LogApiCallAsync("Odoo", "POST", target, payload, (int)upstream.StatusCode, upstream.IsSuccessStatusCode, text);
        return Results.Ok(new { ok = upstream.IsSuccessStatusCode, status = (int)upstream.StatusCode, statusText = upstream.ReasonPhrase, url = target.ToString(), data });
    }
    catch (Exception e)
    {
        await LogApiCallAsync("Odoo", "POST", target, payload, 0, false, $"(network error) {e.Message}");
        return Results.Ok(new { ok = false, status = 0, statusText = "Network error", url = target.ToString(), error = e.Message });
    }
});

// =============================================================================
// 5. NGCP ledger — the simulated NGCP master record
// =============================================================================
//
// Neither Kumo nor Medusa has a "this is one country, and here's every
// system's id for it" record (ngcp_usecase_manage_country_1.md §4.2/§4.5 —
// the reconciliation gap is real: Medusa's Region and TaxRegion aren't even
// linked to *each other* by FK, only by both carrying the same country_code
// string). Nothing in Kumo or Medusa can hold the ownership ledger either
// (region_ownership_structure_own_franchise_jv.md §2.3 — "own/franchisee/JV"
// is NGCP's own metadata, not a Kumo- or Medusa-native field). So this app
// *is* the simulated NGCP for both: a small JSON-file store, persisted next
// to the backend, holding exactly the fields the design docs say NGCP is the
// only place that ties together.
//
// This is deliberately simple (a file, not a database) — it's a simulator,
// not a production NGCP — but the shape of what it stores is not arbitrary:
// it mirrors ngcp_usecase_manage_country_1.md §4.2 (Country) and the Shop
// ownership fields from region_ownership_structure_own_franchise_jv.md §2.2/§2.3.

// Real incident (two rounds): this used to be Path.Combine(AppContext.BaseDirectory,
// "ngcp-store.json"), which is the BUILD OUTPUT directory (e.g. backend/bin/Debug/net10.0/) — not
// "next to the backend" as the comment above always claimed, but INSIDE the one folder a rebuild is
// expected to wipe. Visual Studio's Rebuild (and `dotnet clean`) delete bin/obj wholesale, so every
// rebuild was silently deleting ngcp-store.json along with the old binaries — this is what "the
// tcPOS↔Medusa currency links are lost when the backend is restarted" actually was: not the runtime
// race MutateStoreAsync fixes above, but the whole ledger file getting deleted out from under the app
// on rebuild. The first fix switched this to builder.Environment.ContentRootPath — better, but still
// not fully reliable: ContentRootPath resolves from the process's working directory at launch, which
// varies by HOW the app is started (dotnet run from the project folder vs. double-clicking the built
// .exe out of bin\Debug\net10.0\, which defaults its own working directory to that same bin folder,
// vs. an IDE launch profile with no explicit working directory) — and this project has no
// launchSettings.json pinning one down, so it kept landing back in net10.0\ for some launch paths.
// GetBackendProjectDirectory() (declared above, next to apiCallLogPath, for the same reason) uses
// [CallerFilePath] instead — baked in by the COMPILER as this source file's own absolute path, so it
// always resolves to the backend project folder regardless of working directory/ContentRootPath at
// runtime. ngcp-store.json (and everything in it: connections, countries, lounges, and the
// Currency/Region↔Medusa links) now survives every rebuild AND every launch method.
var ledgerPath = Path.Combine(GetBackendProjectDirectory(), "ngcp-store.json");
var ledgerLock = new SemaphoreSlim(1, 1);

// --- NGCP SQLite database (ngcp-store.sqlite3) -------------------------------
// Backs the four datasets in this app that are genuinely reference/lookup tables rather than
// free-form NGCP records the admin builds up by hand: CountryReference, CurrencyReference,
// Languages, and Currency↔Medusa links (see "--- Country reference ---", "--- Languages ---", and
// "--- Currency↔Medusa links ---" below for what each one is). Everything else in this app —
// Countries, Lounges, RegionMedusaLinks, Connections, the Archived*Ids bookkeeping lists — stays in
// ngcp-store.json; only these four moved, per explicit instruction.
//
// Same [CallerFilePath]-based directory resolution as ledgerPath above, for the same
// launch-method-independence reason (see ledgerPath's own comment).
//
// One connection opened per operation rather than one held open for the process's lifetime — this
// is a low-traffic dev tool, not a service under real concurrent load, so the overhead of opening a
// SQLite connection per call is negligible next to the simplicity of not having to think about
// connection lifetime/disposal ordering across dozens of endpoints.
var sqlitePath = Path.Combine(GetBackendProjectDirectory(), "ngcp-store.sqlite3");
var sqliteConnectionString = $"Data Source={sqlitePath}";
// Serializes every SQLite read/write from this process onto one connection at a time — mirrors
// ledgerLock's "hold the lock across the whole read-modify-write cycle" discipline used throughout
// this file for ngcp-store.json, so both stores this app owns are made concurrency-safe the same
// way, rather than one lock-based and the other left to the database engine's own SQLITE_BUSY
// retry/failure behavior.
var sqliteLock = new SemaphoreSlim(1, 1);

async Task<SqliteConnection> OpenSqliteConnectionAsync()
{
    var connection = new SqliteConnection(sqliteConnectionString);
    await connection.OpenAsync();
    return connection;
}

// Idempotent — CREATE TABLE IF NOT EXISTS against the exact schema this app's ngcp-store.sqlite3
// already uses (column names/types/uniqueness match what's already on disk), so this is safe to run
// on both a brand-new file and one that already has these tables and real data in them.
async Task EnsureSqliteSchemaAsync(SqliteConnection connection)
{
    using var cmd = connection.CreateCommand();
    cmd.CommandText = @"
        CREATE TABLE IF NOT EXISTS ngcp_country_reference (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            numeric_code        TEXT    NOT NULL,
            alpha2              TEXT    NOT NULL,
            name                TEXT    NOT NULL,
            archived            INTEGER NOT NULL DEFAULT 0,
            available_in_medusa INTEGER NOT NULL DEFAULT 0,
            available_in_tcpos  INTEGER NOT NULL DEFAULT 0,
            created_at          TEXT    NOT NULL,
            updated_at          TEXT    NOT NULL,
            UNIQUE (numeric_code)
        );
        CREATE TABLE IF NOT EXISTS ngcp_currency_reference (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            code                TEXT    NOT NULL,
            name                TEXT    NOT NULL,
            decimals            INTEGER NOT NULL,
            archived            INTEGER NOT NULL DEFAULT 0,
            available_in_medusa INTEGER NOT NULL DEFAULT 0,
            available_in_tcpos  INTEGER NOT NULL DEFAULT 0,
            medusa_code         TEXT    NULL,
            tcpos_currency_id   INTEGER NULL,
            medusa_assigned_to_store INTEGER NOT NULL DEFAULT 0,
            created_at          TEXT    NOT NULL,
            updated_at          TEXT    NOT NULL,
            UNIQUE (code)
        );
        CREATE TABLE IF NOT EXISTS ngcp_language (
            id               TEXT    PRIMARY KEY,
            name             TEXT    NOT NULL,
            enabled          INTEGER NOT NULL DEFAULT 0,
            main             INTEGER NOT NULL DEFAULT 0,
            kumo_language_id INTEGER NULL,
            created_at       TEXT    NOT NULL,
            updated_at       TEXT    NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ngcp_currency_medusa_link (
            id                   INTEGER PRIMARY KEY AUTOINCREMENT,
            kumo_currency_id     INTEGER NOT NULL,
            medusa_currency_code TEXT    NOT NULL,
            kumo_deleted         INTEGER NOT NULL DEFAULT 0,
            medusa_removed       INTEGER NOT NULL DEFAULT 0,
            created_at           TEXT    NOT NULL,
            updated_at           TEXT    NOT NULL,
            UNIQUE (kumo_currency_id)
        );
        CREATE TABLE IF NOT EXISTS ngcp_tcpos_known_countries (
            numeric_code TEXT NOT NULL PRIMARY KEY,
            name         TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ngcp_region_state_required_countries (
            numeric_code TEXT NOT NULL PRIMARY KEY,
            name         TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ngcp_location_link (
            kumo_location_id            INTEGER NOT NULL PRIMARY KEY,
            medusa_stock_location_id    TEXT,
            hapio_location_id           TEXT,
            created_at                  TEXT    NOT NULL,
            updated_at                  TEXT    NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ngcp_medusa_only_stock_location (
            medusa_stock_location_id    TEXT    NOT NULL PRIMARY KEY,
            created_at                  TEXT    NOT NULL,
            updated_at                  TEXT    NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ngcp_article_medusa_link (
            kumo_article_id      INTEGER NOT NULL PRIMARY KEY,
            medusa_product_id    TEXT    NOT NULL,
            medusa_variant_id    TEXT,
            hapio_service_id     TEXT,
            created_at           TEXT    NOT NULL,
            updated_at           TEXT    NOT NULL
        );";
    await cmd.ExecuteNonQueryAsync();

    // `hapio_service_id` was added to the CREATE TABLE above after this app's ngcp-store.sqlite3 already
    // existed with this table (predating the column), so an already-existing file needs it added by
    // hand — same story as every other EnsureColumnAsync call in this method. Added 2026-08-25 per
    // explicit instruction ("match the ride products to an hapio service") plus a clarifying question
    // Yann answered the same way: fold the Article↔Hapio-Service pairing into this SAME row rather than
    // a new dedicated table, since both columns describe facets of the one real-world Article (its
    // Medusa product and — for ride/experience Articles only — its Hapio Service), matching the
    // §-1-consolidation precedent below (ngcp_location_link holds both a Location's Medusa AND Hapio
    // ids in one row for the same reason). Nullable — most Articles (drinks, merch, ...) never get one;
    // only ride-type Articles are matched to a Service, by hand, from ArticlesManagerPage.jsx's own
    // "Hapio Service" tab (there's no field anywhere in the Article schema that flags "this is a ride",
    // so this is opt-in per Article, not automatic). Unlike medusa_product_id, this column can only ever
    // be set on a row that already exists (medusa_product_id is NOT NULL, so the row itself always
    // implies a Medusa product already got created first) — see the "--- Article↔Hapio Service pairing
    // ---" endpoints below for how that's enforced.
    await EnsureColumnAsync(connection, "ngcp_article_medusa_link", "hapio_service_id", "TEXT");

    // `odoo_product_tmpl_id` (2026-09-15). Odoo's id joins hapio_service_id on this SAME row, per
    // explicit instruction: "I want to host the link between the different systems in NGCP. The linkage
    // to Odoo must live in the same page as it leaves for Medusa Hapio and tcPOS." This row IS the NGCP
    // hub record for one real-world product — the tcPOS Article it is, the Medusa product it is sold as,
    // the Hapio Service it is bookable as, and now the Odoo product.template it is stocked as. A short-
    // lived separate ngcp_odoo_product_link table was built first and is deliberately dropped below;
    // one hub record on one page is the architecture.
    //
    // Holds the product.template id (an integer in Odoo), matching the level the Products (Odoo) tab
    // lists. Nullable — most Articles never get one.
    await EnsureColumnAsync(connection, "ngcp_article_medusa_link", "odoo_product_tmpl_id", "INTEGER");
    // Added 2026-09-17 per "in manage location, I would like to match the Odoo POS to the other
    // locations". Follows the standing hub-row rule exactly: a nullable column on the EXISTING
    // ngcp_location_link row, not a table of its own and not an editor on the Odoo tab. That row now
    // carries a tcPOS Location's Medusa, BookingEngine and Odoo counterparts side by side.
    await EnsureColumnAsync(connection, "ngcp_location_link", "odoo_pos_config_id", "INTEGER");

    // The short-lived standalone table, removed the same day it was added. Dropping it is safe: it only
    // ever existed between two deliveries on 2026-09-15 and its contents are superseded by the column
    // above. (No data migration from it: it was keyed by Odoo id with a nullable Article, which cannot
    // be projected onto an Article-keyed row without inventing Articles that may not exist.)
    using (var dropOdooLink = connection.CreateCommand())
    {
        dropOdooLink.CommandText = "DROP TABLE IF EXISTS ngcp_odoo_product_link";
        await dropOdooLink.ExecuteNonQueryAsync();
    }

    // --- Relax medusa_product_id to NULLable -------------------------------------------------------
    // Required by the same instruction. If this row is the NGCP hub for a product across FOUR systems,
    // then Medusa cannot be a precondition for the row existing — an Article stocked in Odoo and rung up
    // on a till, but never published to the web shop, must still be able to carry its Odoo id. The
    // original table declared `medusa_product_id TEXT NOT NULL` (it predates the row being a hub at all:
    // it started life as a pure Article↔Medusa pairing), and SQLite cannot drop a NOT NULL in place —
    // the only way is a full table rebuild.
    //
    // Guarded by PRAGMA table_info so it runs exactly once, on a store that still has the old shape, and
    // is a no-op on every subsequent start. Wrapped in a transaction so a failure mid-rebuild rolls back
    // rather than leaving the table half-migrated. Every column and row is carried across unchanged.
    var medusaProductIdIsNotNull = false;
    using (var pragma = connection.CreateCommand())
    {
        pragma.CommandText = "PRAGMA table_info(ngcp_article_medusa_link)";
        using var pragmaReader = await pragma.ExecuteReaderAsync();
        while (await pragmaReader.ReadAsync())
        {
            if (pragmaReader.GetString(1) == "medusa_product_id" && pragmaReader.GetInt32(3) == 1)
                medusaProductIdIsNotNull = true;
        }
    }
    if (medusaProductIdIsNotNull)
    {
        using var tx = connection.BeginTransaction();
        using (var rebuild = connection.CreateCommand())
        {
            rebuild.Transaction = tx;
            rebuild.CommandText = @"
                CREATE TABLE ngcp_article_medusa_link__new (
                    kumo_article_id      INTEGER NOT NULL PRIMARY KEY,
                    medusa_product_id    TEXT,
                    medusa_variant_id    TEXT,
                    hapio_service_id     TEXT,
                    odoo_product_tmpl_id INTEGER,
                    created_at           TEXT    NOT NULL,
                    updated_at           TEXT    NOT NULL
                );
                INSERT INTO ngcp_article_medusa_link__new
                    (kumo_article_id, medusa_product_id, medusa_variant_id, hapio_service_id, odoo_product_tmpl_id, created_at, updated_at)
                SELECT kumo_article_id, medusa_product_id, medusa_variant_id, hapio_service_id, odoo_product_tmpl_id, created_at, updated_at
                FROM ngcp_article_medusa_link;
                DROP TABLE ngcp_article_medusa_link;
                ALTER TABLE ngcp_article_medusa_link__new RENAME TO ngcp_article_medusa_link;";
            await rebuild.ExecuteNonQueryAsync();
        }
        tx.Commit();
    }

    // `kumo_deleted`/`medusa_removed` were added to the CREATE TABLE above after this app's
    // ngcp-store.sqlite3 already existed with this table (predating both columns) — CREATE TABLE IF
    // NOT EXISTS is a no-op against an existing table, so an already-existing file needs these two
    // added by hand. Both back CurrenciesManagerPage.jsx's two-phase Currency delete (see
    // "--- Currency↔Medusa links ---" below for the full story): a currency mid-delete can have the
    // tcPOS side done but not yet the Medusa side, or vice versa, and that partial state has to
    // survive on the link record rather than only living in one request's local variables.
    await EnsureColumnAsync(connection, "ngcp_currency_medusa_link", "kumo_deleted", "INTEGER NOT NULL DEFAULT 0");
    await EnsureColumnAsync(connection, "ngcp_currency_medusa_link", "medusa_removed", "INTEGER NOT NULL DEFAULT 0");

    // Same story as the two columns above, just for ngcp_country_reference: added to the CREATE TABLE
    // above after this app's ngcp-store.sqlite3 already existed with that table (249 rows, predating
    // both columns), so an already-existing file needs them added by hand. Plain admin-set flags —
    // "Available in Medusa"/"Available in tcPOS" checkboxes on the Manage Countries page — toggled
    // directly via POST /api/ngcp/country-reference/available-in-medusa|available-in-tcpos (see
    // "--- Country reference ---" below). Independent of `archived` ("Sync with tcPOS" above) and of
    // each other; this app never calls Medusa or Kumo on its own initiative to set these, an admin
    // sets them by hand. (An earlier design here tracked which Medusa Region a country resolved to
    // automatically — replaced by these two plain flags per explicit instruction.)
    await EnsureColumnAsync(connection, "ngcp_country_reference", "available_in_medusa", "INTEGER NOT NULL DEFAULT 0");
    await EnsureColumnAsync(connection, "ngcp_country_reference", "available_in_tcpos", "INTEGER NOT NULL DEFAULT 0");

    // Same story again, this time for ngcp_currency_reference: added to the CREATE TABLE above after
    // this app's ngcp-store.sqlite3 already existed with that table (~180 ISO 4217 rows, predating all
    // four columns), so an already-existing file needs them added by hand. Mirrors
    // ngcp_country_reference's available_in_medusa/available_in_tcpos exactly (same "sync with the
    // live system, or set by hand" story via the new CurrencyReferenceManagerPage.jsx), plus two
    // columns country reference doesn't need: medusa_code (Medusa's own currency code — always just
    // this row's `code` lowercased in practice, but kept explicitly per the instruction to "keep the
    // internal ID... in Medusa" rather than re-deriving it every time) and tcpos_currency_id (the
    // Kumo-assigned internal Currency `Id` — genuinely necessary, since tcPOS's own key for a Currency
    // is that numeric Id, not its Code). Set together with their matching available_in_* flag by
    // POST /api/ngcp/currency-reference/available-in-medusa|available-in-tcpos (see "--- Currency
    // reference ---" below) — never touched by this app on its own initiative otherwise.
    await EnsureColumnAsync(connection, "ngcp_currency_reference", "available_in_medusa", "INTEGER NOT NULL DEFAULT 0");
    await EnsureColumnAsync(connection, "ngcp_currency_reference", "available_in_tcpos", "INTEGER NOT NULL DEFAULT 0");
    await EnsureColumnAsync(connection, "ngcp_currency_reference", "medusa_code", "TEXT NULL");
    await EnsureColumnAsync(connection, "ngcp_currency_reference", "tcpos_currency_id", "INTEGER NULL");

    // Added 2026-08-21, per explicit instruction: "Available in Medusa" is really two independent
    // stages, not one. `available_in_medusa` (above) means "exists as a currency in Medusa's Currency
    // Module catalog at all" — per admin/ngcp/currencies/route.ts's own header comment, Medusa's
    // currency catalog is permanent once a code is created there (upsert-only, no delete endpoint at
    // all), so this flag is expected to only ever go true and stay true for a given code in normal use.
    // `medusa_assigned_to_store` is the second, genuinely reversible stage: whether that currency code
    // is CURRENTLY in the Store's `supported_currencies` (i.e. actually usable for checkout right now).
    // Deleting a currency from this app (CurrencyReferenceManagerPage.jsx's new delete action) only
    // ever clears this second flag — it removes the code from the Store, never from Medusa's catalog —
    // so `available_in_medusa` for that code stays true even after a "delete". Set via its own
    // POST /api/ngcp/currency-reference/medusa-store-assignment (see "--- Currency reference ---"
    // below), independent of available_in_medusa/medusa_code, which a "Sync with Medusa" pass or the
    // "Create missing currency" flow can set without touching this flag at all.
    await EnsureColumnAsync(connection, "ngcp_currency_reference", "medusa_assigned_to_store", "INTEGER NOT NULL DEFAULT 0");

    // ngcp_tcpos_known_countries: migrated 2026-08-21 from a hardcoded frontend array
    // (constants.js's TCPOS_KNOWN_COUNTRY_CODES) into its own table, seeded from
    // TcposKnownCountriesSeedData.All (see that class's own comment for the full "this is manual, and
    // an open question for tcPOS/Zucchetti support" story — repeated in brief here since this is where
    // the schema itself lives: THIS TABLE IS CURRENTLY POPULATED BY HAND, not from any live tcPOS/Kumo
    // API — there is no known endpoint that returns "the countries tcPOS knows about", so if that ever
    // changes, or if there's a supported way to add a new country to tcPOS itself, this table and its
    // seed data need to be revisited). No `archived`/admin-editable columns yet — this migration only
    // moves the data server-side; a management UI for it is future work if ever needed.

    // `medusa_stock_location_name` was removed from the old ngcp_location_medusa_link table the same
    // day it was added, per explicit instruction ("in the SQLite table, the Medusa name is not
    // necessary" — LocationsManagerPage.jsx reads a linked Stock Location's name live from Medusa now,
    // never from here). That table itself no longer exists (see MigrateLocationLinkTablesAsync below,
    // which consolidates it and ngcp_location_hapio_link into one ngcp_location_link table), so there
    // is no longer a leftover column to drop by hand here — the migration drops the whole old table,
    // name column included, once its data has been copied forward.
    await MigrateLocationLinkTablesAsync(connection);

    // ngcp_medusa_only_stock_location (CREATE TABLE above): added 2026-08-24, per explicit
    // instruction to "enable the fact that I can have orphan Stock location in Medusa that doesn't
    // have a pendant location in tcPOS ... mark them clearly in SQLite ... they will never have a
    // tcPOS pendant." A tiny standalone ledger — just the flagged Medusa Stock Location id — entirely
    // separate from ngcp_location_link above (which PAIRS a tcPOS Location with its Medusa/Hapio
    // counterparts; a Medusa-only Stock Location has no tcPOS counterpart to pair with, ever, by
    // design, so it has no place in that table at all). A row's mere presence here means
    // LocationsManagerPage's sync panel must treat that Stock Location as intentionally
    // tcPOS-pendant-less rather than as unresolved cross-system drift — see that page's own comment
    // on where this flag gets set (at creation time) and read (the orphan-list rendering).
}

// Adds `column` to `table` if it isn't already there — the ALTER-TABLE equivalent of the
// CREATE-TABLE-IF-NOT-EXISTS statements above, for a column added to this file's schema after some
// copies of ngcp-store.sqlite3 already existed without it. `table`/`column`/`columnDefinitionSql` are
// always this file's own hardcoded literals, never user input, so building the ALTER TABLE/PRAGMA
// text by interpolation (rather than a parameter, which SQL identifiers can't be anyway) is safe.
async Task EnsureColumnAsync(SqliteConnection connection, string table, string column, string columnDefinitionSql)
{
    using (var pragma = connection.CreateCommand())
    {
        pragma.CommandText = $"PRAGMA table_info({table})";
        using var reader = await pragma.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            if (string.Equals(reader.GetString(1), column, StringComparison.OrdinalIgnoreCase))
                return; // already has it
        }
    }
    using var alter = connection.CreateCommand();
    alter.CommandText = $"ALTER TABLE {table} ADD COLUMN {column} {columnDefinitionSql}";
    await alter.ExecuteNonQueryAsync();
}

// The inverse of EnsureColumnAsync above — physically drops `column` from `table` if it's still
// there, for a column removed from this file's schema after some copies of ngcp-store.sqlite3 already
// existed with it (as opposed to EnsureColumnAsync's "if the code stops touching it, just leave the
// leftover column alone" default — used here only because a column got explicitly ordered dropped,
// not merely deprecated). Same safety note as EnsureColumnAsync: `table`/`column` are always this
// file's own hardcoded literals, never user input.
async Task DropColumnIfExistsAsync(SqliteConnection connection, string table, string column)
{
    using (var pragma = connection.CreateCommand())
    {
        pragma.CommandText = $"PRAGMA table_info({table})";
        using var reader = await pragma.ExecuteReaderAsync();
        var found = false;
        while (await reader.ReadAsync())
        {
            if (string.Equals(reader.GetString(1), column, StringComparison.OrdinalIgnoreCase)) { found = true; break; }
        }
        if (!found) return; // already gone
    }
    using var alter = connection.CreateCommand();
    alter.CommandText = $"ALTER TABLE {table} DROP COLUMN {column}";
    await alter.ExecuteNonQueryAsync();
}

// One-time consolidation (2026-08-25): ngcp_location_medusa_link and ngcp_location_hapio_link used to
// be two separate tables, each pairing a tcPOS Location with its counterpart in one other system
// (Medusa Stock Location / Hapio Location respectively) — a deliberate "one table per cross-system
// pairing" design at the time (see this file's git history / the addendum docs), chosen so that e.g.
// Hapio not being configured yet never blocked or complicated the already-working Medusa link.
// Per explicit instruction ("use only one SQLite table for the hapio-tcpos-medusa linkage"), both are
// consolidated here into the single ngcp_location_link table declared in EnsureSqliteSchemaAsync above
// (medusa_stock_location_id and hapio_location_id as two independently-nullable columns on the same
// row, keyed by kumo_location_id) — one cross-reference record per Location instead of two.
//
// Per explicit instruction ("Upgrade the tables before dropping the data and unnecessary columns"),
// this UPGRADES first: every existing row from either old table is copied into the new table before
// anything is dropped. A Location can have been linked in Medusa only, Hapio only, both, or neither, so
// the copy is a manual FULL OUTER JOIN emulation (SQLite added native FULL OUTER JOIN in 3.39, but this
// avoids depending on that) — a LEFT JOIN of Medusa rows against Hapio (covering "Medusa-only" and
// "both" rows) UNION ALLed with the Hapio rows that have no Medusa counterpart at all ("Hapio-only"
// rows). Only once that copy has run do the two old tables actually get dropped, columns and all.
//
// Idempotent and safe to call unconditionally on every startup: TableExistsAsync guards the whole
// thing, so after the FIRST run on a given ngcp-store.sqlite3 (old tables copied and dropped), every
// later run finds neither old table and returns immediately — the copy step never runs twice, and a
// brand-new install (which never had the old tables at all) skips it entirely too.
async Task MigrateLocationLinkTablesAsync(SqliteConnection connection)
{
    async Task<bool> TableExistsAsync(string table)
    {
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = @name";
        cmd.Parameters.AddWithValue("@name", table);
        return await cmd.ExecuteScalarAsync() != null;
    }

    var hasMedusaTable = await TableExistsAsync("ngcp_location_medusa_link");
    var hasHapioTable = await TableExistsAsync("ngcp_location_hapio_link");
    if (!hasMedusaTable && !hasHapioTable) return; // already migrated, or a brand-new database

    using (var copy = connection.CreateCommand())
    {
        if (hasMedusaTable && hasHapioTable)
        {
            // INSERT OR IGNORE: harmless safety net against re-running this mid-migration (e.g. a crash
            // between the copy and the DROP TABLE calls below) — not expected in normal operation, since
            // TableExistsAsync above already gates the whole function to "only once".
            copy.CommandText = @"
                INSERT OR IGNORE INTO ngcp_location_link (kumo_location_id, medusa_stock_location_id, hapio_location_id, created_at, updated_at)
                SELECT m.kumo_location_id, m.medusa_stock_location_id, h.hapio_location_id,
                       CASE WHEN h.created_at IS NOT NULL AND h.created_at < m.created_at THEN h.created_at ELSE m.created_at END,
                       CASE WHEN h.updated_at IS NOT NULL AND h.updated_at > m.updated_at THEN h.updated_at ELSE m.updated_at END
                FROM ngcp_location_medusa_link m
                LEFT JOIN ngcp_location_hapio_link h ON h.kumo_location_id = m.kumo_location_id
                UNION ALL
                SELECT h.kumo_location_id, NULL, h.hapio_location_id, h.created_at, h.updated_at
                FROM ngcp_location_hapio_link h
                WHERE NOT EXISTS (SELECT 1 FROM ngcp_location_medusa_link m2 WHERE m2.kumo_location_id = h.kumo_location_id);";
        }
        else if (hasMedusaTable)
        {
            copy.CommandText = @"
                INSERT OR IGNORE INTO ngcp_location_link (kumo_location_id, medusa_stock_location_id, hapio_location_id, created_at, updated_at)
                SELECT kumo_location_id, medusa_stock_location_id, NULL, created_at, updated_at FROM ngcp_location_medusa_link;";
        }
        else
        {
            copy.CommandText = @"
                INSERT OR IGNORE INTO ngcp_location_link (kumo_location_id, medusa_stock_location_id, hapio_location_id, created_at, updated_at)
                SELECT kumo_location_id, NULL, hapio_location_id, created_at, updated_at FROM ngcp_location_hapio_link;";
        }
        await copy.ExecuteNonQueryAsync();
    }

    // Only drop the old tables now that their data has actually been copied forward above — never drop
    // first, per explicit instruction ("Upgrade the tables before dropping the data").
    using (var dropMedusa = connection.CreateCommand()) { dropMedusa.CommandText = "DROP TABLE IF EXISTS ngcp_location_medusa_link"; await dropMedusa.ExecuteNonQueryAsync(); }
    using (var dropHapio = connection.CreateCommand()) { dropHapio.CommandText = "DROP TABLE IF EXISTS ngcp_location_hapio_link"; await dropHapio.ExecuteNonQueryAsync(); }
}

// One-time, at startup only (called once below, before app.Run — never per-request): for each of the
// four SQLite tables, either (a) leave it alone if it already has rows — this is what makes an
// already-populated ngcp-store.sqlite3 (e.g. one that predates this file actually managing it)
// authoritative over whatever ngcp-store.json still has lying around for the same data, rather than
// silently overwriting real data with a possibly-stale JSON copy — (b) import whatever
// ngcp-store.json still has for it, once, if the SQLite table is empty but the legacy JSON key has
// rows (upgrading an install that predates this file without losing anything real), or (c) reseed
// fresh from CountryReferenceSeedData.All/CurrencyReferenceSeedData.All/LanguageSeedData.All if
// neither has anything (a genuinely brand-new install). Country/Currency reference are then
// reconciled against their seed data (add anything missing; for Currency also refresh Name/Decimals
// on rows that already exist) exactly as the old JSON-based EnsureCountryReferenceSeeded/
// EnsureCurrencyReferenceSeeded used to do, just against SQLite now — and Languages gets the same
// KumoLanguageId backfill LanguageSeedData.ReconcileKumoLanguageIds used to do. Finally, the legacy
// JSON keys (both the current "Currency_tcPOS-Medusa_Links" and the pre-rename "CurrencyMedusaLinks"
// — see the now-removed key-rename migration this replaces) are stripped from ngcp-store.json so it
// stops carrying dead, now-unused copies of this data around forever.
async Task EnsureSqliteReferenceDataAsync()
{
    using var connection = await OpenSqliteConnectionAsync();
    await EnsureSqliteSchemaAsync(connection);

    // Legacy JSON, read raw (not via NgcpStore — these four properties no longer exist on that
    // class) — same "operate on the raw JsonObject before typed deserialization" approach the old
    // CurrencyMedusaLinks key-rename migration used.
    JsonObject? legacyRoot = null;
    if (File.Exists(ledgerPath))
    {
        var text = await File.ReadAllTextAsync(ledgerPath);
        if (!string.IsNullOrWhiteSpace(text))
        {
            try { legacyRoot = JsonNode.Parse(text)!.AsObject(); }
            catch (JsonException) { /* corrupt/partial file — nothing to migrate from; seed fresh below */ }
        }
    }

    await ImportOrSeedCountryReferenceAsync(connection, legacyRoot);
    await ImportOrSeedCurrencyReferenceAsync(connection, legacyRoot);
    await ImportOrSeedLanguagesAsync(connection, legacyRoot);
    await ImportCurrencyMedusaLinksAsync(connection, legacyRoot);
    await ImportOrSeedTcposKnownCountriesAsync(connection);
    await ImportOrSeedRegionStateRequiredCountriesAsync(connection);

    if (legacyRoot is not null)
    {
        var strippedAny = false;
        foreach (var key in new[] { "CountryReference", "CurrencyReference", "Languages", "Currency_tcPOS-Medusa_Links", "CurrencyMedusaLinks" })
        {
            if (legacyRoot.Remove(key)) strippedAny = true;
        }
        if (strippedAny)
            await File.WriteAllTextAsync(ledgerPath, legacyRoot.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
    }
}

async Task ImportOrSeedCountryReferenceAsync(SqliteConnection connection, JsonObject? legacyRoot)
{
    using var countCmd = connection.CreateCommand();
    countCmd.CommandText = "SELECT COUNT(*) FROM ngcp_country_reference";
    var existingCount = (long)(await countCmd.ExecuteScalarAsync())!;

    if (existingCount == 0 && legacyRoot?["CountryReference"] is JsonArray legacyRows && legacyRows.Count > 0)
    {
        var now = DateTime.UtcNow.ToString("O");
        foreach (var node in legacyRows)
        {
            if (node is not JsonObject row) continue;
            using var insert = connection.CreateCommand();
            insert.CommandText = "INSERT OR IGNORE INTO ngcp_country_reference (numeric_code, alpha2, name, archived, created_at, updated_at) VALUES (@numericCode, @alpha2, @name, @archived, @now, @now)";
            insert.Parameters.AddWithValue("@numericCode", row["NumericCode"]?.ToString() ?? "");
            insert.Parameters.AddWithValue("@alpha2", row["Alpha2"]?.ToString() ?? "");
            insert.Parameters.AddWithValue("@name", row["Name"]?.ToString() ?? "");
            insert.Parameters.AddWithValue("@archived", row["Archived"] is JsonValue av && av.TryGetValue<bool>(out var archivedBool) && archivedBool ? 1 : 0);
            insert.Parameters.AddWithValue("@now", now);
            await insert.ExecuteNonQueryAsync();
        }
    }

    // Add anything CountryReferenceSeedData.All has that the table doesn't yet — never touches
    // `archived` on a row that already exists (an admin's own choice) — same as the old
    // EnsureCountryReferenceSeeded, now against SQLite.
    var seedNow = DateTime.UtcNow.ToString("O");
    foreach (var (numericCode, alpha2, name) in CountryReferenceSeedData.All)
    {
        using var insert = connection.CreateCommand();
        insert.CommandText = @"
            INSERT INTO ngcp_country_reference (numeric_code, alpha2, name, archived, created_at, updated_at)
            SELECT @numericCode, @alpha2, @name, 0, @now, @now
            WHERE NOT EXISTS (SELECT 1 FROM ngcp_country_reference WHERE numeric_code = @numericCode)";
        insert.Parameters.AddWithValue("@numericCode", numericCode);
        insert.Parameters.AddWithValue("@alpha2", alpha2);
        insert.Parameters.AddWithValue("@name", name);
        insert.Parameters.AddWithValue("@now", seedNow);
        await insert.ExecuteNonQueryAsync();
    }
}

// No legacy JSON to import from here — unlike ngcp_country_reference/ngcp_currency_reference/
// ngcp_language above, this table never existed in ngcp-store.json at all; it replaces a
// frontend-only hardcoded array (constants.js's TCPOS_KNOWN_COUNTRY_CODES), migrated straight into
// SQLite. Same "add whatever the seed has that the table doesn't yet, never touch an existing row"
// shape as ImportOrSeedCountryReferenceAsync above, so a future hand-edit to this table (there's no
// admin UI for it yet — see TcposKnownCountriesSeedData's own comment for the open question to
// tcPOS/Zucchetti support that this table is standing in for until answered) survives a restart.
async Task ImportOrSeedTcposKnownCountriesAsync(SqliteConnection connection)
{
    var now = DateTime.UtcNow.ToString("O");
    foreach (var (numericCode, name) in TcposKnownCountriesSeedData.All)
    {
        using var insert = connection.CreateCommand();
        insert.CommandText = @"
            INSERT INTO ngcp_tcpos_known_countries (numeric_code, name, created_at, updated_at)
            SELECT @numericCode, @name, @now, @now
            WHERE NOT EXISTS (SELECT 1 FROM ngcp_tcpos_known_countries WHERE numeric_code = @numericCode)";
        insert.Parameters.AddWithValue("@numericCode", numericCode);
        insert.Parameters.AddWithValue("@name", name);
        insert.Parameters.AddWithValue("@now", now);
        await insert.ExecuteNonQueryAsync();
    }
}

// ngcp_region_state_required_countries: which countries actually use the Region `State` field,
// straight from the source instead of a guess. Added 2026-08-23 after digging up the real
// TCPOS.net_UserManual_V8.2.1.pdf and pdftotext-extracting it (page 1221, "The Admin module" >
// Regions > Regional parameters override > "State" field definition): "This field is activated
// automatically when, for fiscal reasons (different tax, etc), the program must consider not only
// the country, but also the State, or the region where the till generating the transactions is
// located... At the moment, the Countries that have also a differentiation at State/Region level
// are:" — followed by an explicit, closed list (see RegionStateRequiredCountriesSeedData.All for
// the exact four). This is a DIFFERENT set from GST_COUNTRY_CODES (US/Canada/Singapore, constants.js)
// — that one gates a different feature (RegionTaxes / "Region tax", the automatic till-side tax
// add-on, manual p.1235-1238) — the two lists overlap (US, Canada) but are not the same thing:
// France and Brazil need State but are not GST-management countries; Singapore is GST-management
// but the manual's State list does not include it (city-state, no sub-national divisions). Same
// "add what's missing, never touch/remove an existing row, no admin UI yet" shape as
// ImportOrSeedTcposKnownCountriesAsync above.
async Task ImportOrSeedRegionStateRequiredCountriesAsync(SqliteConnection connection)
{
    var now = DateTime.UtcNow.ToString("O");
    foreach (var (numericCode, name) in RegionStateRequiredCountriesSeedData.All)
    {
        using var insert = connection.CreateCommand();
        insert.CommandText = @"
            INSERT INTO ngcp_region_state_required_countries (numeric_code, name, created_at, updated_at)
            SELECT @numericCode, @name, @now, @now
            WHERE NOT EXISTS (SELECT 1 FROM ngcp_region_state_required_countries WHERE numeric_code = @numericCode)";
        insert.Parameters.AddWithValue("@numericCode", numericCode);
        insert.Parameters.AddWithValue("@name", name);
        insert.Parameters.AddWithValue("@now", now);
        await insert.ExecuteNonQueryAsync();
    }
}

// See the call site's comment above for why this is a bit more than "add what's missing": Name/
// Decimals on an EXISTING row are refreshed to match the current seed too, so a startup always
// leaves ngcp_currency_reference matching CurrencyReferenceSeedData.All exactly for every code the
// seed still has (added, or corrected in place) — same as the old EnsureCurrencyReferenceSeeded.
// Never touches `archived`, and never removes a code the seed dropped (see that old function's own
// comment for why a proper dedicated management page is future work, not something to half-build
// here). The table's own UNIQUE(code) constraint makes the old hand-rolled de-dup-by-Code loop
// unnecessary going forward — it can't accumulate a duplicate the way a JSON array could.
async Task ImportOrSeedCurrencyReferenceAsync(SqliteConnection connection, JsonObject? legacyRoot)
{
    using var countCmd = connection.CreateCommand();
    countCmd.CommandText = "SELECT COUNT(*) FROM ngcp_currency_reference";
    var existingCount = (long)(await countCmd.ExecuteScalarAsync())!;

    if (existingCount == 0 && legacyRoot?["CurrencyReference"] is JsonArray legacyRows && legacyRows.Count > 0)
    {
        var now = DateTime.UtcNow.ToString("O");
        var seenCodes = new HashSet<string>();
        foreach (var node in legacyRows)
        {
            if (node is not JsonObject row) continue;
            var code = row["Code"]?.ToString() ?? "";
            if (string.IsNullOrEmpty(code) || !seenCodes.Add(code)) continue; // same de-dup-by-Code the old EnsureCurrencyReferenceSeeded did, for a legacy file with a stray duplicate
            using var insert = connection.CreateCommand();
            insert.CommandText = "INSERT OR IGNORE INTO ngcp_currency_reference (code, name, decimals, archived, created_at, updated_at) VALUES (@code, @name, @decimals, @archived, @now, @now)";
            insert.Parameters.AddWithValue("@code", code);
            insert.Parameters.AddWithValue("@name", row["Name"]?.ToString() ?? "");
            insert.Parameters.AddWithValue("@decimals", row["Decimals"] is JsonValue dv && dv.TryGetValue<int>(out var decimalsInt) ? decimalsInt : 0);
            insert.Parameters.AddWithValue("@archived", row["Archived"] is JsonValue av && av.TryGetValue<bool>(out var archivedBool) && archivedBool ? 1 : 0);
            insert.Parameters.AddWithValue("@now", now);
            await insert.ExecuteNonQueryAsync();
        }
    }

    var seedNow = DateTime.UtcNow.ToString("O");
    foreach (var (code, name, decimals) in CurrencyReferenceSeedData.All)
    {
        using var upsert = connection.CreateCommand();
        upsert.CommandText = @"
            INSERT INTO ngcp_currency_reference (code, name, decimals, archived, created_at, updated_at)
            VALUES (@code, @name, @decimals, 0, @now, @now)
            ON CONFLICT(code) DO UPDATE SET
                name = excluded.name,
                decimals = excluded.decimals,
                updated_at = CASE WHEN name <> excluded.name OR decimals <> excluded.decimals THEN excluded.updated_at ELSE updated_at END";
        upsert.Parameters.AddWithValue("@code", code);
        upsert.Parameters.AddWithValue("@name", name);
        upsert.Parameters.AddWithValue("@decimals", decimals);
        upsert.Parameters.AddWithValue("@now", seedNow);
        await upsert.ExecuteNonQueryAsync();
    }
}

// Unlike Country/Currency reference above (a fixed external standard that only ever gains missing
// entries back), Languages is fully user-owned data — once seeded, the admin's own Enabled/Main
// edits must stick forever. So this only ever: seeds fresh on a genuinely empty table with no legacy
// JSON to import from, imports whatever legacy JSON already had (once, preserving those Enabled/Main
// choices) if there is any, or — for a table that already has rows, from either path, on this run or
// a previous one — leaves Enabled/Main alone and only backfills KumoLanguageId by name (adding a row
// for any of the 29 confirmed languages missing entirely), same as the old
// LanguageSeedData.ReconcileKumoLanguageIds.
async Task ImportOrSeedLanguagesAsync(SqliteConnection connection, JsonObject? legacyRoot)
{
    using var countCmd = connection.CreateCommand();
    countCmd.CommandText = "SELECT COUNT(*) FROM ngcp_language";
    var existingCount = (long)(await countCmd.ExecuteScalarAsync())!;

    if (existingCount == 0)
    {
        var legacyRows = legacyRoot?["Languages"] as JsonArray;
        if (legacyRows is { Count: > 0 })
        {
            foreach (var node in legacyRows)
            {
                if (node is not JsonObject row) continue;
                var id = row["id"]?.ToString();
                if (string.IsNullOrEmpty(id)) continue;
                var now = DateTime.UtcNow.ToString("O");
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT OR IGNORE INTO ngcp_language (id, name, enabled, main, kumo_language_id, created_at, updated_at) VALUES (@id, @name, @enabled, @main, @kumoLanguageId, @createdAt, @updatedAt)";
                insert.Parameters.AddWithValue("@id", id);
                insert.Parameters.AddWithValue("@name", row["name"]?.ToString() ?? "");
                insert.Parameters.AddWithValue("@enabled", row["enabled"] is JsonValue ev && ev.TryGetValue<bool>(out var enabledBool) && enabledBool ? 1 : 0);
                insert.Parameters.AddWithValue("@main", row["main"] is JsonValue mv && mv.TryGetValue<bool>(out var mainBool) && mainBool ? 1 : 0);
                object kumoLanguageIdParam = row["kumoLanguageId"] is JsonValue kv && kv.TryGetValue<int>(out var kumoId) ? kumoId : DBNull.Value;
                insert.Parameters.AddWithValue("@kumoLanguageId", kumoLanguageIdParam);
                insert.Parameters.AddWithValue("@createdAt", row["created_at"]?.ToString() ?? now);
                insert.Parameters.AddWithValue("@updatedAt", row["updated_at"]?.ToString() ?? now);
                await insert.ExecuteNonQueryAsync();
            }
        }
        else
        {
            // Genuinely brand new — seed fresh, exactly as the old "store.Languages.Count == 0" branch did.
            foreach (var (name, enabled, main, kumoLanguageId) in LanguageSeedData.All)
            {
                var now = DateTime.UtcNow.ToString("O");
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT INTO ngcp_language (id, name, enabled, main, kumo_language_id, created_at, updated_at) VALUES (@id, @name, @enabled, @main, @kumoLanguageId, @now, @now)";
                insert.Parameters.AddWithValue("@id", Guid.NewGuid().ToString("N"));
                insert.Parameters.AddWithValue("@name", name);
                insert.Parameters.AddWithValue("@enabled", enabled ? 1 : 0);
                insert.Parameters.AddWithValue("@main", main ? 1 : 0);
                insert.Parameters.AddWithValue("@kumoLanguageId", kumoLanguageId);
                insert.Parameters.AddWithValue("@now", now);
                await insert.ExecuteNonQueryAsync();
            }
            return; // every row just came straight from LanguageSeedData.All — KumoLanguageId is already set on all of them, nothing left to reconcile
        }
    }

    foreach (var (name, enabled, main, kumoLanguageId) in LanguageSeedData.All)
    {
        int? currentId = null;
        var found = false;
        using (var findCmd = connection.CreateCommand())
        {
            findCmd.CommandText = "SELECT kumo_language_id FROM ngcp_language WHERE name = @name COLLATE NOCASE LIMIT 1";
            findCmd.Parameters.AddWithValue("@name", name);
            using var reader = await findCmd.ExecuteReaderAsync();
            if (await reader.ReadAsync())
            {
                found = true;
                currentId = reader.IsDBNull(0) ? (int?)null : reader.GetInt32(0);
            }
        }

        if (found)
        {
            if (currentId != kumoLanguageId)
            {
                using var update = connection.CreateCommand();
                update.CommandText = "UPDATE ngcp_language SET kumo_language_id = @kumoLanguageId, updated_at = @now WHERE name = @name COLLATE NOCASE";
                update.Parameters.AddWithValue("@kumoLanguageId", kumoLanguageId);
                update.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
                update.Parameters.AddWithValue("@name", name);
                await update.ExecuteNonQueryAsync();
            }
        }
        else
        {
            // A confirmed language this table doesn't have a row for at all yet — Enabled/Main from
            // the seed table only matter here, for the 4 already-confirmed-enabled ones that row
            // already exists above, so in practice this only ever adds a false/false row.
            var now = DateTime.UtcNow.ToString("O");
            using var insert = connection.CreateCommand();
            insert.CommandText = "INSERT INTO ngcp_language (id, name, enabled, main, kumo_language_id, created_at, updated_at) VALUES (@id, @name, @enabled, @main, @kumoLanguageId, @now, @now)";
            insert.Parameters.AddWithValue("@id", Guid.NewGuid().ToString("N"));
            insert.Parameters.AddWithValue("@name", name);
            insert.Parameters.AddWithValue("@enabled", enabled ? 1 : 0);
            insert.Parameters.AddWithValue("@main", main ? 1 : 0);
            insert.Parameters.AddWithValue("@kumoLanguageId", kumoLanguageId);
            insert.Parameters.AddWithValue("@now", now);
            await insert.ExecuteNonQueryAsync();
        }
    }
}

// No ongoing "seed" concept here (unlike the three above) — every row in this table is 100%
// admin-created via the Currency manager's Medusa-link UI, nothing baked in to reconcile against.
// So this only ever does the one-time legacy-JSON import, if the table is empty and there's
// something to import; a table that already has rows (this run's ngcp-store.sqlite3, or a previous
// import) is left alone, and a genuinely brand-new table with nothing to import from just starts
// empty, exactly as it does today.
async Task ImportCurrencyMedusaLinksAsync(SqliteConnection connection, JsonObject? legacyRoot)
{
    using var countCmd = connection.CreateCommand();
    countCmd.CommandText = "SELECT COUNT(*) FROM ngcp_currency_medusa_link";
    var existingCount = (long)(await countCmd.ExecuteScalarAsync())!;
    if (existingCount > 0) return;

    // Prefer the current on-disk key; fall back to the pre-rename key for a legacy file that never
    // got a chance to go through the old key-rename migration this replaces.
    var legacyRows = (legacyRoot?["Currency_tcPOS-Medusa_Links"] ?? legacyRoot?["CurrencyMedusaLinks"]) as JsonArray;
    if (legacyRows is null || legacyRows.Count == 0) return;

    foreach (var node in legacyRows)
    {
        if (node is not JsonObject row) continue;
        if (row["kumo_currency_id"] is not JsonValue idVal || !idVal.TryGetValue<int>(out var kumoCurrencyId)) continue;
        var medusaCode = row["medusa_currency_code"]?.ToString();
        if (string.IsNullOrEmpty(medusaCode)) continue;
        var now = DateTime.UtcNow.ToString("O");
        using var insert = connection.CreateCommand();
        insert.CommandText = "INSERT OR IGNORE INTO ngcp_currency_medusa_link (kumo_currency_id, medusa_currency_code, kumo_deleted, medusa_removed, created_at, updated_at) VALUES (@kumoCurrencyId, @medusaCode, @kumoDeleted, @medusaRemoved, @createdAt, @updatedAt)";
        insert.Parameters.AddWithValue("@kumoCurrencyId", kumoCurrencyId);
        insert.Parameters.AddWithValue("@medusaCode", medusaCode);
        insert.Parameters.AddWithValue("@kumoDeleted", row["kumo_deleted"] is JsonValue kdv && kdv.TryGetValue<bool>(out var kd) && kd ? 1 : 0);
        insert.Parameters.AddWithValue("@medusaRemoved", row["medusa_removed"] is JsonValue mrv && mrv.TryGetValue<bool>(out var mr) && mr ? 1 : 0);
        insert.Parameters.AddWithValue("@createdAt", row["created_at"]?.ToString() ?? now);
        insert.Parameters.AddWithValue("@updatedAt", row["updated_at"]?.ToString() ?? now);
        await insert.ExecuteNonQueryAsync();
    }
}

// --- Kumo/Medusa connection credentials, stored in the same ledger file -----
//
// Previously these lived only in browser-tab state, entered fresh every
// session ("never written to disk", per the two Connection panels' own
// copy). Per explicit instruction, they're now part of the NGCP ledger too,
// so the app can auto-connect at startup instead of requiring a manual
// sign-in every time — the same "every used field gets stored" principle
// already applied to Country/Lounge records. Real credentials aren't known
// yet, so every field defaults to an obvious placeholder value on first use;
// these are meant to be overwritten (either by editing ngcp-store.json
// directly, or by signing in through the UI, which now persists whatever was
// entered back onto this record) once real values are available.
//
// Placeholders are backfilled field-by-field, never wholesale — an old
// store file that already has a real "base_url" but predates e.g. "scope"
// only gets "scope" added, the existing base_url is left alone. This is the
// same "update the model for old items on startup" robustness already
// applied to Country records.
var kumoConnectionDefaults = new (string Key, string Placeholder)[]
{
    ("base_url", "https://REPLACE-WITH-KUMO-HOST.example.com"),
    ("username", "REPLACE_WITH_KUMO_USERNAME"),
    ("password", "REPLACE_WITH_KUMO_PASSWORD"),
    ("client_id", ""),
    ("client_secret", ""),
    ("scope", ""),
};
var medusaConnectionDefaults = new (string Key, string Placeholder)[]
{
    ("base_url", "http://localhost:9000"),
    ("email", "admin@example.com"),
    ("password", "REPLACE_WITH_MEDUSA_ADMIN_PASSWORD"),
    // Added for the Hapio-ticket → Medusa-cart → WOND-checkout feature (2026-08-26): the Store API
    // (POST /store/carts, .../line-items, ...) authenticates with a static "x-publishable-api-key"
    // header, NOT the admin JWT above — a genuinely different credential from a genuinely different
    // Medusa auth scheme (same "static token, no exchange step" shape as Hapio's api_token below, not
    // Kumo/Medusa admin's username+password → session token shape). This is the first Store API
    // credential anywhere in this app — everything before this was Admin API only.
    ("publishable_api_key", ""),
};
// WOND has no username/password/client fields here at all — every method
// this app calls (getShops, getVersion) is one of WOND's documented
// "base data" methods, which explicitly require no auth token. Just a host
// (including its own port — WOND is not on the same host:port as Kumo).
// Per explicit instruction, this is now the real WOND host, not an example
// placeholder — see EnsureWondBaseUrlUpdated below for how an already-existing
// ngcp-store.json (still holding the old example placeholder) picks this up
// too, not just a brand-new store.
const string WondBaseUrlPlaceholder = "http://REPLACE-WITH-WOND-HOST.example.com:17777";
var wondConnectionDefaults = new (string Key, string Placeholder)[]
{
    ("base_url", "http://10.105.0.4:9191"),
    // Added for the Hapio-ticket → Medusa-cart → WOND-checkout feature (2026-08-26): `createOrder` and
    // `confirmOrder` (the "Pay at lounge" checkout, §5.3 of wond_api_reference.md) are "auth token
    // required" management methods, unlike getShops/getVersion above — they need a WOND session token
    // from GET /login?user=...&password=.... Both optional; leave blank and the Validate/Pay-at-lounge
    // buttons in the cart sidebar simply show a clear "WOND checkout isn't configured" message instead
    // of the usual pricing/order-submit flow, same graceful-degrade posture as every other optional
    // connection in this app. Whether this should be a TCPOS *operator* login (order/transaction
    // attributed to that operator) or a *customer* login (attributed to the WOND default operator
    // instead, per §4's "Operator vs customer order attribution") is a real open question this app can't
    // answer on its own — a per-deployment choice, not a technical one — so it's left to whichever
    // account you put here; see the WOND connection panel's own note.
    ("operator_username", ""),
    ("operator_password", ""),
};
// Hapio uses one static per-project Bearer API token minted once in the
// Hapio Portal, not a username/password sign-in like Kumo/Medusa — see the
// Hapio proxy section below for why there's no "/api/hapio/token" endpoint,
// only a generic proxy that takes this token as-is. Per explicit
// instruction (2026-08-25) these are the real values, not example
// placeholders, same precedent as the real WOND base_url above.
// BookingEngine (added 2026-09-16) — Racing Unleashed's own availability engine, the in-house
// replacement for HapioEngine. Same two-field shape as Hapio above (static Bearer token, no sign-in),
// its OWN stored section so both engines can be configured at once while the migration runs.
//
// Left BLANK rather than seeded, unlike hapio/wond above: there is no shared installation to point at
// yet, the base URL is per-deployment, and the token is minted per installation from
// dbo.api_tokens (db/03-seed-settings.sql shows the recipe). EnsureConnectionSection's
// "never overwrite a non-null value" rule means whatever is typed into the panel survives restarts.
//
// NOTE the base URL must include BookingEngine's /v1 path base — the same trap the Hapio base URL hit
// in the 2026-08-25 incident described at TryBuildTarget below.
var bookingEngineConnectionDefaults = new (string Key, string Placeholder)[]
{
    ("base_url", ""),
    ("api_token", ""),
};
// Odoo (added 2026-09-15) — like Hapio, one static credential used as-is with no sign-in step, so the
// same two-field shape plus an optional database name. Deliberately left BLANK rather than seeded with
// real values the way wond/hapio above are: an Odoo API key is a per-user credential that expires
// within three months (Odoo's own hard cap), so baking one into source would be stale by the next
// quarter and would also put a live ERP credential into every copy of this repo. The panel prompts for
// all three, and EnsureConnectionSection's "never overwrite a non-null value" rule means whatever gets
// typed in survives every restart from then on.
//
// `database` is optional: Odoo Online hosts are multi-database and need X-Odoo-Database, but a
// single-database or dbfilter-resolved instance infers it. Blank = header omitted entirely.
var odooConnectionDefaults = new (string Key, string Placeholder)[]
{
    ("base_url", ""),
    ("api_key", ""),
    ("database", ""),
};

// One-time upgrade, same spirit as the CurrencyMedusaLinks key rename above: EnsureConnectionSection
// only ever fills in a field that's missing (null) — it deliberately never overwrites a value that's
// already there, so an admin's real, hand-entered connection details always survive a restart. That
// means simply changing wondConnectionDefaults' placeholder above does nothing for a store that
// already exists on disk with the OLD example placeholder already written into it (every store does,
// once EnsureConnectionDefaults has run on it once). This checks for exactly that one old value —
// never anything else, so a real host the admin has since typed into the Connection panel is left
// alone — and swaps it for the real WOND host once, the first time this runs against an old store.
bool EnsureWondBaseUrlUpdated(NgcpStore store)
{
    if (store.Connections?["wond"] is JsonObject wond &&
        wond["base_url"]?.ToString() == WondBaseUrlPlaceholder)
    {
        wond["base_url"] = "http://10.105.0.4:9191";
        return true;
    }
    return false;
}

bool EnsureConnectionSection(JsonObject connections, string sectionKey, (string Key, string Placeholder)[] fields)
{
    var changed = false;
    if (connections[sectionKey] is not JsonObject section)
    {
        section = new JsonObject();
        connections[sectionKey] = section;
        changed = true;
    }
    foreach (var (fieldKey, placeholder) in fields)
    {
        if (section[fieldKey] is null)
        {
            section[fieldKey] = placeholder;
            changed = true;
        }
    }
    return changed;
}

bool EnsureConnectionDefaults(NgcpStore store)
{
    store.Connections ??= new JsonObject();
    var changed = false;
    changed |= EnsureConnectionSection(store.Connections, "kumo", kumoConnectionDefaults);
    changed |= EnsureConnectionSection(store.Connections, "medusa", medusaConnectionDefaults);
    changed |= EnsureConnectionSection(store.Connections, "wond", wondConnectionDefaults);
    changed |= EnsureConnectionSection(store.Connections, "bookingengine", bookingEngineConnectionDefaults);
    changed |= EnsureConnectionSection(store.Connections, "odoo", odooConnectionDefaults);
    return changed;
}

async Task<NgcpStore> LoadStoreAsync()
{
    await ledgerLock.WaitAsync();
    try { return await LoadAndReconcileStoreLockedAsync(); }
    finally { ledgerLock.Release(); }
}

// Real incident: this whole reconciliation used to run as "acquire lock, read raw file, release
// lock" followed by UP TO SEVEN separate "acquire lock, write, release" calls (one per Ensure*/seed
// step), with the lock released in between every one of them — and every mutating endpoint in this
// file followed the same shape (`var store = await LoadStoreAsync(); ...mutate...; await
// SaveStoreAsync(store);`), each its own separate lock acquisitions around a Load and a much-later
// Save. Two concurrent requests could each acquire-read-release, both compute their own change
// against that same on-disk snapshot, then acquire-write-release independently — whichever one wrote
// second would silently overwrite (not merge with) the first one's change, because its own copy of
// `store` never saw the first write. This is exactly what caused entire ledger arrays (e.g.
// CurrencyMedusaLinks / RegionMedusaLinks) to jump from populated to `[]` — some other in-flight
// request's save clobbered them. The fix: hold `ledgerLock` for the ENTIRE read-modify-write cycle of
// a request, not just its individual file-I/O moments. This method assumes the caller already holds
// the lock (LoadStoreAsync above, and MutateStoreAsync below, both acquire it once and call this) —
// it uses SaveStoreRawAsync (no lock) throughout instead of the public SaveStoreAsync, since
// re-acquiring a non-reentrant SemaphoreSlim the caller already holds would deadlock.
async Task<NgcpStore> LoadAndReconcileStoreLockedAsync()
{
    NgcpStore store;
    if (!File.Exists(ledgerPath)) store = new NgcpStore();
    else
    {
        var text = await File.ReadAllTextAsync(ledgerPath);
        store = string.IsNullOrWhiteSpace(text)
            ? new NgcpStore()
            : JsonSerializer.Deserialize<NgcpStore>(text, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? new NgcpStore();
        // Unknown keys a store file might still carry from before CountryReference/CurrencyReference/
        // Languages/Currency_tcPOS-Medusa_Links (and the pre-rename CurrencyMedusaLinks) moved to
        // ngcp-store.sqlite3 are silently ignored by System.Text.Json here — EnsureSqliteReferenceDataAsync
        // (called once at startup, before app.Run) is what actually imports and then strips those keys;
        // by the time any request reaches this function they're already gone from disk.
    }

    // Backfill missing Connections fields (a store file from before this
    // feature existed, or one that's simply missing a field added later)
    // and persist the backfill immediately, so ngcp-store.json visibly has
    // the placeholder fields in it even before anyone has signed in.
    if (EnsureConnectionDefaults(store))
        await SaveStoreRawAsync(store);

    // One-time real-address upgrade for a store that already has the old WOND example placeholder
    // written into it — see EnsureWondBaseUrlUpdated above.
    if (EnsureWondBaseUrlUpdated(store))
        await SaveStoreRawAsync(store);

    return store;
}

// Atomic read-modify-write for any endpoint that both reads AND writes the store in the same
// request: holds `ledgerLock` for the full cycle so no other request's Load/Save can interleave and
// get silently discarded. `mutate` runs synchronously against the freshly loaded+reconciled store and
// returns whatever the endpoint should respond with (usually a Results.Ok/BadRequest/NotFound), which
// this method returns unchanged after persisting whatever `mutate` changed. Any endpoint that follows
// the old `var store = await LoadStoreAsync(); ...; await SaveStoreAsync(store);` shape is vulnerable
// to the lost-update race described above and should be converted to this instead.
async Task<TResult> MutateStoreAsync<TResult>(Func<NgcpStore, TResult> mutate)
{
    await ledgerLock.WaitAsync();
    try
    {
        var store = await LoadAndReconcileStoreLockedAsync();
        var result = mutate(store);
        await SaveStoreRawAsync(store);
        return result;
    }
    finally { ledgerLock.Release(); }
}

// Raw write, no lock — only safe to call while the caller already holds `ledgerLock` (used by
// LoadAndReconcileStoreLockedAsync/MutateStoreAsync below, which each hold the lock across their
// entire read-modify-write cycle). Anything that doesn't already hold the lock must go through
// MutateStoreAsync instead (see that helper's own comment for why the old separate Load-then-Save
// shape it replaced was unsafe).
//
// There used to be a public `SaveStoreAsync(store)` wrapper here too (acquire the lock, call this,
// release) for exactly that "doesn't already hold the lock" case — removed once every caller had
// been migrated to MutateStoreAsync (see the "Converted to MutateStoreAsync" comments throughout
// this file), which left it with zero callers and the `warning CS8321: The local function
// 'SaveStoreAsync' is declared but never used` this comment now heads off before someone re-adds it.
async Task SaveStoreRawAsync(NgcpStore store)
{
    var json = JsonSerializer.Serialize(store, new JsonSerializerOptions { WriteIndented = true });
    await File.WriteAllTextAsync(ledgerPath, json);
}

// GET returns the stored Kumo/Medusa connection settings (including
// placeholders for anything not yet set) so the frontend can prefill the two
// Connection panels and attempt to auto-connect at startup.
app.MapGet("/api/ngcp/connections", async () =>
{
    var store = await LoadStoreAsync();
    return Results.Ok(store.Connections);
});

// POST merges onto the stored Kumo/Medusa connection settings one level
// deep: a body of { kumo: {...} } only touches the "kumo" section's given
// keys, leaving "medusa" (and any "kumo" keys not present in this call)
// untouched — same upsert-by-merge principle as Countries/Lounges above, so
// signing in to Kumo can't accidentally wipe stored Medusa credentials.
app.MapPost("/api/ngcp/connections", async (JsonElement body) =>
{
    // Converted to MutateStoreAsync — see that helper's comment for why the old separate
    // Load-then-Save shape (used throughout this file until the lost-update incident) risks silently
    // clobbering a concurrent request's change to some OTHER part of the store.
    return await MutateStoreAsync<IResult>(store =>
    {
        store.Connections ??= new JsonObject();
        var node = JsonNode.Parse(body.GetRawText())!.AsObject();
        foreach (var kvp in node)
        {
            if (kvp.Value is JsonObject incomingSection)
            {
                if (store.Connections[kvp.Key] is not JsonObject existingSection)
                {
                    existingSection = new JsonObject();
                    store.Connections[kvp.Key] = existingSection;
                }
                foreach (var fieldKvp in incomingSection)
                    existingSection[fieldKvp.Key] = fieldKvp.Value?.DeepClone();
            }
            else
            {
                store.Connections[kvp.Key] = kvp.Value?.DeepClone();
            }
        }
        return Results.Ok(store.Connections);
    });
});

// --- Archived reference-data ids (Currency/Vat/Region/VisibilityCriteria/Location) ---
// Kumo has no "IsActive" field on these entities (unlike a real archive
// flag), so "archive" here is purely an NGCP-side bookkeeping list, exactly
// mirroring how Lounges are archived via their own ledger `status` field
// (the real tcPOS record is never touched either way).

app.MapGet("/api/ngcp/archived", async () =>
{
    var store = await LoadStoreAsync();
    return Results.Ok(new
    {
        currencies = store.ArchivedCurrencyIds,
        vats = store.ArchivedVatIds,
        regions = store.ArchivedRegionIds,
        visibilityCriteria = store.ArchivedVisibilityCriteriaIds,
        shopOwners = store.ArchivedShopOwnerIds,
        shopTypes = store.ArchivedShopTypeIds,
        locations = store.ArchivedLocationIds,
        shops = store.ArchivedShopIds,
        articles = store.ArchivedArticleIds,
        pricelevels = store.ArchivedPricelevelIds,
        subsidies = store.ArchivedSubsidyIds,
        vouchers = store.ArchivedVoucherIds,
    });
});

app.MapPost("/api/ngcp/archived", async (JsonElement body) =>
{
    // Converted to MutateStoreAsync. This is the single hottest mutating endpoint in the app — every
    // page's delete/archive action calls it (ngcpSetArchived), so with the old separate
    // Load-then-Save shape it was the most likely place for the lost-update race to actually bite:
    // e.g. a Currency delete flow's own currency-medusa-links save landing WHILE this endpoint's
    // stale in-memory `store` (read before that save) was still in flight, so this endpoint's later
    // SaveStoreAsync call would silently overwrite that just-saved link change with the older
    // snapshot it started from.
    if (!body.TryGetProperty("entity", out var entityEl) || !body.TryGetProperty("id", out var idEl))
        return Results.BadRequest(new { error = "Body must have \"entity\" (\"currency\"|\"vat\"|\"region\"|\"visibilityCriteria\"|\"shopOwner\"|\"shopType\"|\"location\"|\"shop\"|\"article\"|\"pricelevel\"|\"subsidies\"|\"voucher\") and \"id\"." });
    var entity = entityEl.GetString();
    var id = idEl.GetInt32();
    var archived = body.TryGetProperty("archived", out var archivedEl) && archivedEl.GetBoolean();

    return await MutateStoreAsync<IResult>(store =>
    {
        List<int>? list = entity switch
        {
            "currency" => store.ArchivedCurrencyIds,
            "vat" => store.ArchivedVatIds,
            "region" => store.ArchivedRegionIds,
            "visibilityCriteria" => store.ArchivedVisibilityCriteriaIds,
            "shopOwner" => store.ArchivedShopOwnerIds,
            "shopType" => store.ArchivedShopTypeIds,
            "location" => store.ArchivedLocationIds,
            "shop" => store.ArchivedShopIds,
            "article" => store.ArchivedArticleIds,
            // "pricelevel"/"subsidies" added 2026-08-26 — these two exact strings are what
            // PricelevelsManagerPage.jsx/SubsidiesManagerPage.jsx have always sent; they were simply
            // never wired up here, so their Archive/Unarchive buttons 400'd silently. "voucher" is new,
            // for VouchersManagerPage.jsx.
            "pricelevel" => store.ArchivedPricelevelIds,
            "subsidies" => store.ArchivedSubsidyIds,
            "voucher" => store.ArchivedVoucherIds,
            _ => null,
        };
        if (list is null)
            return Results.BadRequest(new { error = $"Unknown entity \"{entity}\" — expected currency, vat, region, visibilityCriteria, shopOwner, shopType, location, shop, article, pricelevel, subsidies, or voucher." });

        if (archived) { if (!list.Contains(id)) list.Add(id); }
        else { list.Remove(id); }

        return Results.Ok(new
        {
            currencies = store.ArchivedCurrencyIds,
            vats = store.ArchivedVatIds,
            regions = store.ArchivedRegionIds,
            visibilityCriteria = store.ArchivedVisibilityCriteriaIds,
            shopOwners = store.ArchivedShopOwnerIds,
            shopTypes = store.ArchivedShopTypeIds,
            locations = store.ArchivedLocationIds,
            shops = store.ArchivedShopIds,
            articles = store.ArchivedArticleIds,
            pricelevels = store.ArchivedPricelevelIds,
            subsidies = store.ArchivedSubsidyIds,
            vouchers = store.ArchivedVoucherIds,
        });
    });
});

// --- Country reference (NGCP's own pre-populated master list of world
// countries — ISO 3166-1 numeric + alpha-2 + short name, §4.2's country
// picker) -------------------------------------------------------------------
// Distinct from the "Countries" ledger just below: that's one record per
// country this app has actually onboarded (built a Region/Currency/... for);
// this is the full ~249-entry lookup table the Region step's Country
// dropdown draws its options from, seeded once at startup into
// ngcp-store.sqlite3 (see ImportOrSeedCountryReferenceAsync above) and never
// re-derived from anywhere else. There's deliberately no create/delete here,
// only archive/unarchive (same "hide from pickers, never touch the record"
// idea as Currency/Vat/Region/etc.'s own archive bookkeeping) — the list is
// meant to already be complete against the ISO 3166-1 standard, so an
// admin's only real lever is hiding entries Racing Unleashed never uses.

app.MapGet("/api/ngcp/country-reference", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "SELECT numeric_code, alpha2, name, archived, available_in_medusa, available_in_tcpos FROM ngcp_country_reference ORDER BY id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<CountryRefEntry>();
        while (await reader.ReadAsync())
        {
            list.Add(new CountryRefEntry
            {
                NumericCode = reader.GetString(0),
                Alpha2 = reader.GetString(1),
                Name = reader.GetString(2),
                Archived = reader.GetInt64(3) != 0,
                AvailableInMedusa = reader.GetInt64(4) != 0,
                AvailableInTcpos = reader.GetInt64(5) != 0,
            });
        }
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// Same idea as country-reference above, but for the ISO 4217 currency list, also from
// ngcp-store.sqlite3 (ImportOrSeedCurrencyReferenceAsync). CurrenciesManagerPage.jsx's "Start from
// ISO currency" combobox fetches this instead of importing a static frontend file, per explicit
// instruction that the list be "matched everytime the backend is started" (that reconciliation now
// happens once at startup rather than on every request — see EnsureSqliteReferenceDataAsync).
app.MapGet("/api/ngcp/currency-reference", async () =>
{
    // Explicit try/catch, unlike most other endpoints in this file — this one had a real incident
    // where the old JSON-backed seeding threw (a duplicate Code already sitting in ngcp-store.json),
    // and the unhandled exception surfaced as an HTML error page rather than JSON. The frontend's
    // fetch wrapper treats "response body isn't valid JSON" the same as "network error" and silently
    // falls back to an empty list — so the failure was invisible anywhere except this server's own
    // console. Kept here (even though the table's own UNIQUE(code) constraint makes that specific
    // duplicate-Code failure mode impossible now) since a SQLite-level failure (e.g. a locked/corrupt
    // file) deserves the same visible logging.
    try
    {
        await sqliteLock.WaitAsync();
        try
        {
            using var connection = await OpenSqliteConnectionAsync();
            using var cmd = connection.CreateCommand();
            cmd.CommandText = "SELECT code, name, decimals, archived, available_in_medusa, available_in_tcpos, medusa_code, tcpos_currency_id, medusa_assigned_to_store FROM ngcp_currency_reference ORDER BY id";
            using var reader = await cmd.ExecuteReaderAsync();
            var list = new List<CurrencyRefEntry>();
            while (await reader.ReadAsync())
            {
                list.Add(new CurrencyRefEntry
                {
                    Code = reader.GetString(0),
                    Name = reader.GetString(1),
                    Decimals = reader.GetInt32(2),
                    Archived = reader.GetInt64(3) != 0,
                    AvailableInMedusa = reader.GetInt64(4) != 0,
                    AvailableInTcpos = reader.GetInt64(5) != 0,
                    MedusaCode = reader.IsDBNull(6) ? null : reader.GetString(6),
                    TcposCurrencyId = reader.IsDBNull(7) ? null : reader.GetInt32(7),
                    MedusaAssignedToStore = reader.GetInt64(8) != 0,
                });
            }
            return Results.Ok(list);
        }
        finally { sqliteLock.Release(); }
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"GET /api/ngcp/currency-reference failed: {ex}");
        return Results.Problem(title: "Could not load the currency reference table", detail: ex.Message, statusCode: 500);
    }
});

// --- Currency reference: available-in-medusa / available-in-tcpos --------------------------------
// Same "Sync with Medusa"/"Sync with tcPOS"/hand-set flags story as ngcp_country_reference's own
// available_in_medusa/available_in_tcpos (CurrencyReferenceManagerPage.jsx's equivalent of
// CountryReferenceManagerPage.jsx), with one addition each: since Currency actually IS a standalone
// tcPOS entity (unlike Country, which is never created directly — only Regions are), "available in
// tcPOS" needs to remember WHICH tcPOS Currency (Kumo's own numeric Id) this ISO row resolved to, not
// just a yes/no. Same idea for Medusa's own currency code. Both ids are optional in the request body:
// omitted when only the boolean is changing (e.g. a "Sync" pass that re-confirms an existing match),
// present when this call is the one that just created or freshly matched the row (so the id has a
// value worth recording for the first time, or worth correcting). Turning a flag OFF without passing
// a new id clears the stored id too — "not available" shouldn't leave a stale id sitting behind it.
app.MapPost("/api/ngcp/currency-reference/available-in-medusa", async (JsonElement body) =>
{
    if (!body.TryGetProperty("code", out var codeEl))
        return Results.BadRequest(new { error = "Body must have \"code\" (the ISO 4217 alphabetic currency code)." });
    var code = (codeEl.GetString() ?? "").ToUpperInvariant();
    var availableInMedusa = body.TryGetProperty("availableInMedusa", out var flagEl) && flagEl.ValueKind == JsonValueKind.True;
    string? medusaCodeInput = body.TryGetProperty("medusaCode", out var mcEl) && mcEl.ValueKind == JsonValueKind.String
        ? mcEl.GetString()
        : null;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = "SELECT name, decimals, archived, available_in_tcpos, medusa_code, tcpos_currency_id, medusa_assigned_to_store FROM ngcp_currency_reference WHERE code = @code";
        selectCmd.Parameters.AddWithValue("@code", code);
        string name; int decimals; bool archived, availableInTcpos, medusaAssignedToStore; string? existingMedusaCode; int? tcposCurrencyId;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.BadRequest(new { error = $"Unknown currency code \"{code}\"." });
            name = reader.GetString(0);
            decimals = reader.GetInt32(1);
            archived = reader.GetInt64(2) != 0;
            availableInTcpos = reader.GetInt64(3) != 0;
            existingMedusaCode = reader.IsDBNull(4) ? null : reader.GetString(4);
            tcposCurrencyId = reader.IsDBNull(5) ? null : reader.GetInt32(5);
            medusaAssignedToStore = reader.GetInt64(6) != 0;
        }

        // Explicit new value wins; otherwise keep the existing id while turning ON, clear it while
        // turning OFF (see the comment above this endpoint pair for why).
        string? finalMedusaCode = medusaCodeInput ?? (availableInMedusa ? existingMedusaCode : null);

        using var update = connection.CreateCommand();
        update.CommandText = "UPDATE ngcp_currency_reference SET available_in_medusa = @flag, medusa_code = @medusaCode, updated_at = @now WHERE code = @code";
        update.Parameters.AddWithValue("@flag", availableInMedusa ? 1 : 0);
        update.Parameters.AddWithValue("@medusaCode", (object?)finalMedusaCode ?? DBNull.Value);
        update.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        update.Parameters.AddWithValue("@code", code);
        await update.ExecuteNonQueryAsync();

        return Results.Ok(new CurrencyRefEntry
        {
            Code = code,
            Name = name,
            Decimals = decimals,
            Archived = archived,
            AvailableInMedusa = availableInMedusa,
            AvailableInTcpos = availableInTcpos,
            MedusaCode = finalMedusaCode,
            TcposCurrencyId = tcposCurrencyId,
            MedusaAssignedToStore = medusaAssignedToStore,
        });
    }
    finally { sqliteLock.Release(); }
});

app.MapPost("/api/ngcp/currency-reference/available-in-tcpos", async (JsonElement body) =>
{
    if (!body.TryGetProperty("code", out var codeEl))
        return Results.BadRequest(new { error = "Body must have \"code\" (the ISO 4217 alphabetic currency code)." });
    var code = (codeEl.GetString() ?? "").ToUpperInvariant();
    var availableInTcpos = body.TryGetProperty("availableInTcpos", out var flagEl) && flagEl.ValueKind == JsonValueKind.True;
    int? tcposCurrencyIdInput = body.TryGetProperty("tcposCurrencyId", out var idEl) && idEl.ValueKind == JsonValueKind.Number
        ? idEl.GetInt32()
        : null;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = "SELECT name, decimals, archived, available_in_medusa, medusa_code, tcpos_currency_id, medusa_assigned_to_store FROM ngcp_currency_reference WHERE code = @code";
        selectCmd.Parameters.AddWithValue("@code", code);
        string name; int decimals; bool archived, availableInMedusa, medusaAssignedToStore; string? medusaCode; int? existingTcposCurrencyId;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.BadRequest(new { error = $"Unknown currency code \"{code}\"." });
            name = reader.GetString(0);
            decimals = reader.GetInt32(1);
            archived = reader.GetInt64(2) != 0;
            availableInMedusa = reader.GetInt64(3) != 0;
            medusaCode = reader.IsDBNull(4) ? null : reader.GetString(4);
            existingTcposCurrencyId = reader.IsDBNull(5) ? null : reader.GetInt32(5);
            medusaAssignedToStore = reader.GetInt64(6) != 0;
        }

        int? finalTcposCurrencyId = tcposCurrencyIdInput ?? (availableInTcpos ? existingTcposCurrencyId : null);

        using var update = connection.CreateCommand();
        update.CommandText = "UPDATE ngcp_currency_reference SET available_in_tcpos = @flag, tcpos_currency_id = @tcposCurrencyId, updated_at = @now WHERE code = @code";
        update.Parameters.AddWithValue("@flag", availableInTcpos ? 1 : 0);
        update.Parameters.AddWithValue("@tcposCurrencyId", (object?)finalTcposCurrencyId ?? DBNull.Value);
        update.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        update.Parameters.AddWithValue("@code", code);
        await update.ExecuteNonQueryAsync();

        return Results.Ok(new CurrencyRefEntry
        {
            Code = code,
            Name = name,
            Decimals = decimals,
            Archived = archived,
            AvailableInMedusa = availableInMedusa,
            AvailableInTcpos = availableInTcpos,
            MedusaCode = medusaCode,
            TcposCurrencyId = finalTcposCurrencyId,
            MedusaAssignedToStore = medusaAssignedToStore,
        });
    }
    finally { sqliteLock.Release(); }
});

// NOTE: this used to be a second Medusa "stage" endpoint, `POST /api/ngcp/currency-reference/medusa-
// store-assignment`, setting `medusa_assigned_to_store` — whether a currency was CURRENTLY in the
// Medusa Store's supported_currencies (i.e. actually usable for checkout), independent of
// `available_in_medusa` (existence in Medusa's permanent catalog). Per explicit correction, this page's
// scope has been narrowed: CurrencyReferenceManagerPage.jsx now only manages whether a currency EXISTS
// in Medusa's catalog (available_in_medusa) — attaching/assigning a currency to a Store (or any other
// entity) is a separate concern this page no longer touches at all. The endpoint has been removed since
// nothing calls it anymore (`assignToMedusaStore`/`unassignFromMedusaStore` and the "Assigned to Store"
// UI were removed from CurrencyReferenceManagerPage.jsx in the same round). The `medusa_assigned_to_store`
// column itself was left in place (SQLite can't cheaply drop a column, and removing it isn't needed for
// this page to stop reading/writing it) — it's now dead/unused data, kept only for schema stability in
// case a future dedicated Store-management page wants to reintroduce something like it.

// NOTE: an earlier round of this feature had a `POST /api/ngcp/currency-reference/edit` endpoint here,
// updating only ngcp_currency_reference's own name/decimals columns. Per explicit correction, editing
// from the main list's detail panel must push Name/Decimals/Symbol to the LIVE tcPOS Currency
// (PUT /api/erp/1.0/Currencies/{id}, via the frontend's own updateKumoEntity) and Medusa currency
// (POST /admin/ngcp/currencies, upsert-by-code) instead — never to this reference table, which stays
// fixed as the ISO 4217 "revert to default" anchor for CurrencyReferenceManagerPage.jsx's lock/unlock
// UI. That endpoint has been removed since nothing calls it anymore; see CurrencyReferenceManagerPage's
// own handleSaveReferenceEdit for the current implementation.

app.MapPost("/api/ngcp/country-reference/archive", async (JsonElement body) =>
{
    if (!body.TryGetProperty("numericCode", out var codeEl))
        return Results.BadRequest(new { error = "Body must have \"numericCode\" (the 3-digit ISO 3166-1 numeric code)." });
    var numericCode = codeEl.GetString() ?? "";
    var archived = body.TryGetProperty("archived", out var archivedEl) && archivedEl.GetBoolean();

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = "SELECT alpha2, name, available_in_medusa, available_in_tcpos FROM ngcp_country_reference WHERE numeric_code = @numericCode";
        selectCmd.Parameters.AddWithValue("@numericCode", numericCode);
        string alpha2, name;
        bool availableInMedusa, availableInTcpos;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.BadRequest(new { error = $"Unknown numericCode \"{numericCode}\"." });
            alpha2 = reader.GetString(0);
            name = reader.GetString(1);
            availableInMedusa = reader.GetInt64(2) != 0;
            availableInTcpos = reader.GetInt64(3) != 0;
        }

        using var update = connection.CreateCommand();
        update.CommandText = "UPDATE ngcp_country_reference SET archived = @archived, updated_at = @now WHERE numeric_code = @numericCode";
        update.Parameters.AddWithValue("@archived", archived ? 1 : 0);
        update.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        update.Parameters.AddWithValue("@numericCode", numericCode);
        await update.ExecuteNonQueryAsync();

        return Results.Ok(new CountryRefEntry
        {
            NumericCode = numericCode,
            Alpha2 = alpha2,
            Name = name,
            Archived = archived,
            AvailableInMedusa = availableInMedusa,
            AvailableInTcpos = availableInTcpos,
        });
    }
    finally { sqliteLock.Release(); }
});

// Plain admin-set flags — "Available in Medusa"/"Available in tcPOS" checkboxes on the Manage
// Countries page, independent of `archived` ("Sync with tcPOS" above) and of each other. This app
// never calls Medusa or Kumo on its own initiative to set these; an admin ticks the box by hand for
// whatever reason is relevant to them, and it's just persisted as-is. (An earlier design here had
// this endpoint auto-detect and persist which Medusa Region a country resolved to — replaced by
// these two plain flags per explicit instruction; see EnsureSqliteSchemaAsync's own comment on the
// available_in_medusa/available_in_tcpos columns for the same note.)
async Task<IResult> SetCountryReferenceFlagAsync(JsonElement body, string column, string jsonFlagProp)
{
    if (!body.TryGetProperty("numericCode", out var codeEl))
        return Results.BadRequest(new { error = "Body must have \"numericCode\" (the 3-digit ISO 3166-1 numeric code)." });
    var numericCode = codeEl.GetString() ?? "";
    var flagValue = body.TryGetProperty(jsonFlagProp, out var flagEl) && flagEl.ValueKind == JsonValueKind.True;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = "SELECT alpha2, name, archived, available_in_medusa, available_in_tcpos FROM ngcp_country_reference WHERE numeric_code = @numericCode";
        selectCmd.Parameters.AddWithValue("@numericCode", numericCode);
        string alpha2, name;
        bool archived, availableInMedusa, availableInTcpos;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.BadRequest(new { error = $"Unknown numericCode \"{numericCode}\"." });
            alpha2 = reader.GetString(0);
            name = reader.GetString(1);
            archived = reader.GetInt64(2) != 0;
            availableInMedusa = reader.GetInt64(3) != 0;
            availableInTcpos = reader.GetInt64(4) != 0;
        }

        if (column == "available_in_medusa") availableInMedusa = flagValue; else availableInTcpos = flagValue;

        using var update = connection.CreateCommand();
        update.CommandText = $"UPDATE ngcp_country_reference SET {column} = @flag, updated_at = @now WHERE numeric_code = @numericCode";
        update.Parameters.AddWithValue("@flag", flagValue ? 1 : 0);
        update.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        update.Parameters.AddWithValue("@numericCode", numericCode);
        await update.ExecuteNonQueryAsync();

        return Results.Ok(new CountryRefEntry
        {
            NumericCode = numericCode,
            Alpha2 = alpha2,
            Name = name,
            Archived = archived,
            AvailableInMedusa = availableInMedusa,
            AvailableInTcpos = availableInTcpos,
        });
    }
    finally { sqliteLock.Release(); }
}

app.MapPost("/api/ngcp/country-reference/available-in-medusa", (JsonElement body) =>
    SetCountryReferenceFlagAsync(body, "available_in_medusa", "availableInMedusa"));

app.MapPost("/api/ngcp/country-reference/available-in-tcpos", (JsonElement body) =>
    SetCountryReferenceFlagAsync(body, "available_in_tcpos", "availableInTcpos"));

// --- tcPOS known countries (migrated 2026-08-21 from constants.js's TCPOS_KNOWN_COUNTRY_CODES) ---
// Racing Unleashed's tcPOS deployment only actually uses this fixed set of countries — see
// TcposKnownCountriesSeedData's own comment below for the full "THIS LIST IS MANUAL, and here's the
// open question for tcPOS/Zucchetti support" story. Consumers: CountryReferenceManagerPage.jsx's
// "Sync with tcPOS" action (sets AvailableInTcpos on ngcp_country_reference to match this list) and
// SystemParametersPage.jsx's "Main parameters" Country dropdown (previously built straight from the
// frontend constant, now fetched here instead). Read-only for now — no archive/edit endpoints, since
// this migration only moves the data server-side; a management UI is future work if ever needed.
app.MapGet("/api/ngcp/tcpos-known-countries", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "SELECT numeric_code, name FROM ngcp_tcpos_known_countries ORDER BY name";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<TcposKnownCountryEntry>();
        while (await reader.ReadAsync())
        {
            list.Add(new TcposKnownCountryEntry
            {
                NumericCode = reader.GetString(0),
                Name = reader.GetString(1),
            });
        }
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// --- Region State-required countries (added 2026-08-23, sourced from the real
// TCPOS.net_UserManual_V8.2.1.pdf, p.1221 — see RegionStateRequiredCountriesSeedData's own comment
// for the exact quote and page reference) ---
// Which countries the tcPOS "State" field (Regions > Regional parameters override > State) is
// actually meaningful for, per the manual's own closed list: France, USA, Canada, Brazil. Distinct
// from GST_COUNTRY_CODES (US/Canada/Singapore, constants.js), which gates a different feature
// (RegionTaxes — automatic till-side region tax). Consumer: RegionsManagerPage.jsx's create/edit
// forms, to decide when to show/enable the State input instead of relying on the GST list (which is
// wrong for this specific field — it's missing France/Brazil and wrongly includes Singapore).
// Read-only for now, same as tcpos-known-countries above — no archive/edit endpoints since there's
// no admin UI for this table yet.
app.MapGet("/api/ngcp/region-state-required-countries", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "SELECT numeric_code, name FROM ngcp_region_state_required_countries ORDER BY name";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<RegionStateRequiredCountryEntry>();
        while (await reader.ReadAsync())
        {
            list.Add(new RegionStateRequiredCountryEntry
            {
                NumericCode = reader.GetString(0),
                Name = reader.GetString(1),
            });
        }
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// --- Languages (Admin > System > System parameters > "Other parameters" tab's
// Language/Enabled/Main grid) -------------------------------------------------
// Confirmed from a live screenshot of that exact grid: this installation has
// 20+ languages listed (tcPOS ships the full set), of which only 4 are
// ticked "Enabled" (Čeština, Dansk, Deutsch, English) and English is the sole
// "Main". This grid is Admin-only configuration — there is no `Languages`/
// `Language` entity anywhere in the Kumo ERP REST API's 400-entity index, so
// unlike every other "Manage X" page in this app, this can't be a thin CRUD
// wrapper over a live Kumo entity; it's NGCP-side bookkeeping, same
// upsert-by-"id"/hard-delete shape as Countries/Lounges above. Seeded once
// (on a genuinely empty list) with exactly the rows visible in that
// screenshot before it scrolled out of view — real tcPOS ships more (the
// list continues past "Português") but nothing past that point has been
// seen, so nothing past that point is guessed here; add more rows by hand
// via this same endpoint if you scroll further in the real Admin and want
// this simulator to carry them too.
//
// Each entry also carries an optional `kumoLanguageId` — not part of the
// real screen at all, but the piece this app actually needs: the numeric
// `LanguageId` every `Lan<Entity>` translation table (and TranslationsPopup.
// jsx, which reads this list instead of a hardcoded one now) stores rows
// under. It's left blank until confirmed — see ngcp_structure_simulator_
// shops.md for how to find the real value for a given language (creating/
// reading it via the real Admin's own "文A" popup, then GETting the
// resulting Lan<Entity> row to see what LanguageId Admin actually used).
// All three of these now read/write ngcp-store.sqlite3's ngcp_language table instead of
// ngcp-store.json (see EnsureSqliteReferenceDataAsync/ImportOrSeedLanguagesAsync above) — the
// upsert-by-"id"/single-Main/hard-delete shape is unchanged, just backed by SQL now. Every row this
// endpoint hands back keeps the exact same JSON key casing the frontend already expects
// (id/name/enabled/main/kumoLanguageId/created_at/updated_at), since TranslationsPopup.jsx and
// SystemParametersPage.jsx's Languages grid both read those keys directly.
static JsonObject LanguageRowToJson(SqliteDataReader reader) => new()
{
    ["id"] = reader.GetString(0),
    ["name"] = reader.GetString(1),
    ["enabled"] = reader.GetInt64(2) != 0,
    ["main"] = reader.GetInt64(3) != 0,
    ["kumoLanguageId"] = reader.IsDBNull(4) ? null : reader.GetInt32(4),
    ["created_at"] = reader.GetString(5),
    ["updated_at"] = reader.GetString(6),
};
const string LanguageSelectColumns = "id, name, enabled, main, kumo_language_id, created_at, updated_at";

app.MapGet("/api/ngcp/languages", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {LanguageSelectColumns} FROM ngcp_language ORDER BY rowid";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(LanguageRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

app.MapPost("/api/ngcp/languages", async (JsonElement body) =>
{
    var id = body.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
    var name = body.TryGetProperty("name", out var nameEl) ? nameEl.GetString() ?? "" : "";
    var enabled = body.TryGetProperty("enabled", out var enabledEl) && enabledEl.GetBoolean();
    // Only one language can be "Main" (mirrors the real grid's single-select
    // Main column, per the screenshot only English has it ticked) — setting
    // one entry's `main` to true un-ticks it on every other entry, below.
    var main = body.TryGetProperty("main", out var mainEl) && mainEl.GetBoolean();
    int? kumoLanguageId = body.TryGetProperty("kumoLanguageId", out var kumoEl) && kumoEl.ValueKind == JsonValueKind.Number ? kumoEl.GetInt32() : null;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");
        var savedId = string.IsNullOrEmpty(id) ? Guid.NewGuid().ToString("N") : id!;

        using var upsert = connection.CreateCommand();
        upsert.CommandText = @"
            INSERT INTO ngcp_language (id, name, enabled, main, kumo_language_id, created_at, updated_at)
            VALUES (@id, @name, @enabled, @main, @kumoLanguageId, @now, @now)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, enabled = excluded.enabled, main = excluded.main,
                kumo_language_id = excluded.kumo_language_id, updated_at = excluded.updated_at";
        upsert.Parameters.AddWithValue("@id", savedId);
        upsert.Parameters.AddWithValue("@name", name);
        upsert.Parameters.AddWithValue("@enabled", enabled ? 1 : 0);
        upsert.Parameters.AddWithValue("@main", main ? 1 : 0);
        upsert.Parameters.AddWithValue("@kumoLanguageId", (object?)kumoLanguageId ?? DBNull.Value);
        upsert.Parameters.AddWithValue("@now", now);
        await upsert.ExecuteNonQueryAsync();

        if (main)
        {
            using var untickOthers = connection.CreateCommand();
            untickOthers.CommandText = "UPDATE ngcp_language SET main = 0 WHERE id != @id";
            untickOthers.Parameters.AddWithValue("@id", savedId);
            await untickOthers.ExecuteNonQueryAsync();
        }

        using var fetchSaved = connection.CreateCommand();
        fetchSaved.CommandText = $"SELECT {LanguageSelectColumns} FROM ngcp_language WHERE id = @id";
        fetchSaved.Parameters.AddWithValue("@id", savedId);
        using var reader = await fetchSaved.ExecuteReaderAsync();
        await reader.ReadAsync();
        return Results.Ok(LanguageRowToJson(reader));
    }
    finally { sqliteLock.Release(); }
});

app.MapDelete("/api/ngcp/languages/{id}", async (string id) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {LanguageSelectColumns} FROM ngcp_language WHERE id = @id COLLATE NOCASE";
        selectCmd.Parameters.AddWithValue("@id", id);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Language ledger entry with id \"{id}\"." });
            removed = LanguageRowToJson(reader);
        }

        using var delete = connection.CreateCommand();
        delete.CommandText = "DELETE FROM ngcp_language WHERE id = @id COLLATE NOCASE";
        delete.Parameters.AddWithValue("@id", id);
        await delete.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Countries (NGCP's canonical Country record, §4.2) ----------------------

app.MapGet("/api/ngcp/countries", async () =>
{
    var store = await LoadStoreAsync();
    return Results.Ok(store.Countries);
});

app.MapPost("/api/ngcp/countries", async (JsonElement body) =>
{
    var iso2 = body.TryGetProperty("iso2", out var iso2El) ? iso2El.GetString() : null;
    if (string.IsNullOrWhiteSpace(iso2))
        return Results.BadRequest(new { error = "Missing \"iso2\"." });

    return await MutateStoreAsync<IResult>(store =>
    {
        var now = DateTime.UtcNow;
        var node = JsonNode.Parse(body.GetRawText())!.AsObject();
        node["iso2"] = iso2.ToUpperInvariant();
        node["updated_at"] = now.ToString("O");

        var existingIndex = store.Countries.FindIndex(c => string.Equals(c["iso2"]?.ToString(), iso2, StringComparison.OrdinalIgnoreCase));
        if (existingIndex >= 0)
        {
            // Upsert: merge onto the existing record rather than replacing it, so
            // e.g. capturing medusa_region_id later doesn't wipe kumo_region_id
            // captured earlier — same "every id gets stored, nothing re-derived"
            // principle as ngcp_usecase_manage_country_1.md §7.1.
            var existing = store.Countries[existingIndex];
            foreach (var kvp in node) existing[kvp.Key] = kvp.Value?.DeepClone();
            store.Countries[existingIndex] = existing;
        }
        else
        {
            node["created_at"] = now.ToString("O");
            node["status"] = node["status"]?.ToString() ?? "active";
            store.Countries.Add(node);
        }

        return Results.Ok(existingIndex >= 0 ? store.Countries[existingIndex] : node);
    });
});

// --- Region↔Medusa links (RegionsManagerPage's "Create in Medusa" flag) -----
// Distinct from the Countries ledger above (keyed by iso2, one record per
// country the wizard/Quick Create has walked through): this is keyed by the
// raw Kumo Region `Id` instead, so it covers EVERY Region in the tcPOS
// hierarchy — including state/province children, which have no iso2 of their
// own — not just top-level country Regions. Tracks purely NGCP-side
// bookkeeping with no tcPOS or Medusa equivalent field: whether this specific
// Region should fan out to Medusa at all (per-level, admin-controlled — a
// top-level Region gets a full commercial Region, a child Region only ever
// gets a TaxRegion province child, never a second commercial Region, since
// Medusa's own Region schema has no hierarchy), plus whatever Medusa ids
// resulted once it has.

app.MapGet("/api/ngcp/region-medusa-links", async () =>
{
    var store = await LoadStoreAsync();
    return Results.Ok(store.RegionMedusaLinks);
});

app.MapPost("/api/ngcp/region-medusa-links", async (JsonElement body) =>
{
    // Uses MutateStoreAsync (not the old separate Load-then-Save) so this upsert can never lose a
    // concurrent write from another request — see MutateStoreAsync's own comment for why.
    return await MutateStoreAsync<IResult>(store =>
    {
        if (!body.TryGetProperty("kumo_region_id", out var idEl))
            return Results.BadRequest(new { error = "Missing \"kumo_region_id\"." });
        var kumoRegionId = idEl.GetInt32();

        var now = DateTime.UtcNow;
        var node = JsonNode.Parse(body.GetRawText())!.AsObject();
        node["kumo_region_id"] = kumoRegionId;
        node["updated_at"] = now.ToString("O");

        var existingIndex = store.RegionMedusaLinks.FindIndex(r => r["kumo_region_id"]?.GetValue<int>() == kumoRegionId);
        if (existingIndex >= 0)
        {
            // Upsert: merge onto the existing record rather than replacing it, so
            // e.g. capturing medusa_region_id later doesn't wipe create_in_medusa
            // — same "every id gets stored, nothing re-derived" principle as the
            // Countries ledger above.
            var existing = store.RegionMedusaLinks[existingIndex];
            foreach (var kvp in node) existing[kvp.Key] = kvp.Value?.DeepClone();
            store.RegionMedusaLinks[existingIndex] = existing;
        }
        else
        {
            node["created_at"] = now.ToString("O");
            store.RegionMedusaLinks.Add(node);
        }

        return Results.Ok(existingIndex >= 0 ? store.RegionMedusaLinks[existingIndex] : node);
    });
});

// Ledger-only cleanup — forgets this Region's link record (used after the
// real tcPOS Region delete succeeds). Never touches Medusa itself; if the
// admin also wants the Medusa side cleared/deleted, the frontend calls
// Medusa directly for that first — this route only forgets NGCP's own
// bookkeeping row.
app.MapDelete("/api/ngcp/region-medusa-links/{kumoRegionId}", async (int kumoRegionId) =>
{
    return await MutateStoreAsync<IResult>(store =>
    {
        var index = store.RegionMedusaLinks.FindIndex(r => r["kumo_region_id"]?.GetValue<int>() == kumoRegionId);
        if (index < 0) return Results.NotFound(new { error = $"No Region↔Medusa link for Region {kumoRegionId}." });

        var removed = store.RegionMedusaLinks[index];
        store.RegionMedusaLinks.RemoveAt(index);
        return Results.Ok(removed);
    });
});

// --- Currency↔Medusa links — the NGCP Currency entity ------------------------
// Per explicit instruction: "any currency in tcPOS should have a match in
// Medusa", and "the id of the tcPOS and Medusa currency must be stored in
// NGCP database" — this table IS that NGCP Currency entity. Keyed by the raw
// Kumo Currency `Id` (Medusa currencies have no numeric id at all — they're
// referenced everywhere by their bare `code` string, medusa_currency_creation.
// md §4 — so "the Medusa id" stored here is that code). Distinct from the
// Region↔Medusa links above, same upsert-by-id shape — now against
// ngcp-store.sqlite3's ngcp_currency_medusa_link table instead of
// ngcp-store.json (see EnsureSqliteReferenceDataAsync/ImportCurrencyMedusaLinksAsync above).
//
// `kumo_deleted`/`medusa_removed` used to back CurrenciesManagerPage.jsx's two-phase Currency delete: on
// success deleting a Currency in tcPOS the frontend called this with ONLY
// { kumo_currency_id, kumo_deleted: true } (no medusa_currency_code at all), and after successfully
// removing it from the Medusa Store, ONLY { kumo_currency_id, medusa_removed: true } — genuine
// partial updates, unlike every other upsert endpoint in this file where the frontend always sends
// the full object. The POST handler below merges field-by-field onto whatever's already stored
// (same as the old JSON-object `foreach (var kvp in node) existing[kvp.Key] = ...` merge) rather than
// blindly overwriting medusa_currency_code/the other flag with a default.
//
// NOTE (2026-08-23): CurrenciesManagerPage.jsx ("Manage Currencies") — the only page that ever WROTE to
// this table (via the three endpoints below) — was removed once CurrencyReferenceManagerPage.jsx
// ("Currencies — reference list", #/manage/currency-reference) reached full feature parity with it,
// including its own Store default/tax-inclusive workflow (see that page's own top-of-file HISTORY
// comment). RegionsManagerPage.jsx, the only remaining READER of this table (via
// GET /api/ngcp/currency-medusa-links, for its "Create in Medusa" Currency picker), was switched to
// read the equivalent tcPOS-Currency-Id ↔ Medusa-code correlation from `ngcp_currency_reference`
// instead (that table's TcposCurrencyId/MedusaCode columns already track the same thing, and are
// actively maintained going forward — this one no longer is). These three endpoints and the
// `ngcp_currency_medusa_link` table itself were left in place, fully dead/unused, rather than removed —
// removing a table outright is riskier than leaving inert schema+endpoints behind (same call made for
// `medusa_assigned_to_store` in the currency-reference table's own history). Do not add new callers.

const string CurrencyMedusaLinkSelectColumns = "kumo_currency_id, medusa_currency_code, kumo_deleted, medusa_removed, created_at, updated_at";
static JsonObject CurrencyMedusaLinkRowToJson(SqliteDataReader reader) => new()
{
    ["kumo_currency_id"] = reader.GetInt32(0),
    ["medusa_currency_code"] = reader.GetString(1),
    ["kumo_deleted"] = reader.GetInt64(2) != 0,
    ["medusa_removed"] = reader.GetInt64(3) != 0,
    ["created_at"] = reader.GetString(4),
    ["updated_at"] = reader.GetString(5),
};

app.MapGet("/api/ngcp/currency-medusa-links", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {CurrencyMedusaLinkSelectColumns} FROM ngcp_currency_medusa_link ORDER BY id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(CurrencyMedusaLinkRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

app.MapPost("/api/ngcp/currency-medusa-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_currency_id", out var idEl))
        return Results.BadRequest(new { error = "Missing \"kumo_currency_id\"." });
    var kumoCurrencyId = idEl.GetInt32();

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();

        string? existingCode = null;
        var existingKumoDeleted = false;
        var existingMedusaRemoved = false;
        var exists = false;
        using (var selectCmd = connection.CreateCommand())
        {
            selectCmd.CommandText = "SELECT medusa_currency_code, kumo_deleted, medusa_removed FROM ngcp_currency_medusa_link WHERE kumo_currency_id = @id";
            selectCmd.Parameters.AddWithValue("@id", kumoCurrencyId);
            using var reader = await selectCmd.ExecuteReaderAsync();
            if (await reader.ReadAsync())
            {
                exists = true;
                existingCode = reader.GetString(0);
                existingKumoDeleted = reader.GetInt64(1) != 0;
                existingMedusaRemoved = reader.GetInt64(2) != 0;
            }
        }

        // Only overwrite a field the caller's body actually included — see this section's top
        // comment for why this can't be a blind full-replace upsert like the other tables here.
        var medusaCode = body.TryGetProperty("medusa_currency_code", out var codeEl) ? (codeEl.GetString() ?? "") : (existingCode ?? "");
        var kumoDeleted = body.TryGetProperty("kumo_deleted", out var kdEl) && kdEl.ValueKind is JsonValueKind.True or JsonValueKind.False ? kdEl.GetBoolean() : existingKumoDeleted;
        var medusaRemoved = body.TryGetProperty("medusa_removed", out var mrEl) && mrEl.ValueKind is JsonValueKind.True or JsonValueKind.False ? mrEl.GetBoolean() : existingMedusaRemoved;
        var now = DateTime.UtcNow.ToString("O");

        using (var upsert = connection.CreateCommand())
        {
            upsert.CommandText = exists
                ? "UPDATE ngcp_currency_medusa_link SET medusa_currency_code = @code, kumo_deleted = @kumoDeleted, medusa_removed = @medusaRemoved, updated_at = @now WHERE kumo_currency_id = @id"
                : "INSERT INTO ngcp_currency_medusa_link (kumo_currency_id, medusa_currency_code, kumo_deleted, medusa_removed, created_at, updated_at) VALUES (@id, @code, @kumoDeleted, @medusaRemoved, @now, @now)";
            upsert.Parameters.AddWithValue("@id", kumoCurrencyId);
            upsert.Parameters.AddWithValue("@code", medusaCode);
            upsert.Parameters.AddWithValue("@kumoDeleted", kumoDeleted ? 1 : 0);
            upsert.Parameters.AddWithValue("@medusaRemoved", medusaRemoved ? 1 : 0);
            upsert.Parameters.AddWithValue("@now", now);
            await upsert.ExecuteNonQueryAsync();
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {CurrencyMedusaLinkSelectColumns} FROM ngcp_currency_medusa_link WHERE kumo_currency_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoCurrencyId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(CurrencyMedusaLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only cleanup — never touches Medusa itself (there is no Medusa-side
// "un-enable a currency" action wired up here at all, deliberately: Store.
// supported_currencies is a full-array-replace, and blindly removing one
// entry risks silently breaking any Region still referencing it via
// currency_code — medusa_currency_creation.md §3's own warning).
app.MapDelete("/api/ngcp/currency-medusa-links/{kumoCurrencyId}", async (int kumoCurrencyId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {CurrencyMedusaLinkSelectColumns} FROM ngcp_currency_medusa_link WHERE kumo_currency_id = @id";
        selectCmd.Parameters.AddWithValue("@id", kumoCurrencyId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Currency↔Medusa link for Currency {kumoCurrencyId}." });
            removed = CurrencyMedusaLinkRowToJson(reader);
        }

        using var delete = connection.CreateCommand();
        delete.CommandText = "DELETE FROM ngcp_currency_medusa_link WHERE kumo_currency_id = @id";
        delete.Parameters.AddWithValue("@id", kumoCurrencyId);
        await delete.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Location↔Medusa/Hapio links (ngcp_location_link) — ONE shared table, two focused endpoint sets ---
// Added 2026-08-24 (Medusa half), extended 2026-08-25 (Hapio half, originally its own separate table),
// consolidated 2026-08-25 (later same day) per explicit instruction ("use only one SQLite table for the
// hapio-tcpos-medusa linkage"). One row per tcPOS Location Id, with medusa_stock_location_id and
// hapio_location_id as two independently-nullable columns — see MigrateLocationLinkTablesAsync above
// for the one-time upgrade that copies forward whatever the two old tables held before this. Neither
// column is ever a user-editable form field anywhere in the frontend: each is written ONLY as a result
// of the corresponding system's own create call succeeding (Medusa's `POST /admin/stock-locations`,
// Hapio's `POST /locations` via the proxy) — this table always just RECORDS a linkage that already
// exists on the other side, never originates one.
//
// Kept as two endpoint sets (location-medusa-links / location-hapio-links), matching exactly what the
// frontend already calls (LocationsManagerPage.jsx's ngcpListLocationMedusaLinks/ngcpListLocationHapioLinks
// etc. — no frontend change needed for this consolidation) — each set only ever reads/writes its OWN
// column, using an UPDATE-preserving-the-other-column upsert on POST and a "null out just this column,
// only delete the row once BOTH columns are empty" DELETE, so the Medusa and Hapio linkages stay exactly
// as independent in behavior as they were as separate tables (Hapio not configured still can't touch
// the Medusa side, and vice versa) despite now sharing physical storage.
//
// No name column here on purpose (removed 2026-08-24 from the old ngcp_location_medusa_link, per
// explicit instruction "in the SQLite table, the Medusa name is not necessary" — it started as a
// convenience cache but immediately became a second, driftable copy of a name that already lives in
// Medusa). The live `GET /admin/stock-locations` call (already fetched for orphan detection) is the
// only source of truth for a Medusa Stock Location's name — the frontend looks it up there by
// `medusa_stock_location_id` whenever it needs one to display.
// With THREE systems on the row, "can I delete this row now?" stopped being a one-column question.
// Each DELETE below clears its own column and keeps the row alive if any OTHER system is still linked;
// before this helper existed each endpoint checked only the single other column it knew about, so
// adding a third would have made unlinking Medusa silently drop an Odoo link that shared the row.
static async Task<bool> LocationLinkHasOtherAsync(SqliteConnection connection, int kumoLocationId, string exceptColumn)
{
    string[] all = { "medusa_stock_location_id", "hapio_location_id", "odoo_pos_config_id" };
    foreach (var column in all)
    {
        if (column == exceptColumn) continue;
        using var cmd = connection.CreateCommand();
        // `column` is only ever one of the three literals above — never anything user-supplied.
        cmd.CommandText = $"SELECT {column} FROM ngcp_location_link WHERE kumo_location_id = @id";
        cmd.Parameters.AddWithValue("@id", kumoLocationId);
        var value = await cmd.ExecuteScalarAsync();
        if (value is not null and not DBNull) return true;
    }
    return false;
}

const string LocationMedusaLinkSelectColumns = "kumo_location_id, medusa_stock_location_id, created_at, updated_at";
static JsonObject LocationMedusaLinkRowToJson(SqliteDataReader reader) => new()
{
    ["kumo_location_id"] = reader.GetInt32(0),
    ["medusa_stock_location_id"] = reader.GetString(1),
    ["created_at"] = reader.GetString(2),
    ["updated_at"] = reader.GetString(3),
};

app.MapGet("/api/ngcp/location-medusa-links", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {LocationMedusaLinkSelectColumns} FROM ngcp_location_link WHERE medusa_stock_location_id IS NOT NULL ORDER BY kumo_location_id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(LocationMedusaLinkRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// Upsert that only ever touches THIS row's medusa_stock_location_id — if a row already exists (because
// this Location already has a Hapio link), its hapio_location_id is left completely untouched by the
// UPDATE below; if this is a brand-new row, hapio_location_id starts out NULL (there is, by definition,
// nothing to preserve yet). The frontend always sends the complete { kumo_location_id,
// medusa_stock_location_id } object here, every time (right after either side of the create fans out to
// the other), so there's no partial-update case to preserve fields across like Currency's two-phase-
// delete flags needed.
app.MapPost("/api/ngcp/location-medusa-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_location_id", out var idEl))
        return Results.BadRequest(new { error = "Missing \"kumo_location_id\"." });
    var kumoLocationId = idEl.GetInt32();
    if (!body.TryGetProperty("medusa_stock_location_id", out var slocIdEl) || string.IsNullOrWhiteSpace(slocIdEl.GetString()))
        return Results.BadRequest(new { error = "Missing \"medusa_stock_location_id\"." });
    var medusaStockLocationId = slocIdEl.GetString()!;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using (var update = connection.CreateCommand())
        {
            update.CommandText = "UPDATE ngcp_location_link SET medusa_stock_location_id = @slocId, updated_at = @now WHERE kumo_location_id = @id";
            update.Parameters.AddWithValue("@id", kumoLocationId);
            update.Parameters.AddWithValue("@slocId", medusaStockLocationId);
            update.Parameters.AddWithValue("@now", now);
            var affected = await update.ExecuteNonQueryAsync();
            if (affected == 0)
            {
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT INTO ngcp_location_link (kumo_location_id, medusa_stock_location_id, hapio_location_id, created_at, updated_at) VALUES (@id, @slocId, NULL, @now, @now)";
                insert.Parameters.AddWithValue("@id", kumoLocationId);
                insert.Parameters.AddWithValue("@slocId", medusaStockLocationId);
                insert.Parameters.AddWithValue("@now", now);
                await insert.ExecuteNonQueryAsync();
            }
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {LocationMedusaLinkSelectColumns} FROM ngcp_location_link WHERE kumo_location_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoLocationId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(LocationMedusaLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only cleanup — never touches Medusa itself, same philosophy as region-medusa-links' DELETE
// above: used after a tcPOS Location delete succeeds, so NGCP forgets the Medusa half of the link; if
// the admin also wants the Medusa Stock Location itself removed, that's a separate, explicit action
// (it'll simply reappear as a Medusa-side orphan in the sync panel until then, rather than being
// silently deleted). Only clears THIS row's medusa_stock_location_id — if the same row still carries a
// hapio_location_id, the row survives (Hapio's own link must not disappear just because the Medusa side
// was unlinked); the row is only actually deleted once both columns are empty.
app.MapDelete("/api/ngcp/location-medusa-links/{kumoLocationId}", async (int kumoLocationId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {LocationMedusaLinkSelectColumns} FROM ngcp_location_link WHERE kumo_location_id = @id AND medusa_stock_location_id IS NOT NULL";
        selectCmd.Parameters.AddWithValue("@id", kumoLocationId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Location↔Medusa link for Location {kumoLocationId}." });
            removed = LocationMedusaLinkRowToJson(reader);
        }
        var rowAlsoLinksElsewhere = await LocationLinkHasOtherAsync(connection, kumoLocationId, "medusa_stock_location_id");

        using var mutate = connection.CreateCommand();
        if (rowAlsoLinksElsewhere)
        {
            mutate.CommandText = "UPDATE ngcp_location_link SET medusa_stock_location_id = NULL, updated_at = @now WHERE kumo_location_id = @id";
            mutate.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        }
        else
        {
            mutate.CommandText = "DELETE FROM ngcp_location_link WHERE kumo_location_id = @id";
        }
        mutate.Parameters.AddWithValue("@id", kumoLocationId);
        await mutate.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});


// --- Location↔Hapio links — same shared ngcp_location_link table as location-medusa-links above -----
// Added 2026-08-25, per explicit instruction ("Enable the creation of the actual locations in hapio
// ... keep the Hapio id in the SQLite database"), originally its own ngcp_location_hapio_link table —
// consolidated into ngcp_location_link the same day (later), per explicit instruction ("use only one
// SQLite table for the hapio-tcpos-medusa linkage"); see that table's own comment above for the full
// story, and MigrateLocationLinkTablesAsync for how existing data survives the consolidation. The
// hapio_location_id value below is NEVER user-typed anywhere in the frontend — it always comes from
// Hapio's own `POST /locations` response (via the proxy) right before this endpoint records it.
const string LocationHapioLinkSelectColumns = "kumo_location_id, hapio_location_id, created_at, updated_at";
static JsonObject LocationHapioLinkRowToJson(SqliteDataReader reader) => new()
{
    ["kumo_location_id"] = reader.GetInt32(0),
    ["hapio_location_id"] = reader.GetString(1),
    ["created_at"] = reader.GetString(2),
    ["updated_at"] = reader.GetString(3),
};

app.MapGet("/api/ngcp/location-hapio-links", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {LocationHapioLinkSelectColumns} FROM ngcp_location_link WHERE hapio_location_id IS NOT NULL ORDER BY kumo_location_id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(LocationHapioLinkRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// Upsert that only ever touches THIS row's hapio_location_id — mirrors location-medusa-links' POST
// above exactly, just for the other column; a pre-existing Medusa link on the same row is left
// completely untouched. The frontend always sends the complete { kumo_location_id, hapio_location_id }
// object, right after either the auto-create fan-out (handleCreate) or the orphan-reconciliation
// "Create in Hapio" action succeeds — never from a user-editable form field (see this section's header
// comment).
app.MapPost("/api/ngcp/location-hapio-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_location_id", out var idEl))
        return Results.BadRequest(new { error = "Missing \"kumo_location_id\"." });
    var kumoLocationId = idEl.GetInt32();
    if (!body.TryGetProperty("hapio_location_id", out var hapioIdEl) || string.IsNullOrWhiteSpace(hapioIdEl.GetString()))
        return Results.BadRequest(new { error = "Missing \"hapio_location_id\"." });
    var hapioLocationId = hapioIdEl.GetString()!;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using (var update = connection.CreateCommand())
        {
            update.CommandText = "UPDATE ngcp_location_link SET hapio_location_id = @hapioId, updated_at = @now WHERE kumo_location_id = @id";
            update.Parameters.AddWithValue("@id", kumoLocationId);
            update.Parameters.AddWithValue("@hapioId", hapioLocationId);
            update.Parameters.AddWithValue("@now", now);
            var affected = await update.ExecuteNonQueryAsync();
            if (affected == 0)
            {
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT INTO ngcp_location_link (kumo_location_id, medusa_stock_location_id, hapio_location_id, created_at, updated_at) VALUES (@id, NULL, @hapioId, @now, @now)";
                insert.Parameters.AddWithValue("@id", kumoLocationId);
                insert.Parameters.AddWithValue("@hapioId", hapioLocationId);
                insert.Parameters.AddWithValue("@now", now);
                await insert.ExecuteNonQueryAsync();
            }
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {LocationHapioLinkSelectColumns} FROM ngcp_location_link WHERE kumo_location_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoLocationId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(LocationHapioLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only cleanup — never touches Hapio itself. Unlike location-medusa-links' DELETE above (which
// deliberately never deletes the live Medusa Stock Location, since one can carry inventory/order
// history), the frontend calls Hapio's own `DELETE /locations/{id}` FIRST via the proxy and only then
// calls this to forget the link — Hapio Locations carry no fiscal/order history of their own
// (hapio_region_creation.md §2: "genuinely supports delete because nothing fiscal hangs off it"), so
// there's no equivalent reason to leave one standing as an orphan the way a Stock Location is. Only
// clears THIS row's hapio_location_id — mirrors location-medusa-links' DELETE above: the row survives
// (with its Medusa link intact) if one is still set, and is only actually deleted once both columns are
// empty.
app.MapDelete("/api/ngcp/location-hapio-links/{kumoLocationId}", async (int kumoLocationId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {LocationHapioLinkSelectColumns} FROM ngcp_location_link WHERE kumo_location_id = @id AND hapio_location_id IS NOT NULL";
        selectCmd.Parameters.AddWithValue("@id", kumoLocationId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Location↔Hapio link for Location {kumoLocationId}." });
            removed = LocationHapioLinkRowToJson(reader);
        }
        var rowAlsoLinksElsewhere = await LocationLinkHasOtherAsync(connection, kumoLocationId, "hapio_location_id");

        using var mutate = connection.CreateCommand();
        if (rowAlsoLinksElsewhere)
        {
            mutate.CommandText = "UPDATE ngcp_location_link SET hapio_location_id = NULL, updated_at = @now WHERE kumo_location_id = @id";
            mutate.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        }
        else
        {
            mutate.CommandText = "DELETE FROM ngcp_location_link WHERE kumo_location_id = @id";
        }
        mutate.Parameters.AddWithValue("@id", kumoLocationId);
        await mutate.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Location↔Odoo POS links — third column of the SAME ngcp_location_link row ---------------------
// Added 2026-09-17 per "in manage location, I would like to match the Odoo POS to the other locations".
// Scope confirmed before building: **link an EXISTING pos.config only** — nothing here writes to Odoo,
// and no Point of Sale is created from a Location (unlike the Medusa/BookingEngine fan-out on create).
// The only thing that changes is which id this NGCP row carries.
//
// A note on the modelling, recorded because it is a real simplification: a tcPOS Location is a VENUE and
// can hold several Shops, while a pos.config is ONE till. This column therefore stores one POS per
// Location — the lounge's main till. If a venue ever needs several, this becomes a join table and the
// column is migrated into it; nothing else about the hub row changes.
const string LocationOdooLinkSelectColumns = "kumo_location_id, odoo_pos_config_id, created_at, updated_at";
static JsonObject LocationOdooLinkRowToJson(SqliteDataReader reader) => new()
{
    ["kumo_location_id"] = reader.GetInt32(0),
    ["odoo_pos_config_id"] = reader.GetInt32(1),
    ["created_at"] = reader.GetString(2),
    ["updated_at"] = reader.GetString(3),
};

app.MapGet("/api/ngcp/location-odoo-links", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {LocationOdooLinkSelectColumns} FROM ngcp_location_link WHERE odoo_pos_config_id IS NOT NULL ORDER BY kumo_location_id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(LocationOdooLinkRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// UPSERT, like the Article↔Odoo pairing and unlike the two older location endpoints: this id IS picked
// by hand in the UI, so re-pointing a Location at a different POS has to be a single call rather than
// delete-then-create.
app.MapPost("/api/ngcp/location-odoo-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_location_id", out var idEl))
        return Results.BadRequest(new { error = "Missing \"kumo_location_id\"." });
    var kumoLocationId = idEl.GetInt32();
    if (!body.TryGetProperty("odoo_pos_config_id", out var posEl))
        return Results.BadRequest(new { error = "Missing \"odoo_pos_config_id\"." });
    var odooPosConfigId = posEl.GetInt32();

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using (var update = connection.CreateCommand())
        {
            update.CommandText = "UPDATE ngcp_location_link SET odoo_pos_config_id = @posId, updated_at = @now WHERE kumo_location_id = @id";
            update.Parameters.AddWithValue("@id", kumoLocationId);
            update.Parameters.AddWithValue("@posId", odooPosConfigId);
            update.Parameters.AddWithValue("@now", now);
            var affected = await update.ExecuteNonQueryAsync();
            if (affected == 0)
            {
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT INTO ngcp_location_link (kumo_location_id, medusa_stock_location_id, hapio_location_id, odoo_pos_config_id, created_at, updated_at) VALUES (@id, NULL, NULL, @posId, @now, @now)";
                insert.Parameters.AddWithValue("@id", kumoLocationId);
                insert.Parameters.AddWithValue("@posId", odooPosConfigId);
                insert.Parameters.AddWithValue("@now", now);
                await insert.ExecuteNonQueryAsync();
            }
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {LocationOdooLinkSelectColumns} FROM ngcp_location_link WHERE kumo_location_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoLocationId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(LocationOdooLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only, like its two siblings: forgets the pairing, never touches the Point of Sale in Odoo —
// which this app could not delete anyway, `unlink` being allow-listed on no model.
app.MapDelete("/api/ngcp/location-odoo-links/{kumoLocationId}", async (int kumoLocationId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {LocationOdooLinkSelectColumns} FROM ngcp_location_link WHERE kumo_location_id = @id AND odoo_pos_config_id IS NOT NULL";
        selectCmd.Parameters.AddWithValue("@id", kumoLocationId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Location↔Odoo POS link for Location {kumoLocationId}." });
            removed = LocationOdooLinkRowToJson(reader);
        }
        var rowAlsoLinksElsewhere = await LocationLinkHasOtherAsync(connection, kumoLocationId, "odoo_pos_config_id");

        using var mutate = connection.CreateCommand();
        if (rowAlsoLinksElsewhere)
        {
            mutate.CommandText = "UPDATE ngcp_location_link SET odoo_pos_config_id = NULL, updated_at = @now WHERE kumo_location_id = @id";
            mutate.Parameters.AddWithValue("@now", DateTime.UtcNow.ToString("O"));
        }
        else
        {
            mutate.CommandText = "DELETE FROM ngcp_location_link WHERE kumo_location_id = @id";
        }
        mutate.Parameters.AddWithValue("@id", kumoLocationId);
        await mutate.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Article↔Medusa links (ngcp_article_medusa_link) ------------------------------------------------
// Added 2026-08-24, per explicit instruction: "create a NEW tab to create a tcPOS article and manage
// them. it must create a parallel Medusa product." Same shape as ngcp_location_medusa_link above (a
// tcPOS-side id paired with whatever the Medusa side created), plus one extra column
// `medusa_variant_id` — a Medusa Product can have many variants, but this app only ever creates and
// manages ONE default variant per Article-backed Product (an Article's own price(s) feed that one
// variant's `prices[]`, keyed by currency — see ArticlesManagerPage.jsx's own currency/region price
// grid, the same pattern already used for Shipping Options), so the variant id is worth keeping
// alongside the product id rather than re-deriving it with a second live fetch every time. Same
// ledger-only philosophy as Location's link table: this row is just NGCP's own memory of the pairing,
// never touched by Kumo or Medusa themselves.
// `hapio_service_id` is appended at the END of this list (not interleaved alphabetically/logically)
// specifically so every existing `reader.Get*(n)` ordinal below keeps working unchanged — only the new
// index 5 needed adding.
const string ArticleMedusaLinkSelectColumns = "kumo_article_id, medusa_product_id, medusa_variant_id, created_at, updated_at, hapio_service_id, odoo_product_tmpl_id";
static JsonObject ArticleMedusaLinkRowToJson(SqliteDataReader reader) => new()
{
    ["kumo_article_id"] = reader.GetInt32(0),
    // Nullable since 2026-09-15 — this row is the NGCP hub record for a product across tcPOS/Medusa/
    // Hapio/Odoo, so a Medusa product is no longer a precondition for it existing. See the
    // medusa_product_id nullable-relax migration in the SQLite init above.
    ["medusa_product_id"] = reader.IsDBNull(1) ? null : reader.GetString(1),
    ["medusa_variant_id"] = reader.IsDBNull(2) ? null : reader.GetString(2),
    ["created_at"] = reader.GetString(3),
    ["updated_at"] = reader.GetString(4),
    ["hapio_service_id"] = reader.IsDBNull(5) ? null : reader.GetString(5),
    ["odoo_product_tmpl_id"] = reader.IsDBNull(6) ? null : reader.GetInt32(6),
};

app.MapGet("/api/ngcp/article-medusa-links", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link ORDER BY kumo_article_id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(ArticleMedusaLinkRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// Full-replace upsert — the frontend always sends the complete
// { kumo_article_id, medusa_product_id, medusa_variant_id? } object, same as location-medusa-links.
app.MapPost("/api/ngcp/article-medusa-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_article_id", out var idEl))
        return Results.BadRequest(new { error = "Missing \"kumo_article_id\"." });
    var kumoArticleId = idEl.GetInt32();
    if (!body.TryGetProperty("medusa_product_id", out var productIdEl) || string.IsNullOrWhiteSpace(productIdEl.GetString()))
        return Results.BadRequest(new { error = "Missing \"medusa_product_id\"." });
    var medusaProductId = productIdEl.GetString()!;
    string? medusaVariantId = body.TryGetProperty("medusa_variant_id", out var variantIdEl) && variantIdEl.ValueKind == JsonValueKind.String
        ? variantIdEl.GetString()
        : null;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using (var update = connection.CreateCommand())
        {
            update.CommandText = "UPDATE ngcp_article_medusa_link SET medusa_product_id = @productId, medusa_variant_id = @variantId, updated_at = @now WHERE kumo_article_id = @id";
            update.Parameters.AddWithValue("@id", kumoArticleId);
            update.Parameters.AddWithValue("@productId", medusaProductId);
            update.Parameters.AddWithValue("@variantId", (object?)medusaVariantId ?? DBNull.Value);
            update.Parameters.AddWithValue("@now", now);
            var affected = await update.ExecuteNonQueryAsync();
            if (affected == 0)
            {
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT INTO ngcp_article_medusa_link (kumo_article_id, medusa_product_id, medusa_variant_id, created_at, updated_at) VALUES (@id, @productId, @variantId, @now, @now)";
                insert.Parameters.AddWithValue("@id", kumoArticleId);
                insert.Parameters.AddWithValue("@productId", medusaProductId);
                insert.Parameters.AddWithValue("@variantId", (object?)medusaVariantId ?? DBNull.Value);
                insert.Parameters.AddWithValue("@now", now);
                await insert.ExecuteNonQueryAsync();
            }
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoArticleId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(ArticleMedusaLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only cleanup — never touches Medusa itself, same philosophy as location-medusa-links' DELETE
// above: used after a tcPOS Article delete succeeds, so NGCP forgets the link; the Medusa Product
// itself is left exactly as it was (a separate, explicit action would be needed to also remove it).
app.MapDelete("/api/ngcp/article-medusa-links/{kumoArticleId}", async (int kumoArticleId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        selectCmd.Parameters.AddWithValue("@id", kumoArticleId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Article↔Medusa link for Article {kumoArticleId}." });
            removed = ArticleMedusaLinkRowToJson(reader);
        }

        using var delete = connection.CreateCommand();
        delete.CommandText = "DELETE FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        delete.Parameters.AddWithValue("@id", kumoArticleId);
        await delete.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Article↔Hapio Service pairing (shares ngcp_article_medusa_link's own hapio_service_id column) ----
// Added 2026-08-25, per explicit instruction ("match the ride products to an hapio service") and a
// clarifying question Yann answered the same way: this writes/clears ONLY the hapio_service_id column on
// the article-medusa-link row above, never a separate table — same "one column per real-world pairing,
// on the row for the real-world thing it pairs" pattern the §-1 ngcp_location_link consolidation already
// established. Because medusa_product_id on that row is NOT NULL, POST here can only ever UPDATE an
// existing row (an Article always gets one automatically once its Medusa product is created) — it never
// INSERTs, so there is no way to attach a Hapio Service to an Article that hasn't been paired with Medusa
// yet. This is also the concrete form of "Hapio Service id is not an editable field, it comes from the
// linkage" for this pairing: the frontend never lets a user type a hapio_service_id by hand outside of
// picking an already-existing Hapio Service or the direct result of this app's own POST /services call.
app.MapPost("/api/ngcp/article-hapio-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_article_id", out var idEl))
        return Results.BadRequest(new { error = "Missing \"kumo_article_id\"." });
    var kumoArticleId = idEl.GetInt32();
    if (!body.TryGetProperty("hapio_service_id", out var svcEl) || string.IsNullOrWhiteSpace(svcEl.GetString()))
        return Results.BadRequest(new { error = "Missing \"hapio_service_id\"." });
    var hapioServiceId = svcEl.GetString()!;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using var update = connection.CreateCommand();
        update.CommandText = "UPDATE ngcp_article_medusa_link SET hapio_service_id = @svc, updated_at = @now WHERE kumo_article_id = @id";
        update.Parameters.AddWithValue("@svc", hapioServiceId);
        update.Parameters.AddWithValue("@now", now);
        update.Parameters.AddWithValue("@id", kumoArticleId);
        var affected = await update.ExecuteNonQueryAsync();
        if (affected == 0)
            return Results.NotFound(new { error = $"No Article↔Medusa link row exists yet for Article {kumoArticleId} — this Article needs its Medusa product created first (see the \"Medusa product\" tab) before a Hapio Service can be matched to it." });

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoArticleId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(ArticleMedusaLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only cleanup — never touches Hapio itself, same philosophy as article-medusa-links' DELETE
// above. Only clears the hapio_service_id column (the row itself survives, since medusa_product_id keeps
// it alive) — the Hapio Service stays exactly as it was in Hapio, just no longer paired to this Article.
app.MapDelete("/api/ngcp/article-hapio-links/{kumoArticleId}", async (int kumoArticleId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        selectCmd.Parameters.AddWithValue("@id", kumoArticleId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No Article↔Medusa link for Article {kumoArticleId}." });
            removed = ArticleMedusaLinkRowToJson(reader);
        }

        var now = DateTime.UtcNow.ToString("O");
        using var update = connection.CreateCommand();
        update.CommandText = "UPDATE ngcp_article_medusa_link SET hapio_service_id = NULL, updated_at = @now WHERE kumo_article_id = @id";
        update.Parameters.AddWithValue("@now", now);
        update.Parameters.AddWithValue("@id", kumoArticleId);
        await update.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Article ↔ Odoo product pairing (shares ngcp_article_medusa_link's odoo_product_tmpl_id column) ---
// Added 2026-09-15 and REWORKED the same day, per explicit instruction: "I want to host the link between
// the different systems in NGCP. The linkage to Odoo must live in the same page as it leaves for Medusa
// Hapio and tcPOS." The first cut used a standalone ngcp_odoo_product_link table keyed by the Odoo id;
// that is now dropped (see the SQLite init) in favour of one column on the shared hub row, exactly like
// hapio_service_id.
//
// One deliberate difference from the Hapio pairing above: that one can only ever UPDATE, because it was
// written when medusa_product_id was NOT NULL and a row therefore always implied a Medusa product. This
// one UPSERTS — the nullable-relax migration means an Article can now have a hub row with only an Odoo
// id on it, which is the whole point of NGCP hosting the linkage rather than Medusa implying it.
//
// Ledger-only, like every link endpoint in this file: nothing here ever calls Odoo. This feature never
// needed a single Odoo write, because a link is an NGCP fact, not an Odoo one. (§4c's proxy does now
// allow a short, per-model list of POS writes for the Odoo ticket-booking page — nothing on this path
// uses them, and product.* stays read-only there.)
app.MapPost("/api/ngcp/article-odoo-links", async (JsonElement body) =>
{
    if (!body.TryGetProperty("kumo_article_id", out var idEl) || idEl.ValueKind != JsonValueKind.Number)
        return Results.BadRequest(new { error = "Missing \"kumo_article_id\"." });
    var kumoArticleId = idEl.GetInt32();
    if (!body.TryGetProperty("odoo_product_tmpl_id", out var odooEl) || odooEl.ValueKind != JsonValueKind.Number)
        return Results.BadRequest(new { error = "Missing \"odoo_product_tmpl_id\"." });
    var odooProductTmplId = odooEl.GetInt32();

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using (var upsert = connection.CreateCommand())
        {
            upsert.CommandText = @"
                INSERT INTO ngcp_article_medusa_link (kumo_article_id, odoo_product_tmpl_id, created_at, updated_at)
                VALUES (@id, @odoo, @now, @now)
                ON CONFLICT(kumo_article_id) DO UPDATE SET odoo_product_tmpl_id = @odoo, updated_at = @now";
            upsert.Parameters.AddWithValue("@id", kumoArticleId);
            upsert.Parameters.AddWithValue("@odoo", odooProductTmplId);
            upsert.Parameters.AddWithValue("@now", now);
            await upsert.ExecuteNonQueryAsync();
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        fetch.Parameters.AddWithValue("@id", kumoArticleId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(ArticleMedusaLinkRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Clears only odoo_product_tmpl_id. If that leaves the row with no counterpart in ANY system the row
// itself is deleted, so an Article that was only ever linked to Odoo doesn't leave an empty hub record
// behind — mirroring how the Odoo/Medusa halves behaved in the standalone table this replaced.
app.MapDelete("/api/ngcp/article-odoo-links/{kumoArticleId}", async (int kumoArticleId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        selectCmd.Parameters.AddWithValue("@id", kumoArticleId);
        JsonObject removed;
        bool hasOtherLinks;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"No link row for Article {kumoArticleId}." });
            removed = ArticleMedusaLinkRowToJson(reader);
            hasOtherLinks = !reader.IsDBNull(1) || !reader.IsDBNull(5);
        }

        var now = DateTime.UtcNow.ToString("O");
        using var update = connection.CreateCommand();
        update.CommandText = hasOtherLinks
            ? "UPDATE ngcp_article_medusa_link SET odoo_product_tmpl_id = NULL, updated_at = @now WHERE kumo_article_id = @id"
            : "DELETE FROM ngcp_article_medusa_link WHERE kumo_article_id = @id";
        if (hasOtherLinks) update.Parameters.AddWithValue("@now", now);
        update.Parameters.AddWithValue("@id", kumoArticleId);
        await update.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Checkout context (Hapio ticket → Medusa cart line → WOND order) — read-only lookup -------------
// Added 2026-08-26 for the Hapio-ticket → Medusa-cart → WOND-checkout feature. Adding a Hapio ticket to
// the Medusa cart sidebar, then later running it through WOND's calculateOrder/createOrder, needs the
// tcPOS Article/Medusa product+variant a given Hapio Service corresponds to, and the tcPOS Location a
// given Hapio Location corresponds to — this endpoint resolves those from this app's own ledger
// (ngcp_article_medusa_link, ngcp_location_link), with a specific, actionable error message for
// whichever link is the one that's actually missing.
//
// REVISED 2026-08-26 (same day, live-testing follow-up): this originally ALSO tried to resolve the
// tcPOS Shop/Region for that Location here, from the "Lounges" ledger (store.Lounges) and
// RegionMedusaLinks. That was wrong — the Lounges ledger is populated ONLY by the step-by-step Wizard's
// Quick Create flow (LoungesStep.jsx's own ngcpUpsertLounge calls); a Shop created directly on the
// "Manage Shops (tcPOS)" tab (which talks straight to the live Kumo API, see ShopsManagerPage.jsx) is
// never written there at all. A real, live-tested Location ended up with a real Shop in tcPOS but "No
// Shop found... in the Lounges ledger" here, because nothing had ever gone through the Wizard for it.
// Shop/Region resolution now happens in the FRONTEND instead (lib/useCart.js's addTicket), querying
// live Kumo (`GET /api/erp/1.0/Locations/{id}` for RegionId, `GET /api/erp/1.0/Shops` filtered by
// LocationId) via the same `proxyCall` every other Kumo-backed page in this app already uses — the
// authoritative source, not this app's own possibly-incomplete local bookkeeping. This endpoint only
// returns `kumo_location_id` now; the caller resolves Shop/Region itself from there.
app.MapGet("/api/ngcp/checkout-context", async (string? hapio_location_id, string? hapio_service_id) =>
{
    if (string.IsNullOrWhiteSpace(hapio_location_id))
        return Results.BadRequest(new { error = "Missing \"hapio_location_id\"." });
    if (string.IsNullOrWhiteSpace(hapio_service_id))
        return Results.BadRequest(new { error = "Missing \"hapio_service_id\"." });

    int? kumoLocationId = null;
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = "SELECT kumo_location_id FROM ngcp_location_link WHERE hapio_location_id = @hid";
        cmd.Parameters.AddWithValue("@hid", hapio_location_id);
        var result = await cmd.ExecuteScalarAsync();
        if (result is not null && result is not DBNull) kumoLocationId = Convert.ToInt32(result);
    }
    finally { sqliteLock.Release(); }
    if (kumoLocationId is null)
        return Results.NotFound(new { error = "This Hapio Location isn't linked to a tcPOS Location yet — link it on the Manage Locations tab first." });

    JsonObject? articleLink = null;
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {ArticleMedusaLinkSelectColumns} FROM ngcp_article_medusa_link WHERE hapio_service_id = @sid";
        cmd.Parameters.AddWithValue("@sid", hapio_service_id);
        using var reader = await cmd.ExecuteReaderAsync();
        if (await reader.ReadAsync()) articleLink = ArticleMedusaLinkRowToJson(reader);
    }
    finally { sqliteLock.Release(); }
    if (articleLink is null)
        return Results.NotFound(new { error = "This Hapio Service isn't matched to a tcPOS Article yet — match it on the Manage Articles tab's \"Hapio Service\" sub-tab first." });
    if (articleLink["medusa_variant_id"] is null)
        return Results.NotFound(new { error = "The tcPOS Article matched to this Service has no Medusa variant recorded — recreate its Medusa product from the Manage Articles tab." });

    return Results.Ok(new
    {
        kumo_location_id = kumoLocationId.Value,
        kumo_article_id = articleLink["kumo_article_id"]!.GetValue<int>(),
        medusa_product_id = articleLink["medusa_product_id"]!.ToString(),
        medusa_variant_id = articleLink["medusa_variant_id"]!.ToString(),
    });
});

// --- Medusa-only Stock Locations (ngcp_medusa_only_stock_location) --------------------------------
// Added 2026-08-24 — see EnsureSqliteSchemaAsync's own comment on the CREATE TABLE for the full
// "why a separate table, not a column on ngcp_location_link" story (that table's PRIMARY KEY is the
// tcPOS-side id, which a Medusa-only Stock Location never has). Presence of a row here is the
// ENTIRE flag — no boolean column to flip, just "is this Medusa Stock Location id in this table."
const string MedusaOnlyStockLocationSelectColumns = "medusa_stock_location_id, created_at, updated_at";
static JsonObject MedusaOnlyStockLocationRowToJson(SqliteDataReader reader) => new()
{
    ["medusa_stock_location_id"] = reader.GetString(0),
    ["created_at"] = reader.GetString(1),
    ["updated_at"] = reader.GetString(2),
};

app.MapGet("/api/ngcp/medusa-only-stock-locations", async () =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var cmd = connection.CreateCommand();
        cmd.CommandText = $"SELECT {MedusaOnlyStockLocationSelectColumns} FROM ngcp_medusa_only_stock_location ORDER BY medusa_stock_location_id";
        using var reader = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await reader.ReadAsync()) list.Add(MedusaOnlyStockLocationRowToJson(reader));
        return Results.Ok(list);
    }
    finally { sqliteLock.Release(); }
});

// Set once, right after a Stock Location is created directly in Medusa with no tcPOS counterpart
// (see LocationsManagerPage's handleCreateMedusaOnlyStockLocation) — an upsert (update-then-insert,
// same shape as location-medusa-links' own POST above) rather than insert-only, so re-flagging an id
// that was previously unmarked (see the DELETE below) is harmless and just refreshes updated_at.
app.MapPost("/api/ngcp/medusa-only-stock-locations", async (JsonElement body) =>
{
    if (!body.TryGetProperty("medusa_stock_location_id", out var idEl) || string.IsNullOrWhiteSpace(idEl.GetString()))
        return Results.BadRequest(new { error = "Missing \"medusa_stock_location_id\"." });
    var medusaStockLocationId = idEl.GetString()!;

    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        var now = DateTime.UtcNow.ToString("O");

        using (var update = connection.CreateCommand())
        {
            update.CommandText = "UPDATE ngcp_medusa_only_stock_location SET updated_at = @now WHERE medusa_stock_location_id = @id";
            update.Parameters.AddWithValue("@id", medusaStockLocationId);
            update.Parameters.AddWithValue("@now", now);
            var affected = await update.ExecuteNonQueryAsync();
            if (affected == 0)
            {
                using var insert = connection.CreateCommand();
                insert.CommandText = "INSERT INTO ngcp_medusa_only_stock_location (medusa_stock_location_id, created_at, updated_at) VALUES (@id, @now, @now)";
                insert.Parameters.AddWithValue("@id", medusaStockLocationId);
                insert.Parameters.AddWithValue("@now", now);
                await insert.ExecuteNonQueryAsync();
            }
        }

        using var fetch = connection.CreateCommand();
        fetch.CommandText = $"SELECT {MedusaOnlyStockLocationSelectColumns} FROM ngcp_medusa_only_stock_location WHERE medusa_stock_location_id = @id";
        fetch.Parameters.AddWithValue("@id", medusaStockLocationId);
        using var savedReader = await fetch.ExecuteReaderAsync();
        await savedReader.ReadAsync();
        return Results.Ok(MedusaOnlyStockLocationRowToJson(savedReader));
    }
    finally { sqliteLock.Release(); }
});

// Ledger-only unflag — never touches Medusa. Lets an admin undo a mistaken flag; the Stock Location
// then simply reappears as a normal (actionable) orphan in the sync panel, same as any other Medusa
// Stock Location with no tcPOS counterpart — nothing here is deleted from Medusa itself.
app.MapDelete("/api/ngcp/medusa-only-stock-locations/{medusaStockLocationId}", async (string medusaStockLocationId) =>
{
    await sqliteLock.WaitAsync();
    try
    {
        using var connection = await OpenSqliteConnectionAsync();
        using var selectCmd = connection.CreateCommand();
        selectCmd.CommandText = $"SELECT {MedusaOnlyStockLocationSelectColumns} FROM ngcp_medusa_only_stock_location WHERE medusa_stock_location_id = @id";
        selectCmd.Parameters.AddWithValue("@id", medusaStockLocationId);
        JsonObject removed;
        using (var reader = await selectCmd.ExecuteReaderAsync())
        {
            if (!await reader.ReadAsync())
                return Results.NotFound(new { error = $"\"{medusaStockLocationId}\" is not flagged Medusa-only." });
            removed = MedusaOnlyStockLocationRowToJson(reader);
        }

        using var delete = connection.CreateCommand();
        delete.CommandText = "DELETE FROM ngcp_medusa_only_stock_location WHERE medusa_stock_location_id = @id";
        delete.Parameters.AddWithValue("@id", medusaStockLocationId);
        await delete.ExecuteNonQueryAsync();

        return Results.Ok(removed);
    }
    finally { sqliteLock.Release(); }
});

// --- Lounges (the ownership ledger, §2.2/§2.3) -------------------------------

app.MapGet("/api/ngcp/lounges", async () =>
{
    var store = await LoadStoreAsync();
    return Results.Ok(store.Lounges);
});

app.MapPost("/api/ngcp/lounges", async (JsonElement body) =>
{
    return await MutateStoreAsync<IResult>(store =>
    {
        var node = JsonNode.Parse(body.GetRawText())!.AsObject();
        var now = DateTime.UtcNow;

        var id = node["id"]?.ToString();
        var existingIndex = string.IsNullOrEmpty(id) ? -1 : store.Lounges.FindIndex(l => string.Equals(l["id"]?.ToString(), id, StringComparison.OrdinalIgnoreCase));

        if (existingIndex >= 0)
        {
            var existing = store.Lounges[existingIndex];
            foreach (var kvp in node) existing[kvp.Key] = kvp.Value?.DeepClone();
            existing["updated_at"] = now.ToString("O");
            store.Lounges[existingIndex] = existing;
            return Results.Ok(existing);
        }
        else
        {
            node["id"] = string.IsNullOrEmpty(id) ? Guid.NewGuid().ToString("N") : id;
            node["created_at"] = now.ToString("O");
            node["updated_at"] = now.ToString("O");
            store.Lounges.Add(node);
            return Results.Ok(node);
        }
    });
});

// Hard-delete one Lounge/Shop ledger entry. "Archive" doesn't need this route
// at all — the frontend just re-POSTs the same entry with
// { id, status: "archived" }, and the merge-upsert above leaves everything
// else on the record alone. This route is only for actually forgetting a
// record (used after the real tcPOS Shop/Location delete succeeds, or when
// the user just wants the ledger entry gone regardless of tcPOS).
app.MapDelete("/api/ngcp/lounges/{id}", async (string id) =>
{
    return await MutateStoreAsync<IResult>(store =>
    {
        var index = store.Lounges.FindIndex(l => string.Equals(l["id"]?.ToString(), id, StringComparison.OrdinalIgnoreCase));
        if (index < 0) return Results.NotFound(new { error = $"No Lounge ledger entry with id \"{id}\"." });

        var removed = store.Lounges[index];
        store.Lounges.RemoveAt(index);
        return Results.Ok(removed);
    });
});

// --- Locations (one Location can have more than one Shop under it) ----------
//
// tcPOS itself models this as a plain one-to-many FK (Shop.LocationId ->
// Location.Id) — nothing in Kumo prevents several Shops sharing a Location,
// and in practice a lounge with, say, a duty-free Shop and an F&B Shop at the
// same physical Location is exactly that. The NGCP ledger already stored
// enough to reconstruct this (every Lounges/Shop entry carries its own
// kumo_location_id, location_code, location_name and kumo_region_id — see
// the ngcpUpsertLounge body built in LoungesStep.jsx) but nothing surfaced
// the grouping anywhere, so a second Shop at an already-created Location just
// looked like an unrelated flat entry. This endpoint is a read-only
// projection over the existing Lounges records (no new fields, no migration
// of ngcp-store.json needed) that groups them by kumo_location_id so the
// one-Location-many-Shops relationship is explicit wherever the ledger is
// read back.
app.MapGet("/api/ngcp/locations", async () =>
{
    var store = await LoadStoreAsync();
    var groups = store.Lounges
        .Where(l => !string.IsNullOrEmpty(l["kumo_location_id"]?.ToString()))
        .GroupBy(l => l["kumo_location_id"]!.ToString())
        .Select(g =>
        {
            var first = g.First();
            var shops = new JsonArray();
            var activeCount = 0;
            foreach (var s in g)
            {
                var status = s["status"]?.ToString();
                if (string.IsNullOrEmpty(status)) status = "active";
                if (status == "active") activeCount++;
                shops.Add(new JsonObject
                {
                    ["id"] = s["id"]?.DeepClone(),
                    ["kumo_shop_id"] = s["kumo_shop_id"]?.DeepClone(),
                    ["shop_code"] = s["shop_code"]?.DeepClone(),
                    ["shop_name"] = s["shop_name"]?.DeepClone(),
                    ["ownership_type"] = s["ownership_type"]?.DeepClone(),
                    ["company_name"] = s["company_name"]?.DeepClone(),
                    ["status"] = status,
                });
            }
            // A Location isn't its own ledger record — its "archived" state is
            // derived: archived once every Shop under it is archived (and it
            // has at least one Shop at all), the same way its existence here
            // is derived from having any Shop rows in the first place.
            var locationStatus = (activeCount == 0 && g.Count() > 0) ? "archived" : "active";
            return (JsonNode)new JsonObject
            {
                ["kumo_location_id"] = first["kumo_location_id"]?.DeepClone(),
                ["kumo_region_id"] = first["kumo_region_id"]?.DeepClone(),
                ["country_iso2"] = first["country_iso2"]?.DeepClone(),
                ["location_code"] = first["location_code"]?.DeepClone(),
                ["location_name"] = first["location_name"]?.DeepClone(),
                ["shop_count"] = g.Count(),
                ["active_shop_count"] = activeCount,
                ["status"] = locationStatus,
                ["shops"] = shops,
            };
        })
        .ToList();
    return Results.Ok(groups);
});

// One-time-per-startup SQLite schema/seed/legacy-import pass for CountryReference/
// CurrencyReference/Languages/Currency↔Medusa links — see EnsureSqliteReferenceDataAsync's own
// comment above for the full "leave already-populated data alone, import legacy JSON if that's
// empty too, else seed fresh, then strip the legacy JSON keys" story. Runs before anything else
// startup-related touches either store, so the JSON summary below and every request after this
// point already sees the post-migration state of both files.
await EnsureSqliteReferenceDataAsync();

// Ensure ngcp-store.json exists (and has the Connections placeholders
// backfilled) the moment the backend starts, rather than waiting for the
// first request to touch the ledger. LoadStoreAsync/EnsureConnectionDefaults
// already do this lazily on every call, but that means a backend that's
// just been started and never hit by the frontend yet would show either no
// file at all, or an old file still missing the Connections section — this
// makes the placeholders show up in ngcp-store.json immediately on
// `dotnet run`, before any browser tab has loaded the page.
var startupStore = await LoadStoreAsync();

async Task<(long Total, long Archived)> CountSqliteReferenceTableAsync(string table)
{
    using var connection = await OpenSqliteConnectionAsync();
    using var cmd = connection.CreateCommand();
    cmd.CommandText = $"SELECT COUNT(*), COUNT(*) FILTER (WHERE archived = 1) FROM {table}";
    using var reader = await cmd.ExecuteReaderAsync();
    await reader.ReadAsync();
    return (reader.GetInt64(0), reader.GetInt64(1));
}
var (countryRefTotal, countryRefArchived) = await CountSqliteReferenceTableAsync("ngcp_country_reference");
var (currencyRefTotal, currencyRefArchived) = await CountSqliteReferenceTableAsync("ngcp_currency_reference");

// Printed loudly and unmissably on every startup: which exact files this
// process is reading/writing, and a one-line summary of what's already in
// them. This exists because "which ngcp-store.json is actually live" turned
// out to be genuinely ambiguous in practice — more than one copy of this
// project can exist on disk (re-extracted zips, old vs new folders), and a
// browser can easily be talking to a *different* backend process than the
// one whose terminal you're looking at. Rather than tracking that down by
// guesswork every time, the running process just says so, in full, right
// where you're already looking.
Console.WriteLine("============================================================");
Console.WriteLine($"NGCP ledger file (this process reads/writes exactly this path):");
Console.WriteLine($"  {ledgerPath}");
Console.WriteLine($"NGCP SQLite database (Country/Currency reference, Languages, Currency-Medusa links):");
Console.WriteLine($"  {sqlitePath}");
Console.WriteLine($"Countries in it right now: {startupStore.Countries.Count} ({string.Join(", ", startupStore.Countries.Select(c => c["iso2"]?.ToString() ?? "?"))})");
Console.WriteLine($"Country reference table: {countryRefTotal} entries ({countryRefArchived} archived)");
Console.WriteLine($"Currency reference table: {currencyRefTotal} entries ({currencyRefArchived} archived)");
Console.WriteLine($"Connections section present: {(startupStore.Connections != null ? "yes" : "no")}");
Console.WriteLine("If this doesn't match what you expect (missing countries, no Connections,");
Console.WriteLine("an old-looking file), a DIFFERENT backend process is likely still running");
Console.WriteLine("and answering your browser instead of this one — stop it first.");

// --- Startup self-test: BookingEngine connectivity ------------------------------------------------
// Added 2026-08-25 per explicit instruction ("I need you to use that route to actually test the
// connection ... in the program when I run it"), and retargeted 2026-09-17 when the Hapio connector
// was removed. Rather than relying only on the frontend's "Test connection" button or a manual curl,
// the backend itself makes one real authenticated call at startup with whatever base_url/api_token is
// sitting in Connections["bookingengine"], and prints the outcome in this same banner. So `dotnet run`
// alone answers "is the engine reachable with this token" - no browser tab, no separate terminal.
//
// GET /lounges?per_page=1 rather than /health, for the same reason the connection panel uses it:
// /health needs no token at all, so it would report a healthy connection for a wrong or revoked one.
// (Hapio's equivalent was GET /project. BookingEngine has no /project - the vendor singleton it came
// from was dropped - so pointing a Hapio-era client at this engine 404s for ever on a healthy server.)
if (startupStore.Connections?["bookingengine"] is JsonObject beStartupConn &&
    beStartupConn["base_url"]?.ToString() is { Length: > 0 } beStartupBaseUrl &&
    beStartupConn["api_token"]?.ToString() is { Length: > 0 } beStartupToken)
{
    if (TryBuildTarget(beStartupBaseUrl, "/lounges?per_page=1", out var beStartupTarget, out var beStartupBuildError))
    {
        try
        {
            var beStartupClient = app.Services.GetRequiredService<IHttpClientFactory>().CreateClient("bookingengine");
            using var beStartupRequest = new HttpRequestMessage(HttpMethod.Get, beStartupTarget);
            beStartupRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", beStartupToken);
            beStartupRequest.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            using var beStartupResponse = await beStartupClient.SendAsync(beStartupRequest);
            var beStartupText = await beStartupResponse.Content.ReadAsStringAsync();
            await LogApiCallAsync("BookingEngine startup test", "GET", beStartupTarget, null, (int)beStartupResponse.StatusCode, beStartupResponse.IsSuccessStatusCode, beStartupText);
            var beStartupPreview = beStartupText.Length > 200 ? beStartupText.Substring(0, 200) + "\u2026" : beStartupText;
            Console.WriteLine(beStartupResponse.IsSuccessStatusCode
                ? $"BookingEngine connectivity: OK - GET /lounges returned {(int)beStartupResponse.StatusCode}. {beStartupPreview}"
                : $"BookingEngine connectivity: FAILED - GET /lounges returned {(int)beStartupResponse.StatusCode} {beStartupResponse.ReasonPhrase}. {beStartupPreview}");
            // A 404 here is worth a hint, but NOT the obvious one: BookingEngine applies its /v1 with
            // UsePathBase, which routes a request whether or not the prefix is present, so
            // http://host:5099 and http://host:5099/v1 both work and a missing /v1 is never the cause.
            // (Hapio was different - its base URL genuinely had to carry /v1.) So a 404 on a host that
            // answers at all almost always means it is not a BookingEngine.
            if ((int)beStartupResponse.StatusCode == 404)
                Console.WriteLine($"  Hint: {beStartupBaseUrl} answered but has no /lounges. The /v1 prefix is optional on BookingEngine, so this is not a missing-/v1 problem - check that this host really is BookingEngine.");
        }
        catch (Exception beStartupEx)
        {
            await LogApiCallAsync("BookingEngine startup test", "GET", beStartupTarget, null, 0, false, $"(network error) {beStartupEx.Message}");
            Console.WriteLine($"BookingEngine connectivity: FAILED - network error reaching {beStartupTarget}: {beStartupEx.Message}");
        }
    }
    else
    {
        Console.WriteLine($"BookingEngine connectivity: SKIPPED - could not build a URL from the stored base_url ({beStartupBaseUrl}): {beStartupBuildError}");
    }
}
else
{
    Console.WriteLine("BookingEngine connectivity: SKIPPED - no base_url/api_token configured yet in Connections[\"bookingengine\"].");
}
Console.WriteLine("============================================================");

// =============================================================================
// 4d. Odoo → Medusa product sync (added 2026-11-17) — see OdooMedusaProductSync.cs
// =============================================================================
//
// Unlike every proxy above, this runs SERVER-SIDE on a schedule, so it uses the credentials stored in
// ngcp-store.json Connections (odoo.base_url/api_key/database, medusa.base_url/email/password) rather than
// a token held in the browser tab. It only ever READS from Odoo (search/read/search_read/fields_get/
// formatted_read_group) and writes to Medusa's Admin API.
var odooMedusaSync = new OdooMedusaSyncService(
    app.Services.GetRequiredService<IHttpClientFactory>(),
    sqliteConnectionString,
    async () => (await LoadStoreAsync()).Connections,
    (system, method, target, body, status, ok, response) => LogApiCallAsync(system, method, target, body, status, ok, response));
await odooMedusaSync.EnsureSchemaAsync();
odooMedusaSync.PushPort = ngcpPushPort;
app.Lifetime.ApplicationStarted.Register(() => odooMedusaSync.StartWorker(app.Lifetime.ApplicationStopping));

object SyncSettingsJson(OdooMedusaSyncSettings s) => new
{
    category_ids = s.CategoryIds,
    include_children = s.IncludeChildren,
    poll_minutes = s.PollMinutes,
    mirror_categories = s.MirrorCategories,
    sales_channel_ids = s.SalesChannelIds,
    webhook_enabled = s.WebhookEnabled,
    webhook_path = $"/api/sync/odoo-medusa/webhook/{s.WebhookSecret}",
    cursor = s.Cursor,
    change_source = s.ChangeSource,
    push_enabled = s.PushEnabled,
    expected_database = s.ExpectedDatabase,
    push_port = ngcpPushPort,
    push_path = NgcpPushPath,
    // Shown in the tab so it can be pasted into the Odoo outbox subscriber's Secret (HMAC key). Same secret as
    // the webhook URL; "New secret" rotates both.
    push_secret = s.WebhookSecret,
    last_full_at = s.LastFullAt,
};

app.MapGet("/api/sync/odoo-medusa/settings", async () => Results.Ok(SyncSettingsJson(await odooMedusaSync.GetSettingsAsync())));
app.MapPost("/api/sync/odoo-medusa/settings", async (JsonElement body) => Results.Ok(SyncSettingsJson(await odooMedusaSync.UpdateSettingsAsync(body))));
app.MapPost("/api/sync/odoo-medusa/settings/rotate-secret", async () => Results.Ok(SyncSettingsJson(await odooMedusaSync.RotateSecretAsync())));
app.MapPost("/api/sync/odoo-medusa/settings/reset-cursor", async () => { await odooMedusaSync.ResetCursorAsync(); return Results.Ok(SyncSettingsJson(await odooMedusaSync.GetSettingsAsync())); });

app.MapGet("/api/sync/odoo-medusa/status", () => Results.Ok(new
{
    running = odooMedusaSync.Current,
    history = odooMedusaSync.History,
    last_scheduled_run_at = odooMedusaSync.LastScheduledRunAt,
    webhook_received = odooMedusaSync.WebhookReceived,
    last_webhook_at = odooMedusaSync.LastWebhookAt,
}));

app.MapGet("/api/sync/odoo-medusa/test", async () => Results.Ok(await odooMedusaSync.TestConnectionsAsync()));

app.MapGet("/api/sync/odoo-medusa/categories", async () =>
{
    try { return Results.Ok(await odooMedusaSync.CategoriesAsync()); }
    catch (SyncUpstreamException e) { return Results.BadRequest(new { error = e.Message }); }
});

app.MapGet("/api/sync/odoo-medusa/products", async () => Results.Ok(await odooMedusaSync.ListProductStatesAsync()));
// Whole product detail: Odoo now, NGCP state + payload it would send, Medusa now, change history. Read-only.
app.MapGet("/api/sync/odoo-medusa/products/{odooId:int}", async (int odooId) => Results.Ok(await odooMedusaSync.ProductDetailAsync(odooId)));
// Remove a product from NGCP's list AND delete it in Medusa (soft delete). ?force=true is needed when it is
// still active and in scope in Odoo (it would come back at its next change / the next full reconcile).
app.MapDelete("/api/sync/odoo-medusa/products/{odooId:int}", async (int odooId, bool? force) =>
{
    var outcome = await odooMedusaSync.RemoveProductAsync(odooId, force == true);
    return Results.Json(outcome.Body, statusCode: outcome.Status);
});

// Receipts: every request received on the outbox endpoint, newest first.
app.MapGet("/api/sync/odoo-medusa/push-log", async (int? limit) => Results.Ok(await odooMedusaSync.ListPushLogAsync(limit ?? 50)));

// Inbox: every event accepted from the Odoo outbox and what NGCP did with it (per-event status, ADR §7.4).
app.MapGet("/api/sync/odoo-medusa/inbox", async (int? limit) => Results.Ok(await odooMedusaSync.ListInboxAsync(limit ?? 100)));
app.MapPost("/api/sync/odoo-medusa/inbox/requeue", async () => Results.Ok(new { requeued = await odooMedusaSync.RequeueInboxAsync() }));

// Odoo outbox, wire contract v1: verify the HMAC over the RAW body, store the events in the inbox, answer
// "accepted" per event at once; processing (Odoo read + Medusa) happens in the background worker.
// Reachable on the push port (see the top of this file) and on 5080.
app.MapPost(NgcpPushPath, async (HttpRequest request) =>
{
    using var reader = new StreamReader(request.Body, Encoding.UTF8);
    var raw = await reader.ReadToEndAsync();
    var signature = request.Headers["X-RU-Signature"].FirstOrDefault();
    var outcome = await odooMedusaSync.HandleOutboxV1Async(raw, signature, request.HttpContext.Connection.RemoteIpAddress?.ToString());
    return Results.Json(outcome.Body, statusCode: outcome.Status);
});

// Body: { kind: "full" | "incremental" | "ids", dryRun?: bool, force?: bool, ids?: [odoo template ids] }.
// Starts in the background and answers at once (a full sync can take minutes); poll /status for progress.
app.MapPost("/api/sync/odoo-medusa/run", (JsonElement body) =>
{
    var kind = body.TryGetProperty("kind", out var k) ? k.GetString() ?? "incremental" : "incremental";
    if (kind is not ("full" or "incremental" or "ids")) return Results.BadRequest(new { error = "kind must be full, incremental or ids" });
    var dry = body.TryGetProperty("dryRun", out var d) && d.ValueKind == JsonValueKind.True;
    var force = body.TryGetProperty("force", out var f) && f.ValueKind == JsonValueKind.True;
    List<int>? ids = null;
    if (body.TryGetProperty("ids", out var i) && i.ValueKind == JsonValueKind.Array)
        ids = i.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Number).Select(e => e.GetInt32()).Where(x => x > 0).ToList();
    if (kind == "ids" && (ids is null || ids.Count == 0)) return Results.BadRequest(new { error = "kind ids needs a non-empty ids array" });
    var run = odooMedusaSync.StartRun(kind, "manual", dry, force, ids);
    return run is null ? Results.Conflict(new { error = "A sync run is already in progress." }) : Results.Ok(run);
});

// Odoo "Send Webhook Notification" target. Answers immediately — Odoo waits at most 1 s and never retries,
// which is exactly why this is only a latency nudge and the scheduled job is the guarantee.
app.MapPost("/api/sync/odoo-medusa/webhook/{secret}", async (string secret, HttpRequest request) =>
{
    JsonElement body;
    try { body = (await JsonDocument.ParseAsync(request.Body)).RootElement.Clone(); }
    catch (JsonException) { return Results.BadRequest(new { error = "body must be JSON" }); }
    var (accepted, message) = await odooMedusaSync.AcceptWebhookAsync(secret, body);
    return accepted ? Results.Accepted(value: new { message }) : Results.NotFound(new { error = message });
});

// =============================================================================
// 4e. UC-S-60 — Simulator added to the fleet — see SimulatorFleet*.cs
// =============================================================================
//
// Re-implemented 2026-11-19 on "01. UC-S-60 - BPMN.md" + "UC-S-60 - Target Data Model.md" rev 2: resource +
// Simulator extension, lounge memberships and groups, lounges/floors/rooms, external_link, integration_outbox.
// Server-side, with the STORED Odoo connection; the /api/odoo/proxy allow-list is NOT widened.
var simulatorFleet = new SimulatorFleetService(
    app.Services.GetRequiredService<IHttpClientFactory>(),
    sqliteConnectionString,
    async () => (await LoadStoreAsync()).Connections,
    (system, method, target, body, status, ok, response) => LogApiCallAsync(system, method, target, body, status, ok, response));
await simulatorFleet.EnsureSchemaAsync();
await simulatorFleet.BackfillLoungeRefsAsync();
app.Lifetime.ApplicationStarted.Register(() => simulatorFleet.StartOutboxWorker(app.Lifetime.ApplicationStopping));

async Task<IResult> UcS60(Func<Task<IResult>> run)
{
    try { return await run(); }
    catch (SimulatorFleetService.InputException e) { return Results.BadRequest(new { error = e.Message }); }
    catch (SyncUpstreamException e) { return Results.BadRequest(new { error = e.Message }); }
}

// Steps 2–9
app.MapGet("/api/uc-s-60/candidates", (string? category) => UcS60(async () => Results.Ok(await simulatorFleet.CandidatesAsync(category))));
app.MapGet("/api/uc-s-60/fleet", () => UcS60(async () => Results.Ok(new
{
    worker_every_seconds = (int)SimulatorFleetService.WorkerEvery.TotalSeconds,
    fleet = await simulatorFleet.FleetAsync(),
})));
// Always 200 with the per-part state (step 9) unless the request itself is malformed.
app.MapPost("/api/uc-s-60/fleet", (JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.AddAsync(SimulatorFleetService.ParseInput(body)))));
app.MapGet("/api/uc-s-60/fleet/{id}/details", (string id) => UcS60(async () =>
    await simulatorFleet.DetailsAsync(id) is JsonObject d ? Results.Ok(d) : Results.NotFound(new { error = $"No fleet simulator {id}." })));
app.MapPost("/api/uc-s-60/fleet/{id}/inventory-retry", (string id) => UcS60(async () =>
{
    var r = await simulatorFleet.RetryNowAsync(id);
    return Results.Ok(new { inventory_saved = r.Part, odoo_after = r.After });
}));
// PoC reset only (not a UC-S-60 step).
app.MapDelete("/api/uc-s-60/fleet/{id}", (string id) => UcS60(async () =>
    await simulatorFleet.RemoveAsync(id) ? Results.Ok(new { removed = id }) : Results.NotFound(new { error = $"No fleet simulator {id}." })));

// Lounges, floors & rooms (lounge onboarding stand-in, so step 5 has rooms to choose from)
// Step 5: the selectable lounges with their active floors and rooms, read fresh from the database.
app.MapGet("/api/uc-s-60/selectable-lounges", () => UcS60(async () => Results.Ok(await simulatorFleet.SelectableLoungesAsync())));
app.MapGet("/api/uc-s-60/lounges", () => UcS60(async () => Results.Ok(await simulatorFleet.LoungesAsync())));
app.MapPost("/api/uc-s-60/lounges", (JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.CreateLoungeAsync(body))));
// Odoo has no "is a lounge" field: preview the candidate contacts, the operator ticks the real lounges, import those.
app.MapGet("/api/uc-s-60/lounges/import-preview", (string? category) => UcS60(async () => Results.Ok(await simulatorFleet.ImportPreviewAsync(category))));
app.MapPost("/api/uc-s-60/lounges/import-from-odoo", (string? category, JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.ImportFromOdooAsync(category, body))));
app.MapPut("/api/uc-s-60/lounges/{id}", (string id, JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.UpdateLoungeAsync(id, body))));
// Deleting a lounge also queues clearing its cross-reference in Odoo (res.partner.x_platform_reference).
app.MapDelete("/api/uc-s-60/lounges/{id}", (string id) => UcS60(async () => Results.Ok(await simulatorFleet.DeleteLoungeAsync(id))));
// Odoo write of a lounge's cross-reference tried again now (also works for a deleted lounge's clean-up, by outbox id).
app.MapPost("/api/uc-s-60/lounges/{id}/odoo-retry", (string id) => UcS60(async () => { var r = await simulatorFleet.RetryNowAsync(id); return Results.Ok(new { odoo = r.Part }); }));
app.MapPost("/api/uc-s-60/outbox/{id}/retry", (string id) => UcS60(async () => { var r = await simulatorFleet.RetryOutboxAsync(id); return Results.Ok(new { odoo = r.Part }); }));
app.MapPost("/api/uc-s-60/lounges/{id}/floors", (string id, JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.CreateFloorAsync(id, body))));
app.MapPost("/api/uc-s-60/lounges/{id}/rooms", (string id, JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.CreateRoomAsync(id, body))));
app.MapPut("/api/uc-s-60/floors/{id}", (string id, JsonElement body) => UcS60(async () => { await simulatorFleet.UpdateFloorOrRoomAsync("floor", id, body); return Results.Ok(new { id }); }));
app.MapPut("/api/uc-s-60/rooms/{id}", (string id, JsonElement body) => UcS60(async () => { await simulatorFleet.UpdateFloorOrRoomAsync("room", id, body); return Results.Ok(new { id }); }));
app.MapDelete("/api/uc-s-60/floors/{id}", (string id) => UcS60(async () => { await simulatorFleet.DeleteFloorOrRoomAsync("floor", id); return Results.Ok(new { removed = id }); }));
app.MapDelete("/api/uc-s-60/rooms/{id}", (string id) => UcS60(async () => { await simulatorFleet.DeleteFloorOrRoomAsync("room", id); return Results.Ok(new { removed = id }); }));
// Simulator colours (model §3.9): Odoo has no colour list (x_studio_color_1 is free text), so the distinct values are
// imported into ngcp_simulator_colour, tidied there, and step 5 picks from it.
app.MapGet("/api/uc-s-60/colours", () => UcS60(async () => Results.Ok(await simulatorFleet.ColoursAsync())));
app.MapPost("/api/uc-s-60/colours/import-from-odoo", (string? category) => UcS60(async () => Results.Ok(await simulatorFleet.ImportColoursFromOdooAsync(category))));
app.MapPost("/api/uc-s-60/colours", (JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.CreateColourAsync(body))));
app.MapPut("/api/uc-s-60/colours/{id}", (string id, JsonElement body) => UcS60(async () => Results.Ok(await simulatorFleet.UpdateColourAsync(id, body))));
app.MapPost("/api/uc-s-60/colours/{id}/merge-into/{targetId}", (string id, string targetId) => UcS60(async () => Results.Ok(await simulatorFleet.MergeColourAsync(id, targetId))));
app.MapDelete("/api/uc-s-60/colours/{id}", (string id) => UcS60(async () => { await simulatorFleet.DeleteColourAsync(id); return Results.Ok(new { removed = id }); }));
app.MapGet("/api/uc-s-60/partners", (string? q) => UcS60(async () => Results.Ok(await simulatorFleet.PartnersAsync(q))));

app.Urls.Add("http://localhost:5080");
if (ngcpPushPort > 0)
{
    app.Urls.Add($"http://0.0.0.0:{ngcpPushPort}");
    Console.WriteLine($"Odoo outbox endpoint (v1): http://<this PC>:{ngcpPushPort}{NgcpPushPath} (only route on that port; from Docker use host.docker.internal)");
}
app.Run();

// --- Request models ----------------------------------------------------------

record TokenRequest(string? BaseUrl, string? Username, string? Password, string? ClientId, string? ClientSecret, string? Scope);
record ProxyRequest(string? BaseUrl, string? Token, string? Method, string? Path, JsonElement? Body);

record MedusaTokenRequest(string? BaseUrl, string? Email, string? Password);
record MedusaProxyRequest(string? BaseUrl, string? Token, string? Method, string? Path, JsonElement? Body);
record MedusaStoreProxyRequest(string? BaseUrl, string? PublishableKey, string? Method, string? Path, JsonElement? Body);

// WOND's RPC-style protocol has no entity path + verb like Kumo/Medusa — just
// a method name (e.g. "getShops") appended to the host, plus optional query
// params. No Token field at all (see the WOND section above for why).
record WondProxyRequest(string? BaseUrl, string? Method, Dictionary<string, string>? Params);

// Hapio's REST proxy needs a Path (unlike WOND's bare method name) and a
// Token (unlike WOND's tokenless calls) — closest in shape to the Medusa
// proxy request above, just against a different upstream.

// BookingEngine's proxy takes exactly the same five fields as Hapio's — same static-Bearer shape,
// different upstream. A separate record rather than a shared one so the two proxies can diverge
// later without one silently changing the other's contract.
record BookingEngineProxyRequest(string? BaseUrl, string? Token, string? Method, string? Path, JsonElement? Body);

// TcposLabTillApi is GET-only, no auth, no method-name concept — just a base URL and one of its
// three fixed paths (see the "4b." section above for why this exists and what it is).
record TcposLabProxyRequest(string? BaseUrl, string? Path);

// Odoo JSON-2 (2026-09-15). Unlike every other proxy request record above, this one carries `Model` +
// `Method` rather than a `Path`: JSON-2 puts both into the URL (/json/2/<model>/<method>) and the
// backend builds that path itself, which is what makes the read-only method allow-list enforceable.
// `Database` is optional (X-Odoo-Database, omitted when blank). `Body` is the flat JSON object of
// named ORM parameters — `ids` and `context` are Odoo's two reserved keys inside it.
record OdooProxyRequest(string? BaseUrl, string? ApiKey, string? Database, string? Model, string? Method, JsonElement? Body);

class NgcpStore
{
    public List<JsonObject> Countries { get; set; } = new();
    public List<JsonObject> Lounges { get; set; } = new();
    // Kumo/Medusa sign-in credentials — see EnsureConnectionDefaults above
    // for why this always ends up populated (with placeholders, at worst)
    // rather than ever being genuinely null on a loaded store.
    public JsonObject? Connections { get; set; }
    // "Archived" reference-data ids — Currency/Vat/Region have no native
    // active/inactive flag in tcPOS (unlike Lounges, which are hidden from
    // the active picker via their own ledger `status` field, see
    // ngcpUpsertLounge). Same idea applied here: the real Kumo record is
    // left completely alone, this just tracks which ids the NGCP-side
    // management pages should hide from their "pick one" comboboxes.
    // Reversible any time (unarchive), and independent of hard delete (a
    // hard-deleted id simply stops resolving to a real record — no need to
    // also scrub it out of these lists, though the archive endpoint does
    // that as routine cleanup).
    public List<int> ArchivedCurrencyIds { get; set; } = new();
    public List<int> ArchivedVatIds { get; set; } = new();
    public List<int> ArchivedRegionIds { get; set; } = new();
    public List<int> ArchivedVisibilityCriteriaIds { get; set; } = new();
    public List<int> ArchivedShopOwnerIds { get; set; } = new();
    public List<int> ArchivedShopTypeIds { get; set; } = new();
    public List<int> ArchivedLocationIds { get; set; } = new();
    public List<int> ArchivedShopIds { get; set; } = new();
    public List<int> ArchivedArticleIds { get; set; } = new();
    // Added 2026-08-26 alongside VouchersManagerPage.jsx (new — see "voucher" below). While wiring that
    // page up, ArchivedPricelevelIds/ArchivedSubsidyIds were found MISSING here even though
    // PricelevelsManagerPage.jsx/SubsidiesManagerPage.jsx already call ngcpSetArchived("pricelevel"/
    // "subsidies", ...) — those two pages' own Archive/Unarchive buttons have been silently failing
    // (backend 400 "Unknown entity", swallowed by the frontend's fire-and-forget call) since they were
    // built; fixed here as a real bug, not new scope creep.
    public List<int> ArchivedPricelevelIds { get; set; } = new();
    public List<int> ArchivedSubsidyIds { get; set; } = new();
    public List<int> ArchivedVoucherIds { get; set; } = new();
    // Region↔Medusa links — see "--- Region↔Medusa links ---" below. Keyed by
    // the raw Kumo Region `Id` (via each entry's own "kumo_region_id" field),
    // not iso2 like Countries above, so it can cover every Region in the
    // hierarchy, not just top-level countries.
    public List<JsonObject> RegionMedusaLinks { get; set; } = new();
    // CountryReference, CurrencyReference, Languages, and Currency↔Medusa links used to live here
    // too (the last one under the wire key "Currency_tcPOS-Medusa_Links", renamed from
    // "CurrencyMedusaLinks" by a one-time migration) — all four moved to ngcp-store.sqlite3 (see
    // "--- NGCP SQLite database ---" near the top of this file) since they're genuinely
    // reference/lookup tables rather than free-form records like everything else in this class.
    // EnsureSqliteReferenceDataAsync imports whatever an old ngcp-store.json still has for them,
    // once, before stripping these keys back out — nothing declared here reads them anymore.
}

// [JsonPropertyName] pins these to PascalCase on the wire regardless of the
// ambient camelCase naming policy ASP.NET Core's minimal APIs apply by
// default (JsonSerializerDefaults.Web) to Results.Ok(somePoco) — everything
// else this app hands back to the frontend is either a JsonObject/JsonElement
// (Kumo/Medusa passthrough, Countries ledger — casing is whatever was
// already in the JSON, untouched by any naming policy) or an anonymous type
// whose C# property names already happen to be lower-case (the /archived
// endpoints). This is the first plain POCO with PascalCase properties this
// app serializes straight to the frontend, so without this attribute it
// would silently come out as numericCode/alpha2/name/archived instead of
// matching the PascalCase every other entity's fields use on the frontend
// (row.Code, row.Description, ...).
class CountryRefEntry
{
    [JsonPropertyName("NumericCode")]
    public string NumericCode { get; set; } = "";
    [JsonPropertyName("Alpha2")]
    public string Alpha2 { get; set; } = "";
    [JsonPropertyName("Name")]
    public string Name { get; set; } = "";
    [JsonPropertyName("Archived")]
    public bool Archived { get; set; }
    // Plain admin-set flags, independent of Archived and of each other — see
    // POST /api/ngcp/country-reference/available-in-medusa|available-in-tcpos.
    [JsonPropertyName("AvailableInMedusa")]
    public bool AvailableInMedusa { get; set; }
    [JsonPropertyName("AvailableInTcpos")]
    public bool AvailableInTcpos { get; set; }
}

// Same PascalCase-pinning rationale as CountryRefEntry above. Code is the ISO 4217 alphabetic
// code (e.g. "EUR") and is this entry's natural key (see ImportOrSeedCurrencyReferenceAsync); Decimals
// is the official ISO "minor unit" digit count — the whole reason this table exists is to be a
// trustworthy source for that field, since Medusa's own currency catalog has been confirmed to get
// it wrong for 21 real-world codes (decimal_digits: 0 where ISO says 2).
class CurrencyRefEntry
{
    [JsonPropertyName("Code")]
    public string Code { get; set; } = "";
    [JsonPropertyName("Name")]
    public string Name { get; set; } = "";
    [JsonPropertyName("Decimals")]
    public int Decimals { get; set; }
    [JsonPropertyName("Archived")]
    public bool Archived { get; set; }
    // Plain admin/sync-set flags, independent of Archived and of each other — see
    // POST /api/ngcp/currency-reference/available-in-medusa|available-in-tcpos.
    [JsonPropertyName("AvailableInMedusa")]
    public bool AvailableInMedusa { get; set; }
    [JsonPropertyName("AvailableInTcpos")]
    public bool AvailableInTcpos { get; set; }
    // The Medusa currency code (almost always just Code.ToLower(), but recorded explicitly rather
    // than re-derived — see EnsureSqliteSchemaAsync's comment on these columns) and the Kumo-assigned
    // internal tcPOS Currency Id this row resolved to, once AvailableInMedusa/AvailableInTcpos is
    // true. Both null until then.
    [JsonPropertyName("MedusaCode")]
    public string? MedusaCode { get; set; }
    [JsonPropertyName("TcposCurrencyId")]
    public int? TcposCurrencyId { get; set; }
    // The second Medusa "stage" (added 2026-08-21) — AvailableInMedusa means the currency exists in
    // Medusa's permanent Currency Module catalog; this means it's CURRENTLY in the Store's
    // supported_currencies, i.e. actually usable for checkout right now. Independently reversible (a
    // "delete" only ever clears this, never AvailableInMedusa/MedusaCode) — see
    // POST /api/ngcp/currency-reference/medusa-store-assignment.
    [JsonPropertyName("MedusaAssignedToStore")]
    public bool MedusaAssignedToStore { get; set; }
}

// Same PascalCase-pinning rationale as CountryRefEntry above. Backs GET
// /api/ngcp/tcpos-known-countries — see TcposKnownCountriesSeedData for what this data actually is
// and the open question to tcPOS/Zucchetti support it's standing in for. No Archived/other flags —
// this migration only moves the plain (numeric code, name) pairs server-side.
class TcposKnownCountryEntry
{
    [JsonPropertyName("NumericCode")]
    public string NumericCode { get; set; } = "";
    [JsonPropertyName("Name")]
    public string Name { get; set; } = "";
}

// Same shape/rationale as TcposKnownCountryEntry above, own class per this file's one-DTO-per-endpoint
// convention. Backs GET /api/ngcp/region-state-required-countries — see
// RegionStateRequiredCountriesSeedData for what this data is and its source in the real manual.
class RegionStateRequiredCountryEntry
{
    [JsonPropertyName("NumericCode")]
    public string NumericCode { get; set; } = "";
    [JsonPropertyName("Name")]
    public string Name { get; set; } = "";
}

// Names/Enabled/Main are exactly the rows visible in a screenshot of the
// real Admin's own "System parameters definition > Other parameters >
// Languages" grid: only Čeština/Dansk/Deutsch/English ticked Enabled,
// English alone ticked Main; everything else (17 more rows) unticked.
//
// `KumoLanguageId` — the numeric id every `Lan<Entity>` translation table
// actually stores rows under, which the real Admin grid never shows at all —
// is now filled in for all 29 rows, confirmed two different ways:
//   1. A direct SQL Server query against this installation's own database
//      (`system_languages`, the real master table backing this grid — no
//      such entity exists in the Kumo REST API, confirmed by inspecting a
//      full schema dump) returned every `language_id` actually configured
//      here.
//   2. Each id was then matched to a specific language by opening the real
//      Admin's own Language picker one row at a time and reading off the
//      language's own name in its own script (e.g. "繁体中文", "العربية",
//      "Čeština") next to the id — not guessed from the number, deliberately:
//      the ids have no discernible pattern (e.g. Čeština=25459 and
//      Dansk=25707 are nowhere near each other; Español=25971 and
//      Eesti=25972 are one apart; the Chinese Traditional id, 8022132, is
//      wildly out of range from everything else). This is also how the two
//      ids this project had previously *guessed* at and already written into
//      live `LanPricelevels` rows (25459 "CE Main pricelevel", 25707 "DA
//      Main pricelevel") got independently confirmed correct after the fact
//      — sheer luck, not something to rely on again.
//
// This class only supplies the seed values — ImportOrSeedLanguagesAsync (near the top of this
// file) is what actually seeds a brand-new ngcp_language table from `All`, or backfills
// KumoLanguageId by name onto a table that already has rows, without ever touching that row's
// admin-set Enabled/Main or wiping/re-adding anything.
static class LanguageSeedData
{
    public static readonly (string Name, bool Enabled, bool Main, int KumoLanguageId)[] All = new (string, bool, bool, int)[]
    {
        ("Čeština", true, false, 25459),
        ("Dansk", true, false, 25707),
        ("Deutsch", true, false, 25701),
        ("English", true, true, 25966),
        ("Eesti", false, false, 25972),
        ("Español", false, false, 25971),
        ("Français", false, false, 26226),
        ("Hrvatski", false, false, 26738),
        ("Italiano", false, false, 26996),
        ("Magyar", false, false, 26741),
        ("Nederlands", false, false, 28268),
        ("Norsk", false, false, 28271),
        ("Polski", false, false, 28780),
        ("Português", false, false, 28788),
        ("Suomi", false, false, 26217),
        ("Română", false, false, 29295),
        ("Русский язык", false, false, 29301),
        ("Svenska", false, false, 29541),
        ("Slovenščina", false, false, 29545),
        ("ไทย", false, false, 29800),
        ("Türkçe", false, false, 29810),
        ("Українська", false, false, 30049),
        ("简体中文", false, false, 31336),
        ("繁体中文", false, false, 8022132),
        ("日本語", false, false, 27248),
        ("हिन्दी", false, false, 26729),
        ("العربية", false, false, 24946),
        ("Български", false, false, 25191),
        ("Ελληνικά", false, false, 25964),
    };

    // Seed()/ReconcileKumoLanguageIds() used to live here — building JsonObject rows for a
    // JSON-backed store. Both are gone now that Languages lives in ngcp-store.sqlite3;
    // ImportOrSeedLanguagesAsync (near the top of this file) does the equivalent seeding/backfill
    // directly in SQL against `All` above instead.
}

// The full ISO 3166-1 officially-assigned list (249 entries: numeric code,
// lower-case alpha-2, English short name) as of this writing, sourced from
// the UNSD/ISO 3166-1 standard. A handful of entries use a shorter common
// name in place of the formal ISO long form so this reads naturally in a
// picker (e.g. "United States" not "United States of America", "Russia" not
// "Russian Federation", "Turkey" not "Türkiye") — the NumericCode/Alpha2
// pair is still exactly what the standard defines, only Name is adjusted.
static class CountryReferenceSeedData
{
    public static readonly (string NumericCode, string Alpha2, string Name)[] All = new (string, string, string)[]
    {
        ("004", "af", "Afghanistan"),
        ("008", "al", "Albania"),
        ("012", "dz", "Algeria"),
        ("016", "as", "American Samoa"),
        ("020", "ad", "Andorra"),
        ("024", "ao", "Angola"),
        ("660", "ai", "Anguilla"),
        ("010", "aq", "Antarctica"),
        ("028", "ag", "Antigua and Barbuda"),
        ("032", "ar", "Argentina"),
        ("051", "am", "Armenia"),
        ("533", "aw", "Aruba"),
        ("036", "au", "Australia"),
        ("040", "at", "Austria"),
        ("031", "az", "Azerbaijan"),
        ("044", "bs", "Bahamas"),
        ("048", "bh", "Bahrain"),
        ("050", "bd", "Bangladesh"),
        ("052", "bb", "Barbados"),
        ("112", "by", "Belarus"),
        ("056", "be", "Belgium"),
        ("084", "bz", "Belize"),
        ("204", "bj", "Benin"),
        ("060", "bm", "Bermuda"),
        ("064", "bt", "Bhutan"),
        ("068", "bo", "Bolivia"),
        ("535", "bq", "Bonaire, Sint Eustatius and Saba"),
        ("070", "ba", "Bosnia and Herzegovina"),
        ("072", "bw", "Botswana"),
        ("074", "bv", "Bouvet Island"),
        ("076", "br", "Brazil"),
        ("086", "io", "British Indian Ocean Territory"),
        ("092", "vg", "British Virgin Islands"),
        ("096", "bn", "Brunei"),
        ("100", "bg", "Bulgaria"),
        ("854", "bf", "Burkina Faso"),
        ("108", "bi", "Burundi"),
        ("132", "cv", "Cabo Verde"),
        ("116", "kh", "Cambodia"),
        ("120", "cm", "Cameroon"),
        ("124", "ca", "Canada"),
        ("136", "ky", "Cayman Islands"),
        ("140", "cf", "Central African Republic"),
        ("148", "td", "Chad"),
        ("152", "cl", "Chile"),
        ("156", "cn", "China"),
        ("162", "cx", "Christmas Island"),
        ("166", "cc", "Cocos (Keeling) Islands"),
        ("170", "co", "Colombia"),
        ("174", "km", "Comoros"),
        ("178", "cg", "Congo"),
        ("184", "ck", "Cook Islands"),
        ("188", "cr", "Costa Rica"),
        ("191", "hr", "Croatia"),
        ("192", "cu", "Cuba"),
        ("531", "cw", "Curaçao"),
        ("196", "cy", "Cyprus"),
        ("203", "cz", "Czechia"),
        ("384", "ci", "Côte d'Ivoire"),
        ("180", "cd", "DR Congo"),
        ("208", "dk", "Denmark"),
        ("262", "dj", "Djibouti"),
        ("212", "dm", "Dominica"),
        ("214", "do", "Dominican Republic"),
        ("218", "ec", "Ecuador"),
        ("818", "eg", "Egypt"),
        ("222", "sv", "El Salvador"),
        ("226", "gq", "Equatorial Guinea"),
        ("232", "er", "Eritrea"),
        ("233", "ee", "Estonia"),
        ("748", "sz", "Eswatini"),
        ("231", "et", "Ethiopia"),
        ("238", "fk", "Falkland Islands"),
        ("234", "fo", "Faroe Islands"),
        ("242", "fj", "Fiji"),
        ("246", "fi", "Finland"),
        ("250", "fr", "France"),
        ("254", "gf", "French Guiana"),
        ("258", "pf", "French Polynesia"),
        ("260", "tf", "French Southern Territories"),
        ("266", "ga", "Gabon"),
        ("270", "gm", "Gambia"),
        ("268", "ge", "Georgia"),
        ("276", "de", "Germany"),
        ("288", "gh", "Ghana"),
        ("292", "gi", "Gibraltar"),
        ("300", "gr", "Greece"),
        ("304", "gl", "Greenland"),
        ("308", "gd", "Grenada"),
        ("312", "gp", "Guadeloupe"),
        ("316", "gu", "Guam"),
        ("320", "gt", "Guatemala"),
        ("831", "gg", "Guernsey"),
        ("324", "gn", "Guinea"),
        ("624", "gw", "Guinea-Bissau"),
        ("328", "gy", "Guyana"),
        ("332", "ht", "Haiti"),
        ("334", "hm", "Heard Island and McDonald Islands"),
        ("340", "hn", "Honduras"),
        ("344", "hk", "Hong Kong"),
        ("348", "hu", "Hungary"),
        ("352", "is", "Iceland"),
        ("356", "in", "India"),
        ("360", "id", "Indonesia"),
        ("364", "ir", "Iran"),
        ("368", "iq", "Iraq"),
        ("372", "ie", "Ireland"),
        ("833", "im", "Isle of Man"),
        ("376", "il", "Israel"),
        ("380", "it", "Italy"),
        ("388", "jm", "Jamaica"),
        ("392", "jp", "Japan"),
        ("832", "je", "Jersey"),
        ("400", "jo", "Jordan"),
        ("398", "kz", "Kazakhstan"),
        ("404", "ke", "Kenya"),
        ("296", "ki", "Kiribati"),
        ("414", "kw", "Kuwait"),
        ("417", "kg", "Kyrgyzstan"),
        ("418", "la", "Laos"),
        ("428", "lv", "Latvia"),
        ("422", "lb", "Lebanon"),
        ("426", "ls", "Lesotho"),
        ("430", "lr", "Liberia"),
        ("434", "ly", "Libya"),
        ("438", "li", "Liechtenstein"),
        ("440", "lt", "Lithuania"),
        ("442", "lu", "Luxembourg"),
        ("446", "mo", "Macau"),
        ("450", "mg", "Madagascar"),
        ("454", "mw", "Malawi"),
        ("458", "my", "Malaysia"),
        ("462", "mv", "Maldives"),
        ("466", "ml", "Mali"),
        ("470", "mt", "Malta"),
        ("584", "mh", "Marshall Islands"),
        ("474", "mq", "Martinique"),
        ("478", "mr", "Mauritania"),
        ("480", "mu", "Mauritius"),
        ("175", "yt", "Mayotte"),
        ("484", "mx", "Mexico"),
        ("583", "fm", "Micronesia"),
        ("498", "md", "Moldova"),
        ("492", "mc", "Monaco"),
        ("496", "mn", "Mongolia"),
        ("499", "me", "Montenegro"),
        ("500", "ms", "Montserrat"),
        ("504", "ma", "Morocco"),
        ("508", "mz", "Mozambique"),
        ("104", "mm", "Myanmar"),
        ("516", "na", "Namibia"),
        ("520", "nr", "Nauru"),
        ("524", "np", "Nepal"),
        ("528", "nl", "Netherlands"),
        ("540", "nc", "New Caledonia"),
        ("554", "nz", "New Zealand"),
        ("558", "ni", "Nicaragua"),
        ("562", "ne", "Niger"),
        ("566", "ng", "Nigeria"),
        ("570", "nu", "Niue"),
        ("574", "nf", "Norfolk Island"),
        ("408", "kp", "North Korea"),
        ("807", "mk", "North Macedonia"),
        ("580", "mp", "Northern Mariana Islands"),
        ("578", "no", "Norway"),
        ("512", "om", "Oman"),
        ("586", "pk", "Pakistan"),
        ("585", "pw", "Palau"),
        ("275", "ps", "Palestine"),
        ("591", "pa", "Panama"),
        ("598", "pg", "Papua New Guinea"),
        ("600", "py", "Paraguay"),
        ("604", "pe", "Peru"),
        ("608", "ph", "Philippines"),
        ("612", "pn", "Pitcairn"),
        ("616", "pl", "Poland"),
        ("620", "pt", "Portugal"),
        ("630", "pr", "Puerto Rico"),
        ("634", "qa", "Qatar"),
        ("642", "ro", "Romania"),
        ("643", "ru", "Russia"),
        ("646", "rw", "Rwanda"),
        ("638", "re", "Réunion"),
        ("652", "bl", "Saint Barthélemy"),
        ("654", "sh", "Saint Helena, Ascension and Tristan da Cunha"),
        ("659", "kn", "Saint Kitts and Nevis"),
        ("662", "lc", "Saint Lucia"),
        ("663", "mf", "Saint Martin (French part)"),
        ("666", "pm", "Saint Pierre and Miquelon"),
        ("670", "vc", "Saint Vincent and the Grenadines"),
        ("882", "ws", "Samoa"),
        ("674", "sm", "San Marino"),
        ("678", "st", "Sao Tome and Principe"),
        ("682", "sa", "Saudi Arabia"),
        ("686", "sn", "Senegal"),
        ("688", "rs", "Serbia"),
        ("690", "sc", "Seychelles"),
        ("694", "sl", "Sierra Leone"),
        ("702", "sg", "Singapore"),
        ("534", "sx", "Sint Maarten (Dutch part)"),
        ("703", "sk", "Slovakia"),
        ("705", "si", "Slovenia"),
        ("090", "sb", "Solomon Islands"),
        ("706", "so", "Somalia"),
        ("710", "za", "South Africa"),
        ("239", "gs", "South Georgia and the South Sandwich Islands"),
        ("410", "kr", "South Korea"),
        ("728", "ss", "South Sudan"),
        ("724", "es", "Spain"),
        ("144", "lk", "Sri Lanka"),
        ("729", "sd", "Sudan"),
        ("740", "sr", "Suriname"),
        ("744", "sj", "Svalbard and Jan Mayen"),
        ("752", "se", "Sweden"),
        ("756", "ch", "Switzerland"),
        ("760", "sy", "Syria"),
        ("158", "tw", "Taiwan"),
        ("762", "tj", "Tajikistan"),
        ("834", "tz", "Tanzania"),
        ("764", "th", "Thailand"),
        ("626", "tl", "Timor-Leste"),
        ("768", "tg", "Togo"),
        ("772", "tk", "Tokelau"),
        ("776", "to", "Tonga"),
        ("780", "tt", "Trinidad and Tobago"),
        ("788", "tn", "Tunisia"),
        ("792", "tr", "Turkey"),
        ("795", "tm", "Turkmenistan"),
        ("796", "tc", "Turks and Caicos Islands"),
        ("798", "tv", "Tuvalu"),
        ("850", "vi", "U.S. Virgin Islands"),
        ("800", "ug", "Uganda"),
        ("804", "ua", "Ukraine"),
        ("784", "ae", "United Arab Emirates"),
        ("826", "gb", "United Kingdom"),
        ("840", "us", "United States"),
        ("581", "um", "United States Minor Outlying Islands"),
        ("858", "uy", "Uruguay"),
        ("860", "uz", "Uzbekistan"),
        ("548", "vu", "Vanuatu"),
        ("336", "va", "Vatican City"),
        ("862", "ve", "Venezuela"),
        ("704", "vn", "Vietnam"),
        ("876", "wf", "Wallis and Futuna"),
        ("732", "eh", "Western Sahara"),
        ("887", "ye", "Yemen"),
        ("894", "zm", "Zambia"),
        ("716", "zw", "Zimbabwe"),
        ("248", "ax", "Åland Islands"),
    };
}

// Racing Unleashed's tcPOS deployment only actually uses this fixed set of countries — migrated
// 2026-08-21 from a hardcoded frontend array (constants.js's TCPOS_KNOWN_COUNTRY_CODES) into this
// table, so the backend owns it the same way it owns every other reference table in this file.
//
// THIS LIST IS MANUAL. It is NOT derived from any live tcPOS/Kumo API call — Kumo's swagger
// (kumo_api_reference_full_v2.md) has no entity that lists "the countries tcPOS knows about" or
// "the countries this deployment supports"; the only place a country appears in tcPOS at all is a
// Region's numeric `Country` field, and a Region only exists for a country Racing Unleashed has
// already built one for, so reading Regions back would tell you what's already in use, not what
// tcPOS *could* support. What this list actually is: a transcription of the real tcPOS Admin's
// "Main parameters" Country dropdown (Admin > System > System parameters, see
// SystemParametersPage.jsx) from a screenshot of that exact picker, one entry at a time — the same
// "no live source, so hand-curate and flag it" treatment SystemParametersPage.jsx's own
// DIETARY_LIST_OPTIONS comment describes for a similar case.
//
// OPEN QUESTION FOR tcPOS/ZUCCHETTI SUPPORT (unresolved as of this writing):
//   1. Is there any API, export, or admin screen that returns tcPOS's own full list of "known" /
//      supported countries programmatically, rather than relying on a manually-transcribed
//      screenshot of one dropdown?
//   2. If Racing Unleashed ever needs a country added that isn't in this list yet, what's the actual
//      process on tcPOS's side to add it — a config change Racing Unleashed can make directly, a
//      request to Zucchetti, a version upgrade, or something else — and would this table then need
//      to be updated by hand to match, or could it be kept in sync automatically?
// Until answered, treat this table as a snapshot of what's confirmed to work today (43 countries),
// not a complete or self-maintaining list — and revisit both this comment and the seed data below
// if/when tcPOS support answers either question.
static class TcposKnownCountriesSeedData
{
    public static readonly (string NumericCode, string Name)[] All = new (string, string)[]
    {
        ("032", "Argentina"),
        ("040", "Austria"),
        ("036", "Australia"),
        ("056", "Belgium"),
        ("100", "Bulgaria"),
        ("068", "Bolivia"),
        ("076", "Brazil"),
        ("124", "Canada"),
        ("756", "Switzerland"),
        ("152", "Chile"),
        ("156", "China"),
        ("170", "Colombia"),
        ("203", "Czech Republic"),
        ("276", "Germany"),
        ("208", "Denmark"),
        ("218", "Ecuador"),
        ("724", "Spain"),
        ("246", "Finland"),
        ("250", "France"),
        ("826", "United Kingdom"),
        ("348", "Hungary"),
        ("380", "Italy"),
        ("392", "Japan"),
        ("442", "Luxembourg"),
        ("492", "Monaco"),
        ("484", "Mexico"),
        ("528", "Netherlands"),
        ("578", "Norway"),
        ("591", "Panama"),
        ("608", "Philippines"),
        ("616", "Poland"),
        ("630", "Puerto Rico"),
        ("620", "Portugal"),
        ("642", "Romania"),
        ("682", "Saudi Arabia"),
        ("752", "Sweden"),
        ("702", "Singapore"),
        ("705", "Slovenia"),
        ("222", "El Salvador"),
        ("764", "Thailand"),
        ("840", "United States"),
        ("862", "Venezuela"),
        ("704", "Vietnam"),
    };
}

// Sourced directly from TCPOS.net_UserManual_V8.2.1.pdf, "The Admin module", p.1221 — the "State"
// field definition under ADMIN > Environment > Regions > Regional parameters override: "the
// Countries that have also a differentiation at State/Region level are:" followed by exactly these
// four (the manual also lists each country's own state/province/department codes underneath, not
// reproduced here — this table only needs to answer "does this country need the State field at
// all", not enumerate the individual states). Confirmed closed list — the manual names France,
// USA, Canada, and Brazil and nothing else. See ImportOrSeedRegionStateRequiredCountriesAsync's own
// comment for why this is a different set from GST_COUNTRY_CODES.
//
// ⚠ UNCONFIRMED / CONFLICTING SOURCE, found 2026-08-23: the live tcPOS database's own column
// comment (SQL Server extended property MS_Description) on `regions.state` reads "The state code
// used in this region. Available in US only" — it names only the US, contradicting this manual
// quote's inclusion of France/Canada/Brazil. Separately, `region_taxes`'s own table comment says
// "Used only in US" too, contradicting the manual's US/Canada/Singapore claim for GST_COUNTRY_CODES.
// Also worth noting: `article_vat_overrides` carries the same legacy `country`/`state` columns as
// `regions`, but its own column comments flag them "Obsolete, replaced by region_id" — and that
// table already has a `region_id NOT NULL` column doing the real work, while the current
// `region_taxes`/`region_tax_overrides` tables only join on `region_id`, with no country/state
// columns at all. Net read: the Region hierarchy (OwnerRegionId), not raw State values, looks to be
// tcPOS's actual current mechanism — State may be a field the product is deprecating, not
// expanding. Manual vs. DB-comment: which is right/current is unresolved without a live test or a
// direct answer from Zucchetti support — this seed data keeps the manual's four-country list
// (broader assumption) so the field is available at least where it's needed, but the UI now
// surfaces this conflict rather than presenting either source as settled fact.
static class RegionStateRequiredCountriesSeedData
{
    public static readonly (string NumericCode, string Name)[] All = new (string, string)[]
    {
        ("250", "France"),         // departments: Métropole, Corse, Martinique, Réunion, Guadeloupe, Guyane
        ("840", "United States"),  // 50 states + DC + territories (AS, GU, MP, PR, UM, VI)
        ("124", "Canada"),         // provinces/territories
        ("076", "Brazil"),         // 26 federal states + Distrito Federal
    };
}

// The ISO 4217 "List One" active-currency set (165 entries: alphabetic code, English currency
// name, official minor-unit digit count) as of the 2026-01-01 publication of the user's own
// Resources/ISO Currency Codes.xlsx reference file — see the comparison performed against Medusa's
// live currency catalog (124 entries, 116 overlapping, 8 retired-per-ISO codes Medusa still
// carries, 49 ISO-active codes Medusa does not carry at all, 21 decimal-digit mismatches) that
// confirmed this file, not Medusa, should be the source of truth for Code/Name/Decimals here.
// Symbol and any Medusa-specific rounding are deliberately NOT part of this table — those come
// from Medusa's own catalog (best-effort, at currency-creation time only) since Medusa has no
// canonical "decimal count" data worth trusting, only a symbol/rounding worth borrowing.
static class CurrencyReferenceSeedData
{
    public static readonly (string Code, string Name, int Decimals)[] All = new (string, string, int)[]
    {
        ("AED", "UAE Dirham", 2),
        ("AFN", "Afghani", 2),
        ("ALL", "Lek", 2),
        ("AMD", "Armenian Dram", 2),
        ("AOA", "Kwanza", 2),
        ("ARS", "Argentine Peso", 2),
        ("AUD", "Australian Dollar", 2),
        ("AWG", "Aruban Florin", 2),
        ("AZN", "Azerbaijan Manat", 2),
        ("BAM", "Convertible Mark", 2),
        ("BBD", "Barbados Dollar", 2),
        ("BDT", "Taka", 2),
        ("BHD", "Bahraini Dinar", 3),
        ("BIF", "Burundi Franc", 0),
        ("BMD", "Bermudian Dollar", 2),
        ("BND", "Brunei Dollar", 2),
        ("BOB", "Boliviano", 2),
        ("BOV", "Mvdol", 2),
        ("BRL", "Brazilian Real", 2),
        ("BSD", "Bahamian Dollar", 2),
        ("BTN", "Ngultrum", 2),
        ("BWP", "Pula", 2),
        ("BYN", "Belarusian Ruble", 2),
        ("BZD", "Belize Dollar", 2),
        ("CAD", "Canadian Dollar", 2),
        ("CDF", "Congolese Franc", 2),
        ("CHE", "WIR Euro", 2),
        ("CHF", "Swiss Franc", 2),
        ("CHW", "WIR Franc", 2),
        ("CLF", "Unidad de Fomento", 4),
        ("CLP", "Chilean Peso", 0),
        ("CNY", "Yuan Renminbi", 2),
        ("COP", "Colombian Peso", 2),
        ("COU", "Unidad de Valor Real", 2),
        ("CRC", "Costa Rican Colon", 2),
        ("CUP", "Cuban Peso", 2),
        ("CVE", "Cabo Verde Escudo", 2),
        ("CZK", "Czech Koruna", 2),
        ("DJF", "Djibouti Franc", 0),
        ("DKK", "Danish Krone", 2),
        ("DOP", "Dominican Peso", 2),
        ("DZD", "Algerian Dinar", 2),
        ("EGP", "Egyptian Pound", 2),
        ("ERN", "Nakfa", 2),
        ("ETB", "Ethiopian Birr", 2),
        ("EUR", "Euro", 2),
        ("FJD", "Fiji Dollar", 2),
        ("FKP", "Falkland Islands Pound", 2),
        ("GBP", "Pound Sterling", 2),
        ("GEL", "Lari", 2),
        ("GHS", "Ghana Cedi", 2),
        ("GIP", "Gibraltar Pound", 2),
        ("GMD", "Dalasi", 2),
        ("GNF", "Guinean Franc", 0),
        ("GTQ", "Quetzal", 2),
        ("GYD", "Guyana Dollar", 2),
        ("HKD", "Hong Kong Dollar", 2),
        ("HNL", "Lempira", 2),
        ("HTG", "Gourde", 2),
        ("HUF", "Forint", 2),
        ("IDR", "Rupiah", 2),
        ("ILS", "New Israeli Sheqel", 2),
        ("INR", "Indian Rupee", 2),
        ("IQD", "Iraqi Dinar", 3),
        ("IRR", "Iranian Rial", 2),
        ("ISK", "Iceland Krona", 0),
        ("JMD", "Jamaican Dollar", 2),
        ("JOD", "Jordanian Dinar", 3),
        ("JPY", "Yen", 0),
        ("KES", "Kenyan Shilling", 2),
        ("KGS", "Som", 2),
        ("KHR", "Riel", 2),
        ("KMF", "Comorian Franc", 0),
        ("KPW", "North Korean Won", 2),
        ("KRW", "Won", 0),
        ("KWD", "Kuwaiti Dinar", 3),
        ("KYD", "Cayman Islands Dollar", 2),
        ("KZT", "Tenge", 2),
        ("LAK", "Lao Kip", 2),
        ("LBP", "Lebanese Pound", 2),
        ("LKR", "Sri Lanka Rupee", 2),
        ("LRD", "Liberian Dollar", 2),
        ("LSL", "Loti", 2),
        ("LYD", "Libyan Dinar", 3),
        ("MAD", "Moroccan Dirham", 2),
        ("MDL", "Moldovan Leu", 2),
        ("MGA", "Malagasy Ariary", 2),
        ("MKD", "Denar", 2),
        ("MMK", "Kyat", 2),
        ("MNT", "Tugrik", 2),
        ("MOP", "Pataca", 2),
        ("MRU", "Ouguiya", 2),
        ("MUR", "Mauritius Rupee", 2),
        ("MVR", "Rufiyaa", 2),
        ("MWK", "Malawi Kwacha", 2),
        ("MXN", "Mexican Peso", 2),
        ("MXV", "Mexican Unidad de Inversion (UDI)", 2),
        ("MYR", "Malaysian Ringgit", 2),
        ("MZN", "Mozambique Metical", 2),
        ("NAD", "Namibia Dollar", 2),
        ("NGN", "Naira", 2),
        ("NIO", "Cordoba Oro", 2),
        ("NOK", "Norwegian Krone", 2),
        ("NPR", "Nepalese Rupee", 2),
        ("NZD", "New Zealand Dollar", 2),
        ("OMR", "Rial Omani", 3),
        ("PAB", "Balboa", 2),
        ("PEN", "Sol", 2),
        ("PGK", "Kina", 2),
        ("PHP", "Philippine Peso", 2),
        ("PKR", "Pakistan Rupee", 2),
        ("PLN", "Zloty", 2),
        ("PYG", "Guarani", 0),
        ("QAR", "Qatari Rial", 2),
        ("RON", "Romanian Leu", 2),
        ("RSD", "Serbian Dinar", 2),
        ("RUB", "Russian Ruble", 2),
        ("RWF", "Rwanda Franc", 0),
        ("SAR", "Saudi Riyal", 2),
        ("SBD", "Solomon Islands Dollar", 2),
        ("SCR", "Seychelles Rupee", 2),
        ("SDG", "Sudanese Pound", 2),
        ("SEK", "Swedish Krona", 2),
        ("SGD", "Singapore Dollar", 2),
        ("SHP", "Saint Helena Pound", 2),
        ("SLE", "Leone", 2),
        ("SOS", "Somali Shilling", 2),
        ("SRD", "Surinam Dollar", 2),
        ("SSP", "South Sudanese Pound", 2),
        ("STN", "Dobra", 2),
        ("SVC", "El Salvador Colon", 2),
        ("SYP", "Syrian Pound", 2),
        ("SZL", "Lilangeni", 2),
        ("THB", "Baht", 2),
        ("TJS", "Somoni", 2),
        ("TMT", "Turkmenistan New Manat", 2),
        ("TND", "Tunisian Dinar", 3),
        ("TOP", "Pa’anga", 2),
        ("TRY", "Turkish Lira", 2),
        ("TTD", "Trinidad and Tobago Dollar", 2),
        ("TWD", "New Taiwan Dollar", 2),
        ("TZS", "Tanzanian Shilling", 2),
        ("UAH", "Hryvnia", 2),
        ("UGX", "Uganda Shilling", 0),
        ("USD", "US Dollar", 2),
        ("USN", "US Dollar (Next day)", 2),
        ("UYI", "Uruguay Peso en Unidades Indexadas (UI)", 0),
        ("UYU", "Peso Uruguayo", 2),
        ("UYW", "Unidad Previsional", 4),
        ("UZS", "Uzbekistan Sum", 2),
        ("VED", "Bolívar Soberano", 2),
        ("VES", "Bolívar Soberano", 2),
        ("VND", "Dong", 0),
        ("VUV", "Vatu", 0),
        ("WST", "Tala", 2),
        ("XAD", "Arab Accounting Dinar", 2),
        ("XAF", "CFA Franc BEAC", 0),
        ("XCD", "East Caribbean Dollar", 2),
        ("XCG", "Caribbean Guilder", 2),
        ("XOF", "CFA Franc BCEAO", 0),
        ("XPF", "CFP Franc", 0),
        ("YER", "Yemeni Rial", 2),
        ("ZAR", "Rand", 2),
        ("ZMW", "Zambian Kwacha", 2),
        ("ZWG", "Zimbabwe Gold", 2),
    };
}
