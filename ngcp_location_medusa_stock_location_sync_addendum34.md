# Addendum 34 — Explicit Shop selection in the Hapio ticket booking flow (2026-08-26)

## Request
"in the hapio ticket booking, select the shop under the location if there is more than one shop (in the
flow). If there is only one shop under the location -> autoselect the single shop. Then use the selected
shop id for the booking flow."

## What changed
- **New step, "1b. tcPOS Shop"**, in `HapioTicketBookingPage.jsx` — appears as soon as a Location is
  picked (and only when the cart is configured; the plain-Hapio-booking fallback never touches
  tcPOS/WOND, so it doesn't need a Shop at all):
  - Resolves the tcPOS Location linked to the chosen Hapio Location (`ngcp_location_link`, via the
    existing `ngcpListLocationHapioLinks()` call), then the tcPOS Shops under it (`GET
    /api/erp/1.0/Shops`, fetched once for the whole account via `proxyCall`/`fetchKumoEntities` — the
    same pattern this page already uses for Resources — and filtered client-side by `LocationId`).
  - **Zero Shops** → blocks with "No Shop found under tcPOS Location X — create one on the Manage Shops
    (tcPOS) tab first," same message as before, now shown up front rather than only after clicking
    Confirm.
  - **Exactly one Shop** → auto-selected, shown as a confirmation line, no action needed.
  - **More than one Shop** → a dropdown, no default — the operator must pick one before "Add ... to cart"
    is enabled.
  - Not signed in to tcPOS → blocks with a clear "sign in first" message (this lookup needs a live
    tcPOS session, same as the rest of this app's Kumo-backed pages).
- **"Add N ticket(s) to cart" is now disabled** until a Shop is resolved (when the cart is configured) —
  previously this only surfaced as an error after tickets were already booked in Hapio, requiring a
  rollback. Now it's caught before any Hapio booking is even attempted.
- **`useCart.js`'s `addTicket` no longer resolves or picks a Shop at all.** As of Addendum 33 (earlier
  today) it queried live Kumo Shops itself and silently picked the first match under the Location; that
  "pick the first one" behavior is now retired entirely — the caller (this booking flow) always supplies
  an explicit `kumoShopId`, and `addTicket` just uses it (still resolving the Medusa Region live from
  Kumo itself, since Region isn't part of this UI step and follows the Location 1:1 regardless of Shop).
  A call without a `kumoShopId` now fails clearly rather than guessing.

## What did NOT change
Region resolution, the cart/countdown/WOND flow, and everything else from Addenda 32–33 are untouched —
this only changes *how* and *when* the Shop id is chosen, moving it earlier (into the booking flow, as an
explicit step) and out of `addTicket`'s own silent picking.

## Verification
- `npm run build` (frontend) — clean.
- Not yet exercised live against a Location with more than one Shop — please try that case (in addition
  to re-confirming the single-Shop auto-select case, e.g. Location 3/Manno again) and let me know if the
  dropdown and the resulting WOND order both look right.
