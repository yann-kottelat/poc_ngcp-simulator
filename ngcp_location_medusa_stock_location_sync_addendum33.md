# Addendum 33 — Cart Shop/Region lookup: fixed to use live tcPOS data, not the Lounges ledger (2026-08-26)

## What you reported
Screenshots from live testing: adding a ticket to the cart for Location 3 ("Manno") failed with
`✘ No Shop found under tcPOS Location 3 in the Lounges ledger.` — even though Location 3 was correctly
linked to both a Medusa Stock Location and a Hapio Location, and the "Manage Shops (tcPOS)" tab showed a
real Shop already existed for it in tcPOS.

## Root cause
Addendum 32's `checkout-context` backend endpoint resolved a ticket's tcPOS Shop (and Region) by reading
this app's own "Lounges" ledger (`store.Lounges`, backing `/api/ngcp/lounges`) — but that ledger is
populated **only** by the step-by-step Wizard's Quick Create flow (`LoungesStep.jsx`). A Shop created
directly on the "Manage Shops (tcPOS)" tab (`ShopsManagerPage.jsx`, the normal, non-Wizard path — and
almost certainly how your Location-3 Shop was created) talks straight to live Kumo and never writes
anything into that ledger. So the ledger was simply missing your Shop, and the lookup failed even though
the Shop genuinely exists. This was a real gap in what shipped, not anything wrong with your setup — the
Location↔Medusa/Hapio link and the tcPOS data underneath it were both fine, as your screenshots showed.

## The fix
- **Backend** (`/api/ngcp/checkout-context`): no longer tries to resolve Shop/Region at all. It now only
  resolves and returns `kumo_location_id`, `kumo_article_id`, `medusa_product_id`, `medusa_variant_id` —
  the parts that genuinely only live in this app's own linking tables.
- **Frontend** (`lib/useCart.js`'s `addTicket`): now resolves the Shop and Region live from tcPOS itself,
  the same way every other Kumo-backed page in this app already does (`proxyCall`/`fetchKumoEntities`):
  1. `GET /api/erp/1.0/Locations/{kumo_location_id}` → reads `RegionId`.
  2. `GET /api/erp/1.0/Shops` (paginated, via the existing `fetchKumoEntities` helper) → filtered
     client-side by `LocationId === kumo_location_id`. If none match, the error now says "No Shop found
     under tcPOS Location X — create one on the Manage Shops (tcPOS) tab first," reflecting the true,
     live state of tcPOS rather than this app's own local bookkeeping.
  3. The matched Region id is looked up against `/api/ngcp/region-medusa-links` (already-existing data —
     the same links the Manage Regions tab manages) to get the Medusa Region id the new cart needs.
  4. If tcPOS isn't signed in when this runs, the cart now says so plainly ("Sign in to tcPOS in
     'Connection settings' first...") instead of failing with a confusing ledger-lookup error.
- `useCart`'s hook signature grew two new params, `proxyCall` and `kumoSignedIn` — both already existed
  as local state in `AppRoot.jsx`; only the `useCart({...})` call site there needed updating to pass them
  through, mirroring how every other page already receives them.

## What did NOT change
Everything else from Addendum 32 — the countdown, the Medusa Store cart plumbing, WOND
calculateOrder/createOrder/confirmOrder, the "Pay at lounge" flow, the Hapio temporary-booking handling —
is untouched. This fix only touches how the cart discovers which tcPOS Shop/Region a ticket belongs to.

## Correcting Addendum 32
Addendum 32's "What's unconfirmed" list included: *"One tcPOS Location → one active Shop, assumed —
`checkout-context` picks the first active one."* That line is now **out of date** in one respect: the
picking-the-first-match assumption itself is unchanged and still applies, but it now happens against the
live, authoritative list of Shops in tcPOS (via `GET /api/erp/1.0/Shops`), not the incomplete local
Lounges ledger. The assumption to revisit is the same as before (a Location with more than one Shop —
this app still just picks the first match) — only the data source underneath it changed.

## Verification
- `npm run build` (frontend) — clean.
- **No `dotnet` SDK in this sandbox** (unchanged from Addendum 32) — the backend
  `checkout-context` simplification was re-read carefully by hand but not compiled. It's a strict
  reduction (removing code, not adding any), so the risk profile here is lower than Addendum 32's
  original backend changes, but please still run `dotnet build` before relying on it.
- Not yet exercised against your real Location 3 / Manno Shop — please retest that exact case (add a
  ticket for a Hapio service linked to Location 3) and let me know if the Shop now resolves correctly.
