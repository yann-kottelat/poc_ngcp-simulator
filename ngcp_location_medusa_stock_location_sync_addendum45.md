# Addendum 45 — Mixed-cart test: "Deliver at home" vs "Redeem in lounge" (2026-08-27)

## What you asked for
"Please modify the cart to test the mixed cart way. I mean look at the case in the docs. For nam a
simple checkbox to mark the items to be delivered at home vs the one redeemed in a lounge. Pay at lounge
will fiscalize that part with tcPOS and the 'at home' part will be fiscalized by a fiscalization software
simulator (build a very easy one on which we can simply set a tax percentage)."

"The case in the docs" is `commerce_architecture.md` §5d, "Mixed cart checkout — shipped merch + on-site
experience together" — the real, full production design for this split (Adyen split-capture or two
Adyen payments, dual Avalara posting addressed by two different jurisdictions, Odoo, "never merge the
two fiscal legs"). What's built here is a deliberately small **test harness for that same split
mechanism** — which items get fiscalized by which system, in one checkout action, never merged — using
this app's existing ticket cart as the vehicle, not a rebuild of that doc's full Adyen/Avalara/Odoo
machinery. Said plainly so it's not mistaken for the real thing: every item in this cart is still a Hapio
experience ticket (this app has never had a shippable-merch/Medusa-shipping flow) — the checkbox is a
test toggle on top of that, not a real "ship this physical item home" feature.

## What's new

**Per-item checkbox, in the Cart sidebar.** Each line item now has a "Deliver at home" checkbox under it
— unticked (default) is "Redeem in lounge", exactly today's existing behavior. Ticking it flags that one
line item as the home-delivery leg. The two legs can be mixed freely in one cart.

**"Pay at lounge" now runs up to two independent legs, never merged**, mirroring §5d's own "correlate,
don't merge — two independent... fiscal records" rule:
- **Lounge leg** (items left unticked) — unchanged: WOND `createOrder` + `confirmOrder(operation=S)`,
  scoped to just those items. If the cart has zero lounge items this leg is skipped entirely — WOND isn't
  even required to be configured in that case.
- **Home leg** (ticked items) — fiscalized by a new, genuinely simple simulator (`lib/fiscalSimulator.js`):
  pick a flat tax percentage in the sidebar, it computes net/tax/gross off the item(s)' own Medusa price
  and returns a fake "fiscal receipt" (an id, a timestamp, the three numbers). Nothing is sent anywhere —
  it's local math only, which is exactly what was asked for ("a very easy one on which we can simply set
  a tax percentage").

Both legs show their own totals live in the sidebar (the lounge totals from WOND's `calculateOrder`, the
home total recomputed instantly from the tax-rate field — no round trip needed since it's pure math), and
both produce their own separate confirmation line after checkout — a WOND order guid for the lounge leg,
a simulated fiscal receipt id for the home leg. A cart that's 100% one type behaves exactly as it always
did; only a genuinely mixed cart exercises both paths at once.

## How it's built
- `lib/cart.js` — line items now carry one more metadata field, `ngcp_fulfillment` (`'lounge'` default or
  `'home'`), via `buildLineItemMetadata`/`parseLineItemMetadata`. New `splitCartByFulfillment(items)`
  helper. `cartSignature` now includes the fulfillment flag per line, so flipping the checkbox correctly
  invalidates a prior Validate (the split changed which system prices/fiscalizes that item). `buildWondItemList`
  and `cartExperienceDate` were widened to accept either a full cart or a plain items array, so they can
  be called against just the lounge-leg subset.
- `lib/cart.js` also gets **`msUpdateLineItem`** — a new Medusa Store API call (`POST
  /store/carts/{id}/line-items/{id}` with `{ metadata }`), needed because until now this app only ever
  added or removed line items, never edited one in place. Built on the same convention
  `msUpdateCartMetadata` already uses successfully for cart-level metadata — but this exact per-line-item
  variant hasn't been exercised against a real deployment yet, same "fails loud, not silently" posture as
  every other new Medusa/WOND shape in this project. If toggling the checkbox errors, this is the first
  place to look.
- `lib/fiscalSimulator.js` (new file) — `simulateFiscalization(items, taxPercent)`, `homeCartSubtotal`,
  `DEFAULT_FISCAL_TAX_PERCENT` (20). Reads each home-leg item's `unit_price × quantity` (the price Medusa
  itself already resolved when the ticket was added to the cart) as the net amount.
- `lib/useCart.js` — `validate` and `payAtLounge` both now split the cart via `splitCartByFulfillment`
  before doing anything else; new `setItemFulfillment(lineItemId, fulfillment)` persists the checkbox via
  `msUpdateLineItem` and invalidates the current Validate/checkout state. `payAtLounge`'s result shape
  changed from a single `guid` to `{ lounge: {guid} | null, home: {fiscalId, ...} | null }` — if you had
  anything reading `checkout.guid` elsewhere, it's now `checkout.lounge?.guid`.
- `components/CartSidebar.jsx` — the checkbox itself, a "Home-delivery leg — fiscalization simulator"
  panel (tax-percent input + live net/tax/gross preview), the lounge WOND panel relabeled and now only
  shown when the cart actually has lounge items, and a two-line success message after checkout instead of
  one.

## What this deliberately does NOT do
No Adyen split/two-payment logic, no Avalara posting, no Odoo, no real ship-to address, no real merch
product — all real §5d concerns, all out of scope for what was asked ("build a very easy one"). If this
test harness proves the split UX is right and you want the real production version next, §5d is the doc
to build from — it spells out the payment-split decision, the reconciliation policy, and the
operation=S-until-arrival timing this simplified version skips entirely.

## Verification
- `npm run build` (frontend) — clean.
- Not tested live: `msUpdateLineItem` (brand new Medusa call, see above) and the whole mixed-cart flow
  end to end — please tick "Deliver at home" on one ticket in an otherwise normal cart, Validate, and Pay
  at lounge, and confirm both a WOND order and a simulated receipt come back correctly, before relying on
  this beyond testing.
