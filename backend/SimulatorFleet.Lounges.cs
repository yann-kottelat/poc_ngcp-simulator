// UC-S-60 — lounges, floors and rooms (2026-11-19). "UC-S-60 - Target Data Model.md" §3.1–3.2 and §3.6.
//
// Lounge onboarding is not part of UC-S-60, but step 5 needs "the rooms defined for that lounge" (BPMN), so the PoC
// has a small "Lounges, floors & rooms" tab (Yann's choice), with an import of the lounges from Odoo as a start.
// Every change that affects a simulator (short name, Odoo contact, a room's floor, a counted floor/room) updates
// the memberships, the internal references and queues the Odoo write IN THE SAME TRANSACTION.

using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

public sealed partial class SimulatorFleetService
{
    private static readonly string[] LoungeStatuses = { "onboarding", "open", "closed" };

    // ---- body helpers -------------------------------------------------------

    private static bool Has(JsonElement b, string n) => b.ValueKind == JsonValueKind.Object && b.TryGetProperty(n, out _);

    private static string? Text(JsonElement b, string n, int max, string label, bool required = false)
    {
        string? s = null;
        if (b.ValueKind == JsonValueKind.Object && b.TryGetProperty(n, out var e) && e.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined))
        {
            if (e.ValueKind is not (JsonValueKind.String or JsonValueKind.Number)) throw new InputException($"{label} must be text.");
            s = (e.ValueKind == JsonValueKind.Number ? e.GetRawText() : e.GetString()!).Trim();
            if (s.Length > max) throw new InputException($"{label} is limited to {max} characters.");
            if (s == "") s = null;
        }
        if (required && s is null) throw new InputException($"{label} is required.");
        return s;
    }

    private static int? Int(JsonElement b, string n, string label)
    {
        if (!(b.ValueKind == JsonValueKind.Object && b.TryGetProperty(n, out var e)) || e.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return null;
        if (e.ValueKind == JsonValueKind.Number && e.TryGetInt32(out var i)) return i;
        if (e.ValueKind == JsonValueKind.String && int.TryParse(e.GetString(), out var j)) return j;
        if (e.ValueKind == JsonValueKind.String && string.IsNullOrWhiteSpace(e.GetString())) return null;
        throw new InputException($"{label} must be a whole number.");
    }

    private static bool? Bool(JsonElement b, string n)
        => b.ValueKind == JsonValueKind.Object && b.TryGetProperty(n, out var e) && e.ValueKind is JsonValueKind.True or JsonValueKind.False ? e.GetBoolean() : null;

    private static string GroupName(string shortName, string? part = null) => part is null ? $"Simulators – {shortName}" : $"Simulators – {shortName} – {part}";

    private static string GuessTimeZone(string name)
    {
        var n = name.ToLowerInvariant();
        if (n.Contains("madrid") || n.Contains("ascari") || n.Contains("barcelona")) return "Europe/Madrid";
        if (n.Contains("münchen") || n.Contains("munich") || n.Contains("berlin")) return "Europe/Berlin";
        if (n.Contains("maranello") || n.Contains("rosso") || n.Contains("milan")) return "Europe/Rome";
        if (n.Contains("london")) return "Europe/London";
        return "Europe/Zurich";
    }

    // =========================================================================
    // Read
    // =========================================================================

    public async Task<JsonObject> LoungesAsync()
    {
        await using var c = await OpenAsync();
        var lounges = await Query(c, null, @"
            SELECT l.*, pl.external_id AS odoo_partner_id, pl.external_label AS odoo_partner_name,
                   (SELECT COUNT_BIG(*) FROM ngcp_resource r WHERE r.home_lounge_id = l.id) AS simulators,
                   o.state AS odoo_ref_state, o.attempts AS odoo_ref_attempts, o.last_error AS odoo_ref_error, o.target AS odoo_ref_target
            FROM ngcp_lounge l
            LEFT JOIN ngcp_external_link pl ON pl.entity_type = 'lounge' AND pl.entity_id = l.id AND pl.system = 'odoo' AND pl.role = 'product_location'
            LEFT JOIN ngcp_integration_outbox o ON o.id = (SELECT TOP 1 o2.id FROM ngcp_integration_outbox o2
                     WHERE o2.entity_type = 'lounge' AND o2.entity_id = l.id AND o2.state IN ('pending','done','failed')
                       AND o2.target = N'res.partner:' + pl.external_id
                     ORDER BY o2.created_at DESC)
            ORDER BY l.name");
        var floors = await Query(c, null, @"
            SELECT f.*, g.id AS group_id,
                   (SELECT COUNT_BIG(*) FROM ngcp_resource_simulator s JOIN ngcp_lounge_room rm ON rm.id = s.room_id WHERE rm.floor_id = f.id) AS simulators
            FROM ngcp_lounge_floor f
            LEFT JOIN ngcp_resource_group g ON g.scope = 'floor' AND g.floor_id = f.id
            ORDER BY f.level, f.name");
        var rooms = await Query(c, null, @"
            SELECT rm.*, f.name AS floor_name, g.id AS group_id,
                   (SELECT COUNT_BIG(*) FROM ngcp_resource_simulator s WHERE s.room_id = rm.id) AS simulators
            FROM ngcp_lounge_room rm
            JOIN ngcp_lounge_floor f ON f.id = rm.floor_id
            LEFT JOIN ngcp_resource_group g ON g.scope = 'room' AND g.room_id = rm.id
            ORDER BY f.level, rm.name");
        var groups = await Query(c, null, @"
            SELECT g.id, g.name, g.scope, g.lounge_id, (SELECT COUNT_BIG(*) FROM ngcp_resource_group_member m WHERE m.resource_group_id = g.id) AS members
            FROM ngcp_resource_group g ORDER BY g.name");
        // Every Odoo reference of every lounge (model §3.1 "The lounge's Odoo references"), shown in the editor.
        var links = await Query(c, null, @"
            SELECT id, entity_type, entity_id, system, role, external_model, external_id, external_scope, external_label, created_at
            FROM ngcp_external_link WHERE entity_type = 'lounge' ORDER BY role");
        // Odoo writes still pending for lounges no longer linked or deleted (e.g. clearing a deleted lounge's
        // cross-reference) — shown so nobody thinks Odoo is clean while it is not.
        var cleanups = await Query(c, null, @"
            SELECT o.id, o.entity_id, o.target, o.target_state, o.reason, o.attempts, o.last_error, o.created_at,
                   (SELECT l.name FROM ngcp_lounge l WHERE l.id = o.entity_id) AS lounge_name
            FROM ngcp_integration_outbox o
            WHERE o.entity_type = 'lounge' AND o.state = 'pending'
              AND NOT EXISTS (SELECT 1 FROM ngcp_external_link x WHERE x.entity_type = 'lounge' AND x.entity_id = o.entity_id
                              AND x.role = 'product_location' AND N'res.partner:' + x.external_id = o.target)
            ORDER BY o.created_at");

        var result = new JsonArray();
        foreach (var l in lounges)
        {
            var id = S(l["id"]);
            l["floors"] = new JsonArray(floors.Where(f => S(f["lounge_id"]) == id).Select(f => { f["counted"] = f["group_id"] is not null; return (JsonNode?)f; }).ToArray());
            l["rooms"] = new JsonArray(rooms.Where(r => S(r["lounge_id"]) == id).Select(r => { r["counted"] = r["group_id"] is not null; return (JsonNode?)r; }).ToArray());
            l["groups"] = new JsonArray(groups.Where(g => S(g["lounge_id"]) == id).Select(g => (JsonNode?)g).ToArray());
            l["odoo_links"] = new JsonArray(links.Where(x => S(x["entity_id"]) == id).Select(x => (JsonNode?)x.DeepClone()).ToArray());
            result.Add(l);
        }
        return new JsonObject
        {
            ["lounges"] = result,
            ["odoo_cleanups"] = new JsonArray(cleanups.Select(x => (JsonNode?)x).ToArray()),
            // For "Open in Odoo" links only (no key). Null when no Odoo connection is stored.
            ["odoo_base_url"] = await OdooBaseUrlAsync(),
        };
    }

    public Task<DeliveryOutcome> RetryOutboxAsync(string outboxId) => DeliverAsync(outboxId, force: true);

    // Any Odoo contact, to link a lounge to (its Product Location in Odoo).
    public async Task<JsonArray> PartnersAsync(string? q)
    {
        var conn = await LoadConnAsync();
        var ctx = await ContextAsync(conn);
        ctx["active_test"] = true;
        var res = await OdooAsync(conn, "res.partner", "name_search", new JsonObject { ["name"] = q ?? "", ["limit"] = 20, ["context"] = ctx }) as JsonArray ?? new JsonArray();
        return new JsonArray(res.OfType<JsonArray>().Select(p => (JsonNode?)new JsonObject { ["id"] = p[0]!.GetValue<int>(), ["name"] = Str(p[1]) }).ToArray());
    }

    // =========================================================================
    // Lounges
    // =========================================================================

    private static (string Name, string Short, string Tz, string Cutover, string Status) LoungeFields(JsonElement b, JsonObject? current)
    {
        var name = Text(b, "name", 120, "Name") ?? S(current?["name"]) ?? throw new InputException("Name is required.");
        var shortName = Text(b, "short_name", 40, "Short name") ?? S(current?["short_name"]) ?? throw new InputException("Short name is required (it goes into the internal reference, e.g. \"Sim 05 Cham\").");
        var tz = Text(b, "time_zone", 60, "Time zone") ?? S(current?["time_zone"]) ?? "Europe/Zurich";
        try { TimeZoneInfo.FindSystemTimeZoneById(tz); } catch { throw new InputException($"Unknown time zone \"{tz}\" (use an IANA name such as Europe/Zurich)."); }
        var cut = Text(b, "day_cutover_time", 5, "Day cutover") ?? S(current?["day_cutover_time"]) ?? "00:00";
        if (!Regex.IsMatch(cut, @"^([01]\d|2[0-3]):[0-5]\d$")) throw new InputException("Day cutover must be HH:MM.");
        var status = Text(b, "status", 20, "Status") ?? S(current?["status"]) ?? "onboarding";
        if (!LoungeStatuses.Contains(status)) throw new InputException("Status must be onboarding, open or closed.");
        return (name, shortName, tz, cut, status);
    }

    // Sets (or removes, partnerId null) the lounge's Odoo reference in NGCP (external_link product_location) and
    // queues the matching cross-reference in Odoo: the new contact gets the lounge uuid, the previous one is cleared.
    // Returns the outbox ids to deliver after the commit.
    private static async Task<List<string>> SetPartnerLinkAsync(SqlConnection c, SqlTransaction tx, string loungeId, int? partnerId, string? partnerName, string? db)
    {
        var queued = new List<string>();
        var previous = await Scalar(c, tx, "SELECT external_id FROM ngcp_external_link WHERE entity_type = 'lounge' AND entity_id = @l AND system = 'odoo' AND role = 'product_location'", ("@l", loungeId)) as string;
        if (previous == partnerId?.ToString()) return queued;
        await Exec(c, tx, "DELETE FROM ngcp_external_link WHERE entity_type = 'lounge' AND entity_id = @l AND system = 'odoo' AND role = 'product_location'", ("@l", loungeId));
        if (previous is not null) queued.Add(await EnqueueLoungeRefAsync(c, tx, loungeId, previous, set: false, "lounge unlinked from this Odoo contact"));
        if (partnerId is null) return queued;
        var other = await Scalar(c, tx, @"SELECT l.name FROM ngcp_external_link x JOIN ngcp_lounge l ON l.id = x.entity_id
                                          WHERE x.system = 'odoo' AND x.role = 'product_location' AND x.external_id = @p AND ISNULL(x.external_scope,'') = ISNULL(@db,'')",
            ("@p", partnerId.Value.ToString()), ("@db", db)) as string;
        if (other is not null) throw new InputException($"Odoo contact {partnerId} is already linked to lounge \"{other}\".");
        await Exec(c, tx, @"INSERT INTO ngcp_external_link (id, entity_type, entity_id, system, role, external_model, external_id, external_scope, external_label, created_at)
                            VALUES (@id, 'lounge', @l, 'odoo', 'product_location', 'res.partner', @p, @db, @label, @now)",
            ("@id", NewId()), ("@l", loungeId), ("@p", partnerId.Value.ToString()), ("@db", db), ("@label", partnerName), ("@now", Now()));
        queued.Add(await EnqueueLoungeRefAsync(c, tx, loungeId, partnerId.Value.ToString(), set: true, "lounge linked to this Odoo contact"));
        return queued;
    }

    private async Task<string?> OdooBaseUrlAsync()
    {
        try { return (await LoadConnAsync()).Url.TrimEnd('/'); } catch { return null; }
    }

    private async Task<string?> OdooDbAsync()
    {
        try { return (await LoadConnAsync()).Db; } catch { return null; }
    }

    public async Task<JsonObject> CreateLoungeAsync(JsonElement b)
    {
        var f = LoungeFields(b, null);
        var partnerId = Int(b, "odoo_partner_id", "Odoo contact");
        var partnerName = Text(b, "odoo_partner_name", 200, "Odoo contact name");
        var db = await OdooDbAsync();
        var queued = new List<string>();
        var id = NewId();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            using var tx = c.BeginTransaction();
            var now = Now();
            try
            {
                await Exec(c, tx, @"INSERT INTO ngcp_lounge (id, name, short_name, time_zone, day_cutover_time, status, created_at, updated_at)
                                    VALUES (@id, @n, @s, @tz, @cut, @st, @now, @now)",
                    ("@id", id), ("@n", f.Name), ("@s", f.Short), ("@tz", f.Tz), ("@cut", f.Cutover), ("@st", f.Status), ("@now", now));
                queued.AddRange(await SetPartnerLinkAsync(c, tx, id, partnerId, partnerName, db));
                // Every lounge has its Simulators group (model §3.6).
                await Exec(c, tx, "INSERT INTO ngcp_resource_group (id, name, type_code, scope, lounge_id) VALUES (@g, @n, 'simulator', 'lounge', @l)",
                    ("@g", NewId()), ("@n", GroupName(f.Short)), ("@l", id));
                tx.Commit();
            }
            catch (SqlException e) { NgcpDb.SafeRollback(tx); throw new InputException(e.Message.Contains("short_name") ? $"Short name \"{f.Short}\" is already used by another lounge." : Friendly(e)); }
        }
        finally { _writeLock.Release(); }
        DeliverLater(queued);
        return new JsonObject { ["id"] = id, ["odoo_writes_queued"] = queued.Count };
    }

    private void DeliverLater(IEnumerable<string> outboxIds)
    {
        var ids = outboxIds.ToList();
        if (ids.Count > 0) _ = Task.Run(async () => { foreach (var q in ids) await DeliverAsync(q, force: true); });
    }

    public async Task<JsonObject> UpdateLoungeAsync(string id, JsonElement b)
    {
        var db = await OdooDbAsync();
        var queued = new List<string>();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var current = await One(c, null, "SELECT * FROM ngcp_lounge WHERE id = @id", ("@id", id)) ?? throw new InputException("No such lounge.");
            var f = LoungeFields(b, current);
            using var tx = c.BeginTransaction();
            try
            {
                await Exec(c, tx, @"UPDATE ngcp_lounge SET name = @n, short_name = @s, time_zone = @tz, day_cutover_time = @cut, status = @st, updated_at = @now WHERE id = @id",
                    ("@n", f.Name), ("@s", f.Short), ("@tz", f.Tz), ("@cut", f.Cutover), ("@st", f.Status), ("@now", Now()), ("@id", id));
                var linkChanged = false;
                if (Has(b, "odoo_partner_id"))
                {
                    var before = await Scalar(c, tx, "SELECT external_id FROM ngcp_external_link WHERE entity_type = 'lounge' AND entity_id = @l AND role = 'product_location'", ("@l", id)) as string;
                    var pid = Int(b, "odoo_partner_id", "Odoo contact");
                    linkChanged = before != pid?.ToString();
                    if (linkChanged) queued.AddRange(await SetPartnerLinkAsync(c, tx, id, pid, Text(b, "odoo_partner_name", 200, "Odoo contact name"), db));
                }
                var shortChanged = !string.Equals(S(current["short_name"]), f.Short, StringComparison.Ordinal);
                if (shortChanged) await RenameGroupsAsync(c, tx, id, f.Short);
                if (shortChanged || linkChanged)
                {
                    // The internal reference uses the short name and Odoo's Product Location uses the contact:
                    // recompute and queue the Odoo write for every simulator of the lounge (model §5).
                    var sims = await Query(c, tx, @"SELECT r.id, s.number FROM ngcp_resource r JOIN ngcp_resource_simulator s ON s.resource_id = r.id
                                                    WHERE r.home_lounge_id = @l", ("@l", id));
                    foreach (var sim in sims)
                    {
                        await Exec(c, tx, "UPDATE ngcp_resource SET name = @n, updated_at = @now, updated_by = 'UC-S-60 PoC', row_version = row_version + 1 WHERE id = @r",
                            ("@n", InternalReference(L(sim["number"]), f.Short)), ("@now", Now()), ("@r", S(sim["id"])));
                        if (await EnqueueAsync(c, tx, S(sim["id"])!, shortChanged ? "lounge short name changed" : "lounge's Odoo contact changed") is string q) queued.Add(q);
                    }
                }
                tx.Commit();
            }
            catch (SqlException e) { NgcpDb.SafeRollback(tx); throw new InputException(e.Message.Contains("short_name") ? $"Short name \"{f.Short}\" is already used by another lounge." : Friendly(e)); }
        }
        finally { _writeLock.Release(); }
        DeliverLater(queued);
        return new JsonObject { ["id"] = id, ["odoo_writes_queued"] = queued.Count };
    }

    private static async Task RenameGroupsAsync(SqlConnection c, SqlTransaction tx, string loungeId, string shortName)
    {
        await Exec(c, tx, "UPDATE ngcp_resource_group SET name = @n WHERE scope = 'lounge' AND lounge_id = @l", ("@n", GroupName(shortName)), ("@l", loungeId));
        foreach (var g in await Query(c, tx, @"SELECT g.id, COALESCE(f.name, rm.name) AS part FROM ngcp_resource_group g
                                               LEFT JOIN ngcp_lounge_floor f ON f.id = g.floor_id LEFT JOIN ngcp_lounge_room rm ON rm.id = g.room_id
                                               WHERE g.lounge_id = @l AND g.scope IN ('floor','room')", ("@l", loungeId)))
            await Exec(c, tx, "UPDATE ngcp_resource_group SET name = @n WHERE id = @g", ("@n", GroupName(shortName, S(g["part"]))), ("@g", S(g["id"])));
    }

    // Deleting a lounge also clears its cross-reference in Odoo: the linked contact's x_platform_reference is queued
    // to be emptied (outbox row kept after the lounge is gone; retried until done).
    public async Task<JsonObject> DeleteLoungeAsync(string id)
    {
        var queued = new List<string>();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            if (L(await Scalar(c, null, "SELECT COUNT_BIG(*) FROM ngcp_resource WHERE home_lounge_id = @l", ("@l", id))) is > 0)
                throw new InputException("This lounge has simulators. Remove them from the fleet first (or set the lounge to closed).");
            using var tx = c.BeginTransaction();
            await Exec(c, tx, "DELETE FROM ngcp_resource_group WHERE lounge_id = @l", ("@l", id));
            await Exec(c, tx, "DELETE FROM ngcp_lounge_room WHERE lounge_id = @l", ("@l", id));
            await Exec(c, tx, "DELETE FROM ngcp_lounge_floor WHERE lounge_id = @l", ("@l", id));
            if (await Scalar(c, tx, "SELECT external_id FROM ngcp_external_link WHERE entity_type = 'lounge' AND entity_id = @l AND role = 'product_location'", ("@l", id)) is string pid)
                queued.Add(await EnqueueLoungeRefAsync(c, tx, id, pid, set: false, "lounge deleted in NGCP"));
            await Exec(c, tx, "DELETE FROM ngcp_external_link WHERE entity_type = 'lounge' AND entity_id = @l", ("@l", id));
            if (await Exec(c, tx, "DELETE FROM ngcp_lounge WHERE id = @l", ("@l", id)) == 0) throw new InputException("No such lounge.");
            tx.Commit();
        }
        finally { _writeLock.Release(); }
        DeliverLater(queued);
        return new JsonObject { ["removed"] = id, ["odoo_writes_queued"] = queued.Count };
    }

    // Lounges from Odoo. Odoo has NO field that says "this contact is a lounge", so the candidates are every Odoo
    // contact used as Product Location (stock.lot.x_partner_id) by a simulator that step 2 would list (Simulators
    // category, Active Simulator = yes, owner "Racing Unleashed%"). That is "everywhere an RU-owned simulator
    // stands": real lounges, but also head office, legal entities and customer sites. Hence (2026-11-19, after
    // Yann's "it seems that it is now wider than the real lounges"): PREVIEW first, the operator ticks the real
    // lounges, and only those are imported. Pre-ticked: contacts named "Racing Lounge …" (a hint, not a rule).
    private async Task<(OdooConn Conn, List<JsonObject> Candidates)> ImportCandidatesAsync(string? category)
    {
        category = string.IsNullOrWhiteSpace(category) ? DefaultCategory : category.Trim();
        var conn = await LoadConnAsync();
        var ctx = await ContextAsync(conn);
        var available = (await LotFieldsGetAsync(conn)).Select(kv => kv.Key).ToHashSet();
        if (!available.Contains(LoungeField)) throw new SyncUpstreamException($"stock.lot has no field {LoungeField} on this Odoo.");
        var lots = await OdooAsync(conn, "stock.lot", "search_read", new JsonObject
        {
            ["domain"] = RuSimulatorsDomain(category, available),
            ["fields"] = new JsonArray(new[] { LoungeField, OwnerField, InternalRefField }.Where(available.Contains).Select(f => (JsonNode?)f).ToArray()),
            ["context"] = ctx,
        }) as JsonArray ?? new JsonArray();

        var byPartner = new Dictionary<int, (string Name, int Count, SortedSet<string> Owners, List<string> Refs)>();
        foreach (var lot in lots.OfType<JsonObject>())
        {
            if (M2oId(lot[LoungeField]) is not int pid) continue;
            if (!byPartner.TryGetValue(pid, out var e)) e = (M2oName(lot[LoungeField]) ?? $"#{pid}", 0, new SortedSet<string>(StringComparer.Ordinal), new List<string>());
            e.Count++;
            if (M2oName(lot[OwnerField]) is string owner) e.Owners.Add(owner);
            if (Str(lot[InternalRefField]) is string r && e.Refs.Count < 3) e.Refs.Add(r);
            byPartner[pid] = e;
        }

        await using var c = await OpenAsync();
        var list = new List<JsonObject>();
        foreach (var (pid, e) in byPartner.OrderByDescending(kv => kv.Value.Count).ThenBy(kv => kv.Value.Name, StringComparer.Ordinal))
        {
            var linked = await Scalar(c, null, @"SELECT l.name FROM ngcp_external_link x JOIN ngcp_lounge l ON l.id = x.entity_id
                                                 WHERE x.role = 'product_location' AND x.external_id = @p AND ISNULL(x.external_scope,'') = ISNULL(@db,'')",
                ("@p", pid.ToString()), ("@db", conn.Db)) as string;
            list.Add(new JsonObject
            {
                ["partner_id"] = pid,
                ["name"] = e.Name,
                ["simulators"] = e.Count,
                ["owners"] = new JsonArray(e.Owners.Select(o => (JsonNode?)JsonValue.Create(o)).ToArray()),
                ["example_refs"] = new JsonArray(e.Refs.Select(r => (JsonNode?)JsonValue.Create(r)).ToArray()),
                ["already_lounge"] = linked,
                ["short_name"] = ShortNameFromOdoo(e.Name),
                ["time_zone"] = GuessTimeZone(e.Name),
                ["likely_lounge"] = e.Name.StartsWith("Racing Lounge ", StringComparison.OrdinalIgnoreCase),
            });
        }
        return (conn, list);
    }

    public async Task<JsonObject> ImportPreviewAsync(string? category)
    {
        var (_, list) = await ImportCandidatesAsync(category);
        return new JsonObject
        {
            ["filter"] = $"Odoo contacts used as Product Location ({LoungeField}) by simulators in \"{(string.IsNullOrWhiteSpace(category) ? DefaultCategory : category)}\" with Active Simulator = yes and an owner named \"{RuOwnerPattern.Replace("%", "…")}\"",
            ["candidates"] = new JsonArray(list.Select(x => (JsonNode?)x).ToArray()),
        };
    }

    // Imports only the contacts the operator ticked (partner_ids). Status open, short name and time zone proposed
    // from the name (editable after).
    public async Task<JsonObject> ImportFromOdooAsync(string? category, JsonElement body)
    {
        var wanted = new HashSet<int>();
        if (body.ValueKind == JsonValueKind.Object && body.TryGetProperty("partner_ids", out var ids) && ids.ValueKind == JsonValueKind.Array)
            foreach (var e in ids.EnumerateArray()) if (e.TryGetInt32(out var i)) wanted.Add(i);
        if (wanted.Count == 0) throw new InputException("Tick at least one Odoo contact to import as a lounge.");

        var (conn, list) = await ImportCandidatesAsync(category);
        var queued = new List<string>();
        var created = new JsonArray();
        var skipped = new JsonArray();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            using var tx = c.BeginTransaction();
            foreach (var cand in list.Where(x => wanted.Contains(x["partner_id"]!.GetValue<int>())))
            {
                var pid = cand["partner_id"]!.GetValue<int>();
                var pname = S(cand["name"])!;
                var linked = await Scalar(c, tx, @"SELECT l.name FROM ngcp_external_link x JOIN ngcp_lounge l ON l.id = x.entity_id
                                                   WHERE x.role = 'product_location' AND x.external_id = @p AND ISNULL(x.external_scope,'') = ISNULL(@db,'')",
                    ("@p", pid.ToString()), ("@db", conn.Db)) as string;
                if (linked is not null) { skipped.Add($"{pname} — already lounge \"{linked}\""); continue; }
                var baseShort = ShortNameFromOdoo(pname);
                var shortName = baseShort;
                for (var n = 2; L(await Scalar(c, tx, "SELECT COUNT_BIG(*) FROM ngcp_lounge WHERE short_name = @s", ("@s", shortName))) is > 0; n++)
                    shortName = $"{baseShort} ({n})";
                var id = NewId();
                var now = Now();
                await Exec(c, tx, @"INSERT INTO ngcp_lounge (id, name, short_name, time_zone, day_cutover_time, status, created_at, updated_at)
                                    VALUES (@id, @n, @s, @tz, '00:00', 'open', @now, @now)",
                    ("@id", id), ("@n", pname.Split(", ")[0].Trim()), ("@s", shortName), ("@tz", GuessTimeZone(pname)), ("@now", now));
                queued.AddRange(await SetPartnerLinkAsync(c, tx, id, pid, pname, conn.Db));
                await Exec(c, tx, "INSERT INTO ngcp_resource_group (id, name, type_code, scope, lounge_id) VALUES (@g, @n, 'simulator', 'lounge', @l)",
                    ("@g", NewId()), ("@n", GroupName(shortName)), ("@l", id));
                created.Add(new JsonObject { ["name"] = pname, ["short_name"] = shortName, ["odoo_partner_id"] = pid, ["id"] = id });
            }
            tx.Commit();
        }
        finally { _writeLock.Release(); }
        DeliverLater(queued);
        return new JsonObject { ["created"] = created, ["skipped"] = skipped, ["odoo_writes_queued"] = queued.Count };
    }

    // =========================================================================
    // Floors and rooms
    // =========================================================================

    public async Task<JsonObject> CreateFloorAsync(string loungeId, JsonElement b)
    {
        var name = Text(b, "name", 60, "Floor name", required: true)!;
        var level = Int(b, "level", "Level");
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var id = NewId();
            try
            {
                await Exec(c, null, "INSERT INTO ngcp_lounge_floor (id, lounge_id, name, level, active) VALUES (@id, @l, @n, @lv, 1)",
                    ("@id", id), ("@l", loungeId), ("@n", name), ("@lv", level));
            }
            catch (SqlException e) { throw new InputException(NgcpDb.IsUniqueViolation(e) ? $"This lounge already has a floor \"{name}\"." : NgcpDb.IsForeignKeyViolation(e) ? "No such lounge." : Friendly(e)); }
            return new JsonObject { ["id"] = id };
        }
        finally { _writeLock.Release(); }
    }

    public async Task<JsonObject> CreateRoomAsync(string loungeId, JsonElement b)
    {
        var name = Text(b, "name", 80, "Room name", required: true)!;
        var floorId = Text(b, "floor_id", 40, "Floor", required: true)!;
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var id = NewId();
            try
            {
                await Exec(c, null, "INSERT INTO ngcp_lounge_room (id, lounge_id, floor_id, name, active) VALUES (@id, @l, @f, @n, 1)",
                    ("@id", id), ("@l", loungeId), ("@f", floorId), ("@n", name));
            }
            catch (SqlException e) { throw new InputException(NgcpDb.IsUniqueViolation(e) ? $"This lounge already has a room \"{name}\"." : NgcpDb.IsForeignKeyViolation(e) ? "No such lounge or floor." : Friendly(e)); }
            return new JsonObject { ["id"] = id };
        }
        finally { _writeLock.Release(); }
    }

    // kind = "floor" or "room". Name / level / floor / active / counted. "Counted" = the floor's or room's own
    // Simulators group exists (model D-9: created only when a product needs it).
    public async Task UpdateFloorOrRoomAsync(string kind, string id, JsonElement b)
    {
        var table = kind == "floor" ? "ngcp_lounge_floor" : "ngcp_lounge_room";
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var cur = await One(c, null, $"SELECT * FROM {table} WHERE id = @id", ("@id", id)) ?? throw new InputException($"No such {kind}.");
            var loungeId = S(cur["lounge_id"])!;
            var shortName = await Scalar(c, null, "SELECT short_name FROM ngcp_lounge WHERE id = @l", ("@l", loungeId)) as string ?? "";
            var name = Text(b, "name", 80, "Name") ?? S(cur["name"])!;
            var active = Bool(b, "active") ?? (L(cur["active"]) == 1);
            using var tx = c.BeginTransaction();
            try
            {
                if (kind == "floor")
                {
                    var level = Has(b, "level") ? Int(b, "level", "Level") : (int?)L(cur["level"]);
                    await Exec(c, tx, "UPDATE ngcp_lounge_floor SET name = @n, level = @lv, active = @a WHERE id = @id",
                        ("@n", name), ("@lv", level), ("@a", active ? 1 : 0), ("@id", id));
                }
                else
                {
                    var floorId = Text(b, "floor_id", 40, "Floor") ?? S(cur["floor_id"])!;
                    await Exec(c, tx, "UPDATE ngcp_lounge_room SET name = @n, floor_id = @f, active = @a WHERE id = @id",
                        ("@n", name), ("@f", floorId), ("@a", active ? 1 : 0), ("@id", id));
                }
                var col = kind == "floor" ? "floor_id" : "room_id";
                await Exec(c, tx, $"UPDATE ngcp_resource_group SET name = @n WHERE scope = @k AND {col} = @id", ("@n", GroupName(shortName, name)), ("@k", kind), ("@id", id));
                if (Bool(b, "counted") is bool counted)
                {
                    var exists = await Scalar(c, tx, $"SELECT id FROM ngcp_resource_group WHERE scope = @k AND {col} = @id", ("@k", kind), ("@id", id));
                    if (counted && exists is null)
                        await Exec(c, tx, $"INSERT INTO ngcp_resource_group (id, name, type_code, scope, lounge_id, {col}) VALUES (@g, @n, 'simulator', @k, @l, @id)",
                            ("@g", NewId()), ("@n", GroupName(shortName, name)), ("@k", kind), ("@l", loungeId), ("@id", id));
                    if (!counted && exists is not null)
                        await Exec(c, tx, "DELETE FROM ngcp_resource_group WHERE id = @g", ("@g", exists));
                }
                await ResyncLoungeAsync(c, tx, loungeId);   // a room may have moved floor, a group may have appeared
                tx.Commit();
            }
            catch (SqlException e) { NgcpDb.SafeRollback(tx); throw new InputException(NgcpDb.IsUniqueViolation(e) ? $"This lounge already has a {kind} \"{name}\"." : Friendly(e)); }
        }
        finally { _writeLock.Release(); }
    }

    public async Task DeleteFloorOrRoomAsync(string kind, string id)
    {
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            if (kind == "floor")
            {
                if (L(await Scalar(c, null, "SELECT COUNT_BIG(*) FROM ngcp_lounge_room WHERE floor_id = @id", ("@id", id))) is > 0)
                    throw new InputException("This floor still has rooms. Move or delete them first.");
            }
            else if (L(await Scalar(c, null, "SELECT COUNT_BIG(*) FROM ngcp_resource_simulator WHERE room_id = @id", ("@id", id))) is > 0)
                throw new InputException("Simulators stand in this room. Set it inactive instead (they keep it), or remove them from the fleet first.");
            using var tx = c.BeginTransaction();
            var col = kind == "floor" ? "floor_id" : "room_id";
            await Exec(c, tx, $"DELETE FROM ngcp_resource_group WHERE {col} = @id", ("@id", id));
            if (await Exec(c, tx, $"DELETE FROM {(kind == "floor" ? "ngcp_lounge_floor" : "ngcp_lounge_room")} WHERE id = @id", ("@id", id)) == 0)
                throw new InputException($"No such {kind}.");
            tx.Commit();
        }
        finally { _writeLock.Release(); }
    }
}
