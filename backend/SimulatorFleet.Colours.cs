// UC-S-60 — simulator colours (2026-11-19). "UC-S-60 - Target Data Model.md" §3.9 simulator_colour.
//
// Yann: "List the possible colors from Odoo, import them as well in a table to provide it for me to choose from."
// Odoo has NO colour list: stock.lot.x_studio_color_1 is free text, so "the possible colours" are the distinct
// values typed on simulators (on his Odoo: 36 spellings on 162 lots, with case duplicates and vague ones). The import
// therefore:
//   - reads every simulator lot of the category (any owner, active or not),
//   - merges spellings that differ only by case (keeps the most used spelling),
//   - proposes sticker colour and RAL code = the most used non-empty value among that colour's lots,
//   - ADDS colours that are not in the table yet, nor known as an alias;
//   - for colours already in the table (by name or alias), FILLS an empty sticker colour / colour code from Odoo
//     (2026-11-19, Yann: "import the stickers colors as well as the color code from Odoo") — a value already set in
//     NGCP is never overwritten; when Odoo's differs it is reported instead.
// Renaming or merging keeps the old spelling as an alias (ngcp_simulator_colour_alias), because Odoo keeps that
// text on every lot NGCP has not written yet.
// The table is then tidied in the Colours tab (rename, sticker/RAL, deactivate, merge), and step 5 picks from it.
// NGCP is the master of a simulator's colour (model §6): renaming or merging a colour queues the Odoo write
// (x_studio_color_1) for every simulator that uses it.

using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.SqlClient;

public sealed partial class SimulatorFleetService
{
    private sealed record OdooColour(string Name, int Lots, Dictionary<string, int> Spellings, string? Sticker, string? Ral, List<string> RalVariants);

    // Distinct colours on Odoo's simulator lots, case-insensitively merged.
    private async Task<List<OdooColour>> OdooColoursAsync(string? category)
    {
        category = string.IsNullOrWhiteSpace(category) ? DefaultCategory : category.Trim();
        var conn = await LoadConnAsync();
        var ctx = await ContextAsync(conn);
        var available = (await LotFieldsGetAsync(conn)).Select(kv => kv.Key).ToHashSet();
        if (!available.Contains(ColourField)) throw new SyncUpstreamException($"stock.lot has no field {ColourField} on this Odoo.");
        var fields = new[] { ColourField, "x_studio_sticker_color", "x_studio_ral_color_code" }.Where(available.Contains).ToArray();
        var lots = await OdooAsync(conn, "stock.lot", "search_read", new JsonObject
        {
            ["domain"] = Domain(Leaf("product_id.categ_id.complete_name", "=", category)),
            ["fields"] = new JsonArray(fields.Select(f => (JsonNode?)f).ToArray()),
            ["context"] = ctx,   // active_test = false: retired simulators count too
        }) as JsonArray ?? new JsonArray();

        var groups = new Dictionary<string, (Dictionary<string, int> Spell, Dictionary<string, int> Sticker, Dictionary<string, int> Ral, int Lots)>(StringComparer.OrdinalIgnoreCase);
        foreach (var lot in lots.OfType<JsonObject>())
        {
            var name = Str(lot[ColourField])?.Trim();
            if (string.IsNullOrEmpty(name)) continue;
            if (!groups.TryGetValue(name, out var g)) g = (new(), new(), new(), 0);
            g.Spell[name] = g.Spell.GetValueOrDefault(name) + 1;
            if (Str(lot["x_studio_sticker_color"])?.Trim() is { Length: > 0 } st) g.Sticker[st] = g.Sticker.GetValueOrDefault(st) + 1;
            if (Str(lot["x_studio_ral_color_code"])?.Trim() is { Length: > 0 } ral) g.Ral[ral] = g.Ral.GetValueOrDefault(ral) + 1;
            g.Lots++;
            groups[name] = g;
        }
        static string? Top(Dictionary<string, int> d) => d.Count == 0 ? null : d.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.Ordinal).First().Key;
        return groups.Values
            .Select(g => new OdooColour(Top(g.Spell)!, g.Lots, g.Spell, Top(g.Sticker), Top(g.Ral), g.Ral.Keys.ToList()))
            .OrderByDescending(c => c.Lots).ThenBy(c => c.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    public async Task<JsonObject> ColoursAsync()
    {
        await using var c = await OpenAsync();
        var rows = await Query(c, null, @"
            SELECT col.*, (SELECT COUNT_BIG(*) FROM ngcp_resource_simulator s WHERE s.colour_id = col.id) AS simulators,
                   (SELECT STRING_AGG(a.alias, N' · ') WITHIN GROUP (ORDER BY a.alias) FROM ngcp_simulator_colour_alias a WHERE a.colour_id = col.id) AS aliases
            FROM ngcp_simulator_colour col ORDER BY col.active DESC, col.name");
        // Odoo usage, best effort: the table still shows if Odoo is unreachable.
        string? odooError = null;
        try
        {
            var odoo = await OdooColoursAsync(null);
            foreach (var r in rows)
            {
                var names = new[] { S(r["name"]) }.Concat((S(r["aliases"]) ?? "").Split(" · ", StringSplitOptions.RemoveEmptyEntries)).ToList();
                var hits = odoo.Where(o => names.Any(n => string.Equals(o.Name, n, StringComparison.OrdinalIgnoreCase))).ToList();
                r["odoo_lots"] = hits.Sum(h => h.Lots);
                r["odoo_spellings"] = new JsonArray(hits.SelectMany(h => h.Spellings).Select(kv => (JsonNode?)JsonValue.Create($"{kv.Key} ({kv.Value})")).ToArray());
            }
        }
        catch (Exception e) { odooError = e.Message; }
        return new JsonObject { ["colours"] = new JsonArray(rows.Select(r => (JsonNode?)r).ToArray()), ["odoo_error"] = odooError };
    }

    public async Task<JsonObject> ImportColoursFromOdooAsync(string? category)
    {
        var odoo = await OdooColoursAsync(category);
        var created = new JsonArray();
        var existing = new JsonArray();
        var filled = new JsonArray();
        var differs = new JsonArray();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            using var tx = c.BeginTransaction();
            foreach (var o in odoo)
            {
                var have = await One(c, tx, @"SELECT TOP 1 * FROM (SELECT id, name, sticker_colour, ral_code FROM ngcp_simulator_colour WHERE name = @n
                                              UNION ALL SELECT col.id, col.name, col.sticker_colour, col.ral_code FROM ngcp_simulator_colour_alias a
                                              JOIN ngcp_simulator_colour col ON col.id = a.colour_id WHERE a.alias = @n) u", ("@n", o.Name));   // case-insensitive columns
                if (have is not null)
                {
                    existing.Add(S(have["name"]));
                    var (curSt, curRal) = (S(have["sticker_colour"]), S(have["ral_code"]));
                    var setSt = curSt is null && o.Sticker is not null;
                    var setRal = curRal is null && o.Ral is not null;
                    if (setSt || setRal)
                    {
                        await Exec(c, tx, "UPDATE ngcp_simulator_colour SET sticker_colour = COALESCE(sticker_colour, @st), ral_code = COALESCE(ral_code, @ral) WHERE id = @id",
                            ("@st", o.Sticker), ("@ral", o.Ral), ("@id", S(have["id"])));
                        filled.Add(new JsonObject
                        {
                            ["name"] = S(have["name"]),
                            ["sticker_colour"] = setSt ? o.Sticker : null,
                            ["ral_code"] = setRal ? o.Ral : null,
                            ["ral_variants"] = setRal && o.RalVariants.Count > 1 ? new JsonArray(o.RalVariants.Select(k => (JsonNode?)JsonValue.Create(k)).ToArray()) : null,
                        });
                    }
                    var diff = new List<string>();
                    if (curSt is not null && o.Sticker is not null && !string.Equals(curSt, o.Sticker, StringComparison.OrdinalIgnoreCase)) diff.Add($"sticker NGCP \"{curSt}\" / Odoo \"{o.Sticker}\"");
                    if (curRal is not null && o.Ral is not null && !string.Equals(curRal, o.Ral, StringComparison.OrdinalIgnoreCase)) diff.Add($"code NGCP \"{curRal}\" / Odoo \"{o.Ral}\"");
                    if (diff.Count > 0) differs.Add($"{S(have["name"])}: {string.Join(", ", diff)}");
                    continue;
                }
                await Exec(c, tx, "INSERT INTO ngcp_simulator_colour (id, name, sticker_colour, ral_code, active) VALUES (@id, @n, @st, @ral, 1)",
                    ("@id", NewId()), ("@n", o.Name), ("@st", o.Sticker), ("@ral", o.Ral));
                created.Add(new JsonObject
                {
                    ["name"] = o.Name,
                    ["odoo_lots"] = o.Lots,
                    ["merged_spellings"] = o.Spellings.Count > 1 ? new JsonArray(o.Spellings.Keys.Select(k => (JsonNode?)JsonValue.Create(k)).ToArray()) : null,
                    ["sticker_colour"] = o.Sticker,
                    ["ral_code"] = o.Ral,
                    ["ral_variants"] = o.RalVariants.Count > 1 ? new JsonArray(o.RalVariants.Select(k => (JsonNode?)JsonValue.Create(k)).ToArray()) : null,
                });
            }
            tx.Commit();
        }
        finally { _writeLock.Release(); }
        return new JsonObject
        {
            ["created"] = created, ["already_in_table"] = existing, ["distinct_in_odoo"] = odoo.Count,
            ["filled"] = filled, ["differs_kept_ngcp"] = differs,
            ["odoo_without_sticker_or_code"] = new JsonArray(odoo.Where(o => o.Sticker is null && o.Ral is null).Select(o => (JsonNode?)JsonValue.Create(o.Name)).ToArray()),
        };
    }

    public async Task<JsonObject> CreateColourAsync(JsonElement b)
    {
        var name = Text(b, "name", 100, "Colour name", required: true)!;
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var id = NewId();
            try
            {
                await Exec(c, null, "INSERT INTO ngcp_simulator_colour (id, name, sticker_colour, ral_code, active) VALUES (@id, @n, @st, @ral, 1)",
                    ("@id", id), ("@n", name), ("@st", Text(b, "sticker_colour", 100, "Sticker colour")), ("@ral", Text(b, "ral_code", 100, "Colour code")));
            }
            catch (SqlException e) when (NgcpDb.IsUniqueViolation(e)) { throw new InputException($"Colour \"{name}\" is already in the list."); }
            return new JsonObject { ["id"] = id };
        }
        finally { _writeLock.Release(); }
    }

    // Rename / sticker / RAL / active. A rename re-queues the Odoo colour of every simulator using it.
    public async Task<JsonObject> UpdateColourAsync(string id, JsonElement b)
    {
        var queued = new List<string>();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var cur = await One(c, null, "SELECT * FROM ngcp_simulator_colour WHERE id = @id", ("@id", id)) ?? throw new InputException("No such colour.");
            var name = Text(b, "name", 100, "Colour name") ?? S(cur["name"])!;
            var sticker = Has(b, "sticker_colour") ? Text(b, "sticker_colour", 100, "Sticker colour") : S(cur["sticker_colour"]);
            var ral = Has(b, "ral_code") ? Text(b, "ral_code", 100, "Colour code") : S(cur["ral_code"]);
            var active = Bool(b, "active") ?? (L(cur["active"]) == 1);
            using var tx = c.BeginTransaction();
            try
            {
                await Exec(c, tx, "UPDATE ngcp_simulator_colour SET name = @n, sticker_colour = @st, ral_code = @ral, active = @a WHERE id = @id",
                    ("@n", name), ("@st", sticker), ("@ral", ral), ("@a", active ? 1 : 0), ("@id", id));
                if (!string.Equals(name, S(cur["name"]), StringComparison.OrdinalIgnoreCase))
                {
                    await Exec(c, tx, "DELETE FROM ngcp_simulator_colour_alias WHERE alias = @n", ("@n", name));
                    await Exec(c, tx, "DELETE FROM ngcp_simulator_colour_alias WHERE alias = @a; INSERT INTO ngcp_simulator_colour_alias (alias, colour_id) VALUES (@a, @id)", ("@a", S(cur["name"])), ("@id", id));
                }
                if (!string.Equals(name, S(cur["name"]), StringComparison.Ordinal))
                    foreach (var r in await Query(c, tx, "SELECT resource_id FROM ngcp_resource_simulator WHERE colour_id = @id", ("@id", id)))
                        if (await EnqueueAsync(c, tx, S(r["resource_id"])!, $"colour renamed to \"{name}\"") is string q) queued.Add(q);
                tx.Commit();
            }
            catch (SqlException e) when (NgcpDb.IsUniqueViolation(e)) { NgcpDb.SafeRollback(tx); throw new InputException($"Colour \"{name}\" is already in the list — merge into it instead."); }
        }
        finally { _writeLock.Release(); }
        DeliverLater(queued);
        return new JsonObject { ["id"] = id, ["odoo_writes_queued"] = queued.Count };
    }

    // Merge a duplicate / vague colour into another: its simulators move to the target, it is deleted, and their
    // Odoo colour is re-queued.
    public async Task<JsonObject> MergeColourAsync(string id, string targetId)
    {
        if (id == targetId) throw new InputException("Pick another colour to merge into.");
        var queued = new List<string>();
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            var target = await Scalar(c, null, "SELECT name FROM ngcp_simulator_colour WHERE id = @id", ("@id", targetId)) as string ?? throw new InputException("No such target colour.");
            if (await Scalar(c, null, "SELECT name FROM ngcp_simulator_colour WHERE id = @id", ("@id", id)) is not string) throw new InputException("No such colour.");
            using var tx = c.BeginTransaction();
            var sims = await Query(c, tx, "SELECT resource_id FROM ngcp_resource_simulator WHERE colour_id = @id", ("@id", id));
            var oldName = await Scalar(c, tx, "SELECT name FROM ngcp_simulator_colour WHERE id = @id", ("@id", id)) as string;
            await Exec(c, tx, "UPDATE ngcp_resource_simulator SET colour_id = @t WHERE colour_id = @id", ("@t", targetId), ("@id", id));
            await Exec(c, tx, "UPDATE ngcp_simulator_colour_alias SET colour_id = @t WHERE colour_id = @id", ("@t", targetId), ("@id", id));
            await Exec(c, tx, "DELETE FROM ngcp_simulator_colour WHERE id = @id", ("@id", id));
            await Exec(c, tx, "DELETE FROM ngcp_simulator_colour_alias WHERE alias = @a; INSERT INTO ngcp_simulator_colour_alias (alias, colour_id) VALUES (@a, @t)", ("@a", oldName), ("@t", targetId));
            foreach (var r in sims)
                if (await EnqueueAsync(c, tx, S(r["resource_id"])!, $"colour merged into \"{target}\"") is string q) queued.Add(q);
            tx.Commit();
        }
        finally { _writeLock.Release(); }
        DeliverLater(queued);
        return new JsonObject { ["merged_into"] = targetId, ["simulators_moved"] = queued.Count };
    }

    public async Task DeleteColourAsync(string id)
    {
        await _writeLock.WaitAsync();
        try
        {
            await using var c = await OpenAsync();
            if (L(await Scalar(c, null, "SELECT COUNT_BIG(*) FROM ngcp_resource_simulator WHERE colour_id = @id", ("@id", id))) is > 0)
                throw new InputException("Simulators use this colour: merge it into another colour, or deactivate it.");
            if (await Exec(c, null, "DELETE FROM ngcp_simulator_colour WHERE id = @id", ("@id", id)) == 0) throw new InputException("No such colour.");
        }
        finally { _writeLock.Release(); }
    }
}
