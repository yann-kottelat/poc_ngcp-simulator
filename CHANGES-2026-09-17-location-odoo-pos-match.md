# Manage Locations — match a tcPOS Location to an Odoo Point of Sale (2026-09-17)

Per: *"in manage location, I would like to match the Odoo POS to the other locations"*.

Two scope choices confirmed before any code: the counterpart is **`pos.config`** (not `stock.warehouse`,
not both), and the scope is **link an existing POS only** — nothing here writes to Odoo.

## Storage: the hub row, per the standing rule

No new table. `ngcp_location_link` — the row that already carries a tcPOS Location's
`medusa_stock_location_id` and `hapio_location_id` (BookingEngine) — gains **`odoo_pos_config_id`**.
One row per Location, every system's counterpart side by side, exactly as the Articles hub row works.

**A latent bug came out of this and is fixed.** Both existing DELETEs decided whether to keep the row by
checking *the one other column they knew about*. With a third column, unlinking Medusa on a row that
also carried an Odoo match would have deleted the whole row and silently dropped that match. Both now
call a shared `LocationLinkHasOtherAsync(connection, id, exceptColumn)`, which checks every other
column — and will keep working when a fourth system arrives.

## Endpoints

`GET/POST/DELETE /api/ngcp/location-odoo-links`, mirroring the two existing sets. POST is a true
**upsert**, unlike the Medusa/Hapio ones: this id is picked by hand, so re-pointing a Location at a
different POS must be one call rather than delete-then-create. DELETE is ledger-only — it forgets the
pairing and never touches the `pos.config`, which this app could not delete anyway (`unlink` is
allow-listed on no model).

## UI

- A new **Odoo POS** column in the Locations table, showing the matched POS's name (`(archived)` when it
  is), a bare `#id` if the id resolves to nothing, `—` when unmatched. The status row's colSpan went
  8 → 9 with it.
- In the expanded row, an **Odoo Point of Sale** picker next to the Medusa and Hapio blocks: a dropdown,
  an Unlink button, and — when the Location's Description exactly matches a POS name — a one-click
  **Match to "…" (same name)** suggestion. Name is the only comparable attribute between the two;
  a tcPOS Location's Code has no counterpart on a pos.config.
- **A POS already matched to another Location is not offered**, so one till cannot end up on two
  lounges. The currently matched one stays selectable on its own row.
- The POS list is read with `active_test: false` so an archived POS still resolves to a name — an
  existing link must stay readable.

## Modelling note, recorded deliberately

A tcPOS Location is a **venue** and can hold several Shops; a `pos.config` is **one till**. This column
therefore stores one POS per Location — the lounge's main till. If a venue ever needs several, this
becomes a join table and the column migrates into it; nothing else about the hub row changes.

## Verification

New `harness-locations.jsx` (19 checks) mounts the real page against stubbed Kumo/Medusa/BookingEngine/
Odoo and a stubbed `fetch` for the NGCP endpoints: the column and its values, the picker being populated
and excluding an already-matched POS, the archived marker, the same-name suggestion, the POST carrying
the right two ids, the DELETE on unlink, and that **no create/write/unlink ever reaches Odoo**.
POS Locations 46 and Companies 58 both re-run green. `Program.cs` brace/paren balance verified.
