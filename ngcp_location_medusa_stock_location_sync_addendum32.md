# Addendum 32 — Hapio ticket → Medusa cart (sidebar, 1-min hold) → WOND checkout (2026-08-26)

## Request
"At the end of the hapio ticket booking, I would like to add the ticket in a Medusa cart. I want the
medusa cart to show on the side. The slot will be set as temporary as soon as it is moving to the cart.
The cart will have a 1min countdown (restarted when another item is added in the cart). If the countdown
reaches 0, the temporary hold is lost and the slot become available for someone else again. The cart
will have a validate button wich will send the calculate to tcPOS through WOND. WOND will answer and the
Medusa cart will then show the taxes. There will be another button 'Pay at lounge'. When clicking the
slot(s) will be set as confirmed in Hapio. They system will also sent the order to tcPOS through WOND."

Clarifying answers you gave: (a) WOND details — "Look at the WOND documentation in the folder" → found
and read in full: `wond_api_reference.md` in your `NextGen  Claude` folder, a 549-line reference
compiled from the real tcPOS WOND protocol PDF v1.150; (b) Medusa cart type — "the real Store API cart";
(c) Hapio hold mechanism — "Temporary booking" (a real Hapio booking, created on add-to-cart, deleted on
expiry — Hapio itself has no native temporary/pending status, confirmed against the installed widget's
own TypeScript types).

## What was built
- **A persistent cart sidebar** (`CartSidebar.jsx`), floating on the right edge of every non-wizard page
  (not tied to one tab) — collapsed to a small "🛒 Cart" tab when empty, auto-expanded once something's
  in it. Shows each held ticket, a live "Hold expires in M:SS" countdown, Validate, an optional WOND
  customer id field, and Pay at lounge.
- **A real Medusa Store API cart** — the first Store API code anywhere in this app (everything before
  this was Admin API/JWT only). A new, separate credential ("Store publishable API key") was added to
  the Medusa connection panel, since the Store API authenticates with a static `x-publishable-api-key`
  header, not the admin JWT. Backed by a new, narrowly-scoped backend proxy (`/api/medusa-store/proxy`,
  `/store/...` paths only).
- **The "temporary hold"** — the Hapio Ticket Booking tab's "Confirm" button is now "Add N ticket(s) to
  cart": it still creates one real Hapio booking per resource exactly as before, tags each with
  `metadata.ngcp_cart_hold: 'true'`, then hands their ids to the cart. The cart's own countdown is what
  decides whether that booking stays (checked out) or gets deleted (expired) — Hapio itself never sees
  "temporary" as a concept, only this app's own bookkeeping does.
- **The 1-minute countdown** — restarts on every add (never on remove/validate), tracked client-side and
  mirrored into `localStorage` so a page reload resumes an in-progress hold (or immediately releases it
  if it already expired while the tab was closed). On expiry: every held Hapio booking is deleted and
  every Medusa cart line item is removed — if any of those deletes genuinely fails (not just "already
  gone"), the sidebar says so explicitly with the stuck booking id(s) rather than silently claiming the
  slot is free again.
- **Validate → WOND `calculateOrder`** — the cart's articles/quantities become WOND's `itemList[]`;
  nothing is saved on WOND's side, the response is shown as taxes/totals (plus the full raw response,
  since WOND's own documentation doesn't give exact field names for the response — see "What's
  unconfirmed" below).
- **Pay at lounge → WOND `createOrder` + `confirmOrder(operation=S)`** — `operation=S` saves the order as
  "Ordered" (closeable/payable later from a real till), never `operation=T` (which would close it as
  already paid — there's no online payment step anywhere in this feature). On success, each held Hapio
  booking is (best-effort) re-tagged `ngcp_booking_state: 'confirmed'` and the Medusa cart is emptied —
  the sale's system of record is the WOND order, not the Medusa cart, which is scaffolding only.
- **A new backend lookup, `GET /api/ngcp/checkout-context`** — resolves a Hapio Location+Service pair to
  everything WOND/Medusa need in one call (tcPOS Article id, Medusa product/variant id, tcPOS Shop id,
  Medusa Region id), chaining through `ngcp_location_link`, `ngcp_article_medusa_link`, the Lounges
  ledger and `RegionMedusaLinks` — each already existed, nothing new needed linking on your side beyond
  what the Articles/Locations/Regions tabs already ask for.
- **`wondAllowedMethods` expanded** (`login`, `calculateOrder`, `createOrder`, `confirmOrder`) — this
  app's first use of WOND's write-capable methods; everything before this was hard-locked read-only.
  Optional WOND operator username/password fields were added to fetch the session token
  `createOrder`/`confirmOrder` need (§5.3 of the reference doc) — leave them blank and Pay at lounge just
  shows a clear "not configured" message.

## What still works exactly as before
Every other Hapio/Medusa/WOND/Kumo tab is untouched. If the Store publishable key isn't configured, the
cart sidebar simply doesn't render, and the Hapio Ticket Booking tab's Confirm button falls all the way
back to its OLD behavior (Hapio bookings ARE the final result, no cart/countdown/WOND involved) — this is
the one deliberate behavior change worth flagging plainly: **the button used to always be a final
booking; now it's "add to cart" whenever a cart is configured.**

## What's confirmed vs. inferred — please verify live before relying on this
- **No `dotnet` SDK exists in the sandbox this was built in** (no network path to install one either) —
  every backend C# change (the checkout-context endpoint, the Medusa Store proxy, the allow-list/
  connection-default edits) was written and carefully re-read by hand, and reviewed a second time by an
  independent pass, but **could not actually be compiled**. `npm run build` for the frontend ran clean,
  both before these fixes and after. Please run `dotnet build`/`dotnet run` on your end before relying on
  this — the same "safe to try, a real compiler error is the worst case" posture as everything else new
  here, just genuinely unverified this one time.
- **Medusa Store API cart/line-item shapes** (`POST /store/carts`, `.../line-items`, `DELETE .../line-
  items/:id`) are written to the best-documented Medusa v2 shape — this is the first Store API code in
  this codebase, never exercised against your real Medusa instance. A shape mismatch will surface as a
  clear HTTP error in the Activity log, not silent data loss.
- **WOND `createOrder`/`confirmOrder` field names** (`itemList[].article.id/.quantity`, `shopId`,
  `orderTypeId`, `token`, `guid`, `operation`) are exactly what `wond_api_reference.md` documents —
  genuinely unverified live, since this app never had write access to WOND before today.
- **`orderTypeId` defaults to `3` (TakeAway)** — WOND has no built-in type that's an exact fit for "buy a
  simulator-ride ticket online, pay/collect in person"; TakeAway was the closest documented fit. Change
  `WOND_ORDER_TYPE_ID` in `frontend/src/lib/cart.js` if your deployment has a better-fitting custom type.
- **`calculateOrder`'s response field names for totals/taxes are unconfirmed** — the protocol doc
  describes the response only as "the recomputed transaction: totals, applied discounts[] with sign,
  deposit min/max, timeslot," no exact field names. The sidebar tries a handful of likely names
  (`netTotal`/`total`/`vatTotal`/etc.) and always shows the full raw response underneath either way, so
  nothing is hidden if none of those guesses match.
- **No WOND customer id source exists anywhere upstream** — `createOrder`'s own documented required
  fields include `customerId`, but this feature has no customer-login step feeding one in from Hapio or
  Medusa. Left as an optional field in the cart sidebar for you to fill in per checkout if your
  deployment needs it, rather than silently guessing a value.
- **One tcPOS Location → one active Shop, assumed** — a Location can have more than one Shop in this
  app's own model; `checkout-context` picks the first active one. Revisit if a Location with multiple
  active Shops ever needs per-Shop attribution here.
- **No Medusa payment-collection/checkout-complete flow** — deliberately not used; the Medusa cart is
  cleared (not "completed") after Pay at lounge, since the actual sale is the WOND order, not a Medusa
  order.

## Verification
- `npm run build` — clean, before and after every fix below.
- Adversarial subagent review (backend C# read carefully by hand in lieu of a compiler, frontend logic
  reviewed for hook correctness/races/error handling): found and this fixed five real issues before
  delivery —
  1. `createOrder` was being sent with no WOND session token at all (it needs one just as much as
     `confirmOrder` — an earlier draft only wired the token into confirmOrder).
  2. A cached WOND token that had actually expired had no recovery path short of reloading the page —
     added a one-shot re-login-and-retry on WOND's "token expired" error code (13), for both
     `createOrder` and `confirmOrder`.
  3. A network hiccup during the cart-add step could throw uncaught, leaving the "Confirm" button stuck
     and the just-created Hapio booking(s) neither in the cart nor rolled back — now caught explicitly at
     both the point it could occur and the call site, so it always resolves to a normal success/failure
     result the existing rollback logic can act on.
  4. Releasing a cart on expiry silently treated every delete failure as "already gone" and always
     reported success regardless — now a genuine failure (not a 404) is tracked and surfaced by booking
     id, rather than claiming a slot is free again when it might not be.
  5. The 1-minute countdown firing while a ticket was still mid-add (network calls in flight) could add a
     Hapio booking + Medusa line item into a cart the countdown had just torn down, with nothing left
     tracking it — added an operation-token guard (the same pattern this codebase's own Hapio pages
     already use for stale-request races) so a superseded add rolls itself back instead.
- Everything else the review checked came back clean: the C# additions' symbol references, types, and
  SQL/LINQ all resolve correctly against the existing schema/records as far as manual review can confirm;
  the checkout-context lookup chain's int/string comparisons are internally consistent with how those
  ledgers already store values; the "cart not configured" fallback in HapioTicketBookingPage correctly
  preserves the old direct-booking behavior without attempting any rollback.
