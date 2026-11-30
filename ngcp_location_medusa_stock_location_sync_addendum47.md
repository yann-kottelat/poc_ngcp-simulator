# Addendum 47 — Two real bugs fixed, from your log + screenshot (2026-08-27)

Your log line and screenshot pinned down both problems exactly — no more guessing. Both are fixed.

## Bug 1 — "Field 'quantity' is required" (the actual checkbox error)
Your log:
```
POST .../line-items/cali_01M10XHGBS1NB7NGMZJFAS6E17 → 400
{"type":"invalid_data","message":"Invalid request: Field 'quantity' is required"}
```
Confirmed live: Medusa v2's `POST /store/carts/{id}/line-items/{id}` is **not** a true partial-update
endpoint — unlike the cart-level metadata update this app already used successfully, this one requires
`quantity` in every request body, even one that's only changing `metadata`. Addendum 45's
`msUpdateLineItem` only sent `{ metadata }`, so every single "Deliver at home" tick failed with exactly
this 400.

**Fix:** `msUpdateLineItem` (`lib/cart.js`) now takes `{ quantity, metadata }` and always sends both.
`setItemFulfillment` (`lib/useCart.js`) reads the line item's own current `quantity` and passes it back
unchanged — this call is still only ever for editing metadata, never for resizing a line, so nothing
about "how many" can drift from this.

## Bug 2 — "Loading linked products…" never resolves
Your screenshot showed the new product combobox stuck on "Loading linked products…" indefinitely. This
one was a real React bug in `CartSidebar.jsx`'s load-once effect (Addendum 46), not a network/backend
issue: the effect both set `productsStatus` to `'loading'` AND listed `productsStatus` in its own
dependency array. Setting state the effect itself depends on makes React tear the effect down (firing its
cleanup — `cancelled = true`) and re-run it immediately, before the in-flight Kumo/Medusa fetch ever
resolves. The new run bails out instantly (status is no longer `'idle'`), but the *original* fetch's own
`cancelled` check now also trips once it finally resolves — so `setProductsStatus('ready')` (or `'error'`)
never fires, and the sidebar is stuck showing "Loading…" forever, regardless of whether the fetch itself
actually succeeded.

**Fix:** the "have I already started loading" guard is now a `useRef` (set outside React's render/state
cycle) instead of state, and `productsStatus` was dropped from the effect's dependency array. The effect
now only reconsiders running when something that actually determines *whether* it should run changes
(the cart going non-empty, Kumo sign-in, `proxyCall` identity) — never because of its own status updates.

## Verification
- `npm run build` (frontend) — clean.
- Both fixes are grounded directly in your log/screenshot, not fresh guesses — but neither has been
  re-tested against your live deployment yet. Please retry: tick "Deliver at home" on a ticket (should
  save with no error now), and open a cart with a ticket already in it (the combobox should resolve to
  either a populated list or a real "could not load"/"no products linked" message, never stay stuck on
  "Loading…").
