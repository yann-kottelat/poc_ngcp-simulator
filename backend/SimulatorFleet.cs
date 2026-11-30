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
using Microsoft.Data.Sqlite;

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

    public SimulatorFleetService(IHttpClientFactory http, string sqliteConnectionString, Func<Task<JsonObject?>> loadConnections, SyncCallLogger log)
    {
        _http = http;
        // Foreign keys are off by default in SQLite; the model relies on them (cascades, references).
        _cs = sqliteConnectionString + ";Foreign Keys=True";
        _loadConnections = loadConnections;
        _log = log;
    }

    public sealed class InputException : Exception { public InputException(string m) : base(m) { } }

    private static string Now() => DateTime.UtcNow.ToString("o");
    private static string NewId() => Guid.NewGuid().ToString();

    // =========================================================================
    // Schema — "UC-S-60 - Target Data Model.md" rev 2, in SQLite
    // =========================================================================

    public async Task EnsureSchemaAsync()
    {
        await using var c = new SqliteConnection(_cs);
        await c.OpenAsync();
        await Exec(c, null, @"
-- §3.1 lounge (the shared minimum). company_id refers to NGCP's company table, out of scope here.
CREATE TABLE IF NOT EXISTS ngcp_lounge (
    id                TEXT PRIMARY KEY,
    company_id        TEXT,
    name              TEXT NOT NULL,
    short_name        TEXT NOT NULL COLLATE NOCASE UNIQUE,
    time_zone         TEXT NOT NULL,
    day_cutover_time  TEXT NOT NULL DEFAULT '00:00',
    status            TEXT NOT NULL CHECK (status IN ('onboarding','open','closed')),
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);
-- §3.2 floors and rooms, defined in lounge onboarding. A room is on one floor of the same lounge.
CREATE TABLE IF NOT EXISTS ngcp_lounge_floor (
    id         TEXT PRIMARY KEY,
    lounge_id  TEXT NOT NULL REFERENCES ngcp_lounge(id),
    name       TEXT NOT NULL,
    level      INTEGER,
    active     INTEGER NOT NULL DEFAULT 1,
    UNIQUE (lounge_id, name)
);
CREATE TABLE IF NOT EXISTS ngcp_lounge_room (
    id           TEXT PRIMARY KEY,
    lounge_id    TEXT NOT NULL REFERENCES ngcp_lounge(id),
    floor_id     TEXT NOT NULL REFERENCES ngcp_lounge_floor(id),
    name         TEXT NOT NULL,
    resource_id  TEXT,             -- the Room resource when the room can be hired (not used by UC-S-60)
    active       INTEGER NOT NULL DEFAULT 1,
    UNIQUE (lounge_id, name)
);
CREATE TRIGGER IF NOT EXISTS trg_ngcp_room_floor_same_lounge_ins BEFORE INSERT ON ngcp_lounge_room
WHEN (SELECT lounge_id FROM ngcp_lounge_floor WHERE id = NEW.floor_id) IS NOT NEW.lounge_id
BEGIN SELECT RAISE(ABORT, 'room: the floor belongs to another lounge'); END;
CREATE TRIGGER IF NOT EXISTS trg_ngcp_room_floor_same_lounge_upd BEFORE UPDATE OF floor_id, lounge_id ON ngcp_lounge_room
WHEN (SELECT lounge_id FROM ngcp_lounge_floor WHERE id = NEW.floor_id) IS NOT NEW.lounge_id
BEGIN SELECT RAISE(ABORT, 'room: the floor belongs to another lounge'); END;

-- §3.3 resource types and their defaults
CREATE TABLE IF NOT EXISTS ngcp_resource_type (
    code                            TEXT PRIMARY KEY,
    label                           TEXT NOT NULL,
    kind                            TEXT NOT NULL CHECK (kind IN ('fixture','staff')),
    max_simultaneous_bookings       INTEGER,
    transfer_time_override_seconds  INTEGER,
    extension_table                 TEXT
);
INSERT OR IGNORE INTO ngcp_resource_type VALUES ('simulator', 'Simulator', 'fixture', 1, 0, 'ngcp_resource_simulator');
INSERT OR IGNORE INTO ngcp_resource_type VALUES ('table', 'Table', 'fixture', NULL, 0, NULL);
INSERT OR IGNORE INTO ngcp_resource_type VALUES ('coach', 'Coach', 'staff', 1, NULL, NULL);
INSERT OR IGNORE INTO ngcp_resource_type VALUES ('room', 'Room', 'fixture', 1, 0, NULL);

-- §3.4 resource. Decision 1: no home lounge only while disabled (and bookable nowhere: triggers below).
-- Decision 5: enabled follows service_state.
CREATE TABLE IF NOT EXISTS ngcp_resource (
    id                              TEXT PRIMARY KEY,
    type_code                       TEXT NOT NULL REFERENCES ngcp_resource_type(code),
    kind                            TEXT NOT NULL CHECK (kind IN ('fixture','staff')),
    name                            TEXT NOT NULL,
    home_lounge_id                  TEXT REFERENCES ngcp_lounge(id),
    max_simultaneous_bookings       INTEGER CHECK (max_simultaneous_bookings IS NULL OR max_simultaneous_bookings > 0),
    transfer_time_override_seconds  INTEGER CHECK (transfer_time_override_seconds IS NULL OR transfer_time_override_seconds >= 0),
    service_state                   TEXT NOT NULL CHECK (service_state IN ('maintenance','in_service')),
    enabled                         INTEGER NOT NULL,
    metadata                        TEXT NOT NULL DEFAULT '{}',
    protected_metadata              TEXT NOT NULL DEFAULT '{}',
    created_at                      TEXT NOT NULL,
    updated_at                      TEXT NOT NULL,
    created_by                      TEXT NOT NULL,
    updated_by                      TEXT NOT NULL,
    row_version                     INTEGER NOT NULL DEFAULT 1,
    CHECK (enabled = (service_state = 'in_service')),
    CHECK (home_lounge_id IS NOT NULL OR enabled = 0),
    CHECK (kind <> 'staff' OR max_simultaneous_bookings = 1)
);

-- §3.5 where a resource can be booked. The home lounge is always a row; a fixture has exactly that one row.
CREATE TABLE IF NOT EXISTS ngcp_resource_lounge (
    resource_id  TEXT NOT NULL REFERENCES ngcp_resource(id) ON DELETE CASCADE,
    lounge_id    TEXT NOT NULL REFERENCES ngcp_lounge(id),
    PRIMARY KEY (resource_id, lounge_id)
);
CREATE TRIGGER IF NOT EXISTS trg_ngcp_resource_lounge_needs_home BEFORE INSERT ON ngcp_resource_lounge
WHEN (SELECT home_lounge_id FROM ngcp_resource WHERE id = NEW.resource_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'resource_lounge: a resource without a home lounge is bookable nowhere'); END;
CREATE TRIGGER IF NOT EXISTS trg_ngcp_resource_lounge_fixture BEFORE INSERT ON ngcp_resource_lounge
WHEN (SELECT kind FROM ngcp_resource WHERE id = NEW.resource_id) = 'fixture'
 AND (NEW.lounge_id IS NOT (SELECT home_lounge_id FROM ngcp_resource WHERE id = NEW.resource_id)
      OR EXISTS (SELECT 1 FROM ngcp_resource_lounge WHERE resource_id = NEW.resource_id))
BEGIN SELECT RAISE(ABORT, 'resource_lounge: a fixture is bookable in its home lounge only'); END;

-- §3.6 groups products count on. scope lounge / floor / room are kept by the platform; manual by hand.
CREATE TABLE IF NOT EXISTS ngcp_resource_group (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    type_code  TEXT NOT NULL REFERENCES ngcp_resource_type(code),
    scope      TEXT NOT NULL CHECK (scope IN ('lounge','floor','room','manual')),
    lounge_id  TEXT REFERENCES ngcp_lounge(id),
    floor_id   TEXT REFERENCES ngcp_lounge_floor(id),
    room_id    TEXT REFERENCES ngcp_lounge_room(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ngcp_resource_group_scope ON ngcp_resource_group
    (type_code, scope, IFNULL(lounge_id,''), IFNULL(floor_id,''), IFNULL(room_id,'')) WHERE scope <> 'manual';
CREATE TABLE IF NOT EXISTS ngcp_resource_group_member (
    resource_group_id  TEXT NOT NULL REFERENCES ngcp_resource_group(id) ON DELETE CASCADE,
    resource_id        TEXT NOT NULL REFERENCES ngcp_resource(id) ON DELETE CASCADE,
    PRIMARY KEY (resource_group_id, resource_id)
);
CREATE TRIGGER IF NOT EXISTS trg_ngcp_group_member_needs_home BEFORE INSERT ON ngcp_resource_group_member
WHEN (SELECT home_lounge_id FROM ngcp_resource WHERE id = NEW.resource_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'resource_group_member: a resource without a home lounge is in no group'); END;

CREATE TRIGGER IF NOT EXISTS trg_ngcp_resource_home_cleared BEFORE UPDATE OF home_lounge_id ON ngcp_resource
WHEN NEW.home_lounge_id IS NULL AND (EXISTS (SELECT 1 FROM ngcp_resource_lounge WHERE resource_id = NEW.id)
                                  OR EXISTS (SELECT 1 FROM ngcp_resource_group_member WHERE resource_id = NEW.id))
BEGIN SELECT RAISE(ABORT, 'resource: remove its memberships before clearing its home lounge'); END;

-- §3.7 maintenance history
CREATE TABLE IF NOT EXISTS ngcp_resource_state_change (
    id           TEXT PRIMARY KEY,
    resource_id  TEXT NOT NULL REFERENCES ngcp_resource(id) ON DELETE CASCADE,
    from_state   TEXT,
    to_state     TEXT NOT NULL,
    reason       TEXT,
    changed_at   TEXT NOT NULL,
    changed_by   TEXT NOT NULL
);

-- §3.9 lookups
CREATE TABLE IF NOT EXISTS ngcp_simulator_colour (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL COLLATE NOCASE UNIQUE,
    sticker_colour  TEXT,
    ral_code        TEXT,
    active          INTEGER NOT NULL DEFAULT 1
);
-- Odoo spellings that point to a colour after a rename or a merge (colours are free text in Odoo): a re-import
-- does not add them back, and step 5 recognises them (2026-11-19).
CREATE TABLE IF NOT EXISTS ngcp_simulator_colour_alias (
    alias      TEXT PRIMARY KEY COLLATE NOCASE,
    colour_id  TEXT NOT NULL REFERENCES ngcp_simulator_colour(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ngcp_motion_platform_model (
    id      TEXT PRIMARY KEY,
    name    TEXT NOT NULL UNIQUE,
    active  INTEGER NOT NULL DEFAULT 1
);

-- §3.8 the Simulator extension. home_lounge_id is repeated from ngcp_resource (kept equal by a trigger) so that
-- 'room in the home lounge' and 'number unique per home lounge' are enforced by the database (model D-1 note).
CREATE TABLE IF NOT EXISTS ngcp_resource_simulator (
    resource_id               TEXT PRIMARY KEY REFERENCES ngcp_resource(id) ON DELETE CASCADE,
    home_lounge_id            TEXT REFERENCES ngcp_lounge(id),
    serial_number             TEXT NOT NULL UNIQUE,
    room_id                   TEXT REFERENCES ngcp_lounge_room(id),
    number                    INTEGER CHECK (number IS NULL OR number BETWEEN 1 AND 999),
    colour_id                 TEXT REFERENCES ngcp_simulator_colour(id),
    motion_platform_model_id  TEXT REFERENCES ngcp_motion_platform_model(id),
    os_version                TEXT,
    spectator_mode            INTEGER,
    number_of_screens         INTEGER,
    screens_model             TEXT,
    screen_total_resolution   TEXT,
    vr_headset                INTEGER,
    vr_headset_model          TEXT,
    vr_headset_resolution     TEXT,
    graphic_card              TEXT,
    processor                 TEXT,
    ram_gb                    REAL,
    storage_gb                REAL,
    steering_wheel            TEXT,
    odoo_sync_state           TEXT NOT NULL CHECK (odoo_sync_state IN ('pending','saved')),
    CHECK (home_lounge_id IS NOT NULL OR (room_id IS NULL AND number IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ngcp_resource_simulator_number ON ngcp_resource_simulator (home_lounge_id, number)
    WHERE home_lounge_id IS NOT NULL AND number IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS trg_ngcp_sim_home_ins BEFORE INSERT ON ngcp_resource_simulator
WHEN NEW.home_lounge_id IS NOT (SELECT home_lounge_id FROM ngcp_resource WHERE id = NEW.resource_id)
  OR (NEW.room_id IS NOT NULL AND (SELECT lounge_id FROM ngcp_lounge_room WHERE id = NEW.room_id) IS NOT NEW.home_lounge_id)
BEGIN SELECT RAISE(ABORT, 'resource_simulator: home lounge must match the resource, and the room must be in it'); END;
CREATE TRIGGER IF NOT EXISTS trg_ngcp_sim_home_upd BEFORE UPDATE OF home_lounge_id, room_id ON ngcp_resource_simulator
WHEN NEW.home_lounge_id IS NOT (SELECT home_lounge_id FROM ngcp_resource WHERE id = NEW.resource_id)
  OR (NEW.room_id IS NOT NULL AND (SELECT lounge_id FROM ngcp_lounge_room WHERE id = NEW.room_id) IS NOT NEW.home_lounge_id)
BEGIN SELECT RAISE(ABORT, 'resource_simulator: home lounge must match the resource, and the room must be in it'); END;

-- §3.10 operational data
CREATE TABLE IF NOT EXISTS ngcp_simulator_content_sync (
    resource_id              TEXT PRIMARY KEY REFERENCES ngcp_resource_simulator(resource_id) ON DELETE CASCADE,
    status                   TEXT NOT NULL,
    started_at               TEXT,
    completed_at             TEXT,
    available_disk_space_gb  REAL,
    reported_at              TEXT NOT NULL
);

-- §3.11 ids in other systems. external_label is a display convenience (e.g. the Odoo contact's name).
CREATE TABLE IF NOT EXISTS ngcp_external_link (
    id              TEXT PRIMARY KEY,
    entity_type     TEXT NOT NULL,
    entity_id       TEXT NOT NULL,
    system          TEXT NOT NULL,
    role            TEXT NOT NULL,
    external_model  TEXT NOT NULL,
    external_id     TEXT NOT NULL,
    external_scope  TEXT,
    external_label  TEXT,
    created_at      TEXT NOT NULL,
    UNIQUE (entity_type, entity_id, system, role)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ngcp_external_link_target ON ngcp_external_link
    (system, IFNULL(external_scope,''), external_model, external_id, role);

-- §3.12 writes to other systems, written in the same transaction as the change. 'values' is a SQL keyword, so
-- the target state is in target_state. 'superseded' = a newer pending row for the same target replaced it.
CREATE TABLE IF NOT EXISTS ngcp_integration_outbox (
    id               TEXT PRIMARY KEY,
    entity_type      TEXT NOT NULL,
    entity_id        TEXT NOT NULL,
    system           TEXT NOT NULL,
    target           TEXT NOT NULL,
    target_state     TEXT NOT NULL,
    reason           TEXT,
    state            TEXT NOT NULL CHECK (state IN ('pending','done','failed','superseded')),
    attempts         INTEGER NOT NULL DEFAULT 0,
    last_error       TEXT,
    next_attempt_at  TEXT NOT NULL,
    last_attempt_at  TEXT,
    created_at       TEXT NOT NULL,
    done_at          TEXT
);
CREATE INDEX IF NOT EXISTS ix_ngcp_integration_outbox_pending ON ngcp_integration_outbox (state, next_attempt_at);
");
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
                              AND o.target = 'res.partner:' || x.external_id AND o.state IN ('pending','done','failed'))");
        foreach (var m in missing)
            await EnqueueLoungeRefAsync(c, tx, S(m["lounge_id"])!, S(m["partner_id"])!, set: true, "cross-reference back-filled (lounge linked before it existed)");
        tx.Commit();
        if (missing.Count > 0) Console.WriteLine($"[UC-S-60] queued the Odoo cross-reference for {missing.Count} lounge(s) linked earlier");
    }

    // =========================================================================
    // Small SQLite helpers
    // =========================================================================

    private async Task<SqliteConnection> OpenAsync()
    {
        var c = new SqliteConnection(_cs);
        await c.OpenAsync();
        return c;
    }

    private static SqliteCommand Cmd(SqliteConnection c, SqliteTransaction? tx, string sql, (string Name, object? Value)[] p)
    {
        var cmd = c.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        foreach (var (n, v) in p) cmd.Parameters.AddWithValue(n, v ?? DBNull.Value);
        return cmd;
    }

    private static async Task<int> Exec(SqliteConnection c, SqliteTransaction? tx, string sql, params (string, object?)[] p)
    {
        using var cmd = Cmd(c, tx, sql, p);
        return await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<object?> Scalar(SqliteConnection c, SqliteTransaction? tx, string sql, params (string, object?)[] p)
    {
        using var cmd = Cmd(c, tx, sql, p);
        var v = await cmd.ExecuteScalarAsync();
        return v is DBNull ? null : v;
    }

    private static async Task<List<JsonObject>> Query(SqliteConnection c, SqliteTransaction? tx, string sql, params (string, object?)[] p)
    {
        using var cmd = Cmd(c, tx, sql, p);
        using var r = await cmd.ExecuteReaderAsync();
        var list = new List<JsonObject>();
        while (await r.ReadAsync()) list.Add(RowToJson(r));
        return list;
    }

    private static async Task<JsonObject?> One(SqliteConnection c, SqliteTransaction? tx, string sql, params (string, object?)[] p)
        => (await Query(c, tx, sql, p)).FirstOrDefault();

    private static JsonObject RowToJson(SqliteDataReader r)
    {
        var o = new JsonObject();
        for (var i = 0; i < r.FieldCount; i++)
        {
            o[r.GetName(i)] = r.IsDBNull(i) ? null : r.GetValue(i) switch
            {
                long l => JsonValue.Create(l),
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

    private static string Friendly(Exception e) => e is SqliteException se ? se.Message.Replace("SQLite Error 19: ", "").Trim('\'', '.', ' ') : e.Message;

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
    private static async Task SyncMembershipsAsync(SqliteConnection c, SqliteTransaction tx, string resourceId)
    {
        await Exec(c, tx, @"DELETE FROM ngcp_resource_group_member WHERE resource_id = $r
                            AND resource_group_id IN (SELECT id FROM ngcp_resource_group WHERE scope <> 'manual')", ("$r", resourceId));
        await Exec(c, tx, "DELETE FROM ngcp_resource_lounge WHERE resource_id = $r", ("$r", resourceId));

        var res = await One(c, tx, @"SELECT r.home_lounge_id, r.type_code, s.room_id, rm.floor_id
                                     FROM ngcp_resource r
                                     LEFT JOIN ngcp_resource_simulator s ON s.resource_id = r.id
                                     LEFT JOIN ngcp_lounge_room rm ON rm.id = s.room_id
                                     WHERE r.id = $r", ("$r", resourceId));
        var home = S(res?["home_lounge_id"]);
        if (home is null) return;   // decision 1: no home lounge → bookable nowhere, in no group

        await Exec(c, tx, "INSERT INTO ngcp_resource_lounge (resource_id, lounge_id) VALUES ($r, $l)", ("$r", resourceId), ("$l", home));
        await Exec(c, tx, @"INSERT OR IGNORE INTO ngcp_resource_group_member (resource_group_id, resource_id)
                            SELECT g.id, $r FROM ngcp_resource_group g
                            WHERE g.type_code = $t AND (
                                  (g.scope = 'lounge' AND g.lounge_id = $l)
                               OR (g.scope = 'floor'  AND g.floor_id = $f)
                               OR (g.scope = 'room'   AND g.room_id  = $rm))",
            ("$r", resourceId), ("$t", S(res!["type_code"])), ("$l", home), ("$f", S(res["floor_id"])), ("$rm", S(res["room_id"])));
    }

    private static async Task ResyncLoungeAsync(SqliteConnection c, SqliteTransaction tx, string loungeId)
    {
        var ids = await Query(c, tx, "SELECT id FROM ngcp_resource WHERE home_lounge_id = $l", ("$l", loungeId));
        foreach (var row in ids) await SyncMembershipsAsync(c, tx, S(row["id"])!);
    }

    // =========================================================================
    // Outbox (model §3.12) — step 8, delivered after the transaction and retried until done
    // =========================================================================

    // The target state of a simulator in Odoo: platform reference, internal reference, lounge (if set and linked
    // to an Odoo contact) and colour (if set).
    private static async Task<(string Target, JsonObject Values, List<string> Notes)?> TargetStateAsync(SqliteConnection c, SqliteTransaction? tx, string resourceId)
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
            WHERE r.id = $r", ("$r", resourceId));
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
    private static async Task<string> EnqueueRawAsync(SqliteConnection c, SqliteTransaction tx, string entityType, string entityId,
        string target, JsonObject values, string reason)
    {
        var now = Now();
        await Exec(c, tx, "UPDATE ngcp_integration_outbox SET state = 'superseded' WHERE target = $t AND state = 'pending'", ("$t", target));
        var id = NewId();
        await Exec(c, tx, @"INSERT INTO ngcp_integration_outbox
                (id, entity_type, entity_id, system, target, target_state, reason, state, attempts, next_attempt_at, created_at)
                VALUES ($id, $et, $e, 'odoo', $t, $v, $why, 'pending', 0, $now, $now)",
            ("$id", id), ("$et", entityType), ("$e", entityId), ("$t", target), ("$v", values.ToJsonString()), ("$why", reason), ("$now", now));
        return id;
    }

    // A simulator's target state in Odoo (stock.lot).
    private static async Task<string?> EnqueueAsync(SqliteConnection c, SqliteTransaction tx, string resourceId, string reason)
    {
        var t = await TargetStateAsync(c, tx, resourceId);
        if (t is null) return null;
        var id = await EnqueueRawAsync(c, tx, "resource", resourceId, t.Value.Target, t.Value.Values, reason);
        await Exec(c, tx, "UPDATE ngcp_resource_simulator SET odoo_sync_state = 'pending' WHERE resource_id = $r", ("$r", resourceId));
        return id;
    }

    // A lounge's cross-reference in Odoo (2026-11-19, Yann: "Create as well a cross-reference in Odoo to register the
    // NGCP uuid. If I delete a lounge in NGCP, its record in Odoo needs to be cleared as well"): the linked contact's
    // x_platform_reference holds the lounge's uuid, or is cleared (false) when the link goes or the lounge is deleted.
    private static Task<string> EnqueueLoungeRefAsync(SqliteConnection c, SqliteTransaction tx, string loungeId, string partnerId, bool set, string reason)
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
            var row = await One(c, null, "SELECT * FROM ngcp_integration_outbox WHERE id = $id", ("$id", outboxId));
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

                await Exec(c, null, @"UPDATE ngcp_integration_outbox SET state = 'done', attempts = $a, last_error = NULL,
                                      last_attempt_at = $now, done_at = $now WHERE id = $id", ("$a", attempts), ("$now", now), ("$id", outboxId));
                string detail;
                if (entityType == "resource")
                {
                    await Exec(c, null, @"UPDATE ngcp_resource_simulator SET odoo_sync_state = 'saved'
                                          WHERE resource_id = $r AND NOT EXISTS (SELECT 1 FROM ngcp_integration_outbox
                                                WHERE entity_id = $r AND state = 'pending')", ("$r", entityId));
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
                await Exec(c, null, @"UPDATE ngcp_integration_outbox SET attempts = $a, last_error = $e, last_attempt_at = $now,
                                      next_attempt_at = $next WHERE id = $id",
                    ("$a", attempts), ("$e", e.Message), ("$now", now), ("$next", DateTime.UtcNow.Add(wait).ToString("o")), ("$id", outboxId));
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
                    due = await Query(c, null, "SELECT id FROM ngcp_integration_outbox WHERE state = 'pending' AND next_attempt_at <= $now ORDER BY created_at",
                        ("$now", Now()));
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
            id = await Scalar(c, null, "SELECT id FROM ngcp_integration_outbox WHERE entity_id = $r AND state = 'pending' ORDER BY created_at DESC LIMIT 1", ("$r", resourceId)) as string;
        return id is null ? new DeliveryOutcome(Part(true, "nothing pending"), null) : await DeliverAsync(id, force: true);
    }
}
