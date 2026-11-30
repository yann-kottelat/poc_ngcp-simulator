# 2026-11-19 (later) — UC-S-60 follows "UC-S-60 - Odoo Inventory Fields.md"

Per "Take this to see which field needs to be surfaced, which ones not. When selecting a sim in the fleet, I would
like to see all fields set here".

## What each step surfaces (the file's "Shown in UC-S-60 UI" column)

| Step | Shows |
|---|---|
| 3 (list) | Lot/Serial Number, Simulator Model, Lounge, Internal Reference, Simulator Color (the last three as Odoo holds them now). Production date dropped (not marked in the file). |
| 4 (read-only) | Type ("Simulator"), Lot/Serial Number, Simulator Model. Everything else that was there before is gone from the step. |
| 5 | Lounge, Room, Floor, Number **and Simulator Color** (editable, proposed from Odoo, doesn't need a lounge); Maximum simultaneous bookings (1) and Enabled (No — in maintenance) read-only. |
| filtering only | Active Simulator and Owner: used by step 2's filter, not displayed. |

## Other changes from the file

- **Id = platform reference = a uuid** (the file: "It will be the ID for the availability Engine as well").
  Rows added earlier today keep their `SIM-000123`.
- **Colour** (Yann's choice: editable, saved to Odoo): stored in the fleet (`colour`) and written to
  `x_studio_color_1` at step 8 when set; left as it is otherwise; checked on read-back.
  **`01. UC-S-60 - BPMN.md` updated to match** (steps 5, 6, 8, postconditions, main steps, messages, special
  requirements).
- Availability row now carries the bookable-resource fields, set from the Type: `resource_id` (= Id),
  `resource_type` Simulator, `kind` fixture, `name` (= internal reference), `lounge_ids` omitted (home lounge only),
  `max_simultaneous_bookings` 1, `transfer_time_override_seconds` 0, `metadata`/`protected_metadata` `{}`,
  `enabled` 0. Earlier rows are back-filled with the same defaults.
- Fleet row has columns for the 19 NGCP-only simulator extension fields (OS version … steering wheel). Not set in
  UC-S-60, so empty until recorded (lounge onboarding etc.).

## Fleet detail (new)

Click a simulator in "Fleet in this app": a panel lists **every field of the file's three used sections** (57),
per section, with: Shown in UC-S-60, the NGCP value as stored, the Odoo value **read live**, and the remark.
Fields held in both (Id, Internal Reference, Lounge, Serial, Colour) are highlighted when they disagree. List
fields (Sync History, Maintenance History, tickets, repairs, field service) show a row count and expand into the
latest 20 rows. A field this Odoo doesn't have shows "not on this Odoo"; a list Odoo refuses (e.g. no Helpdesk
rights) shows its own error without hiding the rest. "Only fields shown in UC-S-60" filters to the 14 marked ones.
The "Not used" section of the file is not shown.

Files: `backend/SimulatorFleet.cs` (`DetailsAsync`, columns, colour, uuid), `backend/Program.cs`
(`GET /api/uc-s-60/fleet/{id}/details`), `frontend/src/lib/ucS60Fields.js` (new — the catalogue, one entry per
row of the file), `frontend/src/components/UcS60FleetSimulatorDetails.jsx` (new), page + `api.js`.

## Not done (the file says "will need to", no rule yet)

- Updating Odoo **Location** and **Owner** when a lounge is selected ("based on the settings of it").
- Sticker Color / RAL as attributes of the Simulator Color.

## Verified

Builds (net10 / vite). Against the JSON-2 mock (not Odoo): add with colour + lounge → Odoo read back with uuid,
colour, lounge, ref; colour without lounge → colour written, Product Location untouched; details for a new row
(all resource defaults, live Odoo values, selection label, sync-history rows, helpdesk 403 isolated, missing field
reported) and for a legacy row (defaults back-filled). Headless UI: steps 3–5 and the detail panel, no console errors.
