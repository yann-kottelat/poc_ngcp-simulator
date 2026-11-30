# 2026-11-19 (evening) — UC-S-60 re-implemented on the BPMN + target data model

Per "ok, re-implement based on those 2 new documents": `01. UC-S-60 - BPMN.md` (updated) and
`UC-S-60 - Target Data Model.md` rev 2. Choices (AskUserQuestion): lounges/floors/rooms from a new tab with an
import from Odoo; **start fresh**; no extra PoC actions beyond the 10 steps and the read-only fleet detail.

## Data — the target model's tables, in SQLite

`ngcp_lounge`, `ngcp_lounge_floor`, `ngcp_lounge_room`, `ngcp_resource_type` (seeded: simulator, table, coach,
room), `ngcp_resource`, `ngcp_resource_lounge`, `ngcp_resource_group`, `ngcp_resource_group_member`,
`ngcp_resource_state_change`, `ngcp_resource_simulator`, `ngcp_simulator_colour`, `ngcp_motion_platform_model`,
`ngcp_simulator_content_sync`, `ngcp_external_link`, `ngcp_integration_outbox`. Foreign keys are on for this feature.

The model's rules are enforced **by the database**: CHECKs, unique indexes and triggers. Each was tried directly in
SQL and refused:

- no membership or group for a resource without a home lounge;
- no enabling without a home lounge;
- `enabled` follows `service_state`;
- a fixture is bookable in its home lounge only;
- a room's floor is in the same lounge;
- a simulator's room is in its home lounge;
- room and number need a lounge;
- the number is unique per lounge and between 1 and 999;
- the home lounge can't be cleared while the resource still has memberships.

Small deviations from the model, all noted in the code:

- the outbox column is `target_state` (`values` is a SQL keyword);
- the outbox has an extra `superseded` state;
- `external_link` has an `external_label` for display;
- `company_id` on the lounge references nothing yet (company is out of scope).

**Start fresh:** the old `ngcp_fleet_simulator` / `ngcp_fleet_availability` tables are left untouched and no
longer used. The simulators added before are not shown. Re-add them (Odoo just gets new values).

## Lounges, floors & rooms (new tab `#/uc-s-60/lounges`)

- **Import lounges from Odoo:** one lounge per Product Location used by an RU-owned active simulator. Each is linked
  to that contact (`external_link` `product_location`), with status open, a short name from the contact's name, and
  a time zone guessed from the name.
  - **Review after:** the list can include non-lounges (Racing Unleashed AG, customer sites).
- **Create and edit lounges:** name, short name, time zone, day cutover, status, Odoo contact. Delete is refused if
  the lounge has simulators.
- **Floors and rooms:** add, rename, (de)activate, move a room to another floor, delete (refused when in use).
  - **"Counted"** on a floor or room creates its own Simulators group; each lounge always has one (model D-9).
- **Knock-on changes, in one transaction:**
  - Changing a lounge's short name or Odoo contact recomputes its simulators' internal references and queues their
    Odoo writes.
  - Moving a room or (un)counting a floor or room re-syncs group memberships.

## The 10 steps

- **Step 2:** as before. Proposals: the lounge linked to the lot's Odoo contact, the number from `ref`, the colour.
  The colour list is seeded from Odoo's colours.
- **Step 5:**
  - lounge (open or onboarding);
  - room from that lounge's rooms, with the floor shown read-only from the room;
  - number, warned if already taken;
  - colour (from the list; a new name is added to it);
  - Max simultaneous bookings (1) and Enabled (No) shown read-only;
  - preview: internal reference, where it will be bookable and counted, what Odoo will hold.
- **Steps 6 + 7 + the outbox row: one transaction.** It writes:
  - the resource, with type defaults, in maintenance and disabled;
  - the Simulator extension;
  - the `inventory_item` link;
  - the maintenance-history row;
  - the lounge membership and groups (none without a lounge: bookable nowhere);
  - the outbox row.
- **Step 8:** the outbox row is delivered right after the commit.
  - It writes the target state, then reads it back.
  - If it fails, the worker retries every 30 s, backing off from 30 s to 10 min, until done. "Retry now" skips the
    back-off.
  - The platform-reference field is still created in Odoo if missing.
- **Fleet:** the table shows Id, serial, internal reference, lounge, room / floor, colour, state, bookable in /
  counted in, and the Odoo state.
  - **Detail:** every field of the fields file, with the NGCP side read from the new tables, plus a "Platform
    records" section (groups, maintenance history, outbox, external links).

## Files

- Backend:
  - `SimulatorFleet.cs`: schema, Odoo client, membership rules, outbox — rewritten;
  - `SimulatorFleet.Lounges.cs` — new;
  - `SimulatorFleet.Fleet.cs` — new;
  - `Program.cs` §4e: endpoints, outbox worker.
- Frontend:
  - `pages/UcS60SimulatorFleetPage.jsx` — rewritten;
  - `pages/UcS60LoungesPage.jsx` — new;
  - `components/UcS60FleetSimulatorDetails.jsx`, `lib/ucS60Fields.js`, `lib/ucS60.js`, `api.js`, `AppRoot.jsx`.

## Verified (builds; JSON-2 mock, not Odoo; headless UI)

- **Lounges:** import of 3 lounges; floors and rooms; a room on another lounge's floor refused.
- **Adding to the fleet, refused cases:** a room without a lounge, a room of another lounge, a number already taken.
- **Adding with a lounge:** lounge + room on a counted floor gave membership plus the lounge and floor groups; Odoo
  read back the uuid, ref, lounge and colour.
- **Adding without a lounge:** bookable nowhere and in no group; colour written, Product Location untouched.
- **Odoo refusing the write:** the simulator stays created; the worker saved it on attempt 2.
- **Lounge short name changed:** internal reference recomputed, queued and written to Odoo.
- **Room moved to another floor:** floor group membership removed.
- **Delete refused:** a room with simulators, a lounge with simulators, a floor with rooms.
- **Database:** 9 direct SQL attempts to break the rules were all refused.
- **UI:** the Lounges tab, all steps and the detail panel ran with no console errors.

Proof of concept — explores the calls and the model; not NGCP's implementation of UC-S-60.

## Later the same evening — lounge list + import preview

Per "Add a list in the lounges tab. What are actually the filters, it seems that it is now wider than the real
lounges":

- **Why it was too wide:** the import took every Odoo contact used as **Product Location** (`stock.lot.x_partner_id`)
  by a simulator in the Simulators category, with Active Simulator = yes and an owner named "Racing Unleashed…".
  That means "everywhere an RU-owned simulator stands", not "lounges": it includes head office (Racing Unleashed
  AG), legal entities (Maranello SPA, Distribution SRL) and customer sites. Odoo has no field that marks a contact
  as a lounge.
- **Import is now a preview** (`GET /api/uc-s-60/lounges/import-preview`). It shows each candidate contact with:
  - its number of simulators;
  - the owners;
  - a few example internal references;
  - the short name and time zone it would get.

  Nothing is created until you tick the lounges and click "Import n selected"
  (`POST …/import-from-odoo {partner_ids}`). Contacts named "Racing Lounge …" are pre-ticked, as a hint only.
- **Short names now drop the legal form:** "Racing Unleashed München GmbH" → "München", "… Madrid SL" → "Madrid".
- **Lounge list:** one row per lounge, showing name, short name, status, Odoo contact, time zone, and the number of
  floors, rooms and simulators. Click a row to open its editor; tick rows and use "Delete n selected" for lounges
  without simulators.

## Later still — lounge ↔ Odoo cross-reference

Per "once importing a lounge in NGCP, make sure to register in NGCP its Odoo reference. Create as well a
cross-reference in Odoo to register the NGCP uuid. If I delete a lounge in NGCP, its record in Odoo needs to be
cleared as well":

- **NGCP side** (unchanged, now explicit): the lounge's Odoo contact is in `ngcp_external_link`, role
  `product_location`.
- **Odoo side** (new): that contact's `x_platform_reference` holds the lounge uuid.
  - The PoC creates the field on `res.partner` if it is missing, as it does on `stock.lot`: a manual char field,
    "Platform Reference", not copied.
  - Written through the same outbox: read back after the write, retried until done.
- **When it is written:** on import, on create with a contact, on relink (the old contact is cleared, the new one
  set), and on unlink (cleared).
- **Deleting a lounge clears its contact.** The outbox row outlives the lounge.
  - Pending clean-ups are listed above the lounge list, with "Retry now".
  - If the same contact is then linked to a new lounge before the clear went through, the clear is superseded and
    the contact ends up holding the new id.
- **Back-fill at startup:** lounges linked before this change get their cross-reference queued once.
- **Lounge list:** new "Odoo cross-ref" column (saved / pending + Retry).
- **Outbox generalised:**
  - any `model:id` target;
  - read-back compares the values written, many2one by id and `false` as cleared;
  - the field is created per model.
- **New endpoints:** `POST /api/uc-s-60/lounges/{id}/odoo-retry`, `POST /api/uc-s-60/outbox/{id}/retry`.
  `GET /api/uc-s-60/lounges` now returns `{ lounges, odoo_cleanups }`.
- **Verified against the mock:**
  - back-fill of 5 lounges;
  - create → set; relink → old cleared and new set;
  - delete with Odoo refusing → clean-up pending and listed, then cleared on retry;
  - delete-then-relink while Odoo is down → the newest wins;
  - UI with no console errors.

`UC-S-60 - Target Data Model.md` → revision 3 (§3.1, §3.11, §3.12, new §4a, §6, D-2).

## Lounge editor — "Odoo references" straight from `ngcp_external_link`

Per "could you please surface it in the UI as well (when clicking in a row in the list)" and "I would like that you
show it to me from the external link database": clicking a lounge now shows its rows of `ngcp_external_link`.

- **Every column as stored:** `id`, `entity_type`, `entity_id`, `system`, `role`, `external_model`, `external_id`,
  `external_scope`, `external_label`, `created_at`, with NULL shown as NULL.
- **The query shown above the table:** `SELECT * FROM ngcp_external_link WHERE entity_type = 'lounge' AND
  entity_id = '<lounge id>'`.
- **Per row:**
  - the cross-reference state in Odoo (saved / pending + Retry);
  - an "Open in Odoo" link: `<odoo>/odoo/<model>/<id>`, a URL format checked against Odoo 19's web router.
- **Under the table:** what each role means (`product_location`, `stock_location`, `owner`, per the target model §3.1),
  marking those with no row yet.

The contact picker stays below the section ("Change the Odoo contact"). `GET /api/uc-s-60/lounges` now adds
`odoo_links` per lounge (full `ngcp_external_link` rows) and `odoo_base_url` (the URL only, never the key).

## Step 5 — floor and room from the database

Per the screenshot "Having a lounge selected, it must enable the other fields. The fields need to be populated from
the content of the database". Yann's DB has floors ("Main"; Zürich City "Ground"/"Top") but no rooms yet, and step 5
showed a disabled Room ("no rooms defined") and a read-only Floor. It also used the lounge list loaded at step 2, so
floors and rooms defined later never appeared.

- **With a lounge selected, Floor and Room are enabled dropdowns:**
  - Floor comes from `ngcp_lounge_floor` (active), Room from `ngcp_lounge_room` (active).
  - Picking a floor narrows the rooms; picking a room sets the floor to the room's.
- **Read fresh from the database** (`GET /api/uc-s-60/selectable-lounges`) whenever a simulator or a lounge is picked,
  plus a "reload" link next to "Define floors & rooms".
- **A floor without a room is not kept:** the model keeps only the room, and the floor is the room's (decision 4).
  Step 5 says so when a floor is picked without a room.

## Simulator colours — imported from Odoo, chosen from a table

Per "List the possible colors from Odoo, import them as well in a table to provide it for me to choose from" and
"update the md with that new table".

- **Odoo has no colour list:** `stock.lot.x_studio_color_1` is free text. Yann's export of 17 November (162 lots)
  holds 36 spellings, 28 lots without a colour, case duplicates and vague values.
- **New tab "Simulator colours"** (`#/uc-s-60/colours`), table `ngcp_simulator_colour`:
  - **"Import colours from Odoo"** reads every Simulators-category lot (any owner, active or retired), merges
    spellings that differ only by case, and proposes sticker colour and RAL code as the values most used with that
    colour. It only adds what is missing.
  - **Per colour:** edit name, sticker colour and RAL code; (de)activate; merge into another; add; delete (only if
    unused). It also shows how many Odoo simulators use it, under which spellings, and how many are in the NGCP fleet.
- **New table `ngcp_simulator_colour_alias`:** renaming or merging keeps the old spelling as an alias. A re-import
  then doesn't add it back, and step 5 still recognises Odoo's old text.
  - Renaming or merging also queues the Odoo colour write for every simulator using the colour (NGCP is the master).
- **Step 5:**
  - Simulator Color is now a dropdown of the active colours, showing sticker colour and code.
  - It proposes the colour whose name or alias matches Odoo's text, and says so when Odoo's text isn't in the list.
  - The backend refuses a colour not in the list (`colour_id`), and no longer seeds colours silently.
- **Endpoints:** `GET/POST /api/uc-s-60/colours`, `POST …/colours/import-from-odoo`, `PUT/DELETE …/colours/{id}`,
  `POST …/colours/{id}/merge-into/{targetId}`.
- **Verified against the mock:**
  - import (6 colours from 11 lots, case merges, most-used code kept);
  - re-import adds nothing;
  - unknown colour refused;
  - rename and merge re-sent to Odoo;
  - aliases prevent re-adding and still drive the proposal;
  - deleting a used colour refused;
  - UI with no console errors.
- **`UC-S-60 - Target Data Model.md` → revision 4:** §3.9 with both tables, diagram, §2 table, §5 proposal rule, §6
  colour row.

## Colours — sticker colour and colour code imported for existing colours too

Per "import the stickers colors as well as the color code from Odoo". Yann's 32 colours all had an empty sticker
colour and code. The previous version had seeded the names silently at step 2, and the import only added missing
colours, so it never touched them. Odoo has both values on 61 of the 162 lots.

- **The import now fills an existing colour's empty sticker colour and code** with the value most used in Odoo for
  that colour (matched by name or alias, case-insensitive).
- **NGCP edits are kept:** a value already set in NGCP is not overwritten, and a different Odoo value is reported
  ("Different in Odoo, NGCP value kept").
- **The import summary now lists:** what was filled, which colours have several codes in Odoo and which one was kept,
  and which colours have no sticker colour or code on any Odoo simulator.
- **Verified against the mock:**
  - existing colours filled;
  - an NGCP-set code kept and reported;
  - a re-run fills nothing more.
- **Expected on Yann's Odoo:** 15 colours get values; 17 have none in Odoo.
- **Target data model §3.9:** import rules updated.
