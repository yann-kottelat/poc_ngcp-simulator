// =============================================================================
// UC-S-60 — Simulator added to the fleet
// =============================================================================
//
// History: v1 2026-11-17 (fleet + availability tables, Odoo write inside the transaction); reworked twice on
// 2026-11-19 for the revised BPMN and "UC-S-60 - Odoo Inventory Fields.md". RE-IMPLEMENTED 2026-11-19 (evening) on
// the two documents Yann then approved:
//   - "01. UC-S-60 - BPMN.md"              (room from the lounge's rooms, floor from the room, colour, bookable
//                                            nowhere without a lounge)
//   - "UC-S-60 - Target Data Model.md" rev 2 (resource + extension, memberships, groups, lounges/floors/rooms,
//                                            external_link, integration_outbox, maintenance = disabled)
// Choices for this re-implementation (AskUserQuestion): lounges, floors and rooms come from a new "Lounges, floors
// & rooms" tab with an import from Odoo; START FRESH (the old ngcp_fleet_simulator / ngcp_fleet_availability
// tables are left untouched and no longer used); no extra PoC actions beyond the 10 steps + the read-only detail.
//
// Files: SimulatorFleet.cs (this: schema, Odoo client, shared helpers, membership rules, outbox delivery),
//        SimulatorFleet.Lounges.cs (lounges / floors / rooms / import), SimulatorFleet.Fleet.cs (steps 2–9, list,
//        detail, PoC reset).
//
// SQLite stands in for "one database, two schemas" (model D-1): steps 6 + 7 + the outbox row are ONE transaction.
// The model's rules are enforced by CHECKs, unique indexes and triggers, not only by this code.
//
// Proof of concept only: it explores the calls and the model; it is not NGCP's implementation of UC-S-60.

using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

public sealed partial class SimulatorFleetService
{
    public const string DefaultCategory = "All / Simulators / Sales / Simulators";

    // Odoo fields UC-S-60 writes (step 8): platform reference, internal reference, lounge and colour when set.
    public const string PlatformRefField = "x_platform_reference";
    public const string LoungeField = "x_partner_id";
    public const string InternalRefField = "ref";
    public const string ColourField = "x_studio_color_1";
    public const string ActiveField = "x_active";
    public const string OwnerField = "x_owner";
    public const string RuOwnerPattern = "Racing Unleashed%";   // step 2: built for a lounge = RU-owned
    public const string Unassigned = "Unassigned";
    public const string SimulatorType = "simulator";

    // external_link roles (model §3.11)
    public const string RoleInventoryItem = "inventory_item";     // resource → stock.lot
    public const string RoleProductLocation = "product_location"; // lounge → res.partner (x_partner_id)

    // Lounge statuses that count as "exists" at step 5 (model D-7 proposal).
    public static readonly string[] SelectableLoungeStatuses = { "open", "onboarding" };

    public static readonly TimeSpan WorkerEvery = TimeSpan.FromSeconds(30);

    private static readonly Regex SimNumberInRef = new(@"^\s*Sim\s*0*(\d{1,3})\b", RegexOptions.IgnoreCase);

    private readonly IHttpClientFactory _http;
    private readonly string _cs;
    private readonly Func<Task<JsonObject?>> _loadConnections;
    private readonly SyncCallLogger _log;
    private readonly SemaphoreSlim _writeLock = new(1, 1);   // serialises every NGCP write of this feature
    private readonly SemaphoreSlim _deliverLock = new(1, 1); // one outbox delivery at a time

    public SimulatorFleetService(IHttpClientFactory http, string connectionString, Func<Task<JsonObject?>> loadConnections, SyncCallLogger log)
    {
        _http = http;
        _cs = connectionString;   // SQL Server (2026-11-30; was SQLite). Foreign keys are always enforced there.
        _loadConnections = loadConnections;
        _log = log;
    }

    public sealed class InputException : Exception { public InputException(string m) : base(m) { } }

    private static string Now() => DateTime.UtcNow.ToString("o");
    private static string NewId() => Guid.NewGuid().ToString();

    // =========================================================================
    // Schema — "UC-S-60 - Target Data Model.md" rev 2. Since 2026-11-30 the tables live in SQL Server and are
    // created from Database/schema.sql (NgcpDb.EnsureSchemaAsync, at startup). Only the resource types are seeded here.
    // =========================================================================

    public async Task EnsureSchemaAsync()
    {
        await using var c = await OpenAsync();
        await Exec(c, null, @"
INSERT INTO ngcp_resource_type (code, label, kind, max_simultaneous_bookings, transfer_time_override_seconds, extension_table)
SELECT v.code, v.label, v.kind, v.msb, v.tto, v.ext
FROM (VALUES (N'simulator', N'Simulator', N'fixture', CAST(1 AS BIGINT), CAST(0 AS BIGINT), N'ngcp_resource_simulator'),
             (N'table',     N'Table',     N'fixture', NULL, 0, NULL),
             (N'coach',     N'Coach',     N'staff',   1, NULL, NULL),
             (N'room',      N'Room',      N'fixture', 1, 0, NULL)) AS v(code, label, kind, msb, tto, ext)
WHERE NOT EXISTS (SELECT 1 FROM ngcp_resource_type t WHERE t.code = v.code)");
    }

    // Lounges linked to an Odoo contact before the cross-reference existed (or whose write was never queued): queue
    // "contact gets the lounge uuid" once. The worker delivers it. Run at startup, after the schema.
    public async Task BackfillLoungeRefsAsync()
    {
        await using var c = await OpenAsync();
        using var tx = c.BeginTransaction();
        var missing = await Query(c, tx, @"
            SELECT x.entity_id AS lounge_id, x.external_id AS partner_id FROM ngcp_external_link x
            WHERE x.entity_type = 'lounge' AND x.system = 'odoo' AND x.role = 'product_location'
              AND NOT EXISTS (SELECT 1 FROM ngcp_integration_outbox o WHERE o.entity_type = 'lounge' AND o.entity_id = x.entity_id
                              AND o.target = N'res.partner:' + x.external_id AND o.state IN ('pending','done','failed'))");
        foreach (var m in missing)
            await EnqueueLoungeRefAsync(c, tx, S(m["lounge_id"])!, S(m["partner_id"])!, set: true, "cross-reference back-filled (lounge linked before it existed)");
        tx.Commit();
        if (missing.Count > 0) Console.WriteLine($"[UC-S-60] queued the Odoo cross-reference for {missing.Count} lounge(s) linked earlier");
    }

    // =========================================================================
    // Small database helpers (SQL Server since 2026-11-30)
    // =========================================================================

    private async Task<SqlConnection> OpenAsync()
    {
        return await NgcpDb.OpenAsync(_cs);
    }

    private static SqlCommand Cmd(SqlConnection c, SqlTransaction? tx, string sql, (string Name, object? Value)[] p)
    {
        var cmd = c.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        foreach (var (n, v) in p) cmd.Parameters.AddWithValue(n, v ?? DBNull.Value);
        return cmd;
    }

    private static async Task<int> Exec(SqlConnection c, SqlTransaction? tx, string sql, params (string, object?)[] p)
    {
        using var cmd = Cmd(c, tx, sql, p);
        return await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<object?> Scalar(SqlConnection c, SqlTransaction? tx, string sql, params (string, object?)[] p)
    {
        using var cmd = Cmd(c, tx, sql, p);
        var v = await cmd.ExecuteScalarAsync();
        return v is DBNull ? null : v;
    }

    private static async Task<List<JsonObject>> Query(SqlConnection c, SqlTransaction? tx, string sql, params (string, object?)[] p)
    {
        using var cmd = Cmd(c, tx, sql, p);
        using var r = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await r.ReadAsync()) list.Add(RowToJson(r));
        return list;
    }

    private static async Task<JsonObject?> One(SqlConnection c, SqlTransaction? tx, string sql, params (string, object?)[] p)
        => (await Query(c, tx, sql, p)).FirstOrDefault();

    private static JsonObject RowToJson(SqlDataReader r)
    {
        var o = new JsonObject();
        for (var i = 0; i < r.FieldCount; i++)
        {
            o[r.GetName(i)] = r.IsDBNull(i) ? null : r.GetValue(i) switch
            {
                long l => JsonValue.Create(l),
                int n => JsonValue.Create((long)n),      // SQL Server: COUNT, literals and CASE results are INT
                short n => JsonValue.Create((long)n),
                byte n => JsonValue.Create((long)n),
                bool f => JsonValue.Create(f ? 1L : 0L),
                double d => JsonValue.Create(d),
                string s => JsonValue.Create(s),
                var v => JsonValue.Create(v.ToString()),
            };
        }
        return o;
    }

    private static string? S(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
    private static long? L(JsonNode? n) => n is JsonValue v && v.TryGetValue<long>(out var l) ? l : null;
    private static long? L(object? o) => o switch { null => null, long l => l, int i => i, JsonNode n => L(n), _ => Convert.ToInt64(o) };

    private static string Friendly(Exception e) => e is SqlException se ? se.Message.Trim('\'', '.', ' ') : e.Message;

    // =========================================================================
    // Odoo client (stored credentials)
    // =========================================================================

    private sealed record OdooConn(string Url, string Key, string? Db);

    private async Task<OdooConn> LoadConnAsync()
    {
        var cs = await _loadConnections() ?? new JsonObject();
        string Get(string key) => (cs["odoo"] as JsonObject)?[key]?.GetValue<string>()?.Trim() ?? "";
        var conn = new OdooConn(Get("base_url"), Get("api_key"), Get("database"));
        if (conn.Url == "" || conn.Key == "")
            throw new SyncUpstreamException("Odoo connection is not configured (base URL + API key in the Odoo connection panel). UC-S-60 runs server-side, so it needs the stored credentials.");
        return conn;
    }

    private async Task<JsonNode?> OdooAsync(OdooConn conn, string model, string method, JsonObject body)
    {
        var target = new Uri(conn.Url.TrimEnd('/') + $"/json/2/{model}/{method}");
        var payload = body.ToJsonString();
        var client = _http.CreateClient("odoo");
        using var req = new HttpRequestMessage(HttpMethod.Post, target) { Content = new StringContent(payload, Encoding.UTF8, "application/json") };
        req.Headers.TryAddWithoutValidation("Authorization", $"bearer {conn.Key}");
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        if (!string.IsNullOrWhiteSpace(conn.Db)) req.Headers.TryAddWithoutValidation("X-Odoo-Database", conn.Db);
        try
        {
            using var res = await client.SendAsync(req);
            var text = await res.Content.ReadAsStringAsync();
            await _log("Odoo UC-S-60", "POST", target, payload, (int)res.StatusCode, res.IsSuccessStatusCode, text);
            if (!res.IsSuccessStatusCode)
            {
                var msg = text;
                try { msg = JsonNode.Parse(text)?["message"]?.GetValue<string>() ?? text; } catch { }
                throw new SyncUpstreamException($"Odoo {model}/{method} → {(int)res.StatusCode}: {Truncate(msg, 300)}", (int)res.StatusCode);
            }
            return string.IsNullOrEmpty(text) ? null : JsonNode.Parse(text);
        }
        catch (HttpRequestException e)
        {
            await _log("Odoo UC-S-60", "POST", target, payload, 0, false, $"(network error) {e.Message}");
            throw new SyncUpstreamException($"Odoo unreachable at {conn.Url}: {e.Message}");
        }
    }

    private static string Truncate(string s, int n) => s.Length <= n ? s : s[..n] + "…";

    // Every company the API user BELONGS to, as allowed_company_ids (fixed 2026-11-17: res.company/search returns
    // the companies the user can SEE; one foreign id makes Odoo refuse the whole call with 403 — so each visible
    // company is probed once and only the accepted ones are kept, cached 10 minutes).
    private (string Key, DateTime At, List<int> Ids)? _companyCache;

    private async Task<JsonObject> ContextAsync(OdooConn conn)
    {
        var ctx = new JsonObject { ["active_test"] = false };
        var ids = await AllowedCompanyIdsAsync(conn);
        if (ids.Count > 0) ctx["allowed_company_ids"] = new JsonArray(ids.Select(i => (JsonNode?)JsonValue.Create(i)).ToArray());
        return ctx;
    }

    private async Task<List<int>> AllowedCompanyIdsAsync(OdooConn conn)
    {
        var cacheKey = $"{conn.Url}|{conn.Db}|{conn.Key.GetHashCode()}";
        if (_companyCache is { } c && c.Key == cacheKey && DateTime.UtcNow - c.At < TimeSpan.FromMinutes(10)) return c.Ids;
        var visible = (await OdooAsync(conn, "res.company", "search", new JsonObject { ["domain"] = new JsonArray() }) as JsonArray)?
            .Select(n => n!.GetValue<int>()).ToList() ?? new List<int>();
        async Task<bool> Accepted(IEnumerable<int> companyIds)
        {
            try
            {
                await OdooAsync(conn, "stock.lot", "search_count", new JsonObject
                {
                    ["domain"] = Domain(Leaf("id", "=", 0)),
                    ["context"] = new JsonObject { ["allowed_company_ids"] = new JsonArray(companyIds.Select(i => (JsonNode?)JsonValue.Create(i)).ToArray()) },
                });
                return true;
            }
            catch (SyncUpstreamException e) when (e.Status == 403) { return false; }
        }
        List<int> allowed;
        if (visible.Count == 0 || await Accepted(visible)) allowed = visible;
        else
        {
            allowed = new List<int>();
            foreach (var id in visible) if (await Accepted(new[] { id })) allowed.Add(id);
        }
        _companyCache = (cacheKey, DateTime.UtcNow, allowed);
        return allowed;
    }

    private async Task<JsonObject> LotFieldsGetAsync(OdooConn conn)
        => await OdooAsync(conn, "stock.lot", "fields_get", new JsonObject { ["attributes"] = new JsonArray("type", "relation", "string", "selection") }) as JsonObject ?? new JsonObject();

    private static JsonArray Domain(params JsonArray[] leaves) => new(leaves.Select(l => (JsonNode?)l).ToArray());
    private static JsonArray Leaf(string field, string op, JsonNode? value) => new(field, op, value);

    private static string? Str(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
    private static int? M2oId(JsonNode? n) => n is JsonArray a && a.Count > 0 ? a[0]!.GetValue<int>() : null;
    private static string? M2oName(JsonNode? n) => n is JsonArray a && a.Count > 1 ? Str(a[1]) : null;

    // Step 2's filter: Simulators category + Active Simulator + RU-owned (fields missing on this Odoo are skipped).
    private static JsonArray RuSimulatorsDomain(string category, ICollection<string> available)
    {
        var domain = Domain(Leaf("product_id.categ_id.complete_name", "=", category));
        if (available.Contains(ActiveField)) domain.Add(Leaf(ActiveField, "=", true));
        if (available.Contains(OwnerField)) domain.Add(Leaf($"{OwnerField}.name", "=ilike", RuOwnerPattern));
        return domain;
    }

    // =========================================================================
    // Shared rules (kept identical to frontend/src/lib/ucS60.js)
    // =========================================================================

    // Model §5: "Sim" + number on two digits + the lounge's short name, or "Unassigned" (open question 8).
    public static string InternalReference(long? number, string? loungeShortName)
        => number is null || string.IsNullOrWhiteSpace(loungeShortName) ? Unassigned : $"Sim {number:00} {loungeShortName.Trim()}";

    public static string? NumberFromRef(string? reference)
    {
        if (string.IsNullOrWhiteSpace(reference)) return null;
        var m = SimNumberInRef.Match(reference);
        return m.Success && int.Parse(m.Groups[1].Value) > 0 ? int.Parse(m.Groups[1].Value).ToString("00") : null;
    }

    // Used by the lounge import only: "Racing Lounge Cham" → "Cham"; "Racing Unleashed München GmbH" → "München";
    // "Circuito Ascari SL, Data Controller" → "Circuito Ascari". Legal-form suffixes are dropped; if nothing is left
    // ("Racing Unleashed AG"), the name is kept. Typed short names are kept as typed.
    private static readonly Regex LegalForm = new(@"\s+(AG|GmbH|SL|S\.L\.|SPA|S\.p\.A\.|SRL|S\.r\.l\.|SA|SAS|Ltd|LLC|Inc)\.?$", RegexOptions.IgnoreCase);
    public static string ShortNameFromOdoo(string name)
    {
        var full = name.Split(", ")[0].Trim();
        var s = full;
        foreach (var prefix in new[] { "Racing Lounge ", "Racing Unleashed " })
            if (s.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) s = s[prefix.Length..].Trim();
        s = LegalForm.Replace(s, "").Trim();
        return s == "" || s.Equals("AG", StringComparison.OrdinalIgnoreCase) ? full : s;
    }

    // =========================================================================
    // Membership rules (model §3.5 / §3.6) — memberships follow the simulator's home lounge and room
    // =========================================================================

    // Recompute ONE resource's lounge membership and automatic group memberships. Called in the same transaction
    // as any change to its home lounge or room, or to its lounge's floors/rooms/groups.
    private static async Task SyncMembershipsAsync(SqlConnection c, SqlTransaction tx, string resourceId)
    {
        await Exec(c, tx, @"DELETE FROM ngcp_resource_group_member WHERE resource_id = @r
                            AND resource_group_id IN (SELECT id FROM ngcp_resource_group WHERE scope <> 'manual')", ("@r", resourceId));
        await Exec(c, tx, "DELETE FROM ngcp_resource_lounge WHERE resource_id = @r", ("@r", resourceId));

        var res = await One(c, tx, @"SELECT r.home_lounge_id, r.type_code, s.room_id, rm.floor_id
                                     FROM ngcp_resource r
                                     LEFT JOIN ngcp_resource_simulator s ON s.resource_id = r.id
                                     LEFT JOIN ngcp_lounge_room rm ON rm.id = s.room_id
                                     WHERE r.id = @r", ("@r", resourceId));
        var home = S(res?["home_lounge_id"]);
        if (home is null) return;   // decision 1: no home lounge → bookable nowhere, in no group

        await Exec(c, tx, "INSERT INTO ngcp_resource_lounge (resource_id, lounge_id) VALUES (@r, @l)", ("@r", resourceId), ("@l", home));
        await Exec(c, tx, @"INSERT INTO ngcp_resource_group_member (resource_group_id, resource_id)
                            SELECT g.id, @r FROM ngcp_resource_group g
                            WHERE g.type_code = @t AND (
                                  (g.scope = 'lounge' AND g.lounge_id = @l)
                               OR (g.scope = 'floor'  AND g.floor_id = @f)
                               OR (g.scope = 'room'   AND g.room_id  = @rm))
                              AND NOT EXISTS (SELECT 1 FROM ngcp_resource_group_member m WHERE m.resource_group_id = g.id AND m.resource_id = @r)",
            ("@r", resourceId), ("@t", S(res!["type_code"])), ("@l", home), ("@f", S(res["floor_id"])), ("@rm", S(res["room_id"])));
    }

    private static async Task ResyncLoungeAsync(SqlConnection c, SqlTransaction tx, string loungeId)
    {
        var ids = await Query(c, tx, "SELECT id FROM ngcp_resource WHERE home_lounge_id = @l", ("@l", loungeId));
        foreach (var row in ids) await SyncMembershipsAsync(c, tx, S(row["id"])!);
    }

    // =========================================================================
    // Outbox (model §3.12) — step 8, delivered after the transaction and retried until done
    // =========================================================================

    // The target state of a simulator in Odoo: platform reference, internal reference, lounge (if set and linked
    // to an Odoo contact) and colour (if set).
    private static async Task<(string Target, JsonObject Values, List<string> Notes)?> TargetStateAsync(SqlConnection c, SqlTransaction? tx, string resourceId)
    {
        var row = await One(c, tx, @"
            SELECT r.id, r.name, r.home_lounge_id, col.name AS colour,
                   lot.external_id AS lot_id, lot.external_scope AS lot_scope,
                   pl.external_id AS lounge_partner_id
            FROM ngcp_resource r
            JOIN ngcp_resource_simulator s ON s.resource_id = r.id
            LEFT JOIN ngcp_simulator_colour col ON col.id = s.colour_id
            LEFT JOIN ngcp_external_link lot ON lot.entity_type = 'resource' AND lot.entity_id = r.id AND lot.system = 'odoo' AND lot.role = 'inventory_item'
            LEFT JOIN ngcp_external_link pl  ON pl.entity_type = 'lounge' AND pl.entity_id = r.home_lounge_id AND pl.system = 'odoo' AND pl.role = 'product_location'
            WHERE r.id = @r", ("@r", resourceId));
        if (row is null || S(row["lot_id"]) is null) return null;
        var notes = new List<string>();
        var values = new JsonObject
        {
            [PlatformRefField] = S(row["id"]),
            [InternalRefField] = S(row["name"]),
        };
        if (S(row["home_lounge_id"]) is not null)
        {
            if (S(row["lounge_partner_id"]) is string pid && int.TryParse(pid, out var p)) values[LoungeField] = p;
            else notes.Add("the lounge has no linked Odoo contact, so Odoo's Product Location is left as it is");
        }
        if (S(row["colour"]) is string col) values[ColourField] = col;
        return ($"stock.lot:{S(row["lot_id"])}", values, notes);
    }

    // Queue a target state for one Odoo record ("model:id"). Older pending rows for the same target are superseded
    // (only the newest is sent) — so "clear on delete" followed by "set by a new lounge" ends in the right state.
    private static async Task<string> EnqueueRawAsync(SqlConnection c, SqlTransaction tx, string entityType, string entityId,
        string target, JsonObject values, string reason)
    {
        var now = Now();
        await Exec(c, tx, "UPDATE ngcp_integration_outbox SET state = 'superseded' WHERE target = @t AND state = 'pending'", ("@t", target));
        var id = NewId();
        await Exec(c, tx, @"INSERT INTO ngcp_integration_outbox
                (id, entity_type, entity_id, system, target, target_state, reason, state, attempts, next_attempt_at, created_at)
                VALUES (@id, @et, @e, 'odoo', @t, @v, @why, 'pending', 0, @now, @now)",
            ("@id", id), ("@et", entityType), ("@e", entityId), ("@t", target), ("@v", values.ToJsonString()), ("@why", reason), ("@now", now));
        return id;
    }

    // A simulator's target state in Odoo (stock.lot).
    private static async Task<string?> EnqueueAsync(SqlConnection c, SqlTransaction tx, string resourceId, string reason)
    {
        var t = await TargetStateAsync(c, tx, resourceId);
        if (t is null) return null;
        var id = await EnqueueRawAsync(c, tx, "resource", resourceId, t.Value.Target, t.Value.Values, reason);
        await Exec(c, tx, "UPDATE ngcp_resource_simulator SET odoo_sync_state = 'pending' WHERE resource_id = @r", ("@r", resourceId));
        return id;
    }

    // A lounge's cross-reference in Odoo (2026-11-19, Yann: "Create as well a cross-reference in Odoo to register the
    // NGCP uuid. If I delete a lounge in NGCP, its record in Odoo needs to be cleared as well"): the linked contact's
    // x_platform_reference holds the lounge's uuid, or is cleared (false) when the link goes or the lounge is deleted.
    private static Task<string> EnqueueLoungeRefAsync(SqlConnection c, SqlTransaction tx, string loungeId, string partnerId, bool set, string reason)
        => EnqueueRawAsync(c, tx, "lounge", loungeId, $"res.partner:{partnerId}",
            new JsonObject { [PlatformRefField] = set ? JsonValue.Create(loungeId) : JsonValue.Create(false) }, reason);

    public sealed record DeliveryOutcome(JsonObject Part, JsonObject? After);

    private static JsonObject Part(bool done, string detail, bool pending = false) => new() { ["done"] = done, ["pending"] = pending, ["detail"] = detail };

    private static bool SameOdooValue(JsonNode? got, JsonNode? want)
    {
        if (want is JsonValue wv && wv.TryGetValue<bool>(out var wb) && !wb)            // false = cleared
            return got is null || (got is JsonValue gv && ((gv.TryGetValue<bool>(out var gb) && !gb) || (gv.TryGetValue<string>(out var gs) && gs == "")));
        if (want is JsonValue wi && wi.TryGetValue<int>(out var id) && got is JsonArray) // many2one comes back as [id, name]
            return M2oId(got) == id;
        return Str(got) == Str(want);
    }

    // Deliver one outbox row: write the target state to the Odoo record, read it back. Idempotent (target state).
    public async Task<DeliveryOutcome> DeliverAsync(string outboxId, bool force)
    {
        await _deliverLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var row = await One(c, null, "SELECT * FROM ngcp_integration_outbox WHERE id = @id", ("@id", outboxId));
            if (row is null) return new DeliveryOutcome(Part(false, "outbox row no longer exists"), null);
            if (S(row["state"]) != "pending") return new DeliveryOutcome(Part(S(row["state"]) == "done", $"already {S(row["state"])}"), null);
            if (!force && DateTime.Parse(S(row["next_attempt_at"])!).ToUniversalTime() > DateTime.UtcNow) return new DeliveryOutcome(Part(false, "not due yet", pending: true), null);

            var entityType = S(row["entity_type"])!;
            var entityId = S(row["entity_id"])!;
            var attempts = (int)(L(row["attempts"]) ?? 0) + 1;
            var values = JsonNode.Parse(S(row["target_state"])!)!.AsObject();
            var target = S(row["target"])!;
            var model = target[..target.LastIndexOf(':')];
            var recordId = int.Parse(target[(target.LastIndexOf(':') + 1)..]);
            var now = Now();
            try
            {
                var conn = await LoadConnAsync();
                var ctx = await ContextAsync(conn);
                var fieldNote = values.ContainsKey(PlatformRefField) ? await EnsurePlatformRefFieldAsync(conn, model) : null;
                await OdooAsync(conn, model, "write", new JsonObject
                {
                    ["ids"] = new JsonArray(recordId),
                    ["vals"] = values.DeepClone(),
                    ["context"] = ctx.DeepClone(),
                });
                var back = (await OdooAsync(conn, model, "read", new JsonObject
                {
                    ["ids"] = new JsonArray(recordId),
                    ["fields"] = new JsonArray(values.Select(kv => (JsonNode?)JsonValue.Create(kv.Key)).ToArray()),
                    ["context"] = ctx.DeepClone(),
                }) as JsonArray)?.OfType<JsonObject>().FirstOrDefault()?.DeepClone() as JsonObject;
                var mismatch = new List<string>();
                if (back is null) mismatch.Add("the record could not be read back");
                else foreach (var (k, v) in values) if (!SameOdooValue(back[k], v)) mismatch.Add(k);
                if (mismatch.Count > 0) throw new SyncUpstreamException($"Odoo did not confirm the save — {string.Join(", ", mismatch)} differ after the write.");

                await Exec(c, null, @"UPDATE ngcp_integration_outbox SET state = 'done', attempts = @a, last_error = NULL,
                                      last_attempt_at = @now, done_at = @now WHERE id = @id", ("@a", attempts), ("@now", now), ("@id", outboxId));
                string detail;
                if (entityType == "resource")
                {
                    await Exec(c, null, @"UPDATE ngcp_resource_simulator SET odoo_sync_state = 'saved'
                                          WHERE resource_id = @r AND NOT EXISTS (SELECT 1 FROM ngcp_integration_outbox
                                                WHERE entity_id = @r AND state = 'pending')", ("@r", entityId));
                    var parts = new List<string> { $"platform reference {Str(values[PlatformRefField])}", $"internal reference \"{Str(values[InternalRefField])}\"" };
                    parts.Add(values.ContainsKey(LoungeField) ? "the lounge" : "Product Location left as it was");
                    parts.Add(values.ContainsKey(ColourField) ? $"colour \"{Str(values[ColourField])}\"" : "colour left as it was");
                    detail = $"Odoo Inventory holds {string.Join(", ", parts)}";
                }
                else detail = Str(values[PlatformRefField]) is string uuid
                    ? $"Odoo contact {recordId} holds the lounge's platform reference {uuid}"
                    : $"Odoo contact {recordId}'s platform reference cleared";
                detail += $" — read back after the write{(attempts > 1 ? $", attempt {attempts}" : "")}." + (fieldNote is null ? "" : $" {fieldNote}");
                return new DeliveryOutcome(Part(true, detail), back);
            }
            catch (Exception e)
            {
                var wait = TimeSpan.FromSeconds(Math.Min(30 * Math.Pow(2, attempts - 1), 600));
                await Exec(c, null, @"UPDATE ngcp_integration_outbox SET attempts = @a, last_error = @e, last_attempt_at = @now,
                                      next_attempt_at = @next WHERE id = @id",
                    ("@a", attempts), ("@e", e.Message), ("@now", now), ("@next", DateTime.UtcNow.Add(wait).ToString("o")), ("@id", outboxId));
                Console.WriteLine($"[UC-S-60] outbox {outboxId} ({target}) attempt {attempts} failed: {e.Message}");
                return new DeliveryOutcome(Part(false, $"Not saved yet: {e.Message} Nothing in NGCP is undone; the Odoo write is tried again (next in {wait.TotalSeconds:0} s, backing off to 10 min) until it is done.", pending: true), null);
            }
        }
        finally { _deliverLock.Release(); }
    }

    // Yann's choice (2026-11-19): the PoC creates x_platform_reference when it is missing — on stock.lot (simulator
    // uuid) and on res.partner (lounge uuid, the lounge's cross-reference). Manual char field, not copied. Needs an
    // API user with Settings rights; otherwise the row stays pending.
    private async Task<string?> EnsurePlatformRefFieldAsync(OdooConn conn, string model)
    {
        var fields = await OdooAsync(conn, model, "fields_get", new JsonObject { ["attributes"] = new JsonArray("type") }) as JsonObject;
        if (fields?.ContainsKey(PlatformRefField) == true) return null;
        var models = await OdooAsync(conn, "ir.model", "search", new JsonObject { ["domain"] = Domain(Leaf("model", "=", model)) }) as JsonArray;
        if (models is null || models.Count == 0) throw new SyncUpstreamException($"Odoo has no ir.model for {model}.");
        var help = model == "res.partner"
            ? "Reference of the RU platform lounge linked to this contact (its uuid). Written by the platform; cleared when the lounge is deleted. Do not edit."
            : "Reference the RU platform gave this simulator when it was added to the fleet (UC-S-60). Written by the platform; do not edit.";
        try
        {
            await OdooAsync(conn, "ir.model.fields", "create", new JsonObject
            {
                ["vals_list"] = new JsonArray(new JsonObject
                {
                    ["name"] = PlatformRefField,
                    ["field_description"] = "Platform Reference",
                    ["model_id"] = models[0]!.GetValue<int>(),
                    ["ttype"] = "char",
                    ["state"] = "manual",
                    ["copied"] = false,
                    ["help"] = help,
                }),
            });
        }
        catch (SyncUpstreamException e)
        {
            throw new SyncUpstreamException($"{model} has no field {PlatformRefField} and the API user could not create it ({e.Message}). Create it in Odoo (Studio: char field \"Platform Reference\", technical name {PlatformRefField}) or give the API user Settings rights.", e.Status);
        }
        return $"Odoo field {PlatformRefField} (\"Platform Reference\") was missing on {model} and has been created.";
    }

    // Worker: every pending row whose next attempt is due, every 30 s, for as long as the app runs.
    public void StartOutboxWorker(CancellationToken stopping) => _ = Task.Run(async () =>
    {
        while (!stopping.IsCancellationRequested)
        {
            try { await Task.Delay(WorkerEvery, stopping); } catch (OperationCanceledException) { break; }
            try
            {
                List<JsonObject> due;
                await using (var c = await OpenAsync())
                    due = await Query(c, null, "SELECT id FROM ngcp_integration_outbox WHERE state = 'pending' AND next_attempt_at <= @now ORDER BY created_at",
                        ("@now", Now()));
                foreach (var row in due) await DeliverAsync(S(row["id"])!, force: false);
            }
            catch (Exception e) { Console.WriteLine($"[UC-S-60] outbox worker error: {e.Message}"); }
        }
    });

    // "Retry now" for one simulator or lounge: its newest pending row, ignoring the back-off.
    public async Task<DeliveryOutcome> RetryNowAsync(string resourceId)
    {
        string? id;
        await using (var c = await OpenAsync())
            id = await Scalar(c, null, "SELECT TOP 1 id FROM ngcp_integration_outbox WHERE entity_id = @r AND state = 'pending' ORDER BY created_at DESC", ("@r", resourceId)) as string;
        return id is null ? new DeliveryOutcome(Part(true, "nothing pending"), null) : await DeliverAsync(id, force: true);
    }
}
