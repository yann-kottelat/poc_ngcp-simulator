# Addendum 39 — Fixed: cart-add silently lost the Hapio booking id (2026-08-26)

## What you reported
An Activity-log entry for `POST /store/carts/.../line-items` showing `"ngcp_hapio_booking_ids":""` in the
request body (empty), and a 500 "unknown_error" from Medusa on that same call.

## The confirmed bug (fixed)
`HapioTicketBookingPage.jsx`'s `handleConfirmBooking` read the newly-created Hapio booking's id as
`result.data?.data?.id` with no fallback — every OTHER single-entity read of a Hapio POST response in
this app (`HapioResourcesManagerPage.jsx`, `HapioSchedulesManagerPage.jsx`, `HapioConnectionPanel.jsx`)
falls back to the bare `result.data` when the response isn't double-nested under `data.data`. This one
didn't, so if your Hapio deployment/API version returns the created booking un-enveloped, `bookingId` came
back `undefined` for every booking — even though it still counted as a success — and the `.filter(Boolean)`
right after silently dropped it, so `onAddToCart` got called with an EMPTY `hapioBookingIds`. That's
exactly what your log shows. Fixed with the same fallback (`result.data?.data?.id ?? result.data?.id`)
every other page already uses.

This was a real bug, but it's very unlikely to be *why* the line-item add itself 500'd — an empty string
in `metadata` wouldn't crash Medusa's own line-item logic. It does matter on its own though: with
`hapioBookingIds` empty, the cart's 1-minute-expiry logic would have had no booking id to delete, so a
released hold would never have actually freed the Hapio booking back to availability. Worth retesting
specifically to confirm booking ids now show up correctly in the cart line item's metadata.

## About the 500 itself — not yet fixed, needs your input
This one is genuinely not something I can fix blind — it comes from inside Medusa's own server, and the
generic `{"code":"unknown_error", "message":"An unknown error occurred."}` response has no detail your
client-side Activity log can surface; only Medusa's own server-side log has the real stack trace. I
searched for this exact error pattern and it's a well-documented Medusa v2 issue class — by far the most
common cause of a 500 (sometimes phrased as "Variants with IDs ... do not have a price", sometimes a bare
"unknown_error") on adding a line item is: **the product variant has no price set for the cart's Region's
currency.** Worth checking, in order:
1. What Region/currency the cart (`cart_01M0ZEJRN608S4JJB3X5R8GHQM`) actually resolved to — should now be
   correct after Addendum 38's live Region-matching fix, but worth confirming in Medusa Admin.
2. Whether the product variant (`variant_01M0VVAJ123KKWK7EWYDA3431A`, from tcPOS Article 97) has a price
   set for that specific currency — via the Manage Articles tab's price grid, or directly in Medusa Admin.
3. Medusa's own server-side logs for the real stack trace behind "unknown_error" — the client response
   genuinely doesn't carry more detail than what you already pasted.

If the price is the issue, adding one for that currency on the Article/variant should resolve it with no
code change needed. If it's something else, the server log will say what — happy to keep digging once you
can share more of it.

## Verification
- `npm run build` — clean.
- The booking-id fix is a direct, mechanical match to the pattern already used elsewhere in this codebase
  (not a guess) — confirmed by grepping every other Hapio single-entity read in this app.
- The 500 diagnosis is grounded in real Medusa GitHub issues (medusajs/medusa#11952, #5132, #7659, #11974
  — all the same "no price for this variant/region/currency" or "invalid/unlinked variant" failure shape),
  not speculation, but I have no way to confirm it's the actual cause here without your server logs or a
  check of the variant's prices.
