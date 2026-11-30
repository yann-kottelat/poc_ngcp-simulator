// Odoo → Medusa product sync (added 2026-11-17)
// =============================================================================
//
// Per explicit request ("build a small sync app to sync product between Medusa and Odoo … select which
// product kinds I want to keep in sync"), with four choices confirmed up front:
//   - direction:   Odoo → Medusa ONLY (Odoo is the product source of truth; Medusa is a mirror)
//   - selector:    Odoo product categories (children included by default)
//   - placement:   a tab in this simulator (not a separate service, not a Medusa module)
//   - prices:      NONE — catalogue data only (name, description, status, category, variants, SKU, barcode)
//
// Mid-build follow-up ("Outbox table plus a scheduled job, maybe that is a better solution than outgoing
// Odoo webhooks"): agreed that a scheduled PULL is the backbone. Odoo 19's "Send Webhook Notification"
// server action (read in odoo/addons/base/models/ir_actions.py, 19.0 Enterprise deb) is fire-and-forget:
// it posts after commit with a 1-second timeout, never retries and signs nothing — a change made while this
// app is down is simply lost. So:
//
//   CHANGE SOURCE  = `write_date` cursor, read over JSON-2 (read-only — this sync never writes to Odoo).
//                    Every create / edit / archive stamps write_date, so the cursor is a free outbox for
//                    everything except HARD deletes; those are caught by the full reconcile (and Odoo
//                    refuses to delete a product that has sales/stock moves anyway — archiving is the norm).
//                    The query re-reads a 10-minute OVERLAP window behind the cursor because write_date is
//                    the TRANSACTION START time: a long transaction that commits after a poll carries a
//                    write_date older than that poll's cursor and would otherwise be skipped forever.
//                    Re-reading is free thanks to the fingerprint below.
//   WEBHOOK        = optional latency nudge only, OFF by default. The payload is never trusted as data:
//                    it only enqueues an id, which is then re-read from Odoo like any other change.
//   FINGERPRINT    = SHA-256 of the exact Medusa payload this sync would send. Unchanged → no Medusa call.
//
// The change source is isolated in CollectCandidatesAsync so an Odoo-side outbox model can replace the
// cursor later without touching the Medusa half.
//
// MEDUSA SIDE (verified against the @medusajs/medusa 2.17.0 package source — validators.js):
//   - Matching key is Medusa's native `external_id` = "odoo:product.template:<id>", so a lost NGCP database
//     never produces duplicates: the product is found again by external_id.
//   - Since 2.16.0 POST /admin/products/:id REJECTS an `options` property; options are linked through
//     POST /admin/products/:id/options/batch ({add, remove, update}) and variants through
//     POST /admin/products/:id/variants/batch ({create, update, delete}).
//   - Options are created `is_exclusive: true` (owned by that product) so they don't pollute the global
//     option list that 2.16 introduced.
//   - Updates never send `prices`, never flip `manage_inventory`, never delete a variant the sync does not
//     own (no metadata.odoo_product_id) — so a product adopted from the NGCP hub row keeps its prices,
//     inventory and any hand-made variants.
//   - Leaving scope / archived / deleted in Odoo → status "draft" (unpublished), never DELETE: Medusa
//     orders keep pointing at the product.
//
// NGCP HUB ROW: the standing rule is "one hub row per product carries every system's id". That row is
// keyed by tcPOS Article, which an Odoo-only product doesn't have, so this sync keeps its own STATE table
// (fingerprint, status, variant map) — but it reads the hub first (adopting a Medusa product already linked
// to that Odoo template) and writes the Medusa id back into the hub row when one exists for that template.

using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading.Channels;
using Microsoft.Data.Sqlite;

public delegate Task SyncCallLogger(string system, string method, Uri target, string? requestBody, int status, bool ok, string responseBody);

public sealed class SyncUpstreamException : Exception
{
    public int Status { get; }
    public SyncUpstreamException(string message, int status = 0) : base(message) { Status = status; }
}

public sealed record OdooMedusaSyncSettings(
    List<int> CategoryIds,
    bool IncludeChildren,
    int PollMinutes,
    bool MirrorCategories,
    List<string> SalesChannelIds,
    bool WebhookEnabled,
    string WebhookSecret,
    string? Cursor,
    string? LastFullAt,
    string ChangeSource,    // "write_date" (no Odoo module needed) | "outbox" (ru_outbox + ru_outbox_product installed: pull)
    bool PushEnabled,       // accept the Odoo outbox's v1 POSTs (POST /api/outbox/v1)
    string? ExpectedDatabase); // optional: only accept events from this Odoo database name

public sealed class SyncRunItem
{
    public int OdooId { get; set; }
    public string? Name { get; set; }
    public string Action { get; set; } = "";        // create | update | unchanged | unpublish | skip | error
    public string? MedusaProductId { get; set; }
    public string? Detail { get; set; }
}

public sealed class SyncRunResult
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Kind { get; set; } = "";           // full | incremental | ids
    public string Trigger { get; set; } = "";        // manual | schedule | webhook
    public bool DryRun { get; set; }
    public bool Force { get; set; }
    public string StartedAt { get; set; } = DateTime.UtcNow.ToString("o");
    public string? FinishedAt { get; set; }
    public string State { get; set; } = "running";   // running | done | failed
    public string? Error { get; set; }
    public int Candidates { get; set; }
    public int Processed { get; set; }
    public Dictionary<string, int> Counts { get; set; } = new();
    public int CategoriesCreated { get; set; }
    public int CategoriesUpdated { get; set; }
    public List<SyncRunItem> Items { get; set; } = new();
    public List<string> Warnings { get; set; } = new();

    // Every item including "unchanged" (Items keeps only the interesting ones) — a push answers Odoo per product.
    [System.Text.Json.Serialization.JsonIgnore]
    public Dictionary<int, SyncRunItem> ByOdooId { get; } = new();

    public void Add(SyncRunItem item)
    {
        ByOdooId[item.OdooId] = item;
        Counts[item.Action] = Counts.TryGetValue(item.Action, out var n) ? n + 1 : 1;
        // Unchanged products are the overwhelming majority of a normal run — keep them out of the list so
        // the list shows what actually happened.
        if (item.Action != "unchanged" && Items.Count < 1000) Items.Add(item);
    }
}

public sealed class OdooMedusaSyncService
{
    private const string ExternalPrefix = "odoo:product.template:";
    private const string CategoryHandlePrefix = "odoo-categ-";
    private static readonly TimeSpan CursorOverlap = TimeSpan.FromMinutes(10);
    private static readonly JsonSerializerOptions CanonicalJson = new() { WriteIndented = false };

    private readonly IHttpClientFactory _http;
    private readonly string _sqlite;
    private readonly Func<Task<JsonObject?>> _loadConnections;
    private readonly SyncCallLogger _log;
    private readonly SemaphoreSlim _runLock = new(1, 1);
    private readonly Channel<int> _webhookQueue = Channel.CreateUnbounded<int>();
    private readonly ConcurrentQueue<SyncRunResult> _history = new();
    private string? _medusaToken;
    private string? _medusaTokenFor;

    public SyncRunResult? Current { get; private set; }
    public DateTime? LastScheduledRunAt { get; private set; }
    public DateTime? LastWebhookAt { get; private set; }
    public int WebhookReceived { get; private set; }

    public OdooMedusaSyncService(IHttpClientFactory http, string sqliteConnectionString, Func<Task<JsonObject?>> loadConnections, SyncCallLogger log)
    {
        _http = http;
        _sqlite = sqliteConnectionString;
        _loadConnections = loadConnections;
        _log = log;
    }

    public IReadOnlyList<SyncRunResult> History => _history.Reverse().ToList();

    // =========================================================================
    // Storage
    // =========================================================================

    public async Task EnsureSchemaAsync()
    {
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = @"
            CREATE TABLE IF NOT EXISTS ngcp_odoo_medusa_sync_settings (
                id                  INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
                category_ids        TEXT    NOT NULL DEFAULT '[]',
                include_children    INTEGER NOT NULL DEFAULT 1,
                poll_minutes        INTEGER NOT NULL DEFAULT 10,
                mirror_categories   INTEGER NOT NULL DEFAULT 1,
                sales_channel_ids   TEXT    NOT NULL DEFAULT '[]',
                webhook_enabled     INTEGER NOT NULL DEFAULT 0,
                webhook_secret      TEXT    NOT NULL,
                cursor              TEXT,
                last_full_at        TEXT,
                updated_at          TEXT    NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ngcp_odoo_medusa_product_sync (
                odoo_product_tmpl_id INTEGER NOT NULL PRIMARY KEY,
                medusa_product_id    TEXT,
                odoo_name            TEXT,
                odoo_write_date      TEXT,
                fingerprint          TEXT,
                state                TEXT    NOT NULL,
                variant_map          TEXT    NOT NULL DEFAULT '{}',
                last_synced_at       TEXT,
                last_error           TEXT,
                updated_at           TEXT    NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ngcp_odoo_medusa_category_sync (
                odoo_categ_id        INTEGER NOT NULL PRIMARY KEY,
                medusa_category_id   TEXT    NOT NULL,
                fingerprint          TEXT,
                updated_at           TEXT    NOT NULL
            );";
        await cmd.ExecuteNonQueryAsync();

        // Added the same day (outbox follow-up) — a database created by the first cut lacks it.
        var has = c.CreateCommand();
        has.CommandText = "SELECT COUNT(*) FROM pragma_table_info('ngcp_odoo_medusa_sync_settings') WHERE name = 'change_source'";
        if (Convert.ToInt64(await has.ExecuteScalarAsync()) == 0)
        {
            var alter = c.CreateCommand();
            alter.CommandText = "ALTER TABLE ngcp_odoo_medusa_sync_settings ADD COLUMN change_source TEXT NOT NULL DEFAULT 'write_date'";
            await alter.ExecuteNonQueryAsync();
        }
        has.CommandText = "SELECT COUNT(*) FROM pragma_table_info('ngcp_odoo_medusa_sync_settings') WHERE name = 'push_enabled'";
        if (Convert.ToInt64(await has.ExecuteScalarAsync()) == 0)
        {
            var alter = c.CreateCommand();
            alter.CommandText = "ALTER TABLE ngcp_odoo_medusa_sync_settings ADD COLUMN push_enabled INTEGER NOT NULL DEFAULT 0";
            await alter.ExecuteNonQueryAsync();
        }
        has.CommandText = "SELECT COUNT(*) FROM pragma_table_info('ngcp_odoo_medusa_sync_settings') WHERE name = 'outbox_expected_database'";
        if (Convert.ToInt64(await has.ExecuteScalarAsync()) == 0)
        {
            var alter = c.CreateCommand();
            alter.CommandText = "ALTER TABLE ngcp_odoo_medusa_sync_settings ADD COLUMN outbox_expected_database TEXT";
            await alter.ExecuteNonQueryAsync();
        }
        // Inbox (2026-11-27, Odoo outbox v1): every event accepted from Odoo, then processed in the background.
        var inbox = c.CreateCommand();
        inbox.CommandText = @"
            CREATE TABLE IF NOT EXISTS ngcp_outbox_inbox (
                event_uid         TEXT    NOT NULL PRIMARY KEY,
                seq               INTEGER,
                entity            TEXT    NOT NULL,
                entity_id         INTEGER NOT NULL,
                event_type        TEXT,
                origin            TEXT,
                company_id        INTEGER,
                occurred_at       TEXT,
                received_at       TEXT    NOT NULL,
                odoo_database     TEXT,
                batch_id          TEXT,
                state             TEXT    NOT NULL CHECK (state IN ('pending','processed','failed','gave_up')),
                attempts          INTEGER NOT NULL DEFAULT 0,
                next_at           TEXT,
                processed_at      TEXT,
                run_id            TEXT,
                action            TEXT,
                medusa_product_id TEXT,
                detail            TEXT,
                raw               TEXT
            );
            CREATE INDEX IF NOT EXISTS ix_ngcp_outbox_inbox_due ON ngcp_outbox_inbox (state, next_at);";
        await inbox.ExecuteNonQueryAsync();
        // Push trace (2026-11-17, "There should be a trace as well in the simulator (recorded as a push)"):
        // one row per push received from Odoo, accepted or not — persisted, unlike the in-memory run history.
        var pl = c.CreateCommand();
        pl.CommandText = @"
            CREATE TABLE IF NOT EXISTS ngcp_odoo_medusa_push_log (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                received_at      TEXT    NOT NULL,
                remote_ip        TEXT,
                odoo_database    TEXT,
                outbox_row_ids   TEXT    NOT NULL DEFAULT '[]',
                product_tmpl_ids TEXT    NOT NULL DEFAULT '[]',
                categ_ids        TEXT    NOT NULL DEFAULT '[]',
                http_status      INTEGER NOT NULL,
                outcome          TEXT    NOT NULL,
                run_id           TEXT,
                summary          TEXT,
                results          TEXT,
                error            TEXT,
                duration_ms      INTEGER NOT NULL DEFAULT 0
            );";
        await pl.ExecuteNonQueryAsync();

        var ins = c.CreateCommand();
        ins.CommandText = "INSERT OR IGNORE INTO ngcp_odoo_medusa_sync_settings (id, webhook_secret, updated_at) VALUES (1, $s, $u)";
        ins.Parameters.AddWithValue("$s", NewSecret());
        ins.Parameters.AddWithValue("$u", Now());
        await ins.ExecuteNonQueryAsync();
    }

    private static string NewSecret() => Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
    private static string Now() => DateTime.UtcNow.ToString("o");

    public async Task<OdooMedusaSyncSettings> GetSettingsAsync()
    {
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT category_ids, include_children, poll_minutes, mirror_categories, sales_channel_ids, webhook_enabled, webhook_secret, cursor, last_full_at, change_source, push_enabled, outbox_expected_database FROM ngcp_odoo_medusa_sync_settings WHERE id = 1";
        await using var r = await cmd.ExecuteReaderAsync();
        if (!await r.ReadAsync()) throw new InvalidOperationException("sync settings row missing");
        return new OdooMedusaSyncSettings(
            JsonSerializer.Deserialize<List<int>>(r.GetString(0)) ?? new(),
            r.GetInt64(1) != 0,
            (int)r.GetInt64(2),
            r.GetInt64(3) != 0,
            JsonSerializer.Deserialize<List<string>>(r.GetString(4)) ?? new(),
            r.GetInt64(5) != 0,
            r.GetString(6),
            r.IsDBNull(7) ? null : r.GetString(7),
            r.IsDBNull(8) ? null : r.GetString(8),
            r.IsDBNull(9) ? "write_date" : r.GetString(9),
            !r.IsDBNull(10) && r.GetInt64(10) != 0,
            r.IsDBNull(11) ? null : r.GetString(11));
    }

    public async Task<OdooMedusaSyncSettings> UpdateSettingsAsync(JsonElement body)
    {
        var current = await GetSettingsAsync();
        var categories = current.CategoryIds;
        var includeChildren = current.IncludeChildren;
        var poll = current.PollMinutes;
        var mirror = current.MirrorCategories;
        var channels = current.SalesChannelIds;
        var webhookEnabled = current.WebhookEnabled;
        var changeSource = current.ChangeSource;
        var pushEnabled = current.PushEnabled;
        var expectedDb = current.ExpectedDatabase;
        if (body.TryGetProperty("expected_database", out var ed) && ed.ValueKind is JsonValueKind.String or JsonValueKind.Null)
            expectedDb = string.IsNullOrWhiteSpace(ed.ValueKind == JsonValueKind.String ? ed.GetString() : null) ? null : ed.GetString()!.Trim();
        if (body.TryGetProperty("push_enabled", out var pe) && (pe.ValueKind is JsonValueKind.True or JsonValueKind.False))
            pushEnabled = pe.GetBoolean();
        var resetCursor = false;
        if (body.TryGetProperty("change_source", out var cs) && cs.GetString() is "write_date" or "outbox")
        {
            // The two sources use different cursors (a timestamp vs an outbox row id), so switching starts
            // over with a full reconcile.
            if (cs.GetString() != changeSource) resetCursor = true;
            changeSource = cs.GetString()!;
        }

        if (body.TryGetProperty("category_ids", out var ci) && ci.ValueKind == JsonValueKind.Array)
        {
            var next = ci.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.Number).Select(e => e.GetInt32()).Distinct().OrderBy(x => x).ToList();
            // A scope change must be applied to the WHOLE catalogue, not just to products edited after it —
            // clearing the cursor makes the next scheduled run a full reconcile.
            if (!next.SequenceEqual(categories.OrderBy(x => x))) resetCursor = true;
            categories = next;
        }
        if (body.TryGetProperty("include_children", out var ic) && (ic.ValueKind is JsonValueKind.True or JsonValueKind.False))
        {
            if (ic.GetBoolean() != includeChildren) resetCursor = true;
            includeChildren = ic.GetBoolean();
        }
        if (body.TryGetProperty("poll_minutes", out var pm) && pm.ValueKind == JsonValueKind.Number)
            poll = Math.Clamp(pm.GetInt32(), 0, 1440);
        if (body.TryGetProperty("mirror_categories", out var mc) && (mc.ValueKind is JsonValueKind.True or JsonValueKind.False))
            mirror = mc.GetBoolean();
        if (body.TryGetProperty("sales_channel_ids", out var sc) && sc.ValueKind == JsonValueKind.Array)
            channels = sc.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString()!).Distinct().ToList();
        if (body.TryGetProperty("webhook_enabled", out var we) && (we.ValueKind is JsonValueKind.True or JsonValueKind.False))
            webhookEnabled = we.GetBoolean();

        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = @"UPDATE ngcp_odoo_medusa_sync_settings SET category_ids=$c, include_children=$i, poll_minutes=$p,
            mirror_categories=$m, sales_channel_ids=$s, webhook_enabled=$w, change_source=$cs, push_enabled=$pe, outbox_expected_database=$ed, updated_at=$u" + (resetCursor ? ", cursor=NULL" : "") + " WHERE id=1";
        cmd.Parameters.AddWithValue("$c", JsonSerializer.Serialize(categories));
        cmd.Parameters.AddWithValue("$i", includeChildren ? 1 : 0);
        cmd.Parameters.AddWithValue("$p", poll);
        cmd.Parameters.AddWithValue("$m", mirror ? 1 : 0);
        cmd.Parameters.AddWithValue("$s", JsonSerializer.Serialize(channels));
        cmd.Parameters.AddWithValue("$w", webhookEnabled ? 1 : 0);
        cmd.Parameters.AddWithValue("$cs", changeSource);
        cmd.Parameters.AddWithValue("$pe", pushEnabled ? 1 : 0);
        cmd.Parameters.AddWithValue("$ed", (object?)expectedDb ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$u", Now());
        await cmd.ExecuteNonQueryAsync();
        return await GetSettingsAsync();
    }

    public async Task<OdooMedusaSyncSettings> RotateSecretAsync()
    {
        await ExecAsync("UPDATE ngcp_odoo_medusa_sync_settings SET webhook_secret=$s, updated_at=$u WHERE id=1", ("$s", NewSecret()), ("$u", Now()));
        return await GetSettingsAsync();
    }

    public Task ResetCursorAsync() => ExecAsync("UPDATE ngcp_odoo_medusa_sync_settings SET cursor=NULL, updated_at=$u WHERE id=1", ("$u", Now()));

    private async Task ExecAsync(string sql, params (string, object?)[] args)
    {
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (k, v) in args) cmd.Parameters.AddWithValue(k, v ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync();
    }

    private sealed class ProductState
    {
        public int OdooId;
        public string? MedusaProductId;
        public string? Fingerprint;
        public string State = "";
        public Dictionary<string, string> VariantMap = new();
    }

    private async Task<Dictionary<int, ProductState>> LoadStatesAsync()
    {
        var map = new Dictionary<int, ProductState>();
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT odoo_product_tmpl_id, medusa_product_id, fingerprint, state, variant_map FROM ngcp_odoo_medusa_product_sync";
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
        {
            var s = new ProductState
            {
                OdooId = (int)r.GetInt64(0),
                MedusaProductId = r.IsDBNull(1) ? null : r.GetString(1),
                Fingerprint = r.IsDBNull(2) ? null : r.GetString(2),
                State = r.GetString(3),
                VariantMap = JsonSerializer.Deserialize<Dictionary<string, string>>(r.IsDBNull(4) ? "{}" : r.GetString(4)) ?? new(),
            };
            map[s.OdooId] = s;
        }
        return map;
    }

    private Task SaveStateAsync(int odooId, string? medusaId, string? name, string? writeDate, string? fingerprint, string state, Dictionary<string, string>? variantMap, string? error, bool synced)
        => ExecAsync(@"INSERT INTO ngcp_odoo_medusa_product_sync
                (odoo_product_tmpl_id, medusa_product_id, odoo_name, odoo_write_date, fingerprint, state, variant_map, last_synced_at, last_error, updated_at)
            VALUES ($id, $m, $n, $w, $f, $s, COALESCE($v, '{}'), $ls, $e, $u)
            ON CONFLICT(odoo_product_tmpl_id) DO UPDATE SET
                medusa_product_id = COALESCE($m, medusa_product_id),
                odoo_name = COALESCE($n, odoo_name),
                odoo_write_date = COALESCE($w, odoo_write_date),
                fingerprint = CASE WHEN $f IS NULL AND $s = 'error' THEN fingerprint ELSE $f END,
                state = $s,
                variant_map = COALESCE($v, variant_map),
                last_synced_at = COALESCE($ls, last_synced_at),
                last_error = $e,
                updated_at = $u",
            ("$id", odooId), ("$m", medusaId), ("$n", name), ("$w", writeDate), ("$f", fingerprint), ("$s", state),
            ("$v", variantMap is null ? null : JsonSerializer.Serialize(variantMap)), ("$ls", synced ? Now() : null), ("$e", error), ("$u", Now()));

    public async Task<List<Dictionary<string, object?>>> ListProductStatesAsync()
    {
        var rows = new List<Dictionary<string, object?>>();
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT odoo_product_tmpl_id, medusa_product_id, odoo_name, odoo_write_date, state, variant_map, last_synced_at, last_error, updated_at FROM ngcp_odoo_medusa_product_sync ORDER BY odoo_name COLLATE NOCASE";
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
        {
            var vm = JsonSerializer.Deserialize<Dictionary<string, string>>(r.IsDBNull(5) ? "{}" : r.GetString(5)) ?? new();
            rows.Add(new()
            {
                ["odoo_product_tmpl_id"] = r.GetInt64(0),
                ["medusa_product_id"] = r.IsDBNull(1) ? null : r.GetString(1),
                ["odoo_name"] = r.IsDBNull(2) ? null : r.GetString(2),
                ["odoo_write_date"] = r.IsDBNull(3) ? null : r.GetString(3),
                ["state"] = r.GetString(4),
                ["variant_count"] = vm.Count,
                ["last_synced_at"] = r.IsDBNull(6) ? null : r.GetString(6),
                ["last_error"] = r.IsDBNull(7) ? null : r.GetString(7),
                ["updated_at"] = r.GetString(8),
            });
        }
        return rows;
    }

    // =========================================================================
    // Product detail (2026-11-27, "clicking on a product we see the whole product detail")
    // =========================================================================
    // One call gathers the three views of a product: what Odoo holds now (template, all variants incl.
    // archived, attribute lines), what NGCP keeps (sync state, hub link, the payload it would send now and
    // whether that still matches the last fingerprint) and what Medusa holds (product, options, variants,
    // categories, sales channels), plus the change history (Odoo outbox events + NGCP inbox). Read-only.
    // Each section carries its own error, so one unreachable system never hides the other two.

    public async Task<JsonObject> ProductDetailAsync(int odooId)
    {
        var result = new JsonObject { ["odoo_product_tmpl_id"] = odooId };
        var errors = new JsonObject();
        result["errors"] = errors;

        // --- NGCP state ---------------------------------------------------------------
        string? stateMedusaId = null, stateFingerprint = null, stateName = null;
        await using (var c = new SqliteConnection(_sqlite))
        {
            await c.OpenAsync();
            var cmd = c.CreateCommand();
            cmd.CommandText = @"SELECT medusa_product_id, odoo_name, odoo_write_date, fingerprint, state, variant_map, last_synced_at, last_error, updated_at
                FROM ngcp_odoo_medusa_product_sync WHERE odoo_product_tmpl_id = $id";
            cmd.Parameters.AddWithValue("$id", odooId);
            await using var r = await cmd.ExecuteReaderAsync();
            if (await r.ReadAsync())
            {
                stateMedusaId = r.IsDBNull(0) ? null : r.GetString(0);
                stateName = r.IsDBNull(1) ? null : r.GetString(1);
                stateFingerprint = r.IsDBNull(3) ? null : r.GetString(3);
                result["ngcp"] = new JsonObject
                {
                    ["medusa_product_id"] = stateMedusaId,
                    ["odoo_name"] = stateName,
                    ["odoo_write_date"] = r.IsDBNull(2) ? null : r.GetString(2),
                    ["fingerprint"] = stateFingerprint,
                    ["state"] = r.GetString(4),
                    ["variant_map"] = JsonNode.Parse(r.IsDBNull(5) ? "{}" : r.GetString(5)),
                    ["last_synced_at"] = r.IsDBNull(6) ? null : r.GetString(6),
                    ["last_error"] = r.IsDBNull(7) ? null : r.GetString(7),
                    ["updated_at"] = r.GetString(8),
                };
            }
        }
        string? hubMedusaId = null;
        try { hubMedusaId = await HubMedusaIdAsync(odooId); } catch (Exception e) when (e is SqliteException or InvalidOperationException) { }
        result["hub_medusa_product_id"] = hubMedusaId;

        // inbox history
        var inbox = new JsonArray();
        await using (var c = new SqliteConnection(_sqlite))
        {
            await c.OpenAsync();
            var cmd = c.CreateCommand();
            cmd.CommandText = @"SELECT event_uid, seq, event_type, origin, occurred_at, received_at, state, attempts, action, medusa_product_id, detail
                FROM ngcp_outbox_inbox WHERE entity = 'product' AND entity_id = $id ORDER BY received_at DESC LIMIT 30";
            cmd.Parameters.AddWithValue("$id", odooId);
            await using var r = await cmd.ExecuteReaderAsync();
            string? S(SqliteDataReader rd, int i) => rd.IsDBNull(i) ? null : rd.GetValue(i)?.ToString();
            while (await r.ReadAsync())
                inbox.Add(new JsonObject
                {
                    ["event_uid"] = S(r, 0), ["seq"] = r.IsDBNull(1) ? null : r.GetInt64(1), ["event_type"] = S(r, 2), ["origin"] = S(r, 3),
                    ["occurred_at"] = S(r, 4), ["received_at"] = S(r, 5), ["state"] = S(r, 6), ["attempts"] = r.GetInt64(7),
                    ["action"] = S(r, 8), ["medusa_product_id"] = S(r, 9), ["detail"] = S(r, 10),
                });
        }
        result["inbox"] = inbox;

        Conn conn;
        try { conn = await LoadConnAsync(); }
        catch (SyncUpstreamException e) { errors["connections"] = e.Message; return result; }
        var settings = await GetSettingsAsync();

        // --- Odoo -------------------------------------------------------------------------
        try
        {
            var fields = await FieldsAsync(conn);
            var tmplRows = await OdooAsync(conn, "product.template", "read", new JsonObject
            {
                ["ids"] = IdArray(new[] { odooId }),
                ["fields"] = Fields(fields, "product.template", "name", "active", "sale_ok", "purchase_ok", "type", "categ_id", "default_code", "barcode",
                    "description_sale", "description", "list_price", "uom_id", "company_id", "product_tag_ids", "weight", "volume",
                    "attribute_line_ids", "product_variant_ids", "create_date", "write_date"),
                ["context"] = InactiveCtx(),
            }) as JsonArray;
            var tmplNode = tmplRows?.FirstOrDefault() as JsonObject;
            if (tmplNode is null)
            {
                result["odoo"] = new JsonObject { ["exists"] = false };
            }
            else
            {
                var odoo = new JsonObject { ["exists"] = true, ["template"] = tmplNode.DeepClone() };
                // Every variant, archived ones included (product_variant_ids lists only active ones).
                var variantIds = await OdooAsync(conn, "product.product", "search", new JsonObject
                {
                    ["domain"] = new JsonArray(new JsonArray("product_tmpl_id", "=", odooId)), ["context"] = InactiveCtx(),
                }) as JsonArray;
                var vIds = IdList(variantIds);
                var variantRows = vIds.Count == 0 ? new JsonArray() : await OdooAsync(conn, "product.product", "read", new JsonObject
                {
                    ["ids"] = IdArray(vIds),
                    ["fields"] = Fields(fields, "product.product", "display_name", "default_code", "barcode", "active", "lst_price",
                        "product_template_attribute_value_ids", "write_date"),
                    ["context"] = InactiveCtx(),
                }) as JsonArray ?? new JsonArray();
                var ptavIds = variantRows.SelectMany(v => IdList(v?["product_template_attribute_value_ids"])).Distinct().ToList();
                var ptavs = ptavIds.Count == 0 ? new() : await ReadPtavsAsync(conn, ptavIds);
                var variantsOut = new JsonArray();
                foreach (var v in variantRows)
                {
                    var vo = (JsonObject)v!.DeepClone();
                    vo["attribute_values"] = new JsonArray(IdList(v["product_template_attribute_value_ids"]).Where(ptavs.ContainsKey)
                        .Select(p => (JsonNode)new JsonObject { ["attribute"] = ptavs[p].Attribute, ["value"] = ptavs[p].Value }).ToArray());
                    variantsOut.Add(vo);
                }
                odoo["variants"] = variantsOut;
                var lineIds = IdList(tmplNode["attribute_line_ids"]);
                if (lineIds.Count > 0)
                {
                    var lines = await OdooAsync(conn, "product.template.attribute.line", "read", new JsonObject
                    {
                        ["ids"] = IdArray(lineIds), ["fields"] = new JsonArray("attribute_id", "value_ids"),
                    }) as JsonArray ?? new JsonArray();
                    var valueIds = lines.SelectMany(l => IdList(l?["value_ids"])).Distinct().ToList();
                    var values = valueIds.Count == 0 ? new JsonArray() : await OdooAsync(conn, "product.attribute.value", "read", new JsonObject
                    {
                        ["ids"] = IdArray(valueIds), ["fields"] = new JsonArray("name"),
                    }) as JsonArray ?? new JsonArray();
                    var valueName = values.ToDictionary(x => x!["id"]!.GetValue<int>(), x => Str(x!["name"]) ?? "");
                    odoo["attribute_lines"] = new JsonArray(lines.Select(l => (JsonNode)new JsonObject
                    {
                        ["attribute"] = M2oName(l?["attribute_id"]),
                        ["values"] = new JsonArray(IdList(l?["value_ids"]).Select(i => (JsonNode)JsonValue.Create(valueName.GetValueOrDefault(i, $"#{i}"))!).ToArray()),
                    }).ToArray());
                }
                else odoo["attribute_lines"] = new JsonArray();
                var inScope = await InScopeAsync(conn, settings, new[] { odooId });
                odoo["in_scope"] = inScope.Contains(odooId);
                result["odoo"] = odoo;

                // Prices per market (pricelists). Own error, so a pricelist problem never hides the product.
                try
                {
                    // Active variants; if all are archived (e.g. archived product), still show their prices.
                    var priced = variantsOut.Where(v => v?["active"]?.GetValue<bool>() != false).ToList();
                    if (priced.Count == 0) priced = variantsOut.ToList();
                    var active = priced.Take(12)
                        .Select(v => (Id: v!["id"]!.GetValue<int>(),
                                      Label: string.Join(" / ", (v["attribute_values"] as JsonArray ?? new JsonArray()).Select(a => Str(a?["value"]) ?? "")) is { Length: > 0 } l ? l : "Default"))
                        .ToList();
                    result["pricelists"] = await ReadPricesAsync(conn, odooId, M2oId(tmplNode["categ_id"]), active);
                    result["price_variants"] = new JsonArray(active.Select(a => (JsonNode)new JsonObject { ["id"] = a.Id, ["label"] = a.Label }).ToArray());
                }
                catch (SyncUpstreamException e) { errors["pricelists"] = e.Message; }

                // What NGCP would send to Medusa right now, and whether it still matches the last sync.
                var templates = await ReadTemplatesAsync(conn, fields, new[] { odooId });
                if (templates.TryGetValue(odooId, out var t))
                {
                    var vmap = await ReadVariantsAsync(conn, fields, t.VariantIds);
                    var pmap = await ReadPtavsAsync(conn, vmap.Values.SelectMany(v => v.PtavIds).Distinct().ToList());
                    var desired = BuildDesired(t, vmap, pmap, settings, await LoadCategoryMapAsync());
                    var fp = Fingerprint(desired, settings);
                    result["desired"] = new JsonObject
                    {
                        ["title"] = desired.Title, ["handle"] = desired.Handle, ["status"] = desired.Status, ["description"] = desired.Description,
                        ["external_id"] = desired.ExternalId, ["category_id"] = desired.CategoryId, ["metadata"] = desired.Metadata.DeepClone(),
                        ["options"] = new JsonArray(desired.Options.Select(o => (JsonNode)new JsonObject
                        {
                            ["title"] = o.Title, ["values"] = new JsonArray(o.Values.Select(x => (JsonNode)JsonValue.Create(x)!).ToArray()),
                        }).ToArray()),
                        ["variants"] = new JsonArray(desired.Variants.Select(v => (JsonNode)new JsonObject
                        {
                            ["odoo_product_id"] = v.OdooId, ["title"] = v.Title, ["sku"] = v.Sku, ["barcode"] = v.Barcode,
                            ["options"] = new JsonObject(v.Options.Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)JsonValue.Create(kv.Value)))),
                        }).ToArray()),
                        ["fingerprint"] = fp,
                        ["matches_last_sync"] = stateFingerprint is not null && stateFingerprint == fp,
                    };
                }
            }
        }
        catch (SyncUpstreamException e) { errors["odoo"] = e.Message; }

        // Odoo outbox events for this product (needs ru_outbox; silently absent otherwise).
        try
        {
            var events = await OdooAsync(conn, "ru.outbox.event", "search_read", new JsonObject
            {
                ["domain"] = new JsonArray(new JsonArray("entity", "=", "product"), new JsonArray("entity_id", "=", odooId)),
                ["fields"] = new JsonArray("id", "event_uid", "occurred_at", "event_type", "origin", "source_model", "changed_fields"),
                ["order"] = "id desc", ["limit"] = 30,
            }) as JsonArray;
            result["odoo_events"] = events?.DeepClone() ?? new JsonArray();
        }
        catch (SyncUpstreamException e) { errors["odoo_events"] = e.Message; }

        // --- Medusa -------------------------------------------------------------------------
        var medusaId = stateMedusaId ?? hubMedusaId;
        if (medusaId is null)
        {
            try
            {
                var found = await MedusaAsync(conn, HttpMethod.Get, $"/admin/products?external_id={Uri.EscapeDataString(ExternalPrefix + odooId)}&fields=id&limit=1");
                medusaId = (found?["products"] as JsonArray)?.FirstOrDefault()?["id"]?.GetValue<string>();
            }
            catch (SyncUpstreamException e) { errors["medusa"] = e.Message; }
        }
        if (medusaId is not null)
        {
            try
            {
                var p = await MedusaAsync(conn, HttpMethod.Get,
                    $"/admin/products/{medusaId}?fields=*variants,*variants.options,*options,*options.values,*categories,*sales_channels,*tags,*type,*collection",
                    allow404: true);
                result["medusa"] = p?["product"]?.DeepClone() ?? new JsonObject { ["missing"] = true, ["id"] = medusaId };
            }
            catch (SyncUpstreamException e) { errors["medusa"] = e.Message; }
        }
        return result;
    }

    // Prices per market (2026-11-27, "the pricelist is important in the product ... the price of the product in different
    // markets (as of now countries)"). One row per Odoo pricelist (all companies the API user can read), with the countries of
    // its country groups, the price of every active variant computed by Odoo itself (public product.product.get_contextual_price
    // with the pricelist in the context — the same computation as a sales order / POS), and the pricelist rules that can apply to
    // this product. A pricelist with no applicable rule silently falls back to the product's sales price: flagged.
    // Display only — prices are not synced to Medusa.
    private async Task<JsonArray> ReadPricesAsync(Conn conn, int tmplId, int? categId, List<(int Id, string Label)> variants)
    {
        var companies = IdList(await OdooAsync(conn, "res.company", "search", new JsonObject { ["domain"] = new JsonArray() }));
        var ctxAll = new JsonObject { ["allowed_company_ids"] = IdArray(companies) };
        var pls = await OdooAsync(conn, "product.pricelist", "search_read", new JsonObject
        {
            ["domain"] = new JsonArray(),
            ["fields"] = new JsonArray("name", "currency_id", "company_id", "country_group_ids", "sequence"),
            ["order"] = "sequence, id", ["limit"] = 60, ["context"] = ctxAll.DeepClone(),
        }) as JsonArray ?? new JsonArray();
        if (pls.Count == 0) return new JsonArray();

        // Country groups → countries.
        var groupIds = pls.SelectMany(p => IdList(p?["country_group_ids"])).Distinct().ToList();
        var groups = groupIds.Count == 0 ? new JsonArray() : await OdooAsync(conn, "res.country.group", "read", new JsonObject
        {
            ["ids"] = IdArray(groupIds), ["fields"] = new JsonArray("name", "country_ids"), ["context"] = ctxAll.DeepClone(),
        }) as JsonArray ?? new JsonArray();
        var countryIds = groups.SelectMany(g => IdList(g?["country_ids"])).Distinct().ToList();
        var countries = countryIds.Count == 0 ? new JsonArray() : await OdooAsync(conn, "res.country", "read", new JsonObject
        {
            ["ids"] = IdArray(countryIds), ["fields"] = new JsonArray("code", "name"),
        }) as JsonArray ?? new JsonArray();
        var countryById = countries.ToDictionary(c => c!["id"]!.GetValue<int>(), c => (Code: Str(c!["code"]) ?? "", Name: Str(c!["name"]) ?? ""));
        var groupById = groups.ToDictionary(g => g!["id"]!.GetValue<int>(), g => (Name: Str(g!["name"]) ?? "", Countries: IdList(g!["country_ids"])));

        // Rules that can apply to this product: global, its category (or a parent), the template, one of its variants.
        var plIds = pls.Select(p => p!["id"]!.GetValue<int>()).ToList();
        var vIds = variants.Select(v => v.Id).ToList();
        var scope = new List<JsonNode>
        {
            new JsonArray("applied_on", "=", "3_global"),
            new JsonArray("product_tmpl_id", "=", tmplId),
            new JsonArray("product_id", "in", IdArray(vIds)),
        };
        if (categId is int cid) scope.Add(new JsonArray("categ_id", "parent_of", cid));
        var domain = new JsonArray(new JsonArray("pricelist_id", "in", IdArray(plIds)));
        for (var i = 1; i < scope.Count; i++) domain.Add("|");
        foreach (var leaf in scope) domain.Add(leaf.DeepClone());
        var items = await OdooAsync(conn, "product.pricelist.item", "search_read", new JsonObject
        {
            ["domain"] = domain,
            ["fields"] = new JsonArray("pricelist_id", "applied_on", "name", "price", "min_quantity", "date_start", "date_end", "product_id", "categ_id"),
            ["context"] = ctxAll.DeepClone(),
        }) as JsonArray ?? new JsonArray();

        var output = new JsonArray();
        var calls = 0;
        foreach (var p in pls)
        {
            var plId = p!["id"]!.GetValue<int>();
            var plCompany = M2oId(p["company_id"]);
            var groupList = IdList(p["country_group_ids"]).Where(groupById.ContainsKey).ToList();
            var ctries = groupList.SelectMany(g => groupById[g].Countries).Distinct().Where(countryById.ContainsKey)
                .Select(c => (JsonNode)new JsonObject { ["code"] = countryById[c].Code, ["name"] = countryById[c].Name }).ToArray();
            // Compute in the pricelist's company (first in allowed_company_ids = the active company).
            var allowed = new JsonArray();
            if (plCompany is int pc) allowed.Add(pc);
            foreach (var c in companies.Where(c => c != plCompany)) allowed.Add(c);
            var prices = new JsonObject();
            string? priceError = null;
            foreach (var v in variants)
            {
                if (++calls > 300) { priceError = "too many pricelists × variants — prices not computed for the rest"; break; }
                try
                {
                    var price = await OdooAsync(conn, "product.product", "get_contextual_price", new JsonObject
                    {
                        ["ids"] = IdArray(new[] { v.Id }),
                        ["context"] = new JsonObject { ["pricelist"] = plId, ["quantity"] = 1, ["allowed_company_ids"] = allowed.DeepClone() },
                    });
                    prices[v.Id.ToString()] = price?.DeepClone();
                }
                catch (SyncUpstreamException e) { priceError = e.Message; break; }
            }
            var rules = items.Where(it => M2oId(it?["pricelist_id"]) == plId).Select(it => (JsonNode)new JsonObject
            {
                ["name"] = Str(it!["name"]), ["price"] = Str(it["price"]), ["applied_on"] = Str(it["applied_on"]),
                ["variant"] = M2oName(it["product_id"]), ["category"] = M2oName(it["categ_id"]),
                ["min_quantity"] = it["min_quantity"]?.DeepClone(), ["date_start"] = Str(it["date_start"]), ["date_end"] = Str(it["date_end"]),
            }).ToArray();
            output.Add(new JsonObject
            {
                ["id"] = plId,
                ["name"] = Str(p["name"]),
                ["currency"] = M2oName(p["currency_id"]),
                ["company"] = M2oName(p["company_id"]),
                ["country_groups"] = new JsonArray(groupList.Select(g => (JsonNode)JsonValue.Create(groupById[g].Name)!).ToArray()),
                ["countries"] = new JsonArray(ctries),
                ["prices"] = prices,
                ["price_error"] = priceError,
                ["rules"] = new JsonArray(rules),
                ["falls_back_to_sales_price"] = rules.Length == 0,
            });
        }
        return output;
    }

    // =========================================================================
    // Remove a product (2026-11-27, "remove a product from the list ... must remove it from Medusa as well")
    // =========================================================================
    // Deletes the Medusa product (Medusa soft-deletes it; order lines keep their own copy of title and SKU),
    // then forgets it in NGCP: the sync-state row goes and the hub row's Medusa link is cleared (the hub row
    // itself stays: it also carries the tcPOS / Hapio links). Odoo is never touched.
    // Guard: a product that is still ACTIVE and IN SCOPE in Odoo would simply be re-created in Medusa at its
    // next change or the next full reconcile, so that case needs force=true (the UI asks first).

    public sealed record RemoveOutcome(int Status, object Body);

    public async Task<RemoveOutcome> RemoveProductAsync(int odooId, bool force)
    {
        if (!await _runLock.WaitAsync(TimeSpan.FromSeconds(25)))
            return new RemoveOutcome(409, new { error = "A sync run is in progress — try again in a moment." });
        try
        {
            string? stateMedusaId = null;
            var hasState = false;
            await using (var c = new SqliteConnection(_sqlite))
            {
                await c.OpenAsync();
                var cmd = c.CreateCommand();
                cmd.CommandText = "SELECT medusa_product_id FROM ngcp_odoo_medusa_product_sync WHERE odoo_product_tmpl_id = $id";
                cmd.Parameters.AddWithValue("$id", odooId);
                await using var r = await cmd.ExecuteReaderAsync();
                if (await r.ReadAsync()) { hasState = true; stateMedusaId = r.IsDBNull(0) ? null : r.GetString(0); }
            }
            var hubMedusaId = await HubMedusaIdAsync(odooId);
            if (!hasState && hubMedusaId is null)
                return new RemoveOutcome(404, new { error = $"Odoo product {odooId} is not in NGCP's list." });

            Conn conn;
            try { conn = await LoadConnAsync(); }
            catch (SyncUpstreamException e) { return new RemoveOutcome(503, new { error = e.Message }); }

            // Is it still live in Odoo?
            string? odooStatus;
            try
            {
                var rows = await OdooAsync(conn, "product.template", "read", new JsonObject
                {
                    ["ids"] = IdArray(new[] { odooId }), ["fields"] = new JsonArray("active"), ["context"] = InactiveCtx(),
                }) as JsonArray;
                var row = rows?.FirstOrDefault();
                if (row is null) odooStatus = "deleted";
                else if (row["active"]?.GetValue<bool>() == false) odooStatus = "archived";
                else
                {
                    var settings = await GetSettingsAsync();
                    odooStatus = (await InScopeAsync(conn, settings, new[] { odooId })).Contains(odooId) ? "active_in_scope" : "out_of_scope";
                }
            }
            catch (SyncUpstreamException e)
            {
                if (!force) return new RemoveOutcome(409, new { error = $"Odoo could not be checked ({e.Message}). Remove anyway?", needs_force = true });
                odooStatus = "unknown";
            }
            if (odooStatus == "active_in_scope" && !force)
                return new RemoveOutcome(409, new
                {
                    error = "This product is still active in Odoo and in a synced category: it will be created again in Medusa at its next change or at the next full reconcile. Archive it in Odoo or move it out of the synced categories first — or remove it anyway.",
                    needs_force = true,
                });

            // Medusa first: if that fails, NGCP keeps its link so the removal can be retried.
            var medusaId = stateMedusaId ?? hubMedusaId;
            if (medusaId is null)
            {
                var found = await MedusaAsync(conn, HttpMethod.Get, $"/admin/products?external_id={Uri.EscapeDataString(ExternalPrefix + odooId)}&fields=id&limit=1");
                medusaId = (found?["products"] as JsonArray)?.FirstOrDefault()?["id"]?.GetValue<string>();
            }
            var medusaDeleted = false;
            if (medusaId is not null)
            {
                try { medusaDeleted = await MedusaAsync(conn, HttpMethod.Delete, $"/admin/products/{medusaId}", allow404: true) is not null; }
                catch (SyncUpstreamException e) { return new RemoveOutcome(502, new { error = $"Medusa refused the deletion — nothing was changed in NGCP. {e.Message}" }); }
            }

            await ExecAsync("DELETE FROM ngcp_odoo_medusa_product_sync WHERE odoo_product_tmpl_id = $id", ("$id", odooId));
            await using (var c = new SqliteConnection(_sqlite))
            {
                await c.OpenAsync();
                if (await HubAvailableAsync(c) && medusaId is not null)
                {
                    var upd = c.CreateCommand();
                    upd.CommandText = @"UPDATE ngcp_article_medusa_link SET medusa_product_id = NULL, medusa_variant_id = NULL, updated_at = $u
                        WHERE odoo_product_tmpl_id = $id AND medusa_product_id = $m";
                    upd.Parameters.AddWithValue("$u", Now());
                    upd.Parameters.AddWithValue("$id", odooId);
                    upd.Parameters.AddWithValue("$m", medusaId);
                    await upd.ExecuteNonQueryAsync();
                }
            }
            return new RemoveOutcome(200, new
            {
                removed = true,
                odoo_product_tmpl_id = odooId,
                odoo_status = odooStatus,
                medusa_product_id = medusaId,
                medusa_deleted = medusaDeleted,
                note = medusaId is null ? "No Medusa product was linked — only NGCP's list entry was removed."
                    : medusaDeleted ? "Deleted in Medusa and removed from NGCP's list."
                    : "The Medusa product was already gone — NGCP's list entry was removed.",
                warning = odooStatus == "active_in_scope" ? "Still active and in scope in Odoo: it will come back at its next change or the next full reconcile." : null,
            });
        }
        finally { _runLock.Release(); }
    }

    private async Task<Dictionary<int, string>> LoadCategoryMapAsync()
    {
        var map = new Dictionary<int, string>();
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT odoo_categ_id, medusa_category_id FROM ngcp_odoo_medusa_category_sync";
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync()) map[(int)r.GetInt64(0)] = r.GetString(1);
        return map;
    }

    // --- Hub row (ngcp_article_medusa_link) ----------------------------------
    // Only touched when the hub table and its odoo_product_tmpl_id column exist — both are created by
    // Program.cs's SQLite init, but this class must not crash on an older database.
    private async Task<bool> HubAvailableAsync(SqliteConnection c)
    {
        var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT COUNT(*) FROM pragma_table_info('ngcp_article_medusa_link') WHERE name IN ('odoo_product_tmpl_id','medusa_product_id')";
        return Convert.ToInt64(await cmd.ExecuteScalarAsync()) == 2;
    }

    private async Task<string?> HubMedusaIdAsync(int odooId)
    {
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        if (!await HubAvailableAsync(c)) return null;
        var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT medusa_product_id FROM ngcp_article_medusa_link WHERE odoo_product_tmpl_id = $id AND medusa_product_id IS NOT NULL AND medusa_product_id <> '' LIMIT 1";
        cmd.Parameters.AddWithValue("$id", odooId);
        return (await cmd.ExecuteScalarAsync()) as string;
    }

    /// <summary>Writes the Medusa id into a hub row for this Odoo template that has none yet. Returns a warning when the hub row already points at a DIFFERENT Medusa product.</summary>
    private async Task<string?> WriteHubAsync(int odooId, string medusaId, string? singleVariantId)
    {
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        if (!await HubAvailableAsync(c)) return null;
        var check = c.CreateCommand();
        check.CommandText = "SELECT medusa_product_id FROM ngcp_article_medusa_link WHERE odoo_product_tmpl_id = $id";
        check.Parameters.AddWithValue("$id", odooId);
        var existing = new List<string?>();
        await using (var r = await check.ExecuteReaderAsync())
            while (await r.ReadAsync()) existing.Add(r.IsDBNull(0) ? null : r.GetString(0));
        if (existing.Count == 0) return null;
        var conflict = existing.FirstOrDefault(e => !string.IsNullOrEmpty(e) && e != medusaId);
        if (conflict is not null)
            return $"hub row for Odoo template {odooId} points at Medusa {conflict}, sync uses {medusaId} — left the hub row unchanged";
        var upd = c.CreateCommand();
        upd.CommandText = @"UPDATE ngcp_article_medusa_link SET medusa_product_id = $m,
                medusa_variant_id = COALESCE(medusa_variant_id, $v), updated_at = $u
            WHERE odoo_product_tmpl_id = $id AND (medusa_product_id IS NULL OR medusa_product_id = '')";
        upd.Parameters.AddWithValue("$m", medusaId);
        upd.Parameters.AddWithValue("$v", (object?)singleVariantId ?? DBNull.Value);
        upd.Parameters.AddWithValue("$u", Now());
        upd.Parameters.AddWithValue("$id", odooId);
        await upd.ExecuteNonQueryAsync();
        return null;
    }

    // =========================================================================
    // Upstream clients (stored credentials from ngcp-store.json Connections)
    // =========================================================================

    private sealed record Conn(string OdooUrl, string OdooKey, string? OdooDb, string MedusaUrl, string MedusaEmail, string MedusaPassword);

    private async Task<Conn> LoadConnAsync()
    {
        var cs = await _loadConnections() ?? new JsonObject();
        string S(string section, string key) => (cs[section] as JsonObject)?[key]?.GetValue<string>()?.Trim() ?? "";
        var conn = new Conn(S("odoo", "base_url"), S("odoo", "api_key"), S("odoo", "database"),
            S("medusa", "base_url"), S("medusa", "email"), S("medusa", "password"));
        if (conn.OdooUrl == "" || conn.OdooKey == "")
            throw new SyncUpstreamException("Odoo connection is not configured (base URL + API key in the Odoo connection panel).");
        if (conn.MedusaUrl == "" || conn.MedusaEmail == "" || conn.MedusaPassword == "" || conn.MedusaPassword.StartsWith("REPLACE_WITH"))
            throw new SyncUpstreamException("Medusa connection is not configured (base URL + admin email/password in the Medusa connection panel). The sync runs server-side, so it needs the stored credentials, not just a browser sign-in.");
        return conn;
    }

    private static Uri Build(string baseUrl, string path) => new(baseUrl.TrimEnd('/') + (path.StartsWith('/') ? path : "/" + path));

    private async Task<JsonNode?> OdooAsync(Conn conn, string model, string method, JsonObject body)
    {
        var target = Build(conn.OdooUrl, $"/json/2/{model}/{method}");
        var payload = body.ToJsonString();
        var client = _http.CreateClient("odoo");
        using var req = new HttpRequestMessage(HttpMethod.Post, target) { Content = new StringContent(payload, Encoding.UTF8, "application/json") };
        req.Headers.TryAddWithoutValidation("Authorization", $"bearer {conn.OdooKey}");
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        if (!string.IsNullOrWhiteSpace(conn.OdooDb)) req.Headers.TryAddWithoutValidation("X-Odoo-Database", conn.OdooDb);
        try
        {
            using var res = await client.SendAsync(req);
            var text = await res.Content.ReadAsStringAsync();
            await _log("Odoo sync", "POST", target, payload, (int)res.StatusCode, res.IsSuccessStatusCode, text);
            if (!res.IsSuccessStatusCode)
            {
                string msg = text;
                try { msg = JsonNode.Parse(text)?["message"]?.GetValue<string>() ?? text; } catch { }
                throw new SyncUpstreamException($"Odoo {model}/{method} → {(int)res.StatusCode}: {Truncate(msg, 300)}", (int)res.StatusCode);
            }
            return string.IsNullOrEmpty(text) ? null : JsonNode.Parse(text);
        }
        catch (HttpRequestException e)
        {
            await _log("Odoo sync", "POST", target, payload, 0, false, $"(network error) {e.Message}");
            throw new SyncUpstreamException($"Odoo unreachable at {conn.OdooUrl}: {e.Message}");
        }
    }

    private async Task<string> MedusaTokenAsync(Conn conn, bool refresh)
    {
        var key = conn.MedusaUrl + "|" + conn.MedusaEmail;
        if (!refresh && _medusaToken is not null && _medusaTokenFor == key) return _medusaToken;
        var target = Build(conn.MedusaUrl, "/auth/user/emailpass");
        var client = _http.CreateClient("medusa");
        var payload = JsonSerializer.Serialize(new { email = conn.MedusaEmail, password = conn.MedusaPassword });
        var redacted = JsonSerializer.Serialize(new { email = conn.MedusaEmail, password = "***REDACTED***" });
        try
        {
            using var res = await client.PostAsync(target, new StringContent(payload, Encoding.UTF8, "application/json"));
            var text = await res.Content.ReadAsStringAsync();
            await _log("Medusa sync token", "POST", target, redacted, (int)res.StatusCode, res.IsSuccessStatusCode, res.IsSuccessStatusCode ? "(token redacted)" : text);
            if (!res.IsSuccessStatusCode) throw new SyncUpstreamException($"Medusa sign-in failed ({(int)res.StatusCode}): {Truncate(text, 200)}", (int)res.StatusCode);
            var token = JsonNode.Parse(text)?["token"]?.GetValue<string>() ?? throw new SyncUpstreamException("Medusa sign-in returned no token.");
            _medusaToken = token;
            _medusaTokenFor = key;
            return token;
        }
        catch (HttpRequestException e)
        {
            await _log("Medusa sync token", "POST", target, redacted, 0, false, $"(network error) {e.Message}");
            throw new SyncUpstreamException($"Medusa unreachable at {conn.MedusaUrl}: {e.Message}");
        }
    }

    private async Task<JsonNode?> MedusaAsync(Conn conn, HttpMethod method, string path, JsonNode? body = null, bool allow404 = false)
    {
        var target = Build(conn.MedusaUrl, path);
        var payload = body?.ToJsonString();
        var client = _http.CreateClient("medusa");
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var token = await MedusaTokenAsync(conn, refresh: attempt > 0);
            using var req = new HttpRequestMessage(method, target);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            if (payload is not null) req.Content = new StringContent(payload, Encoding.UTF8, "application/json");
            HttpResponseMessage res;
            try { res = await client.SendAsync(req); }
            catch (HttpRequestException e)
            {
                await _log("Medusa sync", method.Method, target, payload, 0, false, $"(network error) {e.Message}");
                throw new SyncUpstreamException($"Medusa unreachable at {conn.MedusaUrl}: {e.Message}");
            }
            using (res)
            {
                var text = await res.Content.ReadAsStringAsync();
                await _log("Medusa sync", method.Method, target, payload, (int)res.StatusCode, res.IsSuccessStatusCode, text);
                if (res.StatusCode == HttpStatusCode.Unauthorized && attempt == 0) continue; // JWT expired → sign in again once
                if (res.StatusCode == HttpStatusCode.NotFound && allow404) return null;
                if (!res.IsSuccessStatusCode)
                {
                    string msg = text;
                    try { msg = JsonNode.Parse(text)?["message"]?.GetValue<string>() ?? text; } catch { }
                    throw new SyncUpstreamException($"Medusa {method.Method} {path.Split('?')[0]} → {(int)res.StatusCode}: {Truncate(msg, 300)}", (int)res.StatusCode);
                }
                return string.IsNullOrEmpty(text) ? null : JsonNode.Parse(text);
            }
        }
        throw new SyncUpstreamException("Medusa rejected the admin token twice.");
    }

    private static string Truncate(string s, int n) => s.Length <= n ? s : s[..n] + "…";

    // =========================================================================
    // Read-only helpers for the page
    // =========================================================================

    public async Task<object> TestConnectionsAsync()
    {
        object odoo, medusa;
        object? channels = null;
        Conn? conn = null;
        try { conn = await LoadConnAsync(); } catch (SyncUpstreamException e) { return new { ok = false, error = e.Message }; }
        try
        {
            var n = await OdooAsync(conn, "product.template", "search_count", new JsonObject { ["domain"] = new JsonArray() });
            odoo = new { ok = true, product_templates = n?.GetValue<long>() };
        }
        catch (SyncUpstreamException e) { odoo = new { ok = false, error = e.Message }; }
        try
        {
            var res = await MedusaAsync(conn, HttpMethod.Get, "/admin/sales-channels?limit=100&fields=id,name,is_disabled");
            channels = res?["sales_channels"];
            medusa = new { ok = true };
        }
        catch (SyncUpstreamException e) { medusa = new { ok = false, error = e.Message }; }
        return new { ok = true, odoo, medusa, sales_channels = channels };
    }

    public async Task<object> CategoriesAsync()
    {
        var conn = await LoadConnAsync();
        var cats = await OdooAsync(conn, "product.category", "search_read", new JsonObject
        {
            ["domain"] = new JsonArray(),
            ["fields"] = new JsonArray("id", "name", "complete_name", "parent_id"),
            ["order"] = "complete_name asc",
        }) as JsonArray ?? new JsonArray();
        // Product count per category (directly filed there) in ONE call. read_group is gone in Odoo 19;
        // formatted_read_group replaces it.
        var counts = new Dictionary<int, long>();
        try
        {
            var groups = await OdooAsync(conn, "product.template", "formatted_read_group", new JsonObject
            {
                ["domain"] = new JsonArray(),
                ["groupby"] = new JsonArray("categ_id"),
                ["aggregates"] = new JsonArray("__count"),
            }) as JsonArray;
            foreach (var g in groups ?? new JsonArray())
            {
                var id = M2oId(g?["categ_id"]);
                if (id is int cid) counts[cid] = g?["__count"]?.GetValue<long>() ?? 0;
            }
        }
        catch (SyncUpstreamException) { /* counts are a convenience — the picker works without them */ }
        var result = new JsonArray();
        foreach (var c in cats)
        {
            var id = c!["id"]!.GetValue<int>();
            result.Add(new JsonObject
            {
                ["id"] = id,
                ["name"] = c["name"]?.GetValue<string>(),
                ["complete_name"] = (c["complete_name"] as JsonValue)?.TryGetValue<string>(out var cn) == true ? cn : c["name"]?.GetValue<string>(),
                ["parent_id"] = M2oId(c["parent_id"]),
                ["product_count"] = counts.TryGetValue(id, out var n) ? n : 0,
            });
        }
        return result;
    }

    // =========================================================================
    // Webhook + worker
    // =========================================================================

    public async Task<(bool accepted, string message)> AcceptWebhookAsync(string secret, JsonElement body)
    {
        var s = await GetSettingsAsync();
        if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(secret ?? ""), Encoding.UTF8.GetBytes(s.WebhookSecret)))
            return (false, "unknown webhook secret");
        if (!s.WebhookEnabled) return (true, "webhook received but disabled in the sync settings — ignored (the scheduled job will pick the change up)");
        var model = body.TryGetProperty("_model", out var m) ? m.GetString() : null;
        if (!body.TryGetProperty("_id", out var idEl) || idEl.ValueKind != JsonValueKind.Number) return (true, "no _id in payload — ignored");
        var id = idEl.GetInt32();
        WebhookReceived++;
        LastWebhookAt = DateTime.UtcNow;
        if (model == "product.template") { _webhookQueue.Writer.TryWrite(id); return (true, $"queued product.template {id}"); }
        if (model == "product.product") { _webhookQueue.Writer.TryWrite(-id); return (true, $"queued product.product {id}"); } // negative = variant id, resolved in the worker
        return (true, $"model {model} is not synced — ignored");
    }

    public void StartWorker(CancellationToken stopping) => _ = Task.Run(() => WorkerLoopAsync(stopping));

    private async Task WorkerLoopAsync(CancellationToken stopping)
    {
        await Task.Delay(TimeSpan.FromSeconds(15), stopping).ContinueWith(_ => { });
        while (!stopping.IsCancellationRequested)
        {
            try
            {
                var s = await GetSettingsAsync();
                // 0. Odoo outbox inbox (v1): process everything that is due.
                while (_inboxSignal.CurrentCount > 0) _inboxSignal.Wait(0);
                await ProcessInboxAsync();
                // 1. Webhook nudges: debounce briefly (Odoo fires once per record per save, and a variant
                //    edit can touch several records), drain, run once for the whole batch.
                if (_webhookQueue.Reader.TryPeek(out _))
                {
                    await Task.Delay(TimeSpan.FromSeconds(2), stopping);
                    var ids = new HashSet<int>();
                    while (_webhookQueue.Reader.TryRead(out var x)) ids.Add(x);
                    if (s.CategoryIds.Count > 0 && ids.Count > 0)
                    {
                        var r = await RunAsync("ids", "webhook", dryRun: false, force: false, ids.ToList());
                        if (r is null) foreach (var x in ids) _webhookQueue.Writer.TryWrite(x); // busy → keep them
                    }
                }
                // 2. Schedule.
                if (s.PollMinutes > 0 && s.CategoryIds.Count > 0)
                {
                    var due = LastScheduledRunAt is null || DateTime.UtcNow - LastScheduledRunAt.Value >= TimeSpan.FromMinutes(s.PollMinutes);
                    if (due)
                    {
                        var r = await RunAsync("incremental", "schedule", dryRun: false, force: false, null);
                        if (r is not null) LastScheduledRunAt = DateTime.UtcNow;
                    }
                }
            }
            catch (OperationCanceledException) { break; }
            catch (Exception e) { Console.WriteLine($"[Odoo→Medusa sync] worker error: {e.Message}"); }

            // Wake on a webhook, an outbox event, or after 20 s, whichever comes first.
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(stopping);
                cts.CancelAfter(TimeSpan.FromSeconds(20));
                var webhook = _webhookQueue.Reader.WaitToReadAsync(cts.Token).AsTask();
                var inbox = _inboxSignal.WaitAsync(cts.Token);
                await Task.WhenAny(webhook, inbox);
                cts.Cancel();
                try { await Task.WhenAll(webhook, inbox); } catch (OperationCanceledException) { }
            }
            catch (OperationCanceledException) { }
        }
    }

    /// <summary>Starts a run in the background. Returns null when another run is in progress.</summary>
    public SyncRunResult? StartRun(string kind, string trigger, bool dryRun, bool force, List<int>? ids)
    {
        if (!_runLock.Wait(0)) return null;
        var result = new SyncRunResult { Kind = kind, Trigger = trigger, DryRun = dryRun, Force = force };
        Current = result;
        _ = Task.Run(async () =>
        {
            try { await ExecuteRunAsync(result, ids); }
            finally { Finish(result); _runLock.Release(); }
        });
        return result;
    }

    /// <summary>Runs synchronously (worker). Returns null when another run is in progress.</summary>
    public async Task<SyncRunResult?> RunAsync(string kind, string trigger, bool dryRun, bool force, List<int>? ids, TimeSpan? wait = null)
    {
        if (!await _runLock.WaitAsync(wait ?? TimeSpan.Zero)) return null;
        var result = new SyncRunResult { Kind = kind, Trigger = trigger, DryRun = dryRun, Force = force };
        Current = result;
        try { await ExecuteRunAsync(result, ids); }
        finally { Finish(result); _runLock.Release(); }
        return result;
    }

    private void Finish(SyncRunResult result)
    {
        result.FinishedAt = Now();
        if (result.State == "running") result.State = "done";
        // Quiet scheduled runs that found nothing to do are not worth a history line.
        var quiet = result.Trigger == "schedule" && result.State == "done" && result.Candidates == 0 && result.Warnings.Count == 0;
        if (!quiet)
        {
            _history.Enqueue(result);
            while (_history.Count > 25) _history.TryDequeue(out _);
        }
        Current = null;
    }

    // =========================================================================
    // Odoo outbox, wire contract v1 (Odoo modules ru_outbox + ru_outbox_product, 2026-11-27)
    // =========================================================================
    //
    // Replaces the product-only push of ru_product_sync_outbox (retired). Per the ADR base "Generic Odoo
    // Outbox - principle and design" (Odoo Analysis folder), Yann's choices: receiver acknowledges ON PERSIST
    // (O-2 proposal B), events carry ids only (Possibility 1: NGCP reads the product from Odoo).
    //
    //   POST /api/outbox/v1   (dedicated push port, see Program.cs)
    //     X-RU-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>   (±5 min)
    //     body {spec:1, source:{system,database,environment}, subscriber, batch_id, ping?, events:[...]}
    //   1. signature, timestamp, push enabled, optional expected Odoo database  → else 401 / 403
    //   2. every event is stored in ngcp_outbox_inbox (event_uid = key; a repeat is answered "accepted"
    //      without storing again) and answered {status:"accepted", ref}. Unknown entity → "rejected".
    //   3. the worker processes the inbox in the background: groups by entity id, reads Odoo, syncs Medusa
    //      through the same engine as every other run, records per event what happened, and retries failed
    //      events on its own back-off. Odoo only knows "delivered to NGCP"; the Medusa outcome lives HERE.
    //
    // Every request (accepted, rejected, refused) is also written to ngcp_odoo_medusa_push_log ("receipts").

    private HashSet<int> _pendingPushCategories = new();   // set under the run lock, read by CollectCandidatesAsync
    private readonly SemaphoreSlim _inboxSignal = new(0, int.MaxValue);
    private static readonly int[] InboxBackoffMinutes = { 1, 5, 15, 60, 240, 720 };
    private const int InboxMaxAttempts = 12;
    private static readonly HashSet<string> InboxEntities = new() { "product", "product_category" };

    public int PushPort { get; set; }

    public sealed record PushOutcome(int Status, object Body);

    public async Task<PushOutcome> HandleOutboxV1Async(string rawBody, string? signatureHeader, string? remoteIp)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        JsonElement body = default;
        var parsed = false;
        try { body = JsonDocument.Parse(rawBody).RootElement.Clone(); parsed = body.ValueKind == JsonValueKind.Object; } catch (JsonException) { }
        var events = parsed && body.TryGetProperty("events", out var evs) && evs.ValueKind == JsonValueKind.Array ? evs.EnumerateArray().ToList() : new List<JsonElement>();
        string? Prop(JsonElement e, string name) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        int IntProp(JsonElement e, string name) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) ? i : 0;
        var source = parsed && body.TryGetProperty("source", out var src) ? src : default;
        var database = Prop(source, "database");
        var uids = events.Select(e => Prop(e, "event_uid") ?? "?").ToList();
        var productIds = events.Where(e => Prop(e, "entity") == "product").Select(e => IntProp(e, "entity_id")).Where(x => x > 0).Distinct().ToList();
        var categIds = events.Where(e => Prop(e, "entity") == "product_category").Select(e => IntProp(e, "entity_id")).Where(x => x > 0).Distinct().ToList();

        async Task<PushOutcome> Done(int status, string outcome, object response, string? error = null, object? results = null)
        {
            await SaveReceiptAsync(remoteIp, database, uids, productIds, categIds, status, outcome, results, error, sw.ElapsedMilliseconds);
            await _log("Odoo outbox v1 (inbound)", "POST", new Uri("http://ngcp/api/outbox/v1"), rawBody.Length > 20000 ? rawBody[..20000] : rawBody, status, status == 200, JsonSerializer.Serialize(response));
            return new PushOutcome(status, response);
        }

        var s = await GetSettingsAsync();
        // 1. Signature over the RAW body: t=<unix seconds>,v1=<hex>.
        var parts = (signatureHeader ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(p => p.Split('=', 2)).Where(p => p.Length == 2).ToDictionary(p => p[0], p => p[1]);
        if (!parts.TryGetValue("t", out var tsText) || !parts.TryGetValue("v1", out var sigHex) || !long.TryParse(tsText, out var ts))
            return await Done(401, "refused", new { error = "Missing or malformed X-RU-Signature header (expected t=<unix>,v1=<hex>)." }, "no signature");
        var expected = Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(s.WebhookSecret), Encoding.UTF8.GetBytes(tsText + "." + rawBody))).ToLowerInvariant();
        if (!CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(sigHex.ToLowerInvariant())))
            return await Done(401, "refused", new { error = "Bad signature — the subscriber's secret in Odoo must equal the secret shown in NGCP's Product Sync tab." }, "bad signature");
        if (Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - ts) > 300)
            return await Done(401, "refused", new { error = "Signature timestamp is more than 5 minutes off — check both clocks." }, "stale timestamp");
        if (!parsed)
            return await Done(400, "refused", new { error = "Body must be a JSON object." }, "bad json");
        if (!s.PushEnabled)
            return await Done(403, "refused", new { error = "Receiving from the Odoo outbox is switched off in NGCP's Product Sync tab (section 3)." }, "push disabled");
        if (!string.IsNullOrWhiteSpace(s.ExpectedDatabase) && !string.Equals(s.ExpectedDatabase.Trim(), database, StringComparison.Ordinal))
            return await Done(403, "refused", new { error = $"This NGCP only accepts events from Odoo database '{s.ExpectedDatabase}', not '{database}'." }, "wrong database");
        if (!(body.TryGetProperty("spec", out var spec) && spec.ValueKind == JsonValueKind.Number && spec.GetInt32() == 1))
            return await Done(400, "refused", new { error = "Unsupported spec (this receiver implements v1)." }, "bad spec");
        if (body.TryGetProperty("ping", out var ping) && ping.ValueKind == JsonValueKind.True)
            return await Done(200, "ping", new { results = new Dictionary<string, object>(), ping = "ok" });

        // 2. Store, then answer.
        var batchId = Prop(body, "batch_id");
        var results = new Dictionary<string, object>();
        var accepted = 0;
        var now = Now();
        foreach (var e in events)
        {
            var uid = Prop(e, "event_uid");
            if (string.IsNullOrWhiteSpace(uid)) continue;
            var entity = Prop(e, "entity");
            var entityId = IntProp(e, "entity_id");
            if (entity is null || !InboxEntities.Contains(entity) || entityId <= 0)
            {
                results[uid] = new { status = "rejected", code = "unknown_entity", detail = $"NGCP does not handle entity '{entity}' — remove it from the subscriber's entity filter in Odoo." };
                continue;
            }
            await ExecAsync(@"INSERT OR IGNORE INTO ngcp_outbox_inbox
                    (event_uid, seq, entity, entity_id, event_type, origin, company_id, occurred_at, received_at, odoo_database, batch_id, state, attempts, raw)
                VALUES ($u, $seq, $e, $id, $t, $o, $c, $oc, $r, $db, $b, 'pending', 0, $raw)",
                ("$u", uid), ("$seq", IntProp(e, "seq")), ("$e", entity), ("$id", entityId), ("$t", Prop(e, "type")), ("$o", Prop(e, "origin")),
                ("$c", IntProp(e, "company_id") is var c && c > 0 ? c : null), ("$oc", Prop(e, "occurred_at")), ("$r", now), ("$db", database), ("$b", batchId),
                ("$raw", e.GetRawText()));
            results[uid] = new { status = "accepted", @ref = "inbox:" + uid };
            accepted++;
        }
        if (accepted > 0) _inboxSignal.Release();
        var outcome = accepted == events.Count ? "accepted" : accepted == 0 && events.Count > 0 ? "rejected" : "partial";
        return await Done(200, outcome, new { results }, null, results);
    }

    /// <summary>Processes due inbox events (worker). Returns the number of events handled, -1 when busy.</summary>
    public async Task<int> ProcessInboxAsync()
    {
        var settings = await GetSettingsAsync();
        if (settings.CategoryIds.Count == 0) return 0;  // nothing can be synced yet; events wait in the inbox
        var rows = new List<(string Uid, string Entity, int EntityId, int Attempts)>();
        await using (var c = new SqliteConnection(_sqlite))
        {
            await c.OpenAsync();
            var cmd = c.CreateCommand();
            cmd.CommandText = @"SELECT event_uid, entity, entity_id, attempts FROM ngcp_outbox_inbox
                WHERE state IN ('pending','failed') AND (next_at IS NULL OR next_at <= $now) ORDER BY seq, received_at LIMIT 500";
            cmd.Parameters.AddWithValue("$now", Now());
            await using var r = await cmd.ExecuteReaderAsync();
            while (await r.ReadAsync()) rows.Add((r.GetString(0), r.GetString(1), (int)r.GetInt64(2), (int)r.GetInt64(3)));
        }
        if (rows.Count == 0) return 0;
        var productIds = rows.Where(x => x.Entity == "product").Select(x => x.EntityId).Distinct().ToList();
        var categIds = rows.Where(x => x.Entity == "product_category").Select(x => x.EntityId).ToHashSet();

        if (!await _runLock.WaitAsync(TimeSpan.Zero)) return -1;
        var result = new SyncRunResult { Kind = "push", Trigger = "outbox" };
        Current = result;
        try
        {
            _pendingPushCategories = categIds;
            await ExecuteRunAsync(result, productIds);
        }
        finally
        {
            _pendingPushCategories = new();
            Finish(result);
            _runLock.Release();
        }

        var categoriesOk = !result.Warnings.Any(w => w.StartsWith("Category"));
        foreach (var row in rows)
        {
            string action; string? medusaId = null; string? detail; bool ok;
            if (result.State == "failed") { ok = false; action = "error"; detail = result.Error?.Split('\n')[0]; }
            else if (row.Entity == "product_category")
            {
                ok = categoriesOk; action = ok ? "category" : "error";
                detail = ok ? "category tree synced" : string.Join(" | ", result.Warnings.Where(w => w.StartsWith("Category")));
            }
            else if (result.ByOdooId.TryGetValue(row.EntityId, out var it))
            {
                ok = it.Action != "error"; action = it.Action; medusaId = it.MedusaProductId; detail = it.Detail;
            }
            else { ok = true; action = "skip"; detail = "not examined (out of scope and never synced)"; }

            if (ok)
            {
                await ExecAsync(@"UPDATE ngcp_outbox_inbox SET state='processed', attempts=attempts+1, next_at=NULL, processed_at=$n, run_id=$run,
                        action=$a, medusa_product_id=$m, detail=$d WHERE event_uid=$u",
                    ("$n", Now()), ("$run", result.Id), ("$a", action), ("$m", medusaId), ("$d", detail), ("$u", row.Uid));
            }
            else
            {
                var attempts = row.Attempts + 1;
                var giveUp = attempts >= InboxMaxAttempts;
                var next = giveUp ? null : DateTime.UtcNow.AddMinutes(InboxBackoffMinutes[Math.Min(attempts - 1, InboxBackoffMinutes.Length - 1)]).ToString("o");
                await ExecAsync(@"UPDATE ngcp_outbox_inbox SET state=$s, attempts=$at, next_at=$next, processed_at=$n, run_id=$run, action=$a, detail=$d WHERE event_uid=$u",
                    ("$s", giveUp ? "gave_up" : "failed"), ("$at", attempts), ("$next", next), ("$n", Now()), ("$run", result.Id), ("$a", action), ("$d", detail), ("$u", row.Uid));
            }
        }
        return rows.Count;
    }

    public async Task<int> RequeueInboxAsync()
    {
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = "UPDATE ngcp_outbox_inbox SET state='pending', attempts=0, next_at=NULL WHERE state IN ('failed','gave_up')";
        var n = await cmd.ExecuteNonQueryAsync();
        if (n > 0) _inboxSignal.Release();
        return n;
    }

    public async Task<object> ListInboxAsync(int limit)
    {
        var rows = new List<Dictionary<string, object?>>();
        var counts = new Dictionary<string, long>();
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cnt = c.CreateCommand();
        cnt.CommandText = "SELECT state, COUNT(*) FROM ngcp_outbox_inbox GROUP BY state";
        await using (var r = await cnt.ExecuteReaderAsync())
            while (await r.ReadAsync()) counts[r.GetString(0)] = r.GetInt64(1);
        var cmd = c.CreateCommand();
        cmd.CommandText = @"SELECT event_uid, seq, entity, entity_id, event_type, origin, occurred_at, received_at, odoo_database, state, attempts,
                next_at, processed_at, run_id, action, medusa_product_id, detail FROM ngcp_outbox_inbox ORDER BY received_at DESC, seq DESC LIMIT $l";
        cmd.Parameters.AddWithValue("$l", Math.Clamp(limit, 1, 500));
        await using (var r = await cmd.ExecuteReaderAsync())
        {
            string? S(int i) => r.IsDBNull(i) ? null : r.GetValue(i)?.ToString();
            while (await r.ReadAsync())
                rows.Add(new()
                {
                    ["event_uid"] = S(0), ["seq"] = r.IsDBNull(1) ? null : r.GetInt64(1), ["entity"] = S(2), ["entity_id"] = r.GetInt64(3),
                    ["event_type"] = S(4), ["origin"] = S(5), ["occurred_at"] = S(6), ["received_at"] = S(7), ["odoo_database"] = S(8),
                    ["state"] = S(9), ["attempts"] = r.GetInt64(10), ["next_at"] = S(11), ["processed_at"] = S(12), ["run_id"] = S(13),
                    ["action"] = S(14), ["medusa_product_id"] = S(15), ["detail"] = S(16),
                });
        }
        return new { counts, events = rows };
    }

    private async Task<HashSet<int>> CollectPushAsync(Conn conn, OdooMedusaSyncSettings settings, Dictionary<int, ProductState> states, List<int>? ids, HashSet<int> categIds)
    {
        var candidates = new HashSet<int>(ids ?? new List<int>());
        // A renamed / moved category changes the category metadata of every product in it.
        if (categIds.Count > 0)
        {
            var inCats = await OdooAsync(conn, "product.template", "search", new JsonObject
            {
                ["domain"] = new JsonArray(new JsonArray("categ_id", "child_of", IdArray(categIds))), ["context"] = InactiveCtx(),
            }) as JsonArray;
            var expanded = IdList(inCats);
            var inScope = await InScopeAsync(conn, settings, expanded.ToArray());
            foreach (var x in expanded) if (inScope.Contains(x) || states.ContainsKey(x)) candidates.Add(x);
        }
        return candidates;
    }

    // Receipts: one row per request received on the outbox endpoint (reuses the push-log table:
    // outbox_row_ids = event uids, product_tmpl_ids / categ_ids = entity ids).
    private async Task SaveReceiptAsync(string? ip, string? database, List<string> uids, List<int> tmplIds, List<int> categIds, int status, string outcome,
        object? results, string? error, long ms)
    {
        await ExecAsync(@"INSERT INTO ngcp_odoo_medusa_push_log
                (received_at, remote_ip, odoo_database, outbox_row_ids, product_tmpl_ids, categ_ids, http_status, outcome, run_id, summary, results, error, duration_ms)
            VALUES ($at, $ip, $db, $rows, $t, $c, $st, $o, NULL, NULL, $res, $err, $ms)",
            ("$at", Now()), ("$ip", ip), ("$db", database), ("$rows", JsonSerializer.Serialize(uids)), ("$t", JsonSerializer.Serialize(tmplIds)),
            ("$c", JsonSerializer.Serialize(categIds)), ("$st", status), ("$o", outcome),
            ("$res", results is null ? null : JsonSerializer.Serialize(results)), ("$err", error), ("$ms", ms));
        await ExecAsync("DELETE FROM ngcp_odoo_medusa_push_log WHERE id <= (SELECT MAX(id) - 1000 FROM ngcp_odoo_medusa_push_log)");
    }

    public async Task<List<Dictionary<string, object?>>> ListPushLogAsync(int limit)
    {
        var rows = new List<Dictionary<string, object?>>();
        await using var c = new SqliteConnection(_sqlite);
        await c.OpenAsync();
        var cmd = c.CreateCommand();
        cmd.CommandText = @"SELECT id, received_at, remote_ip, odoo_database, outbox_row_ids, product_tmpl_ids, categ_ids, http_status, outcome,
                run_id, summary, results, error, duration_ms FROM ngcp_odoo_medusa_push_log ORDER BY id DESC LIMIT $l";
        cmd.Parameters.AddWithValue("$l", Math.Clamp(limit, 1, 500));
        await using var r = await cmd.ExecuteReaderAsync();
        JsonNode? J(int i) => r.IsDBNull(i) ? null : JsonNode.Parse(r.GetString(i));
        while (await r.ReadAsync())
            rows.Add(new()
            {
                ["id"] = r.GetInt64(0), ["received_at"] = r.GetString(1), ["remote_ip"] = r.IsDBNull(2) ? null : r.GetString(2),
                ["odoo_database"] = r.IsDBNull(3) ? null : r.GetString(3), ["outbox_row_ids"] = J(4), ["product_tmpl_ids"] = J(5),
                ["categ_ids"] = J(6), ["http_status"] = r.GetInt64(7), ["outcome"] = r.GetString(8), ["run_id"] = r.IsDBNull(9) ? null : r.GetString(9),
                ["summary"] = J(10), ["results"] = J(11), ["error"] = r.IsDBNull(12) ? null : r.GetString(12), ["duration_ms"] = r.GetInt64(13),
            });
        return rows;
    }

    // =========================================================================
    // The run
    // =========================================================================

    private sealed class OdooTemplate
    {
        public int Id;
        public string Name = "";
        public bool Active;
        public bool SaleOk = true;
        public int? CategId;
        public string? CategName;
        public string? DefaultCode;
        public string? Description;
        public string? Type;
        public string? WriteDate;
        public List<int> VariantIds = new();
    }

    private sealed class OdooVariant
    {
        public int Id;
        public int TmplId;
        public string? DefaultCode;
        public string? Barcode;
        public bool Active;
        public List<int> PtavIds = new();
        public string? WriteDate;
    }

    private sealed class DesiredVariant
    {
        public int OdooId;
        public string Title = "";
        public string? Sku;
        public string? Barcode;
        public SortedDictionary<string, string> Options = new(StringComparer.Ordinal);
    }

    private sealed class Desired
    {
        public string Title = "";
        public string Handle = "";
        public string? Description;
        public string Status = "draft";
        public string ExternalId = "";
        public string? CategoryId;
        public JsonObject Metadata = new();
        public bool HasAttributes;
        public List<(string Title, List<string> Values)> Options = new();
        public List<DesiredVariant> Variants = new();
    }

    private async Task ExecuteRunAsync(SyncRunResult result, List<int>? ids)
    {
        try
        {
            var settings = await GetSettingsAsync();
            if (settings.CategoryIds.Count == 0) throw new SyncUpstreamException("No Odoo categories selected — choose at least one category to sync.");
            var conn = await LoadConnAsync();
            var fields = await FieldsAsync(conn);

            // --- Categories first, so products can reference them ----------------
            var categoryMap = await LoadCategoryMapAsync();
            HashSet<int> scopeCategoryIds;
            (scopeCategoryIds, categoryMap) = await SyncCategoriesAsync(conn, settings, categoryMap, result);

            // --- Which templates to look at ----------------------------------------
            var states = await LoadStatesAsync();
            var (candidates, newCursor) = await CollectCandidatesAsync(conn, settings, states, result, ids);
            result.Candidates = candidates.Count;

            // --- Process in pages ------------------------------------------------------
            foreach (var page in candidates.Order().Chunk(80))
            {
                var templates = await ReadTemplatesAsync(conn, fields, page);
                var inScope = await InScopeAsync(conn, settings, page);
                var variants = await ReadVariantsAsync(conn, fields, templates.Values.SelectMany(t => t.VariantIds).ToList());
                var ptavs = await ReadPtavsAsync(conn, variants.Values.SelectMany(v => v.PtavIds).Distinct().ToList());

                foreach (var id in page)
                {
                    states.TryGetValue(id, out var state);
                    var item = new SyncRunItem { OdooId = id, MedusaProductId = state?.MedusaProductId };
                    try
                    {
                        if (!templates.TryGetValue(id, out var tmpl))
                        {
                            item.Name = "(deleted in Odoo)";
                            await UnpublishAsync(conn, result, state, item, "removed", "deleted in Odoo");
                        }
                        else
                        {
                            item.Name = tmpl.Name;
                            if (!inScope.Contains(id))
                                await UnpublishAsync(conn, result, state, item, "out_of_scope", "no longer in a synced category");
                            else if (!tmpl.Active)
                                await UnpublishAsync(conn, result, state, item, "archived", "archived in Odoo");
                            else
                            {
                                var desired = BuildDesired(tmpl, variants, ptavs, settings, categoryMap);
                                await UpsertAsync(conn, result, settings, tmpl, desired, state, item);
                            }
                        }
                    }
                    catch (Exception e) when (e is SyncUpstreamException or SqliteException or InvalidOperationException or KeyNotFoundException or FormatException)
                    {
                        // One bad product must not stop the run; the cursor still moves, and the product stays
                        // in state 'error' with its old fingerprint, so the next full run retries it.
                        item.Action = "error";
                        item.Detail = e.Message;
                        if (!result.DryRun)
                            await SaveStateAsync(id, null, item.Name, null, null, "error", null, e.Message, synced: false);
                    }
                    result.Processed++;
                    result.Add(item);
                }
            }

            // --- Cursor only moves when the run worked --------------------------------
            if (!result.DryRun && result.Kind is "full" or "incremental" && newCursor is not null)
                await ExecAsync("UPDATE ngcp_odoo_medusa_sync_settings SET cursor=$c" + (result.Kind == "full" ? ", last_full_at=$u" : "") + ", updated_at=$u WHERE id=1",
                    ("$c", newCursor), ("$u", Now()));
        }
        catch (Exception e)
        {
            result.State = "failed";
            result.Error = e is SyncUpstreamException ? e.Message : e.ToString();
        }
    }

    private async Task<HashSet<string>> FieldsAsync(Conn conn)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        foreach (var model in new[] { "product.template", "product.product" })
        {
            var fg = await OdooAsync(conn, model, "fields_get", new JsonObject { ["attributes"] = new JsonArray("type") }) as JsonObject;
            foreach (var kv in fg ?? new JsonObject()) set.Add(model + ":" + kv.Key);
        }
        return set;
    }

    private static JsonArray Fields(HashSet<string> available, string model, params string[] wanted)
        => new(wanted.Where(f => available.Contains(model + ":" + f)).Select(f => (JsonNode)JsonValue.Create(f)!).ToArray());

    private static JsonObject InactiveCtx() => new() { ["active_test"] = false };

    private static JsonArray ScopeLeaf(OdooMedusaSyncSettings s)
        => new("categ_id", s.IncludeChildren ? "child_of" : "in", new JsonArray(s.CategoryIds.Select(i => (JsonNode)JsonValue.Create(i)!).ToArray()));

    private static JsonArray IdArray(IEnumerable<int> ids) => new(ids.Select(i => (JsonNode)JsonValue.Create(i)!).ToArray());

    private static int? M2oId(JsonNode? n) => n switch
    {
        JsonArray a when a.Count > 0 => a[0]!.GetValue<int>(),
        JsonValue v when v.TryGetValue<int>(out var i) => i,
        _ => null,
    };

    private static string? M2oName(JsonNode? n) => n is JsonArray a && a.Count > 1 ? a[1]?.GetValue<string>() : null;

    private static string? Str(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) && !string.IsNullOrWhiteSpace(s) ? s : null;

    private static List<int> IdList(JsonNode? n) => n is JsonArray a ? a.Select(x => x!.GetValue<int>()).ToList() : new();

    /// <summary>
    /// The change source. Returns the template ids to examine plus the cursor value to store if the run
    /// succeeds. Swap this method's body for an outbox reader to change strategy.
    /// </summary>
    private async Task<(HashSet<int> candidates, string? newCursor)> CollectCandidatesAsync(Conn conn, OdooMedusaSyncSettings settings, Dictionary<int, ProductState> states, SyncRunResult result, List<int>? ids)
    {
        if (result.Kind == "push") return (await CollectPushAsync(conn, settings, states, ids, _pendingPushCategories), null);
        if (settings.ChangeSource == "outbox") return await CollectFromOutboxAsync(conn, settings, states, result, ids);
        var candidates = new HashSet<int>();
        // Read the high-water mark BEFORE reading changes, so anything committed during the run is picked
        // up next time rather than skipped.
        var newCursor = await MaxWriteDateAsync(conn);

        if (result.Kind == "ids" && ids is not null)
        {
            foreach (var x in ids.Where(x => x > 0)) candidates.Add(x);
            var variantIds = ids.Where(x => x < 0).Select(x => -x).ToList();
            if (variantIds.Count > 0)
            {
                var rows = await OdooAsync(conn, "product.product", "read", new JsonObject { ["ids"] = IdArray(variantIds), ["fields"] = new JsonArray("product_tmpl_id"), ["context"] = InactiveCtx() }) as JsonArray;
                foreach (var r in rows ?? new JsonArray()) if (M2oId(r?["product_tmpl_id"]) is int t) candidates.Add(t);
            }
            return (candidates, newCursor);
        }

        var full = result.Kind == "full" || settings.Cursor is null || settings.Cursor.StartsWith(OutboxCursorPrefix);
        if (full)
        {
            if (result.Kind != "full") result.Warnings.Add("No cursor yet (first run or scope changed) — ran as a full reconcile.");
            result.Kind = "full";
            var inScope = await OdooAsync(conn, "product.template", "search", new JsonObject { ["domain"] = new JsonArray(ScopeLeaf(settings)), ["context"] = InactiveCtx() }) as JsonArray;
            foreach (var x in IdList(inScope)) candidates.Add(x);
            // Everything we ever synced is re-checked too: that is how products that LEFT the scope, or were
            // deleted in Odoo, get unpublished.
            foreach (var k in states.Keys) candidates.Add(k);
            return (candidates, newCursor);
        }

        var since = DateTime.Parse(settings.Cursor!, System.Globalization.CultureInfo.InvariantCulture).Add(-CursorOverlap).ToString("yyyy-MM-dd HH:mm:ss");
        var leaf = new JsonArray(new JsonArray("write_date", ">=", since));
        var changedT = await OdooAsync(conn, "product.template", "search", new JsonObject { ["domain"] = leaf.DeepClone(), ["context"] = InactiveCtx() }) as JsonArray;
        var changedV = await OdooAsync(conn, "product.product", "search_read", new JsonObject { ["domain"] = leaf.DeepClone(), ["fields"] = new JsonArray("product_tmpl_id"), ["context"] = InactiveCtx() }) as JsonArray;
        var changed = new HashSet<int>(IdList(changedT));
        foreach (var r in changedV ?? new JsonArray()) if (M2oId(r?["product_tmpl_id"]) is int t) changed.Add(t);
        // Products that failed last time are retried on every incremental run until they succeed.
        foreach (var st in states.Values) if (st.State == "error") candidates.Add(st.OdooId);
        if (changed.Count == 0) return (candidates, newCursor);
        // Keep only templates that are in scope now OR that we track (they may have just left the scope).
        var inScopeNow = await InScopeAsync(conn, settings, changed.ToArray());
        foreach (var x in changed) if (inScopeNow.Contains(x) || states.ContainsKey(x)) candidates.Add(x);
        return (candidates, newCursor);
    }

    private const string OutboxCursorPrefix = "outbox:";
    private const string OutboxModel = "ru.outbox.event";
    private const int OutboxLookBack = 500;   // ids are allocated at insert but commit in any order: re-read a window

    /// <summary>
    /// Outbox change source, PULL channel (Odoo modules ru_outbox + ru_outbox_product). Every product change
    /// writes an event in the same transaction, deletes included. Event ids are allocated at insert but
    /// transactions commit in any order, so each read re-reads a look-back window behind the cursor (cheap:
    /// unchanged products are skipped by their fingerprint).
    /// Cursor = last outbox row id, stored as "outbox:&lt;id&gt;". Still read-only: nothing is acknowledged in Odoo.
    /// </summary>
    private async Task<(HashSet<int> candidates, string? newCursor)> CollectFromOutboxAsync(Conn conn, OdooMedusaSyncSettings settings, Dictionary<int, ProductState> states, SyncRunResult result, List<int>? ids)
    {
        var candidates = new HashSet<int>();
        JsonArray? Last(JsonNode? n) => n as JsonArray;
        async Task<long?> EdgeIdAsync(string order)
        {
            JsonNode? res;
            try
            {
                res = await OdooAsync(conn, OutboxModel, "search_read", new JsonObject { ["domain"] = new JsonArray(), ["fields"] = new JsonArray("id"), ["order"] = order, ["limit"] = 1 });
            }
            catch (SyncUpstreamException e) when (e.Status is 404 or 400)
            {
                throw new SyncUpstreamException($"Change source is 'Odoo outbox', but {OutboxModel} is not readable in this Odoo ({e.Message}). Install the ru_outbox and ru_outbox_product modules, or switch the change source back to write_date.");
            }
            var first = Last(res)?.FirstOrDefault();
            return first is null ? null : first["id"]!.GetValue<long>();
        }

        // High-water mark first, so rows committed during this run are read next time.
        var maxId = await EdgeIdAsync("id desc") ?? 0;
        var newCursor = OutboxCursorPrefix + maxId;

        if (result.Kind == "ids" && ids is not null)
        {
            // Webhook / manual ids: same as the write_date source (negative = variant id).
            foreach (var x in ids.Where(x => x > 0)) candidates.Add(x);
            var variantIds = ids.Where(x => x < 0).Select(x => -x).ToList();
            if (variantIds.Count > 0)
            {
                var rows = await OdooAsync(conn, "product.product", "read", new JsonObject { ["ids"] = IdArray(variantIds), ["fields"] = new JsonArray("product_tmpl_id"), ["context"] = InactiveCtx() }) as JsonArray;
                foreach (var r in rows ?? new JsonArray()) if (M2oId(r?["product_tmpl_id"]) is int t) candidates.Add(t);
            }
            return (candidates, newCursor);
        }

        long? cursor = settings.Cursor is string c && c.StartsWith(OutboxCursorPrefix) && long.TryParse(c[OutboxCursorPrefix.Length..], out var cv) ? cv : null;
        var full = result.Kind == "full" || cursor is null;
        if (!full)
        {
            // Purge gap: the module deletes rows older than its retention. If NGCP was off for longer than
            // that, rows after our cursor may be gone — detectable because the oldest kept row is newer
            // than the cursor. (A rolled-back transaction also burns ids, but never makes the OLDEST row
            // jump past a cursor that still has rows after it.)
            var minId = await EdgeIdAsync("id asc");
            // cursor 0 = the outbox was empty at our full reconcile, so every row is new: no gap possible.
            if (minId is long m && cursor > 0 && m > cursor + 1)
            {
                result.Warnings.Add($"Outbox rows after cursor {cursor} were purged (oldest kept row is {m}) — ran a full reconcile instead.");
                full = true;
            }
        }
        if (full)
        {
            if (result.Kind != "full" && cursor is null) result.Warnings.Add("No outbox cursor yet (first run, scope or source changed) — ran as a full reconcile.");
            result.Kind = "full";
            var inScope = await OdooAsync(conn, "product.template", "search", new JsonObject { ["domain"] = new JsonArray(ScopeLeaf(settings)), ["context"] = InactiveCtx() }) as JsonArray;
            foreach (var x in IdList(inScope)) candidates.Add(x);
            foreach (var k in states.Keys) candidates.Add(k);
            return (candidates, newCursor);
        }

        var changed = new HashSet<int>();
        var changedCategories = new HashSet<int>();
        const int pageSize = 2000;
        for (var offset = 0; ; offset += pageSize)
        {
            var rows = await OdooAsync(conn, OutboxModel, "search_read", new JsonObject
            {
                ["domain"] = new JsonArray(new JsonArray("id", ">", Math.Max((cursor ?? 0) - OutboxLookBack, 0)), new JsonArray("id", "<=", maxId),
                    new JsonArray("entity", "in", new JsonArray("product", "product_category"))),
                ["fields"] = new JsonArray("entity", "entity_id"),
                ["order"] = "id asc", ["limit"] = pageSize, ["offset"] = offset,
            }) as JsonArray ?? new JsonArray();
            foreach (var r in rows)
            {
                var ent = Str(r?["entity"]);
                if (r?["entity_id"] is not JsonValue ev || !ev.TryGetValue<int>(out var eid) || eid <= 0) continue;
                if (ent == "product") changed.Add(eid);
                else if (ent == "product_category") changedCategories.Add(eid);
            }
            if (rows.Count < pageSize) break;
        }
        // A renamed/moved category changes the category metadata of every product in it.
        if (changedCategories.Count > 0)
        {
            var inCats = await OdooAsync(conn, "product.template", "search", new JsonObject
            {
                ["domain"] = new JsonArray(new JsonArray("categ_id", "child_of", IdArray(changedCategories))), ["context"] = InactiveCtx(),
            }) as JsonArray;
            foreach (var x in IdList(inCats)) changed.Add(x);
        }
        foreach (var st in states.Values) if (st.State == "error") candidates.Add(st.OdooId);
        if (changed.Count == 0) return (candidates, newCursor);
        // Deleted templates can't be searched any more — keep the ones we track so they get unpublished.
        var inScopeNow = await InScopeAsync(conn, settings, changed.ToArray());
        foreach (var x in changed) if (inScopeNow.Contains(x) || states.ContainsKey(x)) candidates.Add(x);
        return (candidates, newCursor);
    }

    private async Task<string?> MaxWriteDateAsync(Conn conn)
    {
        string? max = null;
        foreach (var model in new[] { "product.template", "product.product" })
        {
            var rows = await OdooAsync(conn, model, "search_read", new JsonObject
            {
                ["domain"] = new JsonArray(), ["fields"] = new JsonArray("write_date"), ["order"] = "write_date desc", ["limit"] = 1, ["context"] = InactiveCtx(),
            }) as JsonArray;
            var wd = Str(rows?.FirstOrDefault()?["write_date"]);
            if (wd is not null && (max is null || string.CompareOrdinal(wd, max) > 0)) max = wd;
        }
        // Odoo writes naive UTC "yyyy-MM-dd HH:mm:ss"; stored as-is (ISO-ish, parseable, sortable).
        return max;
    }

    private async Task<HashSet<int>> InScopeAsync(Conn conn, OdooMedusaSyncSettings settings, int[] ids)
    {
        if (ids.Length == 0) return new();
        var res = await OdooAsync(conn, "product.template", "search", new JsonObject
        {
            ["domain"] = new JsonArray(new JsonArray("id", "in", IdArray(ids)), ScopeLeaf(settings)),
            ["context"] = InactiveCtx(),
        }) as JsonArray;
        return IdList(res).ToHashSet();
    }

    private async Task<Dictionary<int, OdooTemplate>> ReadTemplatesAsync(Conn conn, HashSet<string> fields, int[] ids)
    {
        var map = new Dictionary<int, OdooTemplate>();
        var rows = await OdooAsync(conn, "product.template", "read", new JsonObject
        {
            ["ids"] = IdArray(ids),
            ["fields"] = Fields(fields, "product.template", "name", "active", "sale_ok", "categ_id", "default_code", "description_sale", "type", "write_date", "product_variant_ids"),
            ["context"] = InactiveCtx(),
        }) as JsonArray;
        foreach (var r in rows ?? new JsonArray())
        {
            var t = new OdooTemplate
            {
                Id = r!["id"]!.GetValue<int>(),
                Name = Str(r["name"]) ?? $"Odoo product {r["id"]}",
                Active = r["active"]?.GetValue<bool>() ?? true,
                SaleOk = r["sale_ok"] is JsonValue so && so.TryGetValue<bool>(out var b) ? b : true,
                CategId = M2oId(r["categ_id"]),
                CategName = M2oName(r["categ_id"]),
                DefaultCode = Str(r["default_code"]),
                Description = Str(r["description_sale"]),
                Type = Str(r["type"]),
                WriteDate = Str(r["write_date"]),
                VariantIds = IdList(r["product_variant_ids"]),
            };
            map[t.Id] = t;
        }
        // product_variant_ids only lists ACTIVE variants. That is what Medusa should get: an archived Odoo
        // variant must disappear from the shop.
        return map;
    }

    private async Task<Dictionary<int, OdooVariant>> ReadVariantsAsync(Conn conn, HashSet<string> fields, List<int> ids)
    {
        var map = new Dictionary<int, OdooVariant>();
        foreach (var chunk in ids.Distinct().Chunk(200))
        {
            var rows = await OdooAsync(conn, "product.product", "read", new JsonObject
            {
                ["ids"] = IdArray(chunk),
                ["fields"] = Fields(fields, "product.product", "product_tmpl_id", "default_code", "barcode", "active", "product_template_attribute_value_ids", "write_date"),
            }) as JsonArray;
            foreach (var r in rows ?? new JsonArray())
            {
                var v = new OdooVariant
                {
                    Id = r!["id"]!.GetValue<int>(),
                    TmplId = M2oId(r["product_tmpl_id"]) ?? 0,
                    DefaultCode = Str(r["default_code"]),
                    Barcode = Str(r["barcode"]),
                    Active = r["active"]?.GetValue<bool>() ?? true,
                    PtavIds = IdList(r["product_template_attribute_value_ids"]),
                    WriteDate = Str(r["write_date"]),
                };
                map[v.Id] = v;
            }
        }
        return map;
    }

    private async Task<Dictionary<int, (string Attribute, int AttributeId, string Value, int Sequence)>> ReadPtavsAsync(Conn conn, List<int> ids)
    {
        var map = new Dictionary<int, (string, int, string, int)>();
        foreach (var chunk in ids.Chunk(300))
        {
            var rows = await OdooAsync(conn, "product.template.attribute.value", "read", new JsonObject
            {
                ["ids"] = IdArray(chunk),
                ["fields"] = new JsonArray("attribute_id", "name"),
                ["context"] = InactiveCtx(),
            }) as JsonArray;
            foreach (var r in rows ?? new JsonArray())
                map[r!["id"]!.GetValue<int>()] = (M2oName(r["attribute_id"]) ?? "Option", M2oId(r["attribute_id"]) ?? 0, Str(r["name"]) ?? "?", 0);
        }
        return map;
    }

    private static string Slug(string s)
    {
        var norm = s.Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder();
        foreach (var ch in norm)
            if (System.Globalization.CharUnicodeInfo.GetUnicodeCategory(ch) != System.Globalization.UnicodeCategory.NonSpacingMark) sb.Append(ch);
        var slug = Regex.Replace(sb.ToString().ToLowerInvariant(), "[^a-z0-9]+", "-").Trim('-');
        return slug.Length > 60 ? slug[..60].Trim('-') : slug;
    }

    private static Desired BuildDesired(OdooTemplate t, Dictionary<int, OdooVariant> variants, Dictionary<int, (string Attribute, int AttributeId, string Value, int Sequence)> ptavs,
        OdooMedusaSyncSettings settings, Dictionary<int, string> categoryMap)
    {
        var d = new Desired
        {
            Title = t.Name,
            Handle = (Slug(t.Name) is { Length: > 0 } sl ? sl + "-" : "product-") + t.Id,
            Description = t.Description,
            Status = t.Active && t.SaleOk ? "published" : "draft",
            ExternalId = ExternalPrefix + t.Id,
            CategoryId = settings.MirrorCategories && t.CategId is int c && categoryMap.TryGetValue(c, out var mc) ? mc : null,
        };
        d.Metadata["odoo_product_tmpl_id"] = t.Id;
        d.Metadata["odoo_default_code"] = t.DefaultCode;
        d.Metadata["odoo_category"] = t.CategName;
        d.Metadata["odoo_type"] = t.Type;
        d.Metadata["synced_by"] = "ngcp-odoo-medusa-sync";

        var vs = t.VariantIds.Where(variants.ContainsKey).Select(i => variants[i]).Where(v => v.Active).OrderBy(v => v.Id).ToList();
        d.HasAttributes = vs.Any(v => v.PtavIds.Any(ptavs.ContainsKey));
        if (!d.HasAttributes)
        {
            // No variant-creating attribute: one variant, Medusa's usual "Default" option.
            var v = vs.FirstOrDefault();
            d.Options.Add(("Default", new List<string> { "Default" }));
            d.Variants.Add(new DesiredVariant
            {
                OdooId = v?.Id ?? 0,
                Title = "Default",
                Sku = v?.DefaultCode ?? t.DefaultCode,
                Barcode = v?.Barcode,
                Options = new(StringComparer.Ordinal) { ["Default"] = "Default" },
            });
            if (v is null) d.Variants.Clear();
            return d;
        }

        var optionOrder = new List<string>();
        var optionValues = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        foreach (var v in vs)
        {
            var dv = new DesiredVariant { OdooId = v.Id, Sku = v.DefaultCode, Barcode = v.Barcode };
            var parts = new List<string>();
            foreach (var pid in v.PtavIds.Where(ptavs.ContainsKey))
            {
                var p = ptavs[pid];
                if (!optionValues.ContainsKey(p.Attribute)) { optionValues[p.Attribute] = new(); optionOrder.Add(p.Attribute); }
                if (!optionValues[p.Attribute].Contains(p.Value)) optionValues[p.Attribute].Add(p.Value);
                dv.Options[p.Attribute] = p.Value;
                parts.Add(p.Value);
            }
            if (dv.Options.Count == 0) continue; // an attribute-less variant beside attributed ones has no combination Medusa can hold
            dv.Title = string.Join(" / ", parts);
            d.Variants.Add(dv);
        }
        foreach (var o in optionOrder) d.Options.Add((o, optionValues[o]));
        return d;
    }

    private static string Fingerprint(Desired d, OdooMedusaSyncSettings settings)
    {
        var canonical = new JsonObject
        {
            ["v"] = 2,
            ["title"] = d.Title,
            ["description"] = d.Description,
            ["status"] = d.Status,
            ["external_id"] = d.ExternalId,
            ["category"] = d.CategoryId,
            ["metadata"] = d.Metadata.DeepClone(),
            ["options"] = new JsonArray(d.Options.Select(o => (JsonNode)new JsonObject { ["t"] = o.Title, ["v"] = new JsonArray(o.Values.Select(x => (JsonNode)JsonValue.Create(x)!).ToArray()) }).ToArray()),
            ["variants"] = new JsonArray(d.Variants.Select(v => (JsonNode)new JsonObject
            {
                ["id"] = v.OdooId, ["t"] = v.Title, ["sku"] = v.Sku, ["bc"] = v.Barcode,
                ["o"] = new JsonObject(v.Options.Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)JsonValue.Create(kv.Value)))),
            }).ToArray()),
        };
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(canonical.ToJsonString(CanonicalJson)))).ToLowerInvariant()[..32];
    }

    // --- Categories --------------------------------------------------------------

    private async Task<(HashSet<int>, Dictionary<int, string>)> SyncCategoriesAsync(Conn conn, OdooMedusaSyncSettings settings, Dictionary<int, string> map, SyncRunResult result)
    {
        var domain = new JsonArray(new JsonArray("id", settings.IncludeChildren ? "child_of" : "in", IdArray(settings.CategoryIds)));
        var cats = await OdooAsync(conn, "product.category", "search_read", new JsonObject
        {
            ["domain"] = domain, ["fields"] = new JsonArray("id", "name", "parent_id"), ["order"] = "parent_path asc",
        }) as JsonArray ?? new JsonArray();
        var scope = cats.Select(c => c!["id"]!.GetValue<int>()).ToHashSet();
        if (!settings.MirrorCategories || result.DryRun) return (scope, map);

        var fingerprints = new Dictionary<int, string?>();
        await using (var c = new SqliteConnection(_sqlite))
        {
            await c.OpenAsync();
            var cmd = c.CreateCommand();
            cmd.CommandText = "SELECT odoo_categ_id, fingerprint FROM ngcp_odoo_medusa_category_sync";
            await using var r = await cmd.ExecuteReaderAsync();
            while (await r.ReadAsync()) fingerprints[(int)r.GetInt64(0)] = r.IsDBNull(1) ? null : r.GetString(1);
        }

        // parent_path order guarantees a parent is handled before its children.
        foreach (var cat in cats)
        {
            var id = cat!["id"]!.GetValue<int>();
            var name = Str(cat["name"]) ?? $"Category {id}";
            var parentOdoo = M2oId(cat["parent_id"]);
            // Only nest under a parent that is itself synced; a selected sub-tree becomes a Medusa root.
            string? parentMedusa = parentOdoo is int p && scope.Contains(p) && map.TryGetValue(p, out var pm) ? pm : null;
            var fp = $"{name}|{parentMedusa}";
            try
            {
                if (map.TryGetValue(id, out var existing))
                {
                    if (fingerprints.TryGetValue(id, out var oldFp) && oldFp == fp) continue;
                    var res = await MedusaAsync(conn, HttpMethod.Post, $"/admin/product-categories/{existing}", new JsonObject { ["name"] = name, ["parent_category_id"] = parentMedusa }, allow404: true);
                    if (res is null) map.Remove(id); else { result.CategoriesUpdated++; await SaveCategoryAsync(id, existing, fp); continue; }
                }
                var handle = CategoryHandlePrefix + id;
                var found = await MedusaAsync(conn, HttpMethod.Get, $"/admin/product-categories?handle={handle}&fields=id&limit=1");
                var foundId = (found?["product_categories"] as JsonArray)?.FirstOrDefault()?["id"]?.GetValue<string>();
                if (foundId is not null)
                {
                    await MedusaAsync(conn, HttpMethod.Post, $"/admin/product-categories/{foundId}", new JsonObject { ["name"] = name, ["parent_category_id"] = parentMedusa });
                    map[id] = foundId;
                    result.CategoriesUpdated++;
                }
                else
                {
                    var created = await MedusaAsync(conn, HttpMethod.Post, "/admin/product-categories", new JsonObject
                    {
                        ["name"] = name, ["handle"] = handle, ["is_active"] = true, ["is_internal"] = false, ["parent_category_id"] = parentMedusa,
                        ["metadata"] = new JsonObject { ["odoo_categ_id"] = id, ["synced_by"] = "ngcp-odoo-medusa-sync" },
                    });
                    map[id] = created!["product_category"]!["id"]!.GetValue<string>();
                    result.CategoriesCreated++;
                }
                await SaveCategoryAsync(id, map[id], fp);
            }
            catch (SyncUpstreamException e) { result.Warnings.Add($"Category '{name}' (Odoo {id}): {e.Message}"); }
        }
        return (scope, map);
    }

    private Task SaveCategoryAsync(int odooId, string medusaId, string fp)
        => ExecAsync(@"INSERT INTO ngcp_odoo_medusa_category_sync (odoo_categ_id, medusa_category_id, fingerprint, updated_at) VALUES ($o, $m, $f, $u)
            ON CONFLICT(odoo_categ_id) DO UPDATE SET medusa_category_id=$m, fingerprint=$f, updated_at=$u", ("$o", odooId), ("$m", medusaId), ("$f", fp), ("$u", Now()));

    // --- Products ------------------------------------------------------------------

    private async Task UnpublishAsync(Conn conn, SyncRunResult result, ProductState? state, SyncRunItem item, string newState, string reason)
    {
        if (state is null || state.MedusaProductId is null) { item.Action = "skip"; item.Detail = reason + " — never synced"; return; }
        if (state.State == newState) { item.Action = "unchanged"; return; }
        item.Action = "unpublish";
        item.Detail = reason + " → set to draft in Medusa";
        if (result.DryRun) return;
        var res = await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{state.MedusaProductId}", new JsonObject { ["status"] = "draft" }, allow404: true);
        if (res is null) item.Detail = reason + " (Medusa product already gone)";
        await SaveStateAsync(state.OdooId, null, null, null, null, newState, null, null, synced: true);
    }

    private async Task<string?> ResolveMedusaIdAsync(Conn conn, ProductState? state, int odooId, SyncRunResult result)
    {
        async Task<bool> Exists(string id) => await MedusaAsync(conn, HttpMethod.Get, $"/admin/products/{id}?fields=id", allow404: true) is not null;
        if (state?.MedusaProductId is string sid && await Exists(sid)) return sid;
        if (await HubMedusaIdAsync(odooId) is string hid && await Exists(hid)) return hid;
        var found = await MedusaAsync(conn, HttpMethod.Get, $"/admin/products?external_id={Uri.EscapeDataString(ExternalPrefix + odooId)}&fields=id&limit=2");
        var list = found?["products"] as JsonArray;
        if (list is { Count: > 1 }) result.Warnings.Add($"More than one Medusa product has external_id {ExternalPrefix}{odooId} — using the first.");
        return list?.FirstOrDefault()?["id"]?.GetValue<string>();
    }

    private async Task UpsertAsync(Conn conn, SyncRunResult result, OdooMedusaSyncSettings settings, OdooTemplate tmpl, Desired desired, ProductState? state, SyncRunItem item)
    {
        if (desired.Variants.Count == 0)
        {
            item.Action = "skip";
            item.Detail = "no active variant in Odoo";
            return;
        }
        var fp = Fingerprint(desired, settings);
        if (!result.Force && state is not null && state.Fingerprint == fp && state.State == "synced" && state.MedusaProductId is not null)
        {
            item.Action = "unchanged";
            return;
        }

        if (result.DryRun)
        {
            item.Action = state?.MedusaProductId is null ? "create" : "update";
            item.Detail = $"{desired.Variants.Count} variant(s), status {desired.Status}" + (state?.State is "out_of_scope" or "removed" ? " (re-entering scope)" : "");
            return;
        }

        var medusaId = await ResolveMedusaIdAsync(conn, state, tmpl.Id, result);
        Dictionary<string, string> variantMap;
        if (medusaId is null)
        {
            (medusaId, variantMap) = await CreateProductAsync(conn, settings, desired);
            item.Action = "create";
        }
        else
        {
            variantMap = await UpdateProductAsync(conn, medusaId, desired, item);
            item.Action = "update";
        }
        item.MedusaProductId = medusaId;
        item.Detail ??= $"{desired.Variants.Count} variant(s), status {desired.Status}";

        var single = variantMap.Count == 1 ? variantMap.Values.First() : null;
        var hubWarning = await WriteHubAsync(tmpl.Id, medusaId, single);
        if (hubWarning is not null) result.Warnings.Add(hubWarning);
        await SaveStateAsync(tmpl.Id, medusaId, tmpl.Name, tmpl.WriteDate, fp, "synced", variantMap, null, synced: true);
    }

    private static JsonObject VariantBody(DesiredVariant v, bool includeOptions, JsonObject? existingMetadata)
    {
        var meta = existingMetadata?.DeepClone() as JsonObject ?? new JsonObject();
        meta["odoo_product_id"] = v.OdooId;
        var o = new JsonObject
        {
            ["title"] = v.Title,
            ["sku"] = v.Sku,
            ["barcode"] = v.Barcode,
            ["metadata"] = meta,
        };
        if (includeOptions) o["options"] = new JsonObject(v.Options.Select(kv => KeyValuePair.Create(kv.Key, (JsonNode?)JsonValue.Create(kv.Value))));
        return o;
    }

    private async Task<(string, Dictionary<string, string>)> CreateProductAsync(Conn conn, OdooMedusaSyncSettings settings, Desired d)
    {
        var body = new JsonObject
        {
            ["title"] = d.Title,
            ["handle"] = d.Handle,
            ["description"] = d.Description,
            ["status"] = d.Status,
            ["external_id"] = d.ExternalId,
            ["metadata"] = d.Metadata.DeepClone(),
            ["options"] = new JsonArray(d.Options.Select(o => (JsonNode)new JsonObject
            {
                ["title"] = o.Title,
                ["values"] = new JsonArray(o.Values.Select(x => (JsonNode)JsonValue.Create(x)!).ToArray()),
                ["is_exclusive"] = true,
            }).ToArray()),
            ["variants"] = new JsonArray(d.Variants.Select(v =>
            {
                var vb = VariantBody(v, includeOptions: true, null);
                // Catalogue only (no prices, no stock): Medusa still requires the `prices` array on create.
                vb["prices"] = new JsonArray();
                vb["manage_inventory"] = false;
                return (JsonNode)vb;
            }).ToArray()),
        };
        if (d.CategoryId is not null) body["categories"] = new JsonArray(new JsonObject { ["id"] = d.CategoryId });
        if (settings.SalesChannelIds.Count > 0)
            body["sales_channels"] = new JsonArray(settings.SalesChannelIds.Select(s => (JsonNode)new JsonObject { ["id"] = s }).ToArray());

        var res = await MedusaAsync(conn, HttpMethod.Post, "/admin/products?fields=id,*variants", body);
        var product = res?["product"] ?? throw new SyncUpstreamException("Medusa returned no product on create.");
        return (product["id"]!.GetValue<string>(), VariantMapFrom(product));
    }

    private static Dictionary<string, string> VariantMapFrom(JsonNode product)
    {
        var map = new Dictionary<string, string>();
        foreach (var v in product["variants"] as JsonArray ?? new JsonArray())
        {
            var oid = v?["metadata"]?["odoo_product_id"];
            if (oid is JsonValue jv && jv.TryGetValue<int>(out var i)) map[i.ToString()] = v!["id"]!.GetValue<string>();
        }
        return map;
    }

    private async Task<Dictionary<string, string>> UpdateProductAsync(Conn conn, string medusaId, Desired d, SyncRunItem item)
    {
        var current = await MedusaAsync(conn, HttpMethod.Get, $"/admin/products/{medusaId}?fields=id,handle,status,metadata,*options,*options.values,*variants,*variants.options,*categories")
            ?? throw new SyncUpstreamException("Medusa product disappeared during the sync.");
        var p = current["product"]!;
        var notes = new List<string>();

        // 1. Scalars. Metadata is MERGED so keys written by other tools survive; handle is never changed
        //    (storefront URLs). Categories: only the mirrored category is managed — others are kept.
        var meta = p["metadata"]?.DeepClone() as JsonObject ?? new JsonObject();
        foreach (var kv in d.Metadata) meta[kv.Key] = kv.Value?.DeepClone();
        var upd = new JsonObject
        {
            ["title"] = d.Title,
            ["description"] = d.Description,
            ["status"] = d.Status,
            ["external_id"] = d.ExternalId,
            ["metadata"] = meta,
        };
        if (d.CategoryId is not null)
        {
            var ids = (p["categories"] as JsonArray ?? new JsonArray()).Select(c => c?["id"]?.GetValue<string>()).Where(x => x is not null).ToList();
            var keep = new List<string>();
            foreach (var cid in ids)
            {
                // Drop only categories this sync created (odoo-categ-* handles), keep hand-made ones.
                var handle = (p["categories"] as JsonArray)!.First(c => c?["id"]?.GetValue<string>() == cid)?["handle"]?.GetValue<string>() ?? "";
                if (!handle.StartsWith(CategoryHandlePrefix)) keep.Add(cid!);
            }
            keep.Add(d.CategoryId);
            upd["categories"] = new JsonArray(keep.Distinct().Select(x => (JsonNode)new JsonObject { ["id"] = x }).ToArray());
        }
        await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{medusaId}?fields=id", upd);

        // 2. Options. Only ADD (missing options / values). Never remove: an adopted product may carry options
        //    another tool relies on, and a leftover unused value is harmless.
        var existingOptions = (p["options"] as JsonArray ?? new JsonArray())
            .Where(o => o is not null)
            .ToDictionary(o => o!["title"]!.GetValue<string>(), o => o!, StringComparer.Ordinal);
        // "Managed" = every variant on the Medusa product was created by this sync (product created here, not
        // adopted from the hub). Then option structure is reconciled EXACTLY (add missing, remove obsolete),
        // which is what makes "an attribute was added to / removed from a product in Odoo" work: Medusa
        // requires every variant to carry a value for every product option. For an adopted product with
        // foreign variants options are only ever added.
        var existingVariantsAll = (p["variants"] as JsonArray ?? new JsonArray()).Where(v => v is not null).Select(v => v!).ToList();
        var managed = existingVariantsAll.Count > 0 && existingVariantsAll.All(v => v["metadata"]?["odoo_product_id"] is JsonValue);
        var reconcileOptions = d.HasAttributes || managed;
        if (reconcileOptions)
        {
            var add = new JsonArray();
            var update = new JsonArray();
            foreach (var (title, values) in d.Options)
            {
                if (!existingOptions.TryGetValue(title, out var eo))
                {
                    add.Add(new JsonObject { ["title"] = title, ["values"] = new JsonArray(values.Select(x => (JsonNode)JsonValue.Create(x)!).ToArray()), ["is_exclusive"] = true });
                    continue;
                }
                var have = (eo["values"] as JsonArray ?? new JsonArray()).Select(v => v?["value"]?.GetValue<string>()).ToHashSet();
                var missing = values.Where(v => !have.Contains(v)).ToList();
                if (missing.Count == 0) continue;
                // Since 2.16 a product LINKS a subset of an option's values: the batch `update.add` takes value
                // IDS, not strings ("such entity does not exist" otherwise — found against a live 2.17). So a
                // brand-new value is first created on the option itself, then linked to this product.
                var optionId = eo["id"]!.GetValue<string>();
                var opt = await MedusaAsync(conn, HttpMethod.Get, $"/admin/product-options/{optionId}?fields=id,*values");
                var all = (opt?["product_option"]?["values"] as JsonArray ?? new JsonArray())
                    .Where(v => v is not null).ToDictionary(v => v!["value"]!.GetValue<string>(), v => v!["id"]!.GetValue<string>(), StringComparer.Ordinal);
                if (missing.Any(m => !all.ContainsKey(m)))
                {
                    var union = all.Keys.Concat(missing).Distinct().Select(x => (JsonNode)JsonValue.Create(x)!).ToArray();
                    var upd2 = await MedusaAsync(conn, HttpMethod.Post, $"/admin/product-options/{optionId}?fields=id,*values", new JsonObject { ["values"] = new JsonArray(union) });
                    all = (upd2?["product_option"]?["values"] as JsonArray ?? new JsonArray())
                        .Where(v => v is not null).ToDictionary(v => v!["value"]!.GetValue<string>(), v => v!["id"]!.GetValue<string>(), StringComparer.Ordinal);
                }
                var valueIds = missing.Where(all.ContainsKey).Select(m => (JsonNode)JsonValue.Create(all[m])!).ToArray();
                if (valueIds.Length > 0)
                    update.Add(new JsonObject { ["product_option_id"] = optionId, ["add"] = new JsonArray(valueIds) });
            }
            if (add.Count > 0 || update.Count > 0)
            {
                var ob = new JsonObject();
                if (add.Count > 0) ob["add"] = add;
                if (update.Count > 0) ob["update"] = update;
                await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{medusaId}/options/batch?fields=id", ob);
                notes.Add($"options +{add.Count}/~{update.Count}");
            }
        }

        // 3. Variants: match by metadata.odoo_product_id, then SKU, then the single-variant case.
        var existing = (p["variants"] as JsonArray ?? new JsonArray()).Where(v => v is not null).Select(v => v!).ToList();
        var used = new HashSet<string>();
        var create = new JsonArray();
        var updates = new JsonArray();
        var matched = new Dictionary<int, string>();
        foreach (var dv in d.Variants)
        {
            JsonNode? hit = existing.FirstOrDefault(e => !used.Contains(Id(e)) && e["metadata"]?["odoo_product_id"] is JsonValue jv && jv.TryGetValue<int>(out var i) && i == dv.OdooId)
                ?? (dv.Sku is null ? null : existing.FirstOrDefault(e => !used.Contains(Id(e)) && OdooIdOf(e) is null && e["sku"]?.GetValue<string>() == dv.Sku));
            if (hit is null && d.Variants.Count == 1 && existing.Count(e => OdooIdOf(e) is null) == 1 && existing.All(e => OdooIdOf(e) is null || OdooIdOf(e) == dv.OdooId))
                hit = existing.First(e => OdooIdOf(e) is null);
            // Option values are only sent for attributed products — for a single "Default" variant they'd have
            // to match whatever option an adopted product already has.
            if (hit is not null)
            {
                used.Add(Id(hit));
                matched[dv.OdooId] = Id(hit);
                var body = VariantBody(dv, includeOptions: reconcileOptions, hit["metadata"] as JsonObject);
                body["id"] = Id(hit);
                updates.Add(body);
            }
            else
            {
                var body = VariantBody(dv, includeOptions: true, null);
                if (!reconcileOptions && existingOptions.Count > 0 && !existingOptions.ContainsKey("Default"))
                {
                    item.Detail = "variant not created: the Medusa product's options don't match Odoo's (no attributes in Odoo)";
                    continue;
                }
                body["prices"] = new JsonArray();
                body["manage_inventory"] = false;
                create.Add(body);
            }
        }
        // Delete only variants this sync owns (metadata.odoo_product_id) whose Odoo variant is gone/archived.
        var desiredIds = d.Variants.Select(v => v.OdooId).ToHashSet();
        var delete = new JsonArray(existing.Where(e => !used.Contains(Id(e)) && OdooIdOf(e) is int oid && !desiredIds.Contains(oid)).Select(e => (JsonNode)JsonValue.Create(Id(e))!).ToArray());

        var desiredTitles = d.Options.Select(o => o.Title).ToHashSet(StringComparer.Ordinal);
        var obsoleteOptions = managed
            ? existingOptions.Where(kv => !desiredTitles.Contains(kv.Key)).Select(kv => kv.Value["id"]!.GetValue<string>()).ToList()
            : new List<string>();
        if (obsoleteOptions.Count > 0)
        {
            // Order matters: drop the variants that go away, then the options nobody uses any more, and only
            // then update/create variants with the new option set.
            if (delete.Count > 0)
            {
                await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{medusaId}/variants/batch", new JsonObject { ["delete"] = delete.DeepClone() });
                notes.Add($"-{delete.Count} variant(s)");
                delete = new JsonArray();
            }
            await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{medusaId}/options/batch?fields=id",
                new JsonObject { ["remove"] = new JsonArray(obsoleteOptions.Select(x => (JsonNode)JsonValue.Create(x)!).ToArray()) });
            notes.Add($"options -{obsoleteOptions.Count}");
        }
        if (create.Count > 0 || updates.Count > 0 || delete.Count > 0)
        {
            var batch = new JsonObject();
            if (create.Count > 0) batch["create"] = create;
            if (updates.Count > 0) batch["update"] = updates;
            if (delete.Count > 0) batch["delete"] = delete;
            var res = await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{medusaId}/variants/batch", batch);
            foreach (var v in res?["created"] as JsonArray ?? new JsonArray())
                if (OdooIdOf(v!) is int oid) matched[oid] = Id(v!);
            if (create.Count > 0) notes.Add($"+{create.Count} variant(s)");
            if (delete.Count > 0) notes.Add($"-{delete.Count} variant(s)");
        }
        // 4. Managed products only: unlink option values no variant uses any more (e.g. a renamed attribute
        //    value — "Black" → "Anthracite" — would otherwise leave "Black" selectable in the storefront).
        //    Done last, once no variant references them.
        if (managed)
        {
            var stale = new JsonArray();
            foreach (var (title, values) in d.Options)
            {
                if (!existingOptions.TryGetValue(title, out var eo)) continue;
                var drop = (eo["values"] as JsonArray ?? new JsonArray())
                    .Where(v => v is not null && !values.Contains(v!["value"]!.GetValue<string>()))
                    .Select(v => (JsonNode)JsonValue.Create(v!["id"]!.GetValue<string>())!).ToArray();
                if (drop.Length > 0) stale.Add(new JsonObject { ["product_option_id"] = eo["id"]!.GetValue<string>(), ["remove"] = new JsonArray(drop) });
            }
            if (stale.Count > 0)
            {
                await MedusaAsync(conn, HttpMethod.Post, $"/admin/products/{medusaId}/options/batch?fields=id", new JsonObject { ["update"] = stale });
                notes.Add($"stale option values -{stale.Sum(x => ((JsonArray)x!["remove"]!).Count)}");
            }
        }
        if (notes.Count > 0) item.Detail = string.Join(", ", notes) + (item.Detail is null ? "" : "; " + item.Detail);
        return matched.ToDictionary(kv => kv.Key.ToString(), kv => kv.Value);

        static string Id(JsonNode n) => n["id"]!.GetValue<string>();
        static int? OdooIdOf(JsonNode n) => n["metadata"]?["odoo_product_id"] is JsonValue jv && jv.TryGetValue<int>(out var i) ? i : null;
    }
}
