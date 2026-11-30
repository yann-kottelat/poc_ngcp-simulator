# Addendum 37 — Fixed: Region link missed for sub-regions (state/province Regions) (2026-08-26)

## What you reported
Still "isn't linked to a Medusa Region" for Region 3 (Location 3/Manno) after Addendum 36 — with the
Hierarchy view showing "Region 100 Ticino" nested under "Region 10 Switzerland" as proof it's genuinely
set up.

## Root cause
That hierarchy screenshot was the key clue: **Ticino is a sub-region** (a state/province Region nested
under the top-level "Switzerland" Region via `OwnerRegionId`) — this was built through the full,
step-by-step Wizard (`App.jsx`), not Quick Create. Addendum 36's fix looked for a Country ledger record
whose own top-level `kumo_region_id` equals the Region id in question — but the Wizard doesn't give a
sub-region its own Country record at all. It stores sub-regions **nested inside their parent's** record,
as `sub_regions: [{ kumo_region_id, code, description, province_code }, ...]` (confirmed straight from
`App.jsx`'s own consolidated ledger-write effect and its restore-on-reload logic). So the Switzerland
Country record's top-level `kumo_region_id` is 10 (Switzerland itself); Ticino's id (3) only appears
nested inside that same record's `sub_regions` array — and a sub-region never gets its own
`medusa_region_id` at all, since Medusa Regions are per-country, not per-province; it's meant to use its
parent's.

Addendum 36's lookup only checked the top level, so a Location under a sub-region (exactly your Location
3/Manno-under-Ticino-under-Switzerland case) still came back "not linked," even though the actual link
was sitting right there, one level deeper.

## The fix
`useCart.js`'s Region resolution now checks two places in the Countries ledger, in order: (1) a direct
top-level `kumo_region_id` match (unchanged from Addendum 36 — covers a Region that IS itself a
top-level/Quick-Create Region), and (2) each Country record's nested `sub_regions[]` array for a matching
`kumo_region_id` — and when found there, uses that **parent** Country's `medusa_region_id` (since the
sub-region doesn't carry its own). Only if neither matches does it fall back to the old, now-dead
`region-medusa-links` ledger from Addendum 36.

## Verification
- `npm run build` — clean.
- Traced directly from `App.jsx`'s own source: the consolidated persist effect (`sub_regions:
  subRegions.map(...)`) and the restore-on-reload effect (`latest.sub_regions.map(...)`) both confirm
  this nested shape and that sub-regions never carry their own `medusa_region_id`.
- Please retest Location 3/Manno once more — this should now resolve fully (Shop, and both the top-level
  and sub-region Medusa-link cases). If it still doesn't work, the next thing worth checking is whether
  Switzerland's own Country record genuinely has a `medusa_region_id` set at all (i.e., whether the
  Medusa structure step actually completed when this was built) — that's a data question, not a code one,
  and I have no way to inspect your live ledger to check it myself.
