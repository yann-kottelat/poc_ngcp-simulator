# Addendum 36 — Fixed: "Region isn't linked to Medusa" when it genuinely is (2026-08-26)

## What you reported
The cart said "tcPOS Region 3 (for Location 3) isn't linked to a Medusa Region yet — link it on the
'Manage Regions' tab first," and told me it actually is linked.

## Root cause
Another real bug, not a data problem — this time the Region→Medusa lookup was checking the **wrong
ledger**. There are two, and only one of them is actually live:

- `ngcp_region_medusa_link` (`ngcpListRegionMedusaLinks`) — this backed a per-Region "Create in Medusa"
  flag on the old Manage Regions page. That feature was **removed on 2026-08-23** (confirmed straight
  from `RegionsManagerPage.jsx`'s own header comment: *"The ledger endpoints (ngcpListRegionMedusaLinks
  etc.) ... are left in the backend, unused by any page now"*) — nothing writes to it any more.
- `ngcp_country` (`ngcpListCountries`) — the ledger the **Quick Create** flow actually writes to, every
  time a Region is walked through it. Each Country record carries `kumo_region_id` *and*
  `medusa_region_id` together (set in the same step, in `QuickCreatePage.jsx`).

Your Region 3 was linked the normal way (through Quick Create), so it was sitting correctly in the
Countries ledger the whole time — `useCart.js` was just looking in the other one, which nothing has
written to since before this feature existed.

## The fix
`useCart.js`'s Region resolution now checks `ngcpListCountries()` first (matching on `kumo_region_id`,
reading `medusa_region_id` off the match), and only falls back to the old `region-medusa-links` ledger if
nothing's found there — kept only in case an older deployment used the since-removed per-Region flag to
link a non-top-level (state/province) Region, which the Countries ledger doesn't cover.

## Verification
- `npm run build` — clean.
- Traced this directly from source: `QuickCreatePage.jsx`'s ledger-write step (`ngcpUpsertCountry`, the
  fields it sets) and `RegionsManagerPage.jsx`'s own comment confirming the other ledger's feature was
  removed — not inferred.
- Please retest the full add-to-cart flow for Location 3/Manno again — Shop selection (Addendum 35) and
  Region resolution should both be correct now, so a ticket should make it all the way into the Medusa
  cart. If anything past this point still doesn't look right (cart contents, Validate/calculateOrder,
  Pay at lounge), that's genuinely unverified territory — please share what you see.
