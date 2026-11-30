# 2026-11-19 — UC-S-60 reworked to the revised workflow

The **UC-S-60 → Simulator added to the fleet** tab now follows the revised `01. UC-S-60 - BPMN.md`
("Modify the UC-S-60 tab in the simulator with the actual workflow attached here").

## What changed in the spec, and in the tab

| | Before (2026-11-17) | Now |
|---|---|---|
| Step 2 list | Simulators category + Active Simulator = yes | + Owner (`x_owner`) is a Racing Unleashed company (`Racing Unleashed%`): customer-owned simulators are left out |
| Step 4 | Imported attributes + Peripherals / VR headset "not in Odoo yet" | Imported attributes only; serial, type (= model) and production date first |
| Step 5 | Lounge (any Odoo contact), colour, number, additional attributes (TBD) | Lounge **from the list of lounges** (Product Locations of RU-owned active simulators, with sim count), room, floor, number. All optional; room/floor/number need a lounge. Lounge and number are proposed from Odoo. No colour, no additional attributes, no contact search |
| Step 6 | Fleet row: serial, lounge | Fleet row: serial, lounge, room, floor, number, **internal reference** (`Sim 05 Cham`, or `Unassigned` without lounge + number), **platform reference** (`SIM-000123`) |
| All or nothing | Fleet + availability + Odoo write (SQLite tx held open, Odoo compensated) | **Fleet + availability only** (one SQLite transaction) |
| Step 8 | Odoo: lounge, colour, ref — part of the transaction | Runs **after** 6 + 7. Odoo: `x_platform_reference`, `ref`, and `x_partner_id` **only if a lounge was set**. On failure the simulator stays created; the save is marked pending and **retried every 60 s** (background worker, survives restarts) or with **Retry now** |
| Step 9/10 | Created or not | Created or not, **and** whether Odoo is up to date or will be once retried |

## Choices confirmed with Yann

| Question | Answer |
|---|---|
| Odoo field for the platform reference | **The PoC creates it**: `x_platform_reference` ("Platform Reference", char, manual, not copied) on stock.lot via `ir.model.fields/create`, the first time step 8 needs it. Needs an API user with Settings rights — otherwise the save stays pending with a message saying how to create the field by hand |
| "Built for a lounge, not sold" | Active Simulator = yes AND owner name starts with "Racing Unleashed" |
| The list of lounges | Derived from Odoo (see above). Room and floor are free text — `07. UC-S-60 - Contracts.md` (lookup data) was not available |

## Files

- `backend/SimulatorFleet.cs` — reworked (candidates filter + lounge list, new add flow, `SyncInventoryAsync`,
  field creation, retry worker). Compensation code removed (writes are now idempotent target state).
- `backend/Program.cs` §4e — retry worker started; `GET /api/uc-s-60/partners` removed;
  `POST /api/uc-s-60/fleet/{id}/inventory-retry` added; `GET /api/uc-s-60/fleet` now returns
  `{ retry_every_seconds, fleet }`.
- `frontend/src/pages/UcS60SimulatorFleetPage.jsx`, `frontend/src/lib/ucS60.js`, `frontend/src/api.js`, `frontend/src/AppRoot.jsx` (comment).
- SQLite `ngcp_fleet_simulator`: new columns added with `ALTER TABLE` (platform_reference [unique index], room,
  floor, number, internal_reference, inventory_sync_state / attempts / error / last_attempt_at, inventory_saved_at).
  Rows added by the first version are kept and marked **legacy** ("first version — not synced"): they have no
  number stored locally, so syncing them would overwrite Odoo's reference with "Unassigned". Remove + re-add them
  to bring them under the new flow.

## Watch out

- Without a lounge (or without a number), step 8 writes `ref = "Unassigned"` to Odoo, as the spec says —
  overwriting what is there (e.g. "Ex. Sim 03 Madrid (PREPARED FOR …)"). Step 5 shows a warning when it will.
- The derived lounge list contains every Product Location of an RU-owned active simulator, which on the real data
  also includes non-lounges (e.g. Racing Unleashed AG itself, customer sites where RU-owned sims are placed). The
  sim count next to each helps; a real lookup list is for the Contracts file.

## Verified

Backend + frontend built (net10 / vite). Odoo could not be run in the build sandbox, so the backend was run
against a **mock of the JSON-2 API** (not Odoo): candidates filter (customer, inactive, other category, in-fleet
excluded), lounge list, rejections (room without lounge, customer sim, inactive, lounge not in the list,
duplicate), add with field auto-creation, Odoo write refused → pending → manual retry still failing → worker saved
on attempt 3 with `x_partner_id` untouched, field creation refused → pending → saved after retry, availability
insert forced to fail → nothing kept and no Odoo call, legacy-row migration. Headless UI run through all 10 steps
(pending → Retry now → up to date), no console errors.
**Not verified on a real Odoo:** `ir.model.fields/create` itself — first real run on your Docker Odoo will show it.

Proof of concept — explores the calls; not NGCP's implementation of UC-S-60.
