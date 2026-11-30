// Medusa Store cart + WOND order wrappers for the Hapio-ticket → Medusa-cart → WOND-checkout feature
// (added 2026-08-26, per explicit instruction: "At the end of the hapio ticket booking, I would like
// to add the ticket in a Medusa cart... The cart will have a 1min countdown... a validate button wich
// will send the calculate to tcPOS through WOND... 'Pay at lounge'... sent the order to tcPOS through
// WOND."). Pure helper functions only (no React) — the stateful side (countdown, cart contents,
// validate/checkout status) lives in useCart.js, which calls these.
//
// Design choices worth flagging plainly (say if any of these don't match what you had in mind):
//  - "Temporary booking" (per your own clarifying answer) means the Hapio hold IS a real Hapio
//    booking, created the moment a ticket is added to the cart — Hapio has no native
//    temporary/pending-vs-confirmed booking status (confirmed by reading the installed
//    @hapio/hapio-ui-state-manager package's own TypeScript types — no `status` field exists on a
//    booking at all), so "temporary" here is purely this app's own bookkeeping: the booking's own
//    `metadata.ngcp_cart_hold` flag, and this cart's 60s countdown deciding whether that booking gets
//    deleted (expired) or left alone / re-flagged (paid at lounge). If Hapio's real API does track this
//    differently, this is the one place that would need to change.
//  - Which Hapio booking ids belong to which Medusa cart line item is tracked entirely via that line
//    item's own `metadata` (a comma-joined `ngcp_hapio_booking_ids` string) — no new backend table for
//    this app's own ledger was needed, since Medusa's Store cart already persists server-side and
//    survives a page reload on its own (see useCart.js's resume-on-load logic).
//  - The Medusa cart here is scaffolding, not the system of record for the sale — WOND/tcPOS is (see
//    wondCreateOrder/wondConfirmOrder below). After a successful "Pay at lounge", this app clears the
//    cart's line items rather than attempting Medusa's own payment-collection/checkout-complete flow,
//    which doesn't apply (no Medusa payment provider is ever involved in this feature).
//  - This is the FIRST Store API code anywhere in this codebase (everything before was Admin API only)
//    and the FIRST use anywhere of WOND's write-capable methods — every shape below is built to the
//    best-documented Medusa v2 Store API / WOND protocol v1.150 shape, but neither has been exercised
//    against a real deployment yet. Both fail loud (a real HTTP error surfaced verbatim) rather than
//    silently, so a shape mismatch will show up as a clear error to fix, not silent data loss — same
//    "safe to try live, easy to spot if wrong" posture as this session's earlier Hapio buffer-field work.

export const CART_HOLD_DURATION_MS = 60 * 1000; // "a 1min countdown", restarted on every add
export const CART_STORAGE_KEY = 'ngcp_cart_hold_v1'; // localStorage: { cartId, expiresAt }

// ASSUMPTION, flagged plainly: WOND's order-type enum (wond_api_reference.md §7) has no built-in type
// that's an exact match for "buy a simulator-ride ticket online, pay/collect in person" — the built-ins
// are DineIn/TakeAway/OrderAndDelivery/ScanAndPay, all food-ordering concepts. TakeAway (3) is the
// closest fit ("ordered remotely, collected/paid in person") and is what this app sends; change this
// constant if your WOND deployment has a custom order type that fits better (see getOrderTypes).
export const WOND_ORDER_TYPE_ID = 3;

function errorMessage(result) {
  return (result?.data && (result.data.message || result.data.error)) || `Request failed (HTTP ${result?.status ?? 0})`;
}

// --- Medusa Store cart -------------------------------------------------------------------------------

// Added 2026-08-26 (again, same day) — per explicit correction: "you need the Medusa region, not the
// tcPOS region. So the Medusa region is linked to the tcPOS Location. by looking at the Medusa entity
// attached to the Medusa location, you will be in the Medusa region." Medusa's own `Region` model has
// no field pointing AT a Stock Location — the actual, live link is via country: a Region owns a set of
// countries (`region.countries[].iso_2`), and a tcPOS Location's Region resolves to a country (walking
// up to a top-level Region if the Location's own Region is a state/province sub-region — see
// resolveIso2ForKumoRegion in useCart.js). This is the Store API's public region list (no admin JWT
// needed — same publishable-key auth as the cart itself), used here instead of this app's own Region↔
// Medusa ledger bookkeeping (Addenda 36/37 found that ledger fragile/inconsistent for sub-regions) —
// querying Medusa directly for "which Region contains this country" is authoritative by construction.
// `fields=*countries` is Medusa v2's syntax for expanding a list relation that isn't returned by
// default — genuinely unverified against a real Store API response (first call this app makes to
// `/store/regions`), same "fails loud, not silently" posture as everything else new in this feature.
export async function msListRegions(medusaStoreCallCtx) {
  const result = await medusaStoreCallCtx('GET', '/store/regions?limit=100&fields=id,name,currency_code,*countries');
  if (!result.ok) throw new Error(errorMessage(result));
  return Array.isArray(result.data?.regions) ? result.data.regions : [];
}

export async function msCreateCart(medusaStoreCallCtx, { regionId }) {
  const result = await medusaStoreCallCtx('POST', '/store/carts', { region_id: regionId });
  if (!result.ok) throw new Error(errorMessage(result));
  return result.data?.cart;
}

// Returns null (not a throw) on a failed fetch — a remembered cart id from a previous session having
// since been deleted/expired server-side is an expected, non-fatal case (see useCart.js's resume logic).
export async function msGetCart(medusaStoreCallCtx, cartId) {
  const result = await medusaStoreCallCtx('GET', `/store/carts/${encodeURIComponent(cartId)}`);
  if (!result.ok) return null;
  return result.data?.cart ?? null;
}

export async function msUpdateCartMetadata(medusaStoreCallCtx, cartId, metadata) {
  const result = await medusaStoreCallCtx('POST', `/store/carts/${encodeURIComponent(cartId)}`, { metadata });
  if (!result.ok) throw new Error(errorMessage(result));
  return result.data?.cart;
}

export async function msAddLineItem(medusaStoreCallCtx, cartId, { variantId, quantity, metadata }) {
  const result = await medusaStoreCallCtx('POST', `/store/carts/${encodeURIComponent(cartId)}/line-items`, {
    variant_id: variantId, quantity, metadata,
  });
  if (!result.ok) throw new Error(errorMessage(result));
  return result.data?.cart;
}

// Medusa v2's Store API returns the updated cart under `parent` on a line-item delete (not `cart`) in
// most documented examples — read both defensively rather than assume one, same "don't assume, verify
// live" posture as the rest of this file.
export async function msRemoveLineItem(medusaStoreCallCtx, cartId, lineItemId) {
  const result = await medusaStoreCallCtx('DELETE', `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineItemId)}`);
  if (!result.ok) throw new Error(errorMessage(result));
  return result.data?.parent ?? result.data?.cart ?? null;
}

// Added for the mixed-cart test (2026-08-27, per explicit instruction — see FULFILLMENT_* below) — the
// first line-item UPDATE this app makes (add/remove existed, a metadata-only edit on an existing line
// didn't). REVISED same day, confirmed live against a real deployment: a metadata-only body gets
// rejected outright — `POST /store/carts/{id}/line-items/{id}` came back `400 Invalid request: Field
// 'quantity' is required`, so unlike `msUpdateCartMetadata`'s cart-level endpoint, this one is NOT a
// true partial-update — Medusa requires `quantity` on every call regardless of what's actually
// changing. Callers now must pass the item's current `quantity` back unchanged alongside `metadata` (see
// setItemFulfillment in useCart.js, which reads it straight off the line item being edited — never
// pass a different quantity here, this function isn't for resizing a line, only for editing metadata
// without accidentally changing how many). Reads both `cart` and `parent` on the response defensively,
// same reasoning as msRemoveLineItem above (Medusa v2's exact "which key holds the updated cart"
// convention isn't consistent across every documented example) — this part is still unconfirmed live
// (the first live call failed validation before a success response was ever seen), so watch this if a
// NEW shape mismatch shows up now that the 400 is fixed.
export async function msUpdateLineItem(medusaStoreCallCtx, cartId, lineItemId, { quantity, metadata }) {
  const result = await medusaStoreCallCtx('POST', `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineItemId)}`, { quantity, metadata });
  if (!result.ok) throw new Error(errorMessage(result));
  return result.data?.cart ?? result.data?.parent ?? null;
}

// "Redeemed in lounge" (fiscalized through tcPOS/WOND, the flow this whole feature was already built
// around) vs "delivered at home" (fiscalized by the local fiscalSimulator.js instead — see that file's
// header for why, and commerce_architecture.md §5d for the real production version of this split this is
// a deliberately simplified stand-in for testing). 'lounge' is the default — every line item created
// before this flag existed, and every new one unless the operator ticks the checkbox, keeps behaving
// exactly as it always did.
// The engine tag on a cart line. Only BookingEngine is written now - the Hapio connector was removed
// on 2026-09-17 - but ENGINE_HAPIO is kept because lines written before that are still in live carts
// and still parse. Nothing branches on the value any more: 90-migrate renamed objects with sp_rename,
// which PRESERVES ids, so a booking id recorded under HapioEngine identifies the same row in
// BookingEngine and releases correctly through it.
export const ENGINE_HAPIO = 'hapio';
export const ENGINE_BOOKINGENGINE = 'bookingengine';

export const FULFILLMENT_LOUNGE = 'lounge';
export const FULFILLMENT_HOME = 'home';

// Metadata carried on each cart line item — the only place this app records which Hapio booking(s) (and
// which tcPOS/Medusa ids) a given line corresponds to. Values are all plain strings deliberately (not
// nested arrays/objects) for the widest compatibility across Medusa versions' metadata handling.
export function buildLineItemMetadata({ engine, hapioBookingIds, bookingGroupId, hapioServiceId, hapioLocationId, kumoArticleId, startsAt, endsAt, fulfillment }) {
  return {
    // WHICH availability engine the booking ids below live in. Always BookingEngine now; the
    // parameter is still accepted so callers do not all have to change, and is ignored. Kept in the
    // metadata rather than dropped because it is the only record of provenance on a line, and
    // removing a key from metadata does not remove it from line items already written.
    ngcp_booking_engine: ENGINE_BOOKINGENGINE,
    ngcp_hapio_booking_ids: hapioBookingIds.join(','),
    // The GROUP the seats were held as. Added 2026-09-22 alongside the member ids rather than in
    // place of them: lines already sitting in a live Medusa cart were written without it, and a
    // release path that only understood groups would leave their holds alive until the TTL lapsed.
    // Empty string for a line held one seat at a time, which is how those old lines read.
    ngcp_booking_group_id: bookingGroupId || '',
    ngcp_hapio_service_id: String(hapioServiceId ?? ''),
    ngcp_hapio_location_id: String(hapioLocationId ?? ''),
    ngcp_kumo_article_id: String(kumoArticleId ?? ''),
    ngcp_starts_at: startsAt || '',
    ngcp_ends_at: endsAt || '',
    ngcp_fulfillment: fulfillment || FULFILLMENT_LOUNGE,
  };
}

export function parseLineItemMetadata(item) {
  const m = item?.metadata || {};
  return {
    // Still reported faithfully for old lines, so the provenance of a line is not rewritten by
    // reading it. Nothing acts on the difference any more - see the note on ENGINE_HAPIO above.
    engine: m.ngcp_booking_engine === ENGINE_BOOKINGENGINE ? ENGINE_BOOKINGENGINE : ENGINE_HAPIO,
    hapioBookingIds: String(m.ngcp_hapio_booking_ids || '').split(',').filter(Boolean),
    // '' for a line written before seats were held as a group. Callers release by group when this is
    // set and fall back to the member ids when it is not.
    bookingGroupId: m.ngcp_booking_group_id || '',
    hapioServiceId: m.ngcp_hapio_service_id || '',
    hapioLocationId: m.ngcp_hapio_location_id || '',
    kumoArticleId: m.ngcp_kumo_article_id || '',
    startsAt: m.ngcp_starts_at || '',
    endsAt: m.ngcp_ends_at || '',
    fulfillment: m.ngcp_fulfillment === FULFILLMENT_HOME ? FULFILLMENT_HOME : FULFILLMENT_LOUNGE,
  };
}

// Added 2026-08-27 for the "add another product" combobox (CartSidebar.jsx) — per explicit instruction
// ("Quantity is known by the number of tickets this cart line held"), a stand-alone product added
// alongside the booked ticket(s) doesn't get its own quantity input; it defaults to how many actual
// tickets are already in the cart (summed across every line item that holds a real Hapio booking — a
// previously-added stand-alone product has none, so it doesn't itself count towards this). Falls back to
// 1 if the cart somehow has no ticket lines at all (shouldn't happen — addProduct in useCart.js already
// refuses to run before at least one ticket exists — but this must never return 0 and silently add
// nothing).
export function cartTicketQuantity(items) {
  const list = Array.isArray(items) ? items : [];
  const total = list.reduce((sum, li) => (parseLineItemMetadata(li).hapioBookingIds.length > 0 ? sum + Number(li.quantity || 0) : sum), 0);
  return total > 0 ? total : 1;
}

// Splits a cart's line items into the two mixed-cart legs (see FULFILLMENT_* above). Takes a plain
// items array (not a cart) so it composes with both `cart.items` and any already-filtered subset.
export function splitCartByFulfillment(items) {
  const list = Array.isArray(items) ? items : [];
  const loungeItems = list.filter((li) => parseLineItemMetadata(li).fulfillment !== FULFILLMENT_HOME);
  const homeItems = list.filter((li) => parseLineItemMetadata(li).fulfillment === FULFILLMENT_HOME);
  return { loungeItems, homeItems };
}

// A stable string summarizing exactly what's in the cart (article + quantity + fulfillment leg per
// line, sorted so line order doesn't matter) — used to detect "the cart changed since the last
// successful Validate", so "Pay at lounge" can require a fresh Validate rather than checking out stale,
// possibly-wrong totals. Fulfillment is part of the signature too (added 2026-08-27) — flipping an
// item's lounge/home checkbox changes which system prices/fiscalizes it, so it must invalidate a prior
// Validate exactly like changing quantity does.
export function cartSignature(cart) {
  const items = Array.isArray(cart?.items) ? cart.items : [];
  return items
    .map((li) => {
      const meta = parseLineItemMetadata(li);
      return `${meta.kumoArticleId}:${li.quantity}:${meta.fulfillment}`;
    })
    .sort()
    .join('|');
}

// --- WOND order (calculateOrder / createOrder / confirmOrder) ----------------------------------------
// See wond_api_reference.md §8 for the shared `data` payload calculateOrder/createOrder both use, and
// §4 for login/token semantics. Every call still goes through the existing generic wondCallCtx(method,
// params) — no new plumbing needed beyond Program.cs's wondAllowedMethods allow-list (see that file's
// comment for why the existing GET-only proxy already covers these).
//
// PRICING SOURCE CONTRACT (explicit instruction, 2026-08-27 — see fiscalSimulator.js's own header for
// the other half of this): the tcPOS price is authoritative for anything sent to WOND, never Medusa's.
// buildWondItemList below deliberately sends ONLY `{article: {id, quantity}}` — no price/amount field —
// so WOND/tcPOS always computes price itself from the Shop's own price level; this app has never sent a
// price to WOND and must not start now. Medusa's line-item `unit_price` is read ONLY by
// fiscalSimulator.js, and only for the home-delivery leg.

function unwrapWond(result, methodName) {
  if (!result.ok) {
    return { ok: false, error: (result.data && (result.data.error || result.data.message)) || result.statusText || `Request failed (HTTP ${result.status})` };
  }
  const envelope = result.data?.[methodName];
  if (!envelope) return { ok: false, error: 'Unexpected WOND response shape — see the Activity log below.' };
  if (envelope.result !== 'OK') return { ok: false, error: envelope.message || 'WOND returned an error — see the Activity log below.', code: envelope.errorCode };
  return { ok: true, data: envelope };
}

// WOND's own DATE type is local wall-clock, no offset suffix ("Multi-timezone aware: order timestamps
// use the shop's timezone, not the dispatcher server's" — wond_api_reference.md §2) — same "local time,
// not UTC" reasoning as HapioTicketBookingPage.jsx's own formatForHapio, just without that file's
// trailing UTC-offset suffix (WOND's DATE type doesn't carry one). Formats via the given Date's LOCAL
// getters — this app has no shop-timezone-conversion logic anywhere (the browser's own local time is
// what's sent, same simplification this always had before it was split out below to also format a
// non-"now" date).
function formatWondDate(d) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function wondDateNow() {
  return formatWondDate(new Date());
}

// Added 2026-08-26 per explicit instruction: "When pushing the order to WOND, make sure that the
// delivery date is set to the time of the booked experience." Until now, calculateOrder/createOrder
// both always sent wondDateNow() — the moment Validate/"Pay at lounge" was clicked, not when the ticket
// is actually booked FOR. Each cart line item already carries its own booked start time
// (`ngcp_starts_at`, set by HapioTicketBookingPage.jsx from the Hapio slot the customer picked — see
// buildLineItemMetadata/parseLineItemMetadata above). WOND's `date` is a single order-level field, not
// per-item, so with more than one ticket in the cart this resolves to the EARLIEST booked start time —
// an order covering several tickets is one visit/occasion, and the earliest ticket's time is the one
// that determines which slot/promotion window actually applies. Used for BOTH calculateOrder and
// createOrder (not just the latter) so Validate's shown totals reflect the same date the order is
// actually placed with — a date-dependent promotion/pricing rule shouldn't be able to price differently
// between what "Validate" showed and what "Pay at lounge" actually submits. Falls back to "now" only if
// no item has a parseable start time at all (shouldn't happen — every ticket is added via the booking
// flow, which always supplies one — but this must never throw and block checkout over a missing date).
// Accepts either a cart (reads `.items`) or a plain items array directly — the mixed-cart split (added
// 2026-08-27) needs to call this against just the lounge-leg subset, not always the whole cart.
function itemsOf(cartOrItems) {
  if (Array.isArray(cartOrItems)) return cartOrItems;
  return Array.isArray(cartOrItems?.items) ? cartOrItems.items : [];
}

export function cartExperienceDate(cartOrItems) {
  const items = itemsOf(cartOrItems);
  const starts = items
    .map((li) => parseLineItemMetadata(li).startsAt)
    .filter(Boolean)
    .map((s) => new Date(s))
    .filter((d) => !Number.isNaN(d.getTime()));
  if (starts.length === 0) return wondDateNow();
  return formatWondDate(new Date(Math.min(...starts.map((d) => d.getTime()))));
}

export async function wondLogin(wondCallCtx, { username, password }) {
  const result = await wondCallCtx('login', { user: username, password });
  return unwrapWond(result, 'login');
}

// Added 2026-08-27 for "Pay online" round 5 — live testing showed round 4's `payment` (singular) object
// gets ACCEPTED (no more "Invalid field name" error) but still computes as a 0 payment, i.e. it's silently
// not being bound to anything. Both of wond_api_reference.md §9's example payment shapes include a
// `paymentDetailId` this app has never sent — the most likely missing link, since §9 also says "Web
// payment types are mapped to TCPOS payments in Admin... the mapping is free-form", implying a payment
// object needs to reference one of THOSE configured mappings by id to actually count. `getPayments` is a
// §5.1 base-data method (no auth token, per that section's own table) — this fetches the deployment's real
// payment-method catalog so the operator can pick the correct id instead of this app guessing one.
export async function wondGetPayments(wondCallCtx) {
  const result = await wondCallCtx('getPayments', {});
  return unwrapWond(result, 'getPayments');
}

// Added 2026-09-01, per explicit instruction, in the middle of the GST tax-stacking investigation:
// asked "is there a cache in WOND?" — wond_api_reference.md §5.1 confirms it directly:
// `getLastRefreshTimestamp` is documented as "Cache-invalidation timestamp for base data", and §5.3
// lists `refreshWondServer` ("Force base-data refresh (1.68)") right alongside createOrder/confirmOrder
// under "Management methods — auth token required" — same token requirement as those two, hence the
// optional `token` param here (mirrors wondCalculateOrder/wondCreateOrder's own "send it when we have
// one" treatment). Neither method's exact response shape is documented beyond that one-line "Purpose"
// description — no worked example anywhere in the reference doc — so both of these read back whatever
// comes through defensively rather than assuming a specific field name.
export async function wondGetLastRefreshTimestamp(wondCallCtx) {
  const result = await wondCallCtx('getLastRefreshTimestamp', {});
  return unwrapWond(result, 'getLastRefreshTimestamp');
}

export async function wondRefreshServer(wondCallCtx, { token } = {}) {
  const params = {};
  if (token) params.token = token;
  const result = await wondCallCtx('refreshWondServer', params);
  return unwrapWond(result, 'refreshWondServer');
}

// Added 2026-08-27 (round 12), per explicit instruction: "permit to change the ordertype before creating
// the order." `getOrderTypes` is a §5.1 base-data method too (no auth token, per that section's own
// table), same posture as `getPayments` above — dynamic since WOND v1.143 (wond_api_reference.md §7),
// built-ins `1 None`, `2 DineIn`, `3 TakeAway`, `4 OrderAndDelivery`, `5 ScanAndPay`, but a deployment can
// add custom ones, which is exactly why this needs to be a live picker rather than trusting the hardcoded
// `WOND_ORDER_TYPE_ID` default below forever.
export async function wondGetOrderTypes(wondCallCtx) {
  const result = await wondCallCtx('getOrderTypes', {});
  return unwrapWond(result, 'getOrderTypes');
}

// One { article: { id, quantity } } entry per cart line item — WOND's numeric article id IS the same
// id as Kumo's own Article Id (wond_api_reference.md §1 — no separate "WOND article id" concept exists).
// Accepts either a cart or a plain items array (see itemsOf above) — the mixed-cart split needs this
// built from the lounge-leg subset only, not always every item in the cart.
export function buildWondItemList(cartOrItems) {
  const items = itemsOf(cartOrItems);
  return items.map((li) => ({ article: { id: Number(parseLineItemMetadata(li).kumoArticleId), quantity: li.quantity } }));
}

// REVISED 2026-08-26 (live-testing follow-up): wond_api_reference.md §5.2 classifies calculateOrder as
// one of the methods that need NO auth token, unlike createOrder/confirmOrder — but confirmed live
// against a real deployment, calculateOrder came back "Token not found" with no token sent. So `token`
// is now optional-but-sent-when-available here too, same as createOrder — see useCart.js's `validate`
// for the ensureWondToken/retry wiring. Left optional (not required) rather than flipping the doc's
// classification outright, since this may be deployment-specific configuration rather than a universal
// WOND behavior — if your deployment genuinely never needs a token here, leaving operator credentials
// unconfigured in "Connection settings" makes this call exactly as it was before (no token param sent).
// `orderTypeId` added round 12 (was hardcoded to `WOND_ORDER_TYPE_ID` before) — optional, defaults to the
// same module constant so every existing caller that hasn't been updated to pass one keeps behaving
// exactly as before. See useCart.js's `orderTypeId` state / CartSidebar.jsx's picker for where an operator
// now overrides this ahead of Validate/checkout.
// `pricelevelId` added 2026-08-31, per a live GST-vs-VAT mixed-cart bug: wond_api_reference.md §8's own
// `calculateOrder`/`createOrder` request shape lists `pricelevelId` as a real payload field alongside
// `shopId`/`orderTypeId` — this app never sent it, leaving tcPOS to resolve a Pricelevel on its own for
// every Validate/order. Live-testing traced a wrong-tax result back to exactly that gap (root cause
// unconfirmed — most likely the order's WOND virtual till's own `DefaultPricelevelId`, a separate
// per-till setting from anything the Shop/Region/Article config controls) even though the Shop's actual
// intended Pricelevel (confirmed correct: right Region, right ArticleVatOverride, right TaxMode) was
// never actually being used. Optional here (omitted from the payload when not supplied) so a deployment
// that never hit this gap keeps behaving exactly as before — see useCart.js's `autoPricelevel`
// resolution (reads the Shop's default virtual till's own `DefaultPricelevelId` straight from Kumo's
// `Tills`/`Pricelevels` entities — no separate service needed, unlike the till lookup itself) for where
// a real value now comes from by default, with a manual override still available.
export async function wondCalculateOrder(wondCallCtx, { shopId, itemList, token, date, orderTypeId, pricelevelId }) {
  const payload = { data: { shopId: Number(shopId), orderTypeId: Number(orderTypeId ?? WOND_ORDER_TYPE_ID), date: date || wondDateNow(), itemList, ...(pricelevelId != null ? { pricelevelId: Number(pricelevelId) } : {}) } };
  const params = { data: JSON.stringify(payload) };
  if (token) params.token = token;
  const result = await wondCallCtx('calculateOrder', params);
  return unwrapWond(result, 'calculateOrder');
}

// `createOrder` is one of §5.3's "auth token required" management methods, exactly like
// `confirmOrder` below — NOT one of the no-token methods in §5.2 (only calculateOrder is). `token` is
// therefore required here too (the doc doesn't show a worked createOrder example with `token=` the way
// it does for confirmOrder, but it's in the same "auth token required" table, so this sends it the same
// way confirmOrder does — as a plain query param alongside `data`).
// `orderTypeId` added round 12 — same optional-with-fallback treatment as wondCalculateOrder above, for
// the same reason (see that function's own comment).
// `pricelevelId` added 2026-08-31 — same optional pass-through as wondCalculateOrder above, for the
// same reason (see that function's own comment). `useCart.js`'s `runCheckout` sends the exact same
// resolved value here that `validate` just previewed with, so what Validate showed and what's actually
// ordered can never disagree on which Pricelevel was used.
export async function wondCreateOrder(wondCallCtx, { shopId, itemList, customerId, token, date, orderTypeId, pricelevelId }) {
  const payload = {
    data: {
      shopId: Number(shopId),
      orderTypeId: Number(orderTypeId ?? WOND_ORDER_TYPE_ID),
      date: date || wondDateNow(),
      itemList,
      ...(customerId ? { customerId: Number(customerId) } : {}),
      ...(pricelevelId != null ? { pricelevelId: Number(pricelevelId) } : {}),
    },
  };
  const params = { data: JSON.stringify(payload) };
  if (token) params.token = token;
  const result = await wondCallCtx('createOrder', params);
  return unwrapWond(result, 'createOrder');
}

// REVISED 2026-08-27, per explicit instruction ("simulate pay online... the price should be shown as
// paid already"): `operation` is now a caller-supplied param instead of hardcoded "S" — see
// wond_api_reference.md §8's three operations:
//   "S" = save as "Ordered", closeable/payable later from a real till. `payments` is optional here per
//         the doc ("if omitted, the till takes payment on pickup/delivery") — this app now uses "S" for
//         BOTH of its checkout modes (see useCart.js's runCheckout), differing only in whether a payment
//         is attached: omitted for "Pay at lounge" (till collects payment on redemption), attached for
//         "Pay online" (order stays "Ordered"/recallable — routable to the kitchen at a till — but already
//         shows as paid).
//   "T" = save DIRECTLY as "Closed", transaction written to the central DB immediately — "the fully-paid-
//         online path". REVISED 2026-08-27 (again, same day, per explicit correction): tried initially for
//         "Pay online", but dropped — per the doc, a "T" order "cannot be managed on any FrontEnd"
//         afterwards, which broke the actual requirement ("the order must stay 'not closed' so I can
//         recall it in the POS to send to the kitchen. Even if paid already"). This app no longer uses "T"
//         anywhere; kept documented here since it's still a real, valid WOND operation other deployments
//         of this app might want.
//   "D" = delete/cancel — unused by this app so far.
// `payments` (optional) is this app's own default-undefined pass-through of WOND's payment-entry shape
// (wond_api_reference.md §9) — see buildSimulatedOnlinePayment below for the one shape this app actually
// constructs (a single simulated online card payment, attached only for "Pay online").
//
// CONFIRMED LIVE 2026-08-27, via a direct Postman/WOND-client test (bypassing this app entirely) that
// returned "result":"OK" — the correct wire shape for the `payments` query param is a WRAPPER OBJECT
// containing a `payments` ARRAY:
//   payments={"payments":[{"paymentType":"creditCard","paymentAmount":2.00,"authorizationNumber":"12345"},
//                          {"paymentType":"cash","paymentAmount":53.00}]}
// (that live test used a split payment — two entries summing to the order's real total — to prove
// multi-entry support; this app's own simulator only ever sends one entry, wrapped the same way.)
// This retroactively explains every earlier round exactly:
//   1. `payments=[{...}]` (bare array) -> "Unable to cast ... JsonArray ... to ... JsonObject" — the
//      top-level value under the `payments` key must be an OBJECT (the wrapper), not an array directly.
//   2. `payments={"paymentType":...}` (bare object, no wrapper) -> "Invalid field name -> 'payments'" —
//      it IS an object as required, but it's missing the required nested `payments` array field the
//      deserializer was actually looking for inside it.
//   3–5. Dropped entirely, or sent under the wrong key `payment` (singular) -> always "new payment 0" —
//      `payment` (singular) was simply never a recognized query param name at all; only `payments`
//      (plural) is, and it needed the wrapper shape from round 1/2 (never tried until now) to work.
// `paymentDetailId` — this app's own earlier guess at a required field — was NOT present in the confirmed
// working example above, so it's left as-is (optional, included only when the caller supplies one; see
// buildSimulatedOnlinePayment).
//
// CONFIRMED 2026-08-27 — the user supplied WOND's own official field docs for confirmOrder's `payments`
// entries: `paymentDetailId` is "[OPTIONAL] Internal ID of the detail for the payment used. Depending on
// the payment type configured on the chosen payment the detail is meant to refer to credit cards, vouchers
// or currencies." Cross-checked against the tcPOS manual (ADMIN module, "Closing transaction (Settlements)"
// ribbon): "Payments" (Payments Definition — generic payment TYPES: cash/creditCard/voucher/etc, what
// `getPayments` returns), "Credit Cards" (Credit card Definition — specific card brands: Visa/Mastercard/
// Amex/etc), "Vouchers" (Vouchers Definition), and "Currencies" (Currencies Definition) are four SEPARATE
// admin tables with separate id spaces. `paymentDetailId` for paymentType="creditCard" must be a Code from
// the Credit Cards table specifically — never from the Payments table `getPayments` returns. That fully
// explains errorCode 809 (id 3 = "Credit Cards" entry FROM THE PAYMENTS TABLE, not a valid Credit Cards
// table Code). This app has no WOND API call that returns the Credit Cards/Vouchers/Currencies tables, so
// CartSidebar.jsx now only accepts paymentDetailId as a manually-typed advanced field (never sourced from
// getPayments), defaulting to blank.
export async function wondConfirmOrder(wondCallCtx, { token, shopId, guid, customerId, operation = 'S', payments }) {
  const params = { token: token || '', shopId: String(shopId), guid, operation };
  if (customerId) params.customerId = String(customerId);
  if (payments) {
    const list = Array.isArray(payments) ? payments : [payments];
    params.payments = JSON.stringify({ payments: list });
  }
  const result = await wondCallCtx('confirmOrder', params);
  return unwrapWond(result, 'confirmOrder');
}

// Added 2026-08-27 for the "Pay online" checkout mode (useCart.js's payOnline) — builds the `payments`
// value (wond_api_reference.md §9's `creditCard` shape) that accompanies a `confirmOrder(operation="T")`
// call, so the lounge leg's order arrives at tcPOS already marked paid instead of "Ordered"/payable-later.
// REVISED 2026-08-27 (same day, live-testing follow-up): the doc's own `payments[]` notation reads like
// an array, and that's what this sent at first — but confirmed live against a real deployment, WOND
// rejected it outright: `confirmOrder` came back "Unable to cast object of type
// 'TCPOS.Serialization.JSONs.JsonArray' to type 'TCPOS.Serialization.JSONs.JsonObject'" — i.e. this
// deployment's `payments` query param deserializes as ONE bare JSON object, not an array wrapping one.
// Returns a single object now (no `[...]` wrapper) to match. If a future need arises to send more than one
// payment on the same confirmOrder, this may need revisiting (the doc doesn't say how a multi-payment
// case is shaped if `payments` itself isn't the array) — not needed for this simulator's one-payment case.
// PRICING SOURCE CONTRACT still applies here exactly as it does for buildWondItemList above: `amount`
// must be the total WOND's own createOrder response already computed for this order (see payOnline in
// useCart.js), never a Medusa price. In a real deployment this `authorizationNumber`/`authDate` pair would
// come back from an actual PSP web-checkout (Adyen/Stripe) and just get relayed here as-is (§9: "WOND does
// not process cards itself... your website/PSP does, then reports the authorization here") — this
// generates a fake stand-in reference instead, the same "very easy simulator, nothing real happens" spirit
// as fiscalSimulator.js, just for the lounge leg's WOND payment instead of the home leg's tax receipt.
//
// CONFIRMED LIVE 2026-08-27 — the actual working example (via direct Postman/WOND-client test, see
// wondConfirmOrder's own comment for the full shape/history) was the minimal
// `{"paymentType":"creditCard","paymentAmount":2.00,"authorizationNumber":"12345"}` — no `paymentDetailId`,
// no `authDate`, no `terminalCode`. This function still sends `authDate` (harmless, doc-documented, just
// unconfirmed as either required or read).
//
// `paymentDetailId` is now confirmed actively RISKY, not just unnecessary: live-tested with
// `paymentDetailId: 3` (getPayments' own "Credit Cards" entry) alongside `paymentType: "creditCard"` and
// it errored — `errorCode 809, "Payment with id = 3 and type = CreditCard not found"`. Root cause now fully
// confirmed (see wondConfirmOrder's own comment above): `getPayments` returns tcPOS's "Payments" definition
// table (generic payment types), while `paymentDetailId` for a credit-card payment must reference tcPOS's
// separate "Credit Cards" definition table (specific card brands) — two different tables, two different id
// spaces. getPayments' general catalog was never the right source for paymentDetailId at all, regardless of
// the web/online payment mapping question (§14/wond_api_reference.md: "ADMIN > Order And Delivery > Web
// Order and Delivery Parameters"). Left as an optional parameter for whoever wants to deliberately test a
// specific Credit Cards/Vouchers/Currencies table Code from their own Admin config, but CartSidebar.jsx now
// only exposes it as a manually-typed advanced field (never populated from getPayments).
//
// REVISED round 11 — the operator pulled the real Credit Cards table (ADMIN > Closing transaction
// (Settlements) > Credit Cards) and, after briefly instructing MASTERCARD as the default, corrected to
// "Digital Wond Payment" instead ("Actually WOND payment is better than MASTERCARD" — the only entry
// actually named for a WOND-originated payment). CartSidebar.jsx's `DEFAULT_PAYMENT_DETAIL_ID` is now `'5'`
// (that entry's `Id`) instead of blank — see that constant's own comment for the full table snapshot and
// the Id-vs-Code fallback if `5` still errors.
export function buildSimulatedOnlinePayment(amount, paymentDetailId) {
  const payment = {
    paymentType: 'creditCard',
    paymentAmount: Number(amount) || 0,
    authorizationNumber: `SIM-PSP-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    authDate: formatWondDate(new Date()),
  };
  if (paymentDetailId != null && paymentDetailId !== '') payment.paymentDetailId = Number(paymentDetailId);
  return payment;
}
