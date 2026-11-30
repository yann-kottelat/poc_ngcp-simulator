// UC-S-60 — steps 2 to 9, the fleet list, the fleet detail and the PoC reset (2026-11-19 re-implementation).
// See SimulatorFleet.cs for the model and the outbox.

using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

public sealed partial class SimulatorFleetService
{
    // What steps 2–5 read from Odoo: the fields marked "Shown in UC-S-60 UI" in the fields file.
    public static readonly string[] CandidateFields = { "name", "product_id", InternalRefField, LoungeField, ColourField };

    // Every stock.lot field of the fields file, read live for the fleet detail (NGCP keeps no copy, open question 4).
    public static readonly string[] DetailFields =
    {
        PlatformRefField, InternalRefField, LoungeField, "name", "product_id", ActiveField, "x_date_of_production",
        "x_date_of_installation", "x_usage_hours", "x_idle_hours", "x_sync_log_ids", "x_maintenance_log_ids",
        "x_maintenance_status", "x_hours_since_maintenance", "x_teamviewer_id", "x_teamviewer_url", "x_qr_code_url",
        "x_History_Tickets", "x_History_Repairs", "x_fsm_task_ids", "x_studio_sticker_color", "location_id",
        "company_id", OwnerField, "note", "x_studio_ral_color_code", ColourField,
    };

    private static readonly Dictionary<string, string[]> ListColumns = new()
    {
        ["helpdesk.ticket"] = new[] { "name", "stage_id", "create_date", "partner_id", "user_id" },
        ["repair.order"] = new[] { "name", "state", "schedule_date", "product_id", "user_id" },
        ["project.task"] = new[] { "name", "stage_id", "date_deadline", "create_date", "user_ids" },
    };

    private static readonly HashSet<string> SimpleTypes = new() { "char", "text", "date", "datetime", "float", "integer", "boolean", "selection", "many2one", "monetary" };

    // Lounges selectable at step 5, with their active floors and rooms.
    // Step 5 re-reads this when a lounge is picked, so floors/rooms defined meanwhile in "Lounges, floors & rooms"
    // show up without restarting the flow (2026-11-19, Yann: "the fields need to be populated from the database").
    public async Task<JsonArray> SelectableLoungesAsync()
    {
        await using var c = await OpenAsync();
        return await SelectableLoungesAsync(c);
    }

    private static async Task<JsonArray> SelectableLoungesAsync(SqlConnection c)
    {
        var lounges = await Query(c, null, $@"
            SELECT l.id, l.name, l.short_name, l.status, pl.external_id AS odoo_partner_id
            FROM ngcp_lounge l
            LEFT JOIN ngcp_external_link pl ON pl.entity_type = 'lounge' AND pl.entity_id = l.id AND pl.system = 'odoo' AND pl.role = 'product_location'
            WHERE l.status IN ({string.Join(",", SelectableLoungeStatuses.Select(s => $"'{s}'"))})
            ORDER BY l.name");
        var rooms = await Query(c, null, @"
            SELECT rm.id, rm.lounge_id, rm.name, f.id AS floor_id, f.name AS floor_name, f.level AS floor_level
            FROM ngcp_lounge_room rm JOIN ngcp_lounge_floor f ON f.id = rm.floor_id
            WHERE rm.active = 1 ORDER BY f.level, f.name, rm.name");
        var floors = await Query(c, null, "SELECT id, lounge_id, name, level FROM ngcp_lounge_floor WHERE active = 1 ORDER BY level, name");
        var taken = await Query(c, null, "SELECT home_lounge_id, number FROM ngcp_resource_simulator WHERE number IS NOT NULL");
        foreach (var l in lounges)
        {
            var id = S(l["id"]);
            l["floors"] = new JsonArray(floors.Where(f => S(f["lounge_id"]) == id).Select(f => (JsonNode?)f.DeepClone()).ToArray());
            l["rooms"] = new JsonArray(rooms.Where(r => S(r["lounge_id"]) == id).Select(r => (JsonNode?)r.DeepClone()).ToArray());
            l["numbers_taken"] = new JsonArray(taken.Where(t => S(t["home_lounge_id"]) == id).Select(t => (JsonNode?)JsonValue.Create(L(t["number"]))).ToArray());
        }
        return new JsonArray(lounges.Select(l => (JsonNode?)l).ToArray());
    }

    // =========================================================================
    // Step 2 — the simulators not yet in the fleet (+ lounges, rooms and colours for step 5)
    // =========================================================================

    public async Task<JsonObject> CandidatesAsync(string? category)
    {
        category = string.IsNullOrWhiteSpace(category) ? DefaultCategory : category.Trim();
        var conn = await LoadConnAsync();
        var ctx = await ContextAsync(conn);
        var available = (await LotFieldsGetAsync(conn)).Select(kv => kv.Key).ToHashSet();
        var fields = CandidateFields.Where(available.Contains).ToList();
        var warnings = new JsonArray();
        foreach (var f in new[] { LoungeField, ActiveField, OwnerField, ColourField })
            if (!available.Contains(f)) warnings.Add($"stock.lot has no field {f} on this Odoo — UC-S-60 cannot filter or save as specified without it.");

        var lots = await OdooAsync(conn, "stock.lot", "search_read", new JsonObject
        {
            ["domain"] = RuSimulatorsDomain(category, available),
            ["fields"] = new JsonArray(fields.Select(f => (JsonNode?)f).ToArray()),
            ["order"] = "name asc",
            ["context"] = ctx.DeepClone(),
        }) as JsonArray ?? new JsonArray();

        await using var c = await OpenAsync();
        var inFleet = (await Query(c, null, @"SELECT external_id FROM ngcp_external_link WHERE system = 'odoo' AND role = 'inventory_item'
                                             AND ISNULL(external_scope,'') = ISNULL(@db,'')", ("@db", conn.Db)))
            .Select(r => S(r["external_id"])).ToHashSet();

        // The colour list is the NGCP table ngcp_simulator_colour, filled by "Import colours from Odoo" in the Colours
        // tab (2026-11-19) — no longer seeded silently here.
        var colourRows = await Query(c, null, "SELECT id, name, sticker_colour, ral_code FROM ngcp_simulator_colour WHERE active = 1 ORDER BY name");
        var aliases = (await Query(c, null, "SELECT alias, colour_id FROM ngcp_simulator_colour_alias"))
            .ToDictionary(r => S(r["alias"])!, r => S(r["colour_id"])!, StringComparer.OrdinalIgnoreCase);
        if (colourRows.Count == 0) warnings.Add("The colour list is empty: import the colours from Odoo in “Simulator colours”. Until then no colour can be chosen.");

        var lounges = await SelectableLoungesAsync(c);
        var loungeByPartner = lounges.OfType<JsonObject>().Where(l => S(l["odoo_partner_id"]) is not null)
            .ToDictionary(l => S(l["odoo_partner_id"])!, l => S(l["id"])!);
        if (lounges.Count == 0) warnings.Add("No lounge is defined yet (or none is open/onboarding): define them in “Lounges, floors & rooms”, or import them from Odoo. Simulators can still be added without a lounge.");

        var candidates = new JsonArray();
        foreach (var lot in lots.OfType<JsonObject>())
        {
            if (inFleet.Contains(lot["id"]!.GetValue<int>().ToString())) continue;
            var cand = (JsonObject)lot.DeepClone();
            var proposedLounge = M2oId(lot[LoungeField]) is int pid && loungeByPartner.TryGetValue(pid.ToString(), out var lid) ? lid : null;
            cand["proposed_lounge_id"] = proposedLounge;
            cand["proposed_number"] = proposedLounge is null ? null : NumberFromRef(Str(lot[InternalRefField]));
            // Colour proposal: the list entry with the same name as Odoo's text (case-insensitive).
            var oc = Str(lot[ColourField])?.Trim();
            cand["proposed_colour_id"] = string.IsNullOrEmpty(oc) ? null
                : colourRows.FirstOrDefault(r => string.Equals(S(r["name"]), oc, StringComparison.OrdinalIgnoreCase)) is JsonObject hit ? S(hit["id"])
                : aliases.TryGetValue(oc, out var aliasId) && colourRows.Any(r => S(r["id"]) == aliasId) ? aliasId : null;   // renamed / merged spelling
            candidates.Add(cand);
        }

        return new JsonObject
        {
            ["category"] = category,
            ["ru_owner_pattern"] = RuOwnerPattern,
            ["ru_simulators"] = lots.Count,
            ["in_fleet"] = lots.OfType<JsonObject>().Count(l => inFleet.Contains(l["id"]!.GetValue<int>().ToString())),
            ["candidates"] = candidates,
            ["lounges"] = lounges,
            ["colours"] = new JsonArray(colourRows.Select(r => (JsonNode?)r).ToArray()),
            ["platform_reference_field_exists"] = available.Contains(PlatformRefField),
            ["warnings"] = warnings,
            ["odoo_database"] = conn.Db,
        };
    }

    // =========================================================================
    // Steps 6–9
    // =========================================================================

    public sealed class AddInput
    {
        public int OdooLotId { get; set; }
        public string? LoungeId { get; set; }
        public string? RoomId { get; set; }
        public int? Number { get; set; }
        public string? ColourId { get; set; }
        public string? Category { get; set; }
    }

    public static AddInput ParseInput(JsonElement b)
    {
        if (b.ValueKind != JsonValueKind.Object) throw new InputException("Body must be a JSON object.");
        var input = new AddInput
        {
            OdooLotId = Int(b, "odoo_lot_id", "odoo_lot_id") is int lot && lot > 0 ? lot : throw new InputException("odoo_lot_id (the selected simulator) is required."),
            LoungeId = Text(b, "lounge_id", 40, "Lounge"),
            RoomId = Text(b, "room_id", 40, "Room"),
            ColourId = Text(b, "colour_id", 40, "Colour"),
            Category = Text(b, "category", 200, "Category"),
        };
        var num = Text(b, "number", 10, "Number");
        if (num is not null)
        {
            if (!Regex.IsMatch(num, @"^\d{1,3}$") || int.Parse(num) == 0) throw new InputException("Number must be a whole number from 1 to 999 (e.g. 5 for \"Sim 05\").");
            input.Number = int.Parse(num);
        }
        // BPMN step 5: room and number are set with an existing lounge; otherwise later, in lounge onboarding.
        if (input.LoungeId is null && (input.RoomId is not null || input.Number is not null))
            throw new InputException("Room and number can only be set together with the simulator's lounge. Without a lounge they are set later, in lounge onboarding.");
        return input;
    }

    public async Task<JsonObject> AddAsync(AddInput input)
    {
        var category = string.IsNullOrWhiteSpace(input.Category) ? DefaultCategory : input.Category!.Trim();
        var result = new JsonObject
        {
            ["ok"] = false,
            ["fleet_added"] = Part(false, "not started"),
            ["availability_created"] = Part(false, "not started"),
            ["inventory_saved"] = Part(false, "not started"),
        };
        JsonObject Fail(string message) { result["ok"] = false; result["error"] = message; return result; }

        // The serial must still be an RU-owned active simulator in Odoo. Nothing is written anywhere yet.
        OdooConn conn;
        JsonObject lot;
        try
        {
            conn = await LoadConnAsync();
            var ctx = await ContextAsync(conn);
            var available = (await LotFieldsGetAsync(conn)).Select(kv => kv.Key).ToHashSet();
            foreach (var f in new[] { LoungeField, ActiveField, OwnerField })
                if (!available.Contains(f)) return Fail($"stock.lot has no field {f} on this Odoo, so UC-S-60 cannot check the simulator as specified.");
            var domain = RuSimulatorsDomain(category, available);
            domain.Add(Leaf("id", "=", input.OdooLotId));
            var lots = await OdooAsync(conn, "stock.lot", "search_read", new JsonObject
            {
                ["domain"] = domain,
                ["fields"] = new JsonArray(new[] { "name", InternalRefField, LoungeField, "product_id", ColourField }.Where(available.Contains).Select(f => (JsonNode?)f).ToArray()),
                ["context"] = ctx,
            }) as JsonArray;
            if (lots is null || lots.Count == 0)
                return Fail($"Odoo has no RU-owned active simulator with id {input.OdooLotId} in \"{category}\" (sold, deactivated, or not visible to this API user). Nothing was changed.");
            lot = (JsonObject)lots[0]!.DeepClone();
        }
        catch (SyncUpstreamException e) { return Fail(e.Message + " Nothing was changed."); }

        var serial = Str(lot["name"]) ?? $"lot {input.OdooLotId}";
        result["odoo_before"] = new JsonObject
        {
            [LoungeField] = lot[LoungeField]?.DeepClone(),
            [InternalRefField] = lot[InternalRefField]?.DeepClone(),
            [ColourField] = lot[ColourField]?.DeepClone(),
        };

        var resourceId = NewId();
        string? outboxId;
        string? loungeName = null, loungeShort = null, roomName = null, floorName = null, colourName = null;
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            // Step 5's choices, checked against the lounge's own lists.
            if (input.LoungeId is not null)
            {
                var lounge = await One(c, null, "SELECT name, short_name, status FROM ngcp_lounge WHERE id = @l", ("@l", input.LoungeId));
                if (lounge is null) return Fail("That lounge does not exist. Nothing was changed.");
                if (!SelectableLoungeStatuses.Contains(S(lounge["status"]))) return Fail($"Lounge \"{S(lounge["name"])}\" is {S(lounge["status"])}; only an open or onboarding lounge can be chosen. Nothing was changed.");
                (loungeName, loungeShort) = (S(lounge["name"]), S(lounge["short_name"]));
            }
            if (input.RoomId is not null)
            {
                var room = await One(c, null, @"SELECT rm.name, rm.lounge_id, rm.active, f.name AS floor FROM ngcp_lounge_room rm
                                                JOIN ngcp_lounge_floor f ON f.id = rm.floor_id WHERE rm.id = @r", ("@r", input.RoomId));
                if (room is null || S(room["lounge_id"]) != input.LoungeId) return Fail("That room is not one of the rooms defined for the chosen lounge. Nothing was changed.");
                if (L(room["active"]) != 1) return Fail($"Room \"{S(room["name"])}\" is inactive. Nothing was changed.");
                (roomName, floorName) = (S(room["name"]), S(room["floor"]));
            }
            if (input.ColourId is not null)
            {
                colourName = await Scalar(c, null, "SELECT name FROM ngcp_simulator_colour WHERE id = @id AND active = 1", ("@id", input.ColourId)) as string;
                if (colourName is null) return Fail("That colour is not in the colour list (or is deactivated). Nothing was changed.");
            }
            if (input.Number is int n && await Scalar(c, null, @"SELECT r.name FROM ngcp_resource_simulator s JOIN ngcp_resource r ON r.id = s.resource_id
                                                                 WHERE s.home_lounge_id = @l AND s.number = @n", ("@l", input.LoungeId), ("@n", n)) is string clash)
                return Fail($"Number {n:00} is already taken in this lounge ({clash}). Nothing was changed.");

            var type = await One(c, null, "SELECT * FROM ngcp_resource_type WHERE code = @t", ("@t", SimulatorType));
            var name = InternalReference(input.Number, loungeShort);
            var now = Now();

            // Steps 6 + 7 + the outbox row: ONE transaction (model D-1).
            using var tx = c.BeginTransaction();
            try
            {
                if (await Scalar(c, tx, @"SELECT entity_id FROM ngcp_external_link WHERE system = 'odoo' AND role = 'inventory_item' AND external_id = @lot
                                         AND ISNULL(external_scope,'') = ISNULL(@db,'')", ("@lot", input.OdooLotId.ToString()), ("@db", conn.Db)) is not null
                    || await Scalar(c, tx, "SELECT resource_id FROM ngcp_resource_simulator WHERE serial_number = @sn", ("@sn", serial)) is not null)
                {
                    NgcpDb.SafeRollback(tx);
                    return Fail($"{serial} is already in the fleet — nothing was changed.");
                }
                var colourId = input.ColourId;

                // Step 6 — resource + Simulator extension, in maintenance (disabled). Type-derived values copied.
                await Exec(c, tx, @"INSERT INTO ngcp_resource (id, type_code, kind, name, home_lounge_id, max_simultaneous_bookings,
                                        transfer_time_override_seconds, service_state, enabled, metadata, protected_metadata,
                                        created_at, updated_at, created_by, updated_by)
                                    VALUES (@id, @t, @k, @n, @l, @max, @tr, 'maintenance', 0, '{}', '{}', @now, @now, 'UC-S-60 PoC', 'UC-S-60 PoC')",
                    ("@id", resourceId), ("@t", SimulatorType), ("@k", S(type!["kind"])), ("@n", name), ("@l", input.LoungeId),
                    ("@max", L(type["max_simultaneous_bookings"])), ("@tr", L(type["transfer_time_override_seconds"])), ("@now", now));
                await Exec(c, tx, @"INSERT INTO ngcp_resource_simulator (resource_id, home_lounge_id, serial_number, room_id, number, colour_id, odoo_sync_state)
                                    VALUES (@r, @l, @sn, @rm, @n, @col, 'pending')",
                    ("@r", resourceId), ("@l", input.LoungeId), ("@sn", serial), ("@rm", input.RoomId), ("@n", input.Number), ("@col", colourId));
                await Exec(c, tx, @"INSERT INTO ngcp_external_link (id, entity_type, entity_id, system, role, external_model, external_id, external_scope, external_label, created_at)
                                    VALUES (@id, 'resource', @r, 'odoo', 'inventory_item', 'stock.lot', @lot, @db, @sn, @now)",
                    ("@id", NewId()), ("@r", resourceId), ("@lot", input.OdooLotId.ToString()), ("@db", conn.Db), ("@sn", serial), ("@now", now));
                await Exec(c, tx, @"INSERT INTO ngcp_resource_state_change (id, resource_id, from_state, to_state, reason, changed_at, changed_by)
                                    VALUES (@id, @r, NULL, 'maintenance', 'Added to the fleet (UC-S-60)', @now, 'UC-S-60 PoC')",
                    ("@id", NewId()), ("@r", resourceId), ("@now", now));

                // Step 7 — availability: membership of its lounge + its lounge's / floor's / room's groups (or none).
                await SyncMembershipsAsync(c, tx, resourceId);

                // Step 8 is queued here and delivered after the commit.
                outboxId = await EnqueueAsync(c, tx, resourceId, "added to the fleet (UC-S-60)");
                tx.Commit();
            }
            catch (SqlException e)
            {
                NgcpDb.SafeRollback(tx);
                result["fleet_added"] = Part(false, "rolled back");
                result["availability_created"] = Part(false, "rolled back");
                return Fail($"The simulator could not be added to the fleet and created in availability ({Friendly(e)}). Neither was kept, and Odoo Inventory was not touched.");
            }

            var groups = await Query(c, null, @"SELECT g.name FROM ngcp_resource_group_member m JOIN ngcp_resource_group g ON g.id = m.resource_group_id
                                                WHERE m.resource_id = @r ORDER BY g.scope", ("@r", resourceId));
            result["simulator"] = new JsonObject
            {
                ["id"] = resourceId,
                ["serial_number"] = serial,
                ["type"] = M2oName(lot["product_id"]),
                ["lounge_name"] = loungeName,
                ["room"] = roomName,
                ["floor"] = floorName,
                ["number"] = input.Number is int nn ? nn.ToString("00") : null,
                ["colour"] = colourName,
                ["internal_reference"] = name,
                ["groups"] = new JsonArray(groups.Select(g => (JsonNode?)JsonValue.Create(S(g["name"]))).ToArray()),
            };
            result["fleet_simulator_id"] = resourceId;
            result["ok"] = true;
            result["fleet_added"] = Part(true, $"{serial} added to the fleet as {resourceId}, in maintenance (disabled), internal reference \"{name}\"");
            result["availability_created"] = Part(true, loungeName is null
                ? "created in availability, disabled, without a lounge: bookable nowhere and in no group until lounge onboarding"
                : $"created in availability, disabled; bookable in {loungeName} only; counted in: {string.Join(", ", groups.Select(g => S(g["name"])))}");
        }
        finally { _writeLock.Release(); }

        if (outboxId is null)
        {
            result["inventory_saved"] = Part(false, "nothing queued (no Odoo link) — unexpected", pending: true);
            return result;
        }
        var d = await DeliverAsync(outboxId, force: true);
        result["inventory_saved"] = d.Part;
        if (d.After is not null) result["odoo_after"] = d.After;
        return result;
    }

    // =========================================================================
    // The fleet
    // =========================================================================

    private const string FleetSelect = @"
        SELECT r.id, r.name AS internal_reference, r.service_state, r.enabled, r.created_at, r.home_lounge_id,
               s.serial_number, s.number, s.odoo_sync_state,
               l.name AS lounge_name, l.short_name AS lounge_short_name,
               rm.name AS room_name, f.name AS floor_name, col.name AS colour,
               lot.external_id AS odoo_lot_id,
               (SELECT STRING_AGG(l2.name, ', ') WITHIN GROUP (ORDER BY l2.name) FROM ngcp_resource_lounge rl JOIN ngcp_lounge l2 ON l2.id = rl.lounge_id WHERE rl.resource_id = r.id) AS bookable_in,
               (SELECT STRING_AGG(g.name, N' · ') WITHIN GROUP (ORDER BY g.name) FROM ngcp_resource_group_member m JOIN ngcp_resource_group g ON g.id = m.resource_group_id WHERE m.resource_id = r.id) AS groups,
               (SELECT TOP 1 o.state FROM ngcp_integration_outbox o WHERE o.entity_id = r.id AND o.state IN ('pending','done','failed') ORDER BY o.created_at DESC) AS outbox_state,
               (SELECT TOP 1 o.attempts FROM ngcp_integration_outbox o WHERE o.entity_id = r.id AND o.state IN ('pending','done','failed') ORDER BY o.created_at DESC) AS outbox_attempts,
               (SELECT TOP 1 o.last_error FROM ngcp_integration_outbox o WHERE o.entity_id = r.id AND o.state IN ('pending','done','failed') ORDER BY o.created_at DESC) AS outbox_error,
               (SELECT TOP 1 o.next_attempt_at FROM ngcp_integration_outbox o WHERE o.entity_id = r.id AND o.state = 'pending' ORDER BY o.created_at DESC) AS outbox_next_attempt_at
        FROM ngcp_resource r
        JOIN ngcp_resource_simulator s ON s.resource_id = r.id
        LEFT JOIN ngcp_lounge l ON l.id = r.home_lounge_id
        LEFT JOIN ngcp_lounge_room rm ON rm.id = s.room_id
        LEFT JOIN ngcp_lounge_floor f ON f.id = rm.floor_id
        LEFT JOIN ngcp_simulator_colour col ON col.id = s.colour_id
        LEFT JOIN ngcp_external_link lot ON lot.entity_type = 'resource' AND lot.entity_id = r.id AND lot.system = 'odoo' AND lot.role = 'inventory_item'";

    public async Task<JsonArray> FleetAsync()
    {
        await using var c = await OpenAsync();
        var rows = await Query(c, null, FleetSelect + " WHERE r.type_code = 'simulator' ORDER BY r.created_at DESC");
        return new JsonArray(rows.Select(r => (JsonNode?)r).ToArray());
    }

    // PoC reset only — not part of UC-S-60. Removes the resource and everything hanging off it (memberships,
    // groups, history, extension, link, outbox). Odoo keeps what was saved.
    public async Task<bool> RemoveAsync(string resourceId)
    {
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            using var tx = c.BeginTransaction();
            await Exec(c, tx, "DELETE FROM ngcp_integration_outbox WHERE entity_type = 'resource' AND entity_id = @r", ("@r", resourceId));
            await Exec(c, tx, "DELETE FROM ngcp_external_link WHERE entity_type = 'resource' AND entity_id = @r", ("@r", resourceId));
            var n = await Exec(c, tx, "DELETE FROM ngcp_resource WHERE id = @r", ("@r", resourceId));
            tx.Commit();
            return n > 0;
        }
        finally { _writeLock.Release(); }
    }

    // =========================================================================
    // Fleet detail — every field of the fields file: NGCP as stored, Odoo read live
    // =========================================================================

    public async Task<JsonObject?> DetailsAsync(string resourceId)
    {
        JsonObject ngcp;
        string? lotId;
        await using (var c = await OpenAsync())
        {
            var resource = await One(c, null, "SELECT * FROM ngcp_resource WHERE id = @r", ("@r", resourceId));
            if (resource is null) return null;
            var sim = await One(c, null, "SELECT * FROM ngcp_resource_simulator WHERE resource_id = @r", ("@r", resourceId)) ?? new JsonObject();
            var lounge = await One(c, null, @"SELECT l.*, pl.external_id AS odoo_partner_id, pl.external_label AS odoo_partner_name FROM ngcp_lounge l
                                              LEFT JOIN ngcp_external_link pl ON pl.entity_type = 'lounge' AND pl.entity_id = l.id AND pl.role = 'product_location'
                                              WHERE l.id = @l", ("@l", S(resource["home_lounge_id"])));
            var room = await One(c, null, "SELECT * FROM ngcp_lounge_room WHERE id = @id", ("@id", S(sim["room_id"])));
            var floor = await One(c, null, "SELECT * FROM ngcp_lounge_floor WHERE id = @id", ("@id", S(room?["floor_id"])));
            var colour = await One(c, null, "SELECT * FROM ngcp_simulator_colour WHERE id = @id", ("@id", S(sim["colour_id"])));
            var motion = await One(c, null, "SELECT * FROM ngcp_motion_platform_model WHERE id = @id", ("@id", S(sim["motion_platform_model_id"])));
            var contentSync = await One(c, null, "SELECT * FROM ngcp_simulator_content_sync WHERE resource_id = @r", ("@r", resourceId));
            var bookable = await Query(c, null, "SELECT l.name FROM ngcp_resource_lounge rl JOIN ngcp_lounge l ON l.id = rl.lounge_id WHERE rl.resource_id = @r", ("@r", resourceId));
            var groups = await Query(c, null, @"SELECT g.name, g.scope FROM ngcp_resource_group_member m JOIN ngcp_resource_group g ON g.id = m.resource_group_id
                                                WHERE m.resource_id = @r ORDER BY g.scope", ("@r", resourceId));
            var states = await Query(c, null, "SELECT * FROM ngcp_resource_state_change WHERE resource_id = @r ORDER BY changed_at DESC", ("@r", resourceId));
            var outbox = await Query(c, null, @"SELECT TOP 10 id, reason, state, attempts, last_error, next_attempt_at, created_at, done_at, target, target_state
                                                FROM ngcp_integration_outbox WHERE entity_id = @r ORDER BY created_at DESC", ("@r", resourceId));
            var links = await Query(c, null, "SELECT system, role, external_model, external_id, external_scope, external_label FROM ngcp_external_link WHERE entity_type = 'resource' AND entity_id = @r", ("@r", resourceId));
            lotId = links.Where(l => S(l["role"]) == RoleInventoryItem).Select(l => S(l["external_id"])).FirstOrDefault();
            ngcp = new JsonObject
            {
                ["resource"] = resource, ["simulator"] = sim, ["lounge"] = lounge, ["room"] = room, ["floor"] = floor,
                ["colour"] = colour, ["motion_platform_model"] = motion, ["content_sync"] = contentSync,
                ["bookable_in"] = new JsonArray(bookable.Select(b => (JsonNode?)JsonValue.Create(S(b["name"]))).ToArray()),
                ["groups"] = new JsonArray(groups.Select(g => (JsonNode?)g).ToArray()),
                ["state_changes"] = new JsonArray(states.Select(x => (JsonNode?)x).ToArray()),
                ["outbox"] = new JsonArray(outbox.Select(x => (JsonNode?)x).ToArray()),
                ["external_links"] = new JsonArray(links.Select(x => (JsonNode?)x).ToArray()),
            };
        }
        var result = new JsonObject { ["id"] = resourceId, ["ngcp"] = ngcp };
        if (lotId is null || !int.TryParse(lotId, out var lot)) { result["odoo_error"] = "No Odoo inventory item is linked to this resource."; return result; }

        try
        {
            var conn = await LoadConnAsync();
            var ctx = await ContextAsync(conn);
            var fg = await LotFieldsGetAsync(conn);
            var fields = DetailFields.Where(fg.ContainsKey).ToList();
            result["odoo_missing"] = new JsonArray(DetailFields.Where(f => !fg.ContainsKey(f)).Select(f => (JsonNode?)f).ToArray());
            var rec = (await OdooAsync(conn, "stock.lot", "read", new JsonObject
            {
                ["ids"] = new JsonArray(lot),
                ["fields"] = new JsonArray(fields.Select(f => (JsonNode?)f).ToArray()),
                ["context"] = ctx.DeepClone(),
            }) as JsonArray)?.OfType<JsonObject>().FirstOrDefault()?.DeepClone() as JsonObject;
            if (rec is null) { result["odoo_error"] = $"Odoo returned no serial with id {lot} (deleted, or not visible to this API user)."; return result; }

            foreach (var f in fields.Where(f => Str(fg[f]?["type"]) == "selection"))
                if (Str(rec[f]) is string v && fg[f]?["selection"] is JsonArray opts)
                    foreach (var o in opts.OfType<JsonArray>())
                        if (Str(o[0]) == v) { rec[f + "__label"] = Str(o[1]); break; }
            result["odoo"] = rec;

            var lists = new JsonObject();
            foreach (var f in fields.Where(f => Str(fg[f]?["type"]) is "one2many" or "many2many"))
            {
                var model = Str(fg[f]?["relation"]) ?? "?";
                var ids = (rec[f] as JsonArray)?.Select(n => n!.GetValue<int>()).ToList() ?? new List<int>();
                var entry = new JsonObject { ["model"] = model, ["total"] = ids.Count };
                lists[f] = entry;
                if (ids.Count == 0) continue;
                try
                {
                    var cfg = await OdooAsync(conn, model, "fields_get", new JsonObject { ["attributes"] = new JsonArray("type", "relation", "string") }) as JsonObject ?? new JsonObject();
                    var cols = ListColumns.TryGetValue(model, out var pref)
                        ? pref.Where(cfg.ContainsKey).ToList()
                        : cfg.Where(kv => kv.Key.StartsWith("x_") && SimpleTypes.Contains(Str(kv.Value?["type"]) ?? "") && Str(kv.Value?["relation"]) != "stock.lot")
                             .Select(kv => kv.Key).Take(7).Append("create_date").Where(cfg.ContainsKey).ToList();
                    if (!cols.Contains("display_name")) cols.Insert(0, "display_name");
                    entry["columns"] = new JsonArray(cols.Select(cn => (JsonNode?)new JsonObject { ["name"] = cn, ["label"] = Str(cfg[cn]?["string"]) ?? cn }).ToArray());
                    entry["rows"] = await OdooAsync(conn, model, "search_read", new JsonObject
                    {
                        ["domain"] = Domain(Leaf("id", "in", new JsonArray(ids.Select(x => (JsonNode?)JsonValue.Create(x)).ToArray()))),
                        ["fields"] = new JsonArray(cols.Select(cn => (JsonNode?)cn).ToArray()),
                        ["order"] = "id desc",
                        ["limit"] = 20,
                        ["context"] = ctx.DeepClone(),
                    });
                }
                catch (SyncUpstreamException e) { entry["error"] = e.Message; }
            }
            result["odoo_lists"] = lists;
        }
        catch (SyncUpstreamException e) { result["odoo_error"] = e.Message; }
        return result;
    }
}
