# Addendum 46 — Add a stand-alone product to the cart (2026-08-27)

## What you asked for
"Please enable me to as well book a specific other product from a combobox to put on my cart (from the
list of available products (that are linked between medusa and tcPOS)." Plus, mid-turn: "Quantity is
known by the number of tickets this cart line held."

## What's new
The Cart sidebar now has an **"Add another product"** combobox, listed right under the ticket line
items. It lists every tcPOS Article already linked to a Medusa product/variant (the same
`ngcp_article_medusa_link` ledger the Manage Articles tab writes to) — **minus** any Article that's also
paired to a Hapio Service, since those are bookable tickets and already go through the Hapio Ticket
Booking tab; this combobox is specifically for everything else you've linked (a souvenir, a drink, an
add-on — anything sold as a plain product rather than a booked experience).

Picking one and hitting "Add" adds it as its own line item, with quantity **set automatically to the
number of tickets already in the cart** — per your instruction, there's no quantity field to type into;
it's always "one of this per ticket." It shows up in the item list exactly like a ticket line (including
its own "Deliver at home" checkbox from Addendum 45 — nothing about it is special-cased there), and its
Kumo article id feeds into WOND's `itemList` / the fiscal simulator exactly the same way a ticket's does.

**One deliberate limitation, said plainly:** this only works once the cart already holds at least one
real ticket. A ticket resolves the cart's Shop/Medusa-Region via `HapioTicketBookingPage.jsx`'s own
Location lookup; a plain tcPOS Article has no such Location to resolve one from, so this reuses whatever
Shop/Region the cart's first ticket already established rather than trying to re-derive it independently.
Add a ticket first, then add other products alongside it — the combobox stays hidden/disabled until then,
with a note explaining why.

## How it's built
- `lib/cart.js` — new `cartTicketQuantity(items)`: sums `quantity` across every line item that holds a
  real Hapio booking (so a previously-added stand-alone product doesn't itself inflate the count of a
  second one), falling back to 1 only if that sum is somehow 0.
- `lib/useCart.js` — new `addProduct({ kumoArticleId, medusaVariantId })`. Refuses to run on an empty
  cart (see the limitation above) or a link missing a Medusa variant. Otherwise mirrors `addTicket`'s own
  shape: builds line-item metadata (empty `hapioBookingIds`/`startsAt`/`endsAt` — this item has none),
  calls the same `msAddLineItem`, restarts the 60s hold countdown, and guards against the same
  "countdown expired mid-flight" race `addTicket` already guards against.
- `components/CartSidebar.jsx` — the combobox itself. Loads its option list lazily (once the cart goes
  from empty to non-empty, not on every render) from `ngcpListArticleMedusaLinks()` (existing API call,
  unchanged) plus a live Kumo Articles fetch (`fetchKumoEntities`, same helper/pattern
  `ArticlesManagerPage.jsx` already uses) to resolve each linked Article's display name. Needed two new
  props from `AppRoot.jsx` it didn't have before — `proxyCall`/`kumoSignedIn` — since resolving Article
  names requires a live Kumo call the sidebar never needed to make until now.

## On the checkbox error you hit
You reported an error ticking "Deliver at home" but the exact message didn't come through in your
message — **could you paste the actual error text or a screenshot?** I went back through
`setItemFulfillment`/`msUpdateLineItem` (Addendum 45) and the wiring looks right end to end (the backend's
Medusa Store proxy already allows POST to any `/store/...` path, `cartApi.setItemFulfillment` is passed
through to `CartSidebar` correctly), but I flagged `msUpdateLineItem` as the one genuinely untested call
in that addendum — the most likely explanation is that Medusa's real Store API returns the updated line
item (or cart) under a key other than `cart`/`parent` for this specific endpoint, which I can only
pin down from what your deployment actually sends back. With the exact error text (or the Activity log
line for that call) I can fix the real cause directly instead of guessing further.

## Verification
- `npm run build` (frontend) — clean.
- Not tested live: `addProduct`/the combobox end to end, same "first use of this exact shape" caveat as
  every other new WOND/Medusa call in this project. Please also send over the "Deliver at home" error so
  Addendum 45's own open item gets closed out.
