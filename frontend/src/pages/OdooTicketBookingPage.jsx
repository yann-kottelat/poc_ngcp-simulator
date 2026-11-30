import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ngcpListArticleMedusaLinks } from '../api.js';
import { CART_HOLD_DURATION_MS } from '../lib/cart.js';
import {
  WEEKDAY_LABELS,
  formatForEngine,
  dateKey,
  dateKeyFromDate,
  errorMessage,
  fetchList,
  fetchAvailabilityDays,
  fetchAllBookableSlots,
  dayRangeForKey,
  mapAndSortSlots,
  holdMultiPlayerRideBooking,
} from '../lib/bookingEngineBooking.js';

// Odoo Ticket Booking — added 2026-09-15, per explicit instruction: "add a new ticket booking with Odoo
// instead of tcPOS. Create a parallel cart using Odoo for fiscalization", with the intent confirmed up
// front: "I want to prove the same thing that for tcPOS. Currently Odoo 19 has a much better POS and KDS
// than it was in Odoo 17. I want to validate if I can do the same things with Odoo only and dropping
// tcPOS." Fiscal record shape confirmed as **pos.order** (Odoo POS), not sale.order or a bare invoice.
//
// So this page is the Odoo-only twin of HapioTicketBookingPage.jsx. Same front half (Hapio Location →
// Service → calendar → slots → N tickets, sharing lib/hapioBooking.js so the two can never drift on
// Hapio's timestamp format or pagination), completely different back half:
//
//        HapioTicketBookingPage      this page
//   1b.  tcPOS Shop                  Odoo Point of Sale (pos.config) + its session
//   cart Medusa cart (CartSidebar)   a parallel cart living on THIS page only
//   tax  WOND calculateOrder         Odoo's own product taxes (account.tax), computed here
//   fisc WOND createOrder/confirm    pos.order/sync_from_ui → a real POS order
//   S/T  operation = S  vs  T        state 'draft' (pay on-site) vs state 'paid' (pay now)
//   inv  (n/a)                       optional action_pos_order_invoice → account.move
//
// THREE PAYMENT MODES, and the default is the unpaid one:
//   • "Create the order now, pay on-site" (DEFAULT) — the order is written into Odoo immediately as an
//     open, unpaid POS order (`state: 'draft'`, no payment_ids, amount_paid 0). It lands in the selected
//     session and shows up in the POS's own order list, so staff recall it at the till when the customer
//     arrives and tender it there — the TILL produces the fiscal receipt, not this page. This is exactly
//     WOND's `operation = S`, and the same reasoning commerce_architecture.md §5d already applies on the
//     tcPOS side: nothing closes and nothing reaches production before the customer is in the building.
//     Step 5b reads those open orders straight back out of Odoo, which is the proof the hand-off works.
//   • "Already paid online" — ALSO `state: 'draft'`, but carrying a `pos.payment` for the full amount on
//     a method that represents money taken outside Odoo (Adyen/Stripe/the webshop), optionally with the
//     PSP reference in `transaction_id`. The till then shows the ride at FULL price, the prepayment
//     registered, and nothing still due — and because the order is still open, staff can add a drink and
//     the till charges only the difference. Confirmed against 19.0 pos_order.py: `payment_ids` is passed
//     straight into create() (:97-99, only 'name' is stripped), so the payment rows exist whatever the
//     state; `_process_payment_lines` runs unconditionally (:153) and recomputes `amount_paid` from those
//     rows (:195, "we don't trust the client"); and `_process_saved_order` skips `action_pos_order_paid`
//     when draft (:158), so the "Order is not fully paid" check cannot fire. Adding a line later raises
//     `amount_total` while `amount_paid` stays put — which IS the remaining balance.
//     Deliberately NOT modelled as a zero-priced line or an offsetting negative line: the ride's revenue
//     and VAT belong in the POS exactly as for a walk-in, and only the payment side should say that the
//     money arrived somewhere else.
//   • "Pay now" — `state: 'paid'` with one full-amount payment, finalized and given a receipt number in
//     the same call. For a desk sale where nothing more will be added.
// The single line that decides this is `state`: _process_order reads `draft = state == 'draft'` and runs
// _process_saved_order (payments, action_pos_order_paid, picking, invoice) only on the other branch.
//
// NOTE ON VAT: whether the catalogue price already contains the tax is Odoo's setting, not this page's.
// The page reads `price_include`/`price_include_override` off the product's account.tax records and
// follows it, and says which way it fell in the cart. If a CHF 35.00 shelf price should BE the amount
// the customer pays, the tax has to be marked "Included in Price" in Odoo — see the note rendered under
// the cart totals. There is deliberately no override here: pos.order stores whatever total it is handed,
// so a local switch would produce an order that disagrees with the invoice Odoo itself computes.
//
// NOTHING on this page touches tcPOS, Kumo, WOND or Medusa. That is the point of the exercise: if this
// page can take a booking all the way to a fiscal document, the tcPOS leg is replaceable. The existing
// tcPOS path is left completely untouched — no edits to lib/cart.js, lib/useCart.js or CartSidebar.jsx
// — so the two can be run side by side and compared rather than one replacing the other in place.
//
// ---------------------------------------------------------------------------------------------------
// WHY A SEPARATE, PAGE-LOCAL CART (the "parallel cart")
// ---------------------------------------------------------------------------------------------------
// The existing cart (useCart.js + CartSidebar.jsx) is a Medusa cart whose fiscal leg is WOND/tcPOS. It
// is not parameterised by fiscal backend and making it so would have meant reworking the one flow that
// currently works. This cart is deliberately a plain piece of state on this page: same 1-minute hold
// semantics (CART_HOLD_DURATION_MS is imported from lib/cart.js rather than re-declared, so the two
// carts can never disagree on how long a hold lasts), same "the Hapio bookings ARE the hold" trick, but
// no Medusa cart, no line items, no publishable key needed.
//
// ---------------------------------------------------------------------------------------------------
// THE ODOO 19 POS API, AND THE THINGS THAT ARE EASY TO GET WRONG
// ---------------------------------------------------------------------------------------------------
// Everything below was read out of the real 19.0 source (addons/point_of_sale/models/pos_order.py,
// pos_session.py, pos_payment.py, pos_config.py), not inferred:
//
//  1. The push method is `pos.order.sync_from_ui(orders)`. NOT `create_from_ui` — that was renamed in
//     18.0 — and NOT the `{id, data}` wrapper, which was also dropped in 18.0. `orders` is a list of
//     FLAT order dicts. x2many children (`lines`, `payment_ids`) still use ORM command triplets
//     `[0, 0, {...}]`.
//  2. A raw `pos.order/create` would also work but is the wrong call: it skips payment processing, the
//     paid-state transition, picking creation and invoice generation. pos_order.py's own
//     `_compute_prices` carries a warning string that literally names "create a pos order from the
//     backend interface" as a thing not to do. The backend proxy therefore allow-lists `sync_from_ui`
//     and deliberately does NOT allow `pos.order/create`.
//  3. A session must be in state 'opened'. `pos.session/create` calls `action_pos_session_open` itself,
//     but THAT METHOD DOES NOT OPEN THE SESSION — it only seeds the opening cash balance and leaves the
//     state at 'opening_control'. The method that actually sets state='opened' (and assigns the real
//     session name) is `set_opening_control(cashbox_value, notes)`. Miss it and every order fails with
//     "No open session available."
//  4. `amount_total` is stored-and-required with NO compute, and is NOT recomputed on create — Odoo
//     trusts the number sent. But `action_pos_order_paid` then checks it against the sum of the
//     payments and raises "Order %s is not fully paid." if they differ. So the totals computed on this
//     page must be internally consistent to the cent; see `round2` and `cartTotals` below.
//  5. `price_subtotal` and `price_subtotal_incl` on pos.order.line are likewise stored, required, and
//     have no compute (only @api.onchange helpers, which do not fire over RPC). Both have to be sent.
//  6. `config.invoice_journal_id` must be set on the Point of Sale or EVERY order fails — even one with
//     `to_invoice: false`. That is an `elif` in `_process_saved_order`, not a conditional on to_invoice.
//     This page checks it up front and says so rather than letting the operator discover it at payment.
//  7. `uuid` is the idempotency key: `sync_from_ui` dedupes on it. One is generated per order and per
//     line and REUSED on retry, so a timeout followed by a retry can't produce two receipts.
//  8. `date_order` is a naive UTC datetime string ("YYYY-MM-DD HH:MM:SS"), not local time and not ISO —
//     hence `odooDatetime` below, which is the mirror image of hapioBooking.js's `formatForEngine`.
//  9. Context uses `device_identifier` in 19.0 (it was `login_number` up to 18.0).
//
// ---------------------------------------------------------------------------------------------------
// WHAT IS SIMPLIFIED, AND SHOULD BE READ AS A LIMITATION OF THE PROOF
// ---------------------------------------------------------------------------------------------------
//  - TAX IS COMPUTED BY ODOO (since 2026-09-16). `account.tax.compute_all` turns out to be public in
//    19.0 — no underscore, no @api.private — so it is reachable over JSON-2, and it delegates to the
//    same engine the rest of Odoo uses. It is also the ONLY public door to that engine, since
//    `_get_tax_details` is private. This page therefore sends a price and a quantity and reads back
//    total_excluded/total_included; it no longer does VAT arithmetic of its own. That matters because
//    `pos.order` stores whatever total it is handed without rechecking it (point 4), so a wrong rate
//    here would have become a wrong fiscal record.
//    The local percentage arithmetic survives ONLY as a fallback for when that call fails, and a line
//    priced that way is labelled as such in the cart. The invoice cross-check is kept as the
//    independent check it always was.
//    One residual: compute_all prices one line at a time and does not run Odoo's cross-line rounding
//    reconciliation, so under a company set to `round_globally` (the 19.0 default) a multi-line order's
//    tax can differ by a cent from the invoice generated off the same order. Surfaced in step 5 rather
//    than papered over.
//  - One payment, one method, full amount. No split tender, no change, no cash rounding.
//  - No KDS/preparation-display dispatch. Odoo's KDS reads the pos.order once it exists, so that is the
//    next thing to check on the instance — this page gets the order there, it doesn't drive the screen.
//  - The Service → Odoo product mapping comes from the NGCP hub row (see below), and falls back to a
//    browser-local override map so this page is usable on an instance with no tcPOS Articles at all.
//    That fallback is deliberately local-only: an Odoo-only world needs a real home for that link, and
//    inventing a second ledger table for a proof would prejudge where it goes.
//
// ---------------------------------------------------------------------------------------------------
// A NOTE ON WHAT THE TILL DOES WITH A PREPAID ORDER (confirmed in the 19.0 POS front-end)
// ---------------------------------------------------------------------------------------------------
// A recalled order that carries ANY payment line opens on the PaymentScreen, not the ProductScreen.
// `pos_order.js`'s `getScreenData()` has an UNCONDITIONAL override for it — `if (!this.finalized &&
// this.payment_ids.length > 0) return { name: "PaymentScreen" }` — sitting outside the
// "no saved screen" fallback, so no stored value can beat it. `uiState.screen_data` exists but is
// IndexedDB-local (never serialised to the ORM), and there is no server field for it, so NOTHING can be
// sent from here to change which screen opens. Staff press Back once to reach the products; it is an
// extra click, not a dead end, and nothing auto-validates a fully-paid recalled order. Changing it would
// take a small POS JS module patching that one method.
//
// ONE REAL TRAP, and the reason the online payment method is picked from the POS config's own list:
// PaymentScreen's onMounted DELETES — server-side — any payment line whose method is not in
// `config.payment_method_ids`. Since these orders land on that screen unattended, a prepayment on a
// method that is not attached to the POS would silently vanish. The dropdown here is built from
// `selectedConfig.payment_method_ids`, so any choice it offers is by construction on the config.
//
// ---------------------------------------------------------------------------------------------------
// SERVICE → ODOO PRODUCT
// ---------------------------------------------------------------------------------------------------
// Resolved automatically wherever possible, in this order (strongest first):
//   1. a LOCAL OVERRIDE picked on this page — the operator explicitly correcting the match. Browser-only.
//   2. the NGCP HUB ROW (`ngcp_article_medusa_link`), per the standing rule: one row per real-world
//      product carrying every system's id. `hapio_service_id` and `odoo_product_tmpl_id` are already
//      columns on it, so a Service paired on the Articles page resolves here with no input at all — no
//      new table, no new endpoint. This is the real link and the one to prefer.
//   3. an AUTOMATIC MATCH on the Service's exact name, then its internal reference. Applied only when
//      exactly one Odoo product matches; several are offered as buttons instead, because silently
//      picking one of "Ride 15 min" / "Ride 15 min — Junior" is worse than asking. Labelled as a guess
//      on screen so it is never mistaken for a recorded link.
//
// That row is keyed by a tcPOS Article, which is a little awkward for a page whose whole point is "no
// tcPOS" — but the key is an NGCP-local identifier, not a live tcPOS call, and the page never contacts
// tcPOS to use it. Where no hub row maps a Service, the operator can pick an Odoo product directly and
// the choice is remembered in localStorage under ODOO_PRODUCT_MAP_KEY. Flagged on screen as local-only.

const ODOO_PRODUCT_MAP_KEY = 'ngcp_odoo_ticket_product_map_v1';

// pos.config fields this page would like. Intersected with `fields_get` before use, exactly like
// OdooProductsManagerPage.jsx does for product.template — Odoo's field set varies by version and by
// installed apps, and search_read fails the WHOLE call with a 400 if asked for one field that isn't
// there, so a single unknown name would turn this page into a blank error instead of degrading.
const WANTED_POS_CONFIG_FIELDS = [
  'name', 'current_session_id', 'current_session_state', 'payment_method_ids', 'invoice_journal_id',
  'pricelist_id', 'company_id', 'currency_id', 'cash_control', 'iface_tax_included', 'active',
];

const WANTED_TAX_FIELDS = ['name', 'amount', 'amount_type', 'price_include', 'price_include_override', 'company_id'];

const WANTED_VARIANT_FIELDS = ['display_name', 'lst_price', 'list_price', 'taxes_id', 'product_tmpl_id', 'uom_id'];

// --- small numeric / formatting helpers -------------------------------------------------------------

// Every amount that goes to Odoo is rounded to 2 decimals before it is summed, not after, so the sum of
// the lines is exactly the order total and exactly the payment amount (see header point 4). Doing it
// the other way around is how a one-cent float drift turns into "Order is not fully paid."
function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function money(n, currency) {
  // null/undefined/'' mean "not known", not zero. Worth spelling out because `Number(null)` is 0 and
  // `Number.isFinite(0)` is true — so the obvious guard alone renders an unknown amount as a confident
  // 0.00, which on a "still due" line is exactly the wrong lie to tell.
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return `${v.toFixed(2)}${currency ? ` ${currency}` : ''}`;
}

// Odoo stores datetimes as naive UTC — "2026-09-15 08:04:00", no offset, no 'T', no 'Z'. Sending a local
// or ISO timestamp lands the order in the wrong hour (or the wrong day, near midnight), which then
// misfiles it against the session's business date.
function odooDatetime(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} `
    + `${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}`;
}

// Trim, lowercase, collapse internal whitespace. Used only for matching a Hapio Service name against an
// Odoo product name/reference, so it is deliberately conservative — it normalises formatting, nothing
// more. No accent folding, no punctuation stripping: "Ride 15 min" and "Ride 15min" should NOT be
// treated as the same product without someone saying so.
function norm(v) {
  return String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// The Odoo proxy answers with the same {ok, status, statusText, data} envelope as every other upstream
// here; on failure `data` is Odoo's structured error object { name, message, arguments, context, debug }.
// `debug` is a full Python traceback — it goes to the Activity log via the proxy, never on screen.
function odooError(result) {
  return result?.data?.message || result?.error || result?.statusText || `Odoo call failed (HTTP ${result?.status})`;
}

// Odoo returns a many2one as [id, display_name], an empty one as `false`.
function m2oId(value) {
  if (Array.isArray(value)) return value[0] ?? null;
  if (typeof value === 'number') return value;
  return null;
}
function m2oLabel(value) {
  if (Array.isArray(value)) return value[1] ?? String(value[0] ?? '');
  return '';
}

// `create` over JSON-2 returns the created ids. Passing `vals_list` as a LIST gets a list back; some
// versions/paths hand back a bare int. Both are accepted rather than assuming one.
function firstCreatedId(data) {
  if (Array.isArray(data)) return data[0] ?? null;
  if (typeof data === 'number') return data;
  if (data && typeof data === 'object' && typeof data.id === 'number') return data.id;
  return null;
}

function loadProductOverrides() {
  try {
    const raw = localStorage.getItem(ODOO_PRODUCT_MAP_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveProductOverrides(map) {
  try {
    localStorage.setItem(ODOO_PRODUCT_MAP_KEY, JSON.stringify(map));
  } catch {
    /* private mode / storage disabled — the override just doesn't survive a reload */
  }
}

// --- tax -------------------------------------------------------------------------------------------

// Reduces a product's taxes to the one number this page can actually use, and says plainly when it
// can't. `price_include` is read from whichever spelling the instance has: 18.0+ made the stored field
// `price_include_override` (a selection: 'tax_included' / 'tax_excluded' / false) with `price_include`
// becoming a computed boolean alongside it, so both are probed and either is accepted.
// Odoo tax names very often restate the rate and the inclusivity ("8.1% (incl.) Sales",
// "19% Umsatzsteuer (inkludiert in Preis)"), so echoing the name and then appending the rate and a
// "(price includes tax)" suffix says the same thing three times:
//
//     8.1% (incl.) Sales 8.1% (price includes tax)
//
// The rate and the included flag are structured fields; the name is only useful for telling two taxes
// apart. So the label is composed from the fields, with whatever is left of the name after removing
// what the fields already say.
function fmtAmount(n) {
  const v = Number(n) || 0;
  return (Math.round(v * 100) / 100).toString();
}
function cleanTaxName(rawName, amount) {
  let s = String(rawName || '').trim();
  const amt = fmtAmount(amount);
  s = s.replace(new RegExp(`(?:^|\\s)${amt.replace('.', '\\.')}\\s*%`, 'g'), ' ');
  // Any language this database happens to use: (incl.), (inkludiert in Preis), (excl.), (exkl.).
  s = s.replace(/\((?:[^)]*(?:incl|inkl|excl|exkl)[^)]*)\)/gi, ' ');
  return s.replace(/[\s,;:.\-]+$/g, '').replace(/^[\s,;:.\-]+/g, '').replace(/\s{2,}/g, ' ').trim();
}
function taxLabel(t) {
  const amt = fmtAmount(t.amount);
  const name = cleanTaxName(t.name, t.amount);
  return name ? `${amt}% ${name}` : `${amt}%`;
}

// `companyId` is the company of the SELECTED Point of Sale, and filtering by it is not a refinement -
// it is the difference between a right and a wrong fiscal record.
//
// In a multi-company Odoo a product's `taxes_id` holds ONE SALES TAX PER COMPANY, and reading it over
// the API without a company in the context returns every one of them. A ticket priced 35.00 CHF came
// back carrying `Sales 8.1%` (CH), `21% S` and `Umsatzsteuer 19%` (DE) together. The earlier version of
// this function summed all three into a single 48.1% rate and handed all three ids to
// account.tax.compute_all, which dutifully applied all three: net 23.63 instead of 32.38, an 8.74 CHF
// error per ticket - booked, because pos.order stores whatever total it is handed without rechecking
// it, surfacing only later as a mismatched invoice.
//
// Note what did NOT catch it: the mixed price-included/excluded guard below. Three price-included taxes
// from three companies pass that check cleanly. The question it never asked was "whose tax is this".
function summariseTaxes(taxRecords, companyId) {
  const all = Array.isArray(taxRecords) ? taxRecords : [];
  // A tax with no company_id is kept: account.tax.company_id is required in Odoo, so this only happens
  // when the field could not be read at all, and dropping every tax would be worse than keeping them.
  const list = companyId
    ? all.filter((t) => { const c = m2oId(t.company_id); return c === null || Number(c) === Number(companyId); })
    : all;
  const foreign = all.filter((t) => !list.includes(t))
    .map((t) => `${taxLabel(t)} (${m2oLabel(t.company_id) || 'another company'})`);
  // With no Point of Sale chosen yet there is no company to filter by. Summing several companies'
  // taxes would put the old wrong rate back on screen, so it is refused instead - the operator has to
  // pick a Point of Sale before this page will show a rate at all, which is the honest answer: until
  // then nothing here knows which tax applies.
  const companies = new Set(all.map((t) => m2oId(t.company_id)).filter((c) => c !== null).map(Number));
  const ambiguousWithoutCompany = !companyId && companies.size > 1;
  const unsupported = list.filter((t) => t.amount_type !== 'percent')
    .map((t) => `${t.name || `tax ${t.id}`} (${t.amount_type})`);
  const percent = list.filter((t) => t.amount_type === 'percent');
  const isIncluded = (t) => t.price_include === true || t.price_include_override === 'tax_included';
  const rate = percent.reduce((sum, t) => sum + (Number(t.amount) || 0), 0) / 100;
  // MIXED price-included and price-excluded percent taxes on one product are refused, not approximated.
  // Summing them into one rate and then calling the whole thing "included" (which a plain `.some()`
  // would do) silently produces a wrong total — and a wrong total on a pos.order is ACCEPTED by Odoo,
  // only surfacing later as a mismatched invoice. Rare, but it is exactly the case this page promises
  // not to guess at.
  if (percent.length > 1 && percent.some(isIncluded) && percent.some((t) => !isIncluded(t))) {
    unsupported.push('a mix of price-included and price-excluded percentage taxes on one product');
  }
  return {
    rate,
    included: percent.length > 0 && percent.every(isIncluded),
    unsupported,
    labels: percent.map(taxLabel),
    // Only this company's ids go to compute_all. This is the line that decides the total.
    ids: list.map((t) => t.id),
    // Reported so the operator can see what was set aside and why, rather than wondering where the
    // other rates on the product went.
    foreign,
    // The product has taxes, but none for this company. Not something to price around: it means the
    // product is not configured for the company this Point of Sale belongs to.
    noneForCompany: all.length > 0 && list.length === 0,
    ambiguousWithoutCompany,
  };
}

// One cart line's amounts. `priceUnit` is the raw catalogue price exactly as Odoo's POS stores it on the
// line: tax-INCLUSIVE when the tax is price-included, tax-exclusive otherwise. `price_subtotal` and
// `price_subtotal_incl` are the two derived figures Odoo requires alongside it.
//
// ROUNDING ORDER MATTERS, and only one order is right. Whichever side the catalogue price is quoted on
// is the side that gets rounded first; the other is derived from that rounded figure. Rounding the net
// first and re-grossing it, on a tax-included product, does not come back to the shelf price:
// CHF 149.00 incl. 8.1% → net 137.84 → ×1.081 → 149.01, a cent more than the customer was quoted, and
// the invoice cross-check would then flag a mismatch that has nothing to do with the tax rate.
function lineAmounts(priceUnit, qty, tax) {
  const unit = Number(priceUnit) || 0;
  const quantity = Number(qty) || 0;
  const rate = Number(tax?.rate) || 0;
  // rate <= -1 would divide by zero or flip the sign; no real tax is ever there, so fall back to
  // treating the price as tax-exclusive rather than producing a nonsense gross.
  if (tax?.included && rate > -1) {
    const subtotalIncl = round2(unit * quantity);
    return { subtotalExcl: round2(subtotalIncl / (1 + rate)), subtotalIncl };
  }
  const subtotalExcl = round2(unit * quantity);
  return { subtotalExcl, subtotalIncl: round2(subtotalExcl * (1 + rate)) };
}

// The lines of one order as Odoo stored them. `full_product_name` is what the POS itself prints on the
// receipt and shows in its order list, so it is the right label here too — for a ticket this page wrote,
// it carries the product, the Hapio Service and the slot time, which is exactly what someone checking an
// order wants to see.
function OrderLinesTable({ lines, currency }) {
  if (!lines) return <p className="desc" style={{ margin: '6px 0 0' }}>Reading the order lines…</p>;
  if (!lines.length) return <p className="desc" style={{ margin: '6px 0 0' }}>This order has no lines.</p>;
  return (
    <table className="mini">
      <thead>
        <tr>
          <th>Product</th>
          <th style={{ textAlign: 'right', width: 60 }}>Qty</th>
          <th style={{ textAlign: 'right', width: 90 }}>Unit</th>
          <th style={{ textAlign: 'right', width: 90 }}>Net</th>
          <th style={{ textAlign: 'right', width: 90 }}>Gross</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id}>
            <td>{l.full_product_name || m2oLabel(l.product_id) || `line ${l.id}`}</td>
            <td style={{ textAlign: 'right' }}>{l.qty}</td>
            <td style={{ textAlign: 'right' }}>{money(l.price_unit, '')}</td>
            <td style={{ textAlign: 'right' }}>{money(l.price_subtotal, '')}</td>
            <td style={{ textAlign: 'right' }}>{money(l.price_subtotal_incl, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function OdooTicketBookingPage({ engineCallCtx, engineConfigured, odooCallCtx, odooConfigured }) {
  // ---------------------------------------------------------------------------------------------
  // Hapio side — identical in behaviour to HapioTicketBookingPage.jsx, sharing lib/hapioBooking.js
  // ---------------------------------------------------------------------------------------------
  const [locations, setLocations] = useState([]);
  const [locationsLoading, setLocationsLoading] = useState(false);
  const [locationsError, setLocationsError] = useState('');
  const [services, setServices] = useState([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesError, setServicesError] = useState('');

  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [selectedServiceId, setSelectedServiceId] = useState('');
  const [quantity, setQuantity] = useState(1);

  const [allResourcesById, setAllResourcesById] = useState(new Map());
  const allResourcesByIdRef = useRef(new Map());
  useEffect(() => { allResourcesByIdRef.current = allResourcesById; }, [allResourcesById]);

  const [serviceResources, setServiceResources] = useState([]);
  const [resourcesLoading, setResourcesLoading] = useState(false);
  const [resourcesError, setResourcesError] = useState('');

  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());
  const [monthAvailableDays, setMonthAvailableDays] = useState(new Set());
  const [monthLoading, setMonthLoading] = useState(false);
  const [monthError, setMonthError] = useState('');
  const monthFetchTokenRef = useRef(0);

  const [selectedDateKey, setSelectedDateKey] = useState('');
  const [rawSlots, setRawSlots] = useState([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const slotsFetchTokenRef = useRef(0);
  const [selectedSlot, setSelectedSlot] = useState(null);

  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [addInProgress, setAddInProgress] = useState(false);
  const [addStatus, setAddStatus] = useState({ text: '', cls: '' });

  // ---------------------------------------------------------------------------------------------
  // Odoo side
  // ---------------------------------------------------------------------------------------------
  const [posConfigFields, setPosConfigFields] = useState(null); // null = not probed yet
  const [posConfigs, setPosConfigs] = useState([]);
  const [companyRounding, setCompanyRounding] = useState({}); // company id -> 'round_globally' | 'round_per_line'
  const [posConfigsStatus, setPosConfigsStatus] = useState({ text: '', cls: '' });
  const [selectedPosConfigId, setSelectedPosConfigId] = useState('');

  const [session, setSession] = useState(null); // { id, name, state }
  const sessionFetchTokenRef = useRef(0);
  const [sessionStatus, setSessionStatus] = useState({ text: '', cls: '' });
  const [sessionBusy, setSessionBusy] = useState(false);

  const [paymentMethods, setPaymentMethods] = useState([]);
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState('');

  const [taxFieldNames, setTaxFieldNames] = useState(null);
  const [variantFieldNames, setVariantFieldNames] = useState(null);

  // Service -> Odoo product.template id, from the NGCP hub row, plus the browser-local override map.
  const [hubLinks, setHubLinks] = useState([]);
  const [hubLinksStatus, setHubLinksStatus] = useState({ text: '', cls: '' });
  const [productOverrides, setProductOverrides] = useState(() => loadProductOverrides());
  const [odooProductChoices, setOdooProductChoices] = useState([]);

  // Resolved Odoo product per template id: { productId, name, priceUnit, tax }
  const [resolvedProducts, setResolvedProducts] = useState(new Map());
  const [resolveStatus, setResolveStatus] = useState({ text: '', cls: '' });

  // ---------------------------------------------------------------------------------------------
  // The parallel cart
  // ---------------------------------------------------------------------------------------------
  const [cart, setCart] = useState([]);
  const [holdExpiresAt, setHoldExpiresAt] = useState(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const cartRef = useRef([]);
  useEffect(() => { cartRef.current = cart; }, [cart]);
  // Kept in a ref purely so the unmount cleanup below (registered once, with an empty dep list) can
  // still reach the current call context rather than the one captured on first render.
  const hapioCallCtxRef = useRef(engineCallCtx);
  useEffect(() => { hapioCallCtxRef.current = engineCallCtx; }, [engineCallCtx]);

  // 'on_site' = create the order in Odoo now, UNPAID, recallable at the till (state 'draft' — the Odoo
  // equivalent of WOND `operation = S`). 'now' = take the money here and produce a fiscal receipt
  // immediately. 'on_site' is the default because that is what a booking usually is: the customer
  // reserves a slot today and pays when they walk in — and commerce_architecture.md §5d already makes
  // the same call on the tcPOS side (the production side must not see a closed order before arrival).
  const [paymentMode, setPaymentMode] = useState('on_site');
  // Which pos.payment.method represents money already taken OUTSIDE Odoo (Adyen/Stripe/the webshop).
  // Kept separate from the till method on purpose: the prepayment should land on its own method so the
  // session's payment breakdown distinguishes "collected online" from "collected at this till", which is
  // what makes the end-of-day reconciliation work. Ideally a dedicated "Online prepayment" method in
  // Point of Sale > Configuration > Payment Methods.
  const [onlinePaymentMethodId, setOnlinePaymentMethodId] = useState('');
  // Goes onto pos.payment.transaction_id — the PSP reference, so the POS payment can be tied back to the
  // Adyen/Stripe transaction without a spreadsheet.
  const [pspReference, setPspReference] = useState('');

  const [openOrders, setOpenOrders] = useState([]);
  const openOrdersTokenRef = useRef(0);
  // orderId -> its pos.order.line rows, so both the open-orders list and the receipt card can show WHAT
  // was bought rather than just a total. Read back from Odoo, never reconstructed from the local cart:
  // the whole point of these two panels is to show what Odoo actually stored.
  const [orderLinesById, setOrderLinesById] = useState({});
  const [openOrdersStatus, setOpenOrdersStatus] = useState({ text: '', cls: '' });
  const [settlingId, setSettlingId] = useState(null);
  // Whether the record shown in the "Fiscal record" card is a paid one — decides whether the invoice
  // button and the invoice cross-check are offered at all (an unpaid draft has nothing to invoice).
  const [receiptWasPaid, setReceiptWasPaid] = useState(false);

  const [wantInvoice, setWantInvoice] = useState(false);
  const [partnerQuery, setPartnerQuery] = useState('');
  const [partnerMatches, setPartnerMatches] = useState([]);
  const [selectedPartner, setSelectedPartner] = useState(null); // { id, name }
  const [partnerStatus, setPartnerStatus] = useState({ text: '', cls: '' });

  const [fiscalBusy, setFiscalBusy] = useState(false);
  // DELIBERATELY NOT a mirror of `fiscalBusy`. This ref means one narrow thing — "a pos.order is being
  // posted right now" — and only handleFiscalize sets it. `fiscalBusy` is also raised by
  // handleInvoiceAfterwards, which has nothing to do with the cart or the hold; if the hold logic read
  // that instead, invoicing a finished sale while a NEW cart was being built would suppress the unmount
  // cleanup and orphan the new cart's Hapio bookings.
  const postInFlightRef = useRef(false);
  const [fiscalStatus, setFiscalStatus] = useState({ text: '', cls: '' });
  const [receipt, setReceipt] = useState(null);
  const [invoiceCheck, setInvoiceCheck] = useState(null);

  // THE IDEMPOTENCY KEYS. `sync_from_ui` dedupes on the order's uuid, so reusing it makes a retry a
  // retry rather than a second sale — but that cuts both ways, and the rules have to be exact:
  //   • reused for as long as ONE cart is being fiscalized (a timeout, a rejected total, a fixable
  //     config error: press the button again and the same order is written, never a duplicate);
  //   • rotated the moment a NEW sale begins — which is `startNewSale()`, called whenever a line is
  //     added to an empty cart, and whenever the cart is emptied by a release. Without that, a sale
  //     that ended ambiguously (Odoo committed but the response shape wasn't recognised, say) followed
  //     by a release and a different customer's booking would send the SAME uuid, and Odoo would write
  //     the second customer's lines into the first customer's fiscal record.
  // The payment uuid rotates WITH the order uuid for the same reason in reverse: `payment_ids` uses the
  // unconditional `[0, 0, {...}]` create command, so a retry carrying a fresh payment uuid would attach
  // a SECOND payment for the full amount to the same order — sum(payments) = 2 × amount_total, which
  // Odoo rejects as not-fully-paid (or, worse, accepts as overpaid).
  const orderUuidRef = useRef(newUuid());
  const paymentUuidRef = useRef(newUuid());
  const startNewSale = useCallback(() => {
    orderUuidRef.current = newUuid();
    paymentUuidRef.current = newUuid();
    // Everything below is per-SALE, not per-session, and none of it was being reset. Left alone, the
    // customer picked for one invoice ends up attached to the next person's booking, and the first
    // order's PSP reference lands on the second order's payment — which is the one field whose entire
    // purpose is telling those two transactions apart.
    setSelectedPartner(null);
    setPartnerMatches([]);
    setPartnerQuery('');
    setPartnerStatus({ text: '', cls: '' });
    setWantInvoice(false);
    setPspReference('');
    setInvoiceCheck(null);
  }, []);

  // Every Odoo call on this page goes through here rather than straight to odooCallCtx. odooCallCtx
  // returns an error ENVELOPE when Odoo is simply unconfigured, but a real fetch rejection — dev server
  // restarted, wifi dropped, laptop slept mid-post — still throws. An unhandled throw inside
  // handleFiscalize would escape before `setFiscalBusy(false)`, and since BOTH the Fiscalize button and
  // the "Release hold" button are disabled while busy, the operator would be left unable to retry or to
  // release live Hapio holds without reloading the page. Turning the throw into the same {ok:false}
  // envelope every call site already handles fixes that at the root instead of at twenty call sites.
  const odooSafe = useCallback(async (model, method, body) => {
    try {
      return await odooCallCtx(model, method, body);
    } catch (e) {
      return { ok: false, status: 0, statusText: 'Network error', data: { message: e?.message || 'network error reaching the backend' } };
    }
  }, [odooCallCtx]);

  const selectedConfig = useMemo(
    () => posConfigs.find((c) => String(c.id) === String(selectedPosConfigId)) || null,
    [posConfigs, selectedPosConfigId]
  );
  const currencyLabel = selectedConfig ? m2oLabel(selectedConfig.currency_id) : '';
  const companyId = selectedConfig ? m2oId(selectedConfig.company_id) : null;

  // =============================================================================================
  // Hapio loads (same three lists, same reasoning, as the tcPOS booking page)
  // =============================================================================================
  useEffect(() => {
    if (!engineConfigured) return;
    setLocationsLoading(true);
    setLocationsError('');
    fetchList(engineCallCtx, '/lounges?per_page=100')
      .then(setLocations)
      .catch((e) => setLocationsError(e.message))
      .finally(() => setLocationsLoading(false));
    setServicesLoading(true);
    setServicesError('');
    fetchList(engineCallCtx, '/products?per_page=100')
      .then(setServices)
      .catch((e) => setServicesError(e.message))
      .finally(() => setServicesLoading(false));
    fetchList(engineCallCtx, '/resources?per_page=100')
      .then((list) => setAllResourcesById(new Map(list.map((r) => [String(r.id), r]))))
      .catch(() => { /* non-fatal — the per-service lookup below falls back to individual GETs */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

  useEffect(() => {
    if (!engineConfigured || !selectedServiceId) return;
    let cancelled = false;
    setResourcesLoading(true);
    setResourcesError('');
    (async () => {
      try {
        const result = await engineCallCtx('GET', `/products/${selectedServiceId}/resources`);
        if (!result.ok) throw new Error(errorMessage(result));
        const assocs = Array.isArray(result.data) ? result.data : [];
        const resources = await Promise.all(assocs.map(async (a) => {
          const cached = allResourcesByIdRef.current.get(String(a.resource_id));
          if (cached) return cached;
          const r = await engineCallCtx('GET', `/resources/${a.resource_id}`);
          return r.ok && r.data ? r.data : { id: a.resource_id, name: `Id ${a.resource_id}` };
        }));
        if (!cancelled) setServiceResources(resources);
      } catch (e) {
        if (!cancelled) setResourcesError(e.message);
      } finally {
        if (!cancelled) setResourcesLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured, selectedServiceId]);

  useEffect(() => {
    const myToken = ++monthFetchTokenRef.current;
    if (!engineConfigured || !selectedLocationId || !selectedServiceId) {
      setMonthAvailableDays(new Set());
      return;
    }
    setMonthLoading(true);
    setMonthError('');
    const from = formatForEngine(new Date(viewYear, viewMonth, 1, 0, 0, 0));
    const to = formatForEngine(new Date(viewYear, viewMonth + 1, 0, 23, 59, 59));
    fetchAvailabilityDays(engineCallCtx, selectedServiceId, { from, to, lounge: selectedLocationId })
      .then((days) => {
        if (myToken !== monthFetchTokenRef.current) return;
        setMonthAvailableDays(new Set(days.filter((d) => d && d.available).map((d) => d.date)));
      })
      .catch((e) => {
        if (myToken !== monthFetchTokenRef.current) return;
        setMonthError(e.message);
      })
      .finally(() => {
        if (myToken === monthFetchTokenRef.current) setMonthLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured, selectedLocationId, selectedServiceId, viewYear, viewMonth]);

  // Plain function + primitive effect deps, exactly as on HapioTicketBookingPage.jsx — deliberately NOT
  // a useCallback fed into the effect's dependency array. That shape would make the fetch effect depend
  // on `engineCallCtx`'s identity, and an upstream change that made that context non-stable would turn
  // this into a render → fetch → render loop. Primitive deps can't do that.
  function loadDaySlots() {
    const myToken = ++slotsFetchTokenRef.current;
    if (!engineConfigured || !selectedLocationId || !selectedServiceId || !selectedDateKey) {
      setRawSlots([]);
      return;
    }
    setSlotsLoading(true);
    setSlotsError('');
    setRawSlots([]);
    const { from, to } = dayRangeForKey(selectedDateKey);
    fetchAllBookableSlots(engineCallCtx, selectedServiceId, { from, to, lounge: selectedLocationId })
      .then((slots) => {
        if (myToken !== slotsFetchTokenRef.current) return;
        setRawSlots(mapAndSortSlots(slots));
        setSlotsError('');
      })
      .catch((e) => {
        if (myToken !== slotsFetchTokenRef.current) return;
        setSlotsError(e.message);
      })
      .finally(() => {
        if (myToken === slotsFetchTokenRef.current) setSlotsLoading(false);
      });
  }

  useEffect(() => {
    loadDaySlots();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured, selectedLocationId, selectedServiceId, selectedDateKey]);

  useEffect(() => {
    if (selectedSlot && selectedSlot.freeResourceIds.length < quantity) setSelectedSlot(null);
  }, [quantity, selectedSlot]);

  const filteredSlots = useMemo(
    () => rawSlots.filter((s) => s.freeResourceIds.length >= quantity),
    [rawSlots, quantity]
  );

  function resetDownstream() {
    setSelectedDateKey('');
    setRawSlots([]);
    setSelectedSlot(null);
    setMonthAvailableDays(new Set());
    setAddStatus({ text: '', cls: '' });
  }

  function handleSelectDate(key) {
    const reselecting = key === selectedDateKey;
    setSelectedDateKey(key);
    setSelectedSlot(null);
    setAddStatus({ text: '', cls: '' });
    if (reselecting) loadDaySlots();
  }

  // =============================================================================================
  // Odoo loads
  // =============================================================================================

  // Field probe first, same reason as the Products (Odoo) tab: search_read 400s the whole call for one
  // unknown field name, and pos.config's field set moves between versions (`current_session_state` and
  // `iface_tax_included` are the two most likely to be missing on an older or trimmed install).
  useEffect(() => {
    if (!odooConfigured) {
      setPosConfigFields(null); setPosConfigs([]); setTaxFieldNames(null); setVariantFieldNames(null);
      return;
    }
    let cancelled = false;
    (async () => {
      setPosConfigsStatus({ text: 'Reading the Odoo POS field list…', cls: '' });
      const [cfgProbe, taxProbe, variantProbe] = await Promise.all([
        odooSafe('pos.config', 'fields_get', { attributes: ['string', 'type'] }),
        odooSafe('account.tax', 'fields_get', { attributes: ['string', 'type'] }),
        odooSafe('product.product', 'fields_get', { attributes: ['string', 'type'] }),
      ]);
      if (cancelled) return;
      if (!cfgProbe.ok) {
        // A 404 here is the single most informative failure this page can hit: it means /json/2 isn't
        // there at all (pre-19, or a plan without external API access), not that the key is wrong.
        setPosConfigsStatus({
          text: cfgProbe.status === 404
            ? '✘ Odoo answered 404 for /json/2 — that endpoint is Odoo 19+ and Custom-plan only. Check the base URL and the plan.'
            : `✘ Could not read pos.config: ${odooError(cfgProbe)}`,
          cls: 'err',
        });
        return;
      }
      const cfgAvailable = new Set(Object.keys(cfgProbe.data || {}));
      const fields = WANTED_POS_CONFIG_FIELDS.filter((f) => cfgAvailable.has(f));
      setPosConfigFields(fields);
      setTaxFieldNames(taxProbe.ok
        ? WANTED_TAX_FIELDS.filter((f) => Object.prototype.hasOwnProperty.call(taxProbe.data || {}, f))
        : ['name', 'amount', 'amount_type', 'company_id']);
      setVariantFieldNames(variantProbe.ok
        ? WANTED_VARIANT_FIELDS.filter((f) => Object.prototype.hasOwnProperty.call(variantProbe.data || {}, f))
        : ['display_name', 'lst_price', 'taxes_id']);

      const list = await odooSafe('pos.config', 'search_read', {
        domain: [], fields: ['id', ...fields], order: 'name asc', limit: 200,
      });
      if (cancelled) return;
      if (!list.ok || !Array.isArray(list.data)) {
        setPosConfigsStatus({ text: `✘ Could not list Points of Sale: ${odooError(list)}`, cls: 'err' });
        return;
      }
      setPosConfigs(list.data);
      // Only for the warning in step 5: under `round_globally` (the 19.0 default) a multi-line order's
      // per-line sum can differ by a cent from what Odoo books on the invoice generated from that same
      // order. Odoo's own behaviour, not ours — but the invoice cross-check would otherwise look like a
      // fault in this page.
      odooSafe('res.company', 'search_read', {
        domain: [], fields: ['id', 'name', 'tax_calculation_rounding_method'], limit: 20,
      }).then((cr) => {
        if (cancelled || !cr.ok || !Array.isArray(cr.data)) return;
        const byId = {};
        cr.data.forEach((c) => { byId[c.id] = c.tax_calculation_rounding_method; });
        setCompanyRounding(byId);
      });
      setPosConfigsStatus(list.data.length
        ? { text: `${list.data.length} Point(s) of Sale found.`, cls: 'ok' }
        : { text: '⚠ No Point of Sale exists in this Odoo database — create one in Point of Sale ▸ Configuration ▸ Point of Sale.', cls: 'warn' });
      if (list.data.length === 1) setSelectedPosConfigId(String(list.data[0].id));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // The hub rows — one fetch, from this app's own SQLite. No Odoo, no tcPOS call.
  useEffect(() => {
    let cancelled = false;
    ngcpListArticleMedusaLinks()
      .then((rows) => {
        if (cancelled) return;
        const list = Array.isArray(rows) ? rows : [];
        setHubLinks(list);
        const usable = list.filter((r) => r.hapio_service_id && r.odoo_product_tmpl_id);
        setHubLinksStatus(usable.length
          ? { text: `${usable.length} Service ↔ Odoo product pairing(s) from the NGCP hub rows.`, cls: 'ok' }
          : { text: '⚠ No hub row pairs a Hapio Service with an Odoo product yet — pair them on "Manage Articles", or pick a product per Service below.', cls: 'warn' });
      })
      .catch((e) => { if (!cancelled) setHubLinksStatus({ text: `✘ Could not read the NGCP link rows: ${e.message}`, cls: 'err' }); });
    return () => { cancelled = true; };
  }, []);

  // Product choices for the manual override picker. Only fetched once Odoo is configured, and only the
  // sellable ones — this is a picker, not the catalogue browser (that's the Products (Odoo) tab).
  useEffect(() => {
    if (!odooConfigured) return;
    let cancelled = false;
    odooSafe('product.template', 'search_read', {
      domain: [['sale_ok', '=', true]], fields: ['id', 'name', 'default_code'], order: 'name asc', limit: 500,
    }).then((r) => {
      if (!cancelled && r.ok && Array.isArray(r.data)) setOdooProductChoices(r.data);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // Service -> Odoo product.template from the NGCP hub row. This is the real link: one row per product
  // carrying every system's id, so a Service that has been paired on the Articles page resolves here with
  // no input from the operator at all.
  const linkedTemplateByService = useMemo(() => {
    const map = new Map();
    hubLinks.forEach((r) => {
      if (r.hapio_service_id && r.odoo_product_tmpl_id) map.set(String(r.hapio_service_id), Number(r.odoo_product_tmpl_id));
    });
    return map;
  }, [hubLinks]);

  const selectedService = useMemo(
    () => services.find((x) => String(x.id) === String(selectedServiceId)) || null,
    [services, selectedServiceId]
  );

  // AUTOMATIC MATCH, used only when no hub row and no override cover this Service. Compares the Hapio
  // Service's name against the Odoo product's name, then its internal reference — the same
  // reference-first idea the Articles page's Odoo tab already uses, adapted to the one identifier a
  // Hapio Service actually has (it carries no code or barcode, only a name).
  //
  // Comparison is trim + lowercase + collapsed whitespace. Deliberately nothing cleverer: no fuzzy
  // distance, no partial containment. "Ride 15" would otherwise match both "Ride 15 min" and
  // "Ride 15 min — Junior", and a booking page silently picking one of those is worse than asking.
  //
  // A match is only APPLIED when exactly one product matches. Several matches are offered as buttons
  // instead, because at that point the page genuinely does not know which one is meant.
  const autoMatches = useMemo(() => {
    const name = norm(selectedService?.name);
    if (!name || !odooProductChoices.length) return { by: null, candidates: [] };
    const byName = odooProductChoices.filter((pr) => norm(pr.name) === name);
    if (byName.length) return { by: 'name', candidates: byName };
    const byCode = odooProductChoices.filter((pr) => pr.default_code && norm(pr.default_code) === name);
    if (byCode.length) return { by: 'reference', candidates: byCode };
    return { by: null, candidates: [] };
  }, [selectedService, odooProductChoices]);

  // Resolution order, strongest first:
  //   1. a local override    — the operator explicitly said "this Service is sold as that product"
  //   2. the NGCP hub row    — a real, shared, recorded link
  //   3. a unique auto-match — a guess, and labelled as one on screen
  // Anything weaker than a recorded link is never allowed to silently beat it.
  const overrideForSelectedService = selectedServiceId ? productOverrides[String(selectedServiceId)] || '' : '';
  const linkedForSelectedService = selectedServiceId ? linkedTemplateByService.get(String(selectedServiceId)) || null : null;
  const autoForSelectedService = autoMatches.candidates.length === 1 ? Number(autoMatches.candidates[0].id) : null;

  const templateForSelectedService = Number(overrideForSelectedService) || linkedForSelectedService || autoForSelectedService || null;
  const matchSource = overrideForSelectedService ? 'override'
    : linkedForSelectedService ? 'link'
      : autoForSelectedService ? autoMatches.by
        : null;


  // Resolve a product.template to the concrete product.product + price + taxes a POS line needs.
  // pos.order.line.product_id is a VARIANT (product.product), never a template — this is where that
  // hop happens. Results are cached per template so adding five tickets doesn't re-read five times.
  //
  // CACHED PER (template, company), not per template. The resolved tax now depends on which Point of
  // Sale is selected, so a cache keyed on the template alone would serve the previous company's tax
  // after the operator switches POS - silently, and with a plausible-looking number.
  const resolveTemplate = useCallback(async (tmplId) => {
    if (!tmplId) return { error: 'No Odoo product mapped to this Service.' };
    const cacheKey = `${Number(tmplId)}|${companyId ?? 'nocompany'}`;
    const cached = resolvedProducts.get(cacheKey);
    if (cached) return cached;

    const variantFields = variantFieldNames && variantFieldNames.length ? variantFieldNames : ['display_name', 'lst_price', 'taxes_id'];
    const vr = await odooSafe('product.product', 'search_read', {
      domain: [['product_tmpl_id', '=', Number(tmplId)]],
      fields: ['id', ...variantFields], order: 'id asc', limit: 1,
    });
    if (!vr.ok || !Array.isArray(vr.data)) return { error: `Could not read the Odoo product: ${odooError(vr)}` };
    if (!vr.data.length) return { error: `Odoo product template ${tmplId} has no variant — nothing sellable to put on a POS line.` };
    const variant = vr.data[0];

    const priceUnit = Number(variant.lst_price ?? variant.list_price ?? 0);
    const taxIds = Array.isArray(variant.taxes_id) ? variant.taxes_id : [];
    let tax = { rate: 0, included: false, unsupported: [], labels: [], ids: [] };
    if (taxIds.length) {
      const taxFields = taxFieldNames && taxFieldNames.length ? taxFieldNames : ['name', 'amount', 'amount_type', 'company_id'];
      const tr = await odooSafe('account.tax', 'read', { ids: taxIds, fields: ['id', ...taxFields] });
      if (!tr.ok || !Array.isArray(tr.data)) return { error: `Could not read the product's taxes: ${odooError(tr)}` };
      tax = summariseTaxes(tr.data, companyId);
    }
    const resolved = {
      templateId: Number(tmplId),
      productId: variant.id,
      name: variant.display_name || `Product ${variant.id}`,
      priceUnit,
      tax,
    };
    setResolvedProducts((prev) => new Map(prev).set(cacheKey, resolved));
    return resolved;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooSafe, resolvedProducts, taxFieldNames, variantFieldNames, companyId]);

  // Resolve eagerly once a Service is picked, so the price and tax are on screen BEFORE the operator
  // commits to a slot — not discovered at fiscalization time.
  useEffect(() => {
    if (!odooConfigured || !templateForSelectedService) { setResolveStatus({ text: '', cls: '' }); return; }
    let cancelled = false;
    setResolveStatus({ text: 'Reading the Odoo product…', cls: '' });
    resolveTemplate(templateForSelectedService).then((r) => {
      if (cancelled) return;
      if (r.error) setResolveStatus({ text: `✘ ${r.error}`, cls: 'err' });
      else if (r.tax.ambiguousWithoutCompany) {
        setResolveStatus({
          text: `${r.name} carries taxes for more than one company. Pick a Point of Sale first — until then there is no way to know which rate applies, so none is shown.`,
          cls: 'warn',
        });
      } else if (r.tax.noneForCompany) {
        // Refused, not priced around. The product carries tax for other companies but none for this
        // one, so there is no correct rate to apply and any number chosen here would be invented.
        setResolveStatus({
          text: `✘ ${r.name} has no sales tax for this Point of Sale's company. It carries ${r.tax.foreign.join(', ')}. Add a tax for this company on the Odoo product, or pick a Point of Sale in a company the product is configured for.`,
          cls: 'err',
        });
      } else if (r.tax.unsupported.length) {
        // No longer fatal: Odoo's own engine prices the line now, and it handles every tax type. This
        // only matters if that call fails and the local fallback has to take over, which it cannot do
        // for these — so it is a warning, not a refusal.
        setResolveStatus({ text: `⚠ ${r.name} carries ${r.tax.unsupported.join(', ')}. Odoo computes the line, so the total is correct — but if Odoo is unreachable this page cannot fall back to its own arithmetic for this product.`, cls: 'warn' });
      } else if (r.tax.foreign.length) {
        // Normal in a multi-company database, and worth saying once rather than leaving the operator to
        // wonder where the other rates on the product went.
        setResolveStatus({
          text: `Applying this Point of Sale's company tax only. This product also carries ${r.tax.foreign.join(', ')} — not applied here.`,
          cls: 'ok',
        });
      } else setResolveStatus({ text: '', cls: '' });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured, templateForSelectedService, companyId]);

  const productForSelectedService = templateForSelectedService
    ? resolvedProducts.get(`${Number(templateForSelectedService)}|${companyId ?? 'nocompany'}`)
    : null;

  // --- tax: ask ODOO, don't do the arithmetic here -----------------------------------------------
  //
  // `account.tax.compute_all` is public in 19.0 (no underscore, no @api.private), so it IS reachable
  // over JSON-2 — and it is the ONLY public door to the tax engine, since `_get_tax_details`, the real
  // entry point, is private. It delegates to that same engine, so these are the numbers the rest of
  // Odoo uses. That removes the worst weakness of the earlier design, where this page did its own VAT
  // arithmetic and `pos.order` accepted whatever total it was handed.
  //
  // Send ONLY `ids`, `price_unit`, `quantity`. Never `currency`, `product` or `partner`: those are
  // Python RECORDSETS in the signature, and an integer id crashes the call — a product/partner id dies
  // on `(3)._origin`, a currency id on `.rounding`. Omitted, they fall back correctly (currency to the
  // tax's own company currency, the other two to empty recordsets that every downstream use guards for).
  //
  // Rounding method is deliberately NOT sent, so the call inherits the company's
  // `tax_calculation_rounding_method`. Forcing `round_per_line` here would make this page's totals
  // disagree with the invoice Odoo generates from the very same order whenever the company is set to
  // round globally — and the invoice cross-check would then report a fault that is ours. See the
  // company-rounding note surfaced in step 5.
  //
  // Cached per (tax set, unit price, quantity): compute_all prices ONE line per call, so a cart of five
  // identical tickets would otherwise be five round trips for one answer.
  const taxComputeCacheRef = useRef(new Map());
  const computeLineViaOdoo = useCallback(async (taxIds, priceUnit, qty) => {
    const unit = Number(priceUnit) || 0;
    const quantity = Number(qty) || 0;
    if (!Array.isArray(taxIds) || !taxIds.length) {
      // No tax on the product: nothing for Odoo to compute, and net == gross.
      const flat = round2(unit * quantity);
      return { subtotalExcl: flat, subtotalIncl: flat, source: 'odoo' };
    }
    const key = `${[...taxIds].sort((a, b) => a - b).join(',')}|${unit}|${quantity}`;
    const cached = taxComputeCacheRef.current.get(key);
    if (cached) return cached;

    const r = await odooSafe('account.tax', 'compute_all', {
      ids: taxIds, price_unit: unit, quantity,
    });
    const excl = Number(r?.data?.total_excluded);
    const incl = Number(r?.data?.total_included);
    if (!r.ok || !Number.isFinite(excl) || !Number.isFinite(incl)) {
      return { error: odooError(r) };
    }
    // Only total_excluded / total_included are read. Deliberately NOT total_void — despite the name it
    // is seeded with total_excluded and equals it on a normally-configured tax — and not taxes[], which
    // carries one row per tax REPARTITION line, so a split tax yields several rows for one tax id.
    const out = { subtotalExcl: round2(excl), subtotalIncl: round2(incl), source: 'odoo' };
    taxComputeCacheRef.current.set(key, out);
    return out;
  }, [odooSafe]);

  // Odoo first; the local percentage arithmetic only if that call fails (an older backend whose proxy
  // does not allow-list compute_all, or Odoo being unreachable). The caller is told which was used,
  // because a locally-computed total is a guess that Odoo will nonetheless store verbatim.
  const priceLine = useCallback(async (product, qty) => {
    // Belt and braces: the resolve step already blocks this, but priceLine is what actually feeds the
    // fiscal record, so it refuses here too rather than sending an empty tax list to compute_all and
    // booking the gross price as if it were net.
    if (product.tax.ambiguousWithoutCompany) {
      return { error: `${product.name} carries taxes for several companies and no Point of Sale is selected, so the rate is unknown. Pick a Point of Sale.` };
    }
    if (product.tax.noneForCompany) {
      return { error: `${product.name} has no sales tax for this Point of Sale's company. It carries ${product.tax.foreign.join(', ')}. Fix the product in Odoo rather than booking an untaxed line.` };
    }
    const viaOdoo = await computeLineViaOdoo(product.tax.ids, product.priceUnit, qty);
    if (!viaOdoo.error) return viaOdoo;
    if (product.tax.unsupported.length) {
      return { error: `${viaOdoo.error} — and this product's taxes (${product.tax.unsupported.join(', ')}) cannot be computed here either, so the total would be wrong. Fix the Odoo connection rather than guessing.` };
    }
    return { ...lineAmounts(product.priceUnit, qty, product.tax), source: 'local', localReason: viaOdoo.error };
  }, [computeLineViaOdoo]);

  // --- session ---------------------------------------------------------------------------------

  // Guarded by a fetch token, like the month and slot readers above. refreshSession is called from four
  // places (the POS-change effect, the ↻ button, and after opening or closing a session), so two reads
  // can genuinely be in flight at once — and a slow read for the PREVIOUS Point of Sale landing after a
  // fast read for the current one would leave that POS's session on screen and enabled, which is how an
  // order ends up posted into the wrong point of sale (and possibly the wrong company, since
  // allowed_company_ids comes from the newly-selected config). The token makes the newest read win.
  const refreshSession = useCallback(async (configId) => {
    const myToken = ++sessionFetchTokenRef.current;
    const cid = configId || selectedPosConfigId;
    if (!cid) { setSession(null); return; }
    const r = await odooSafe('pos.session', 'search_read', {
      domain: [['config_id', '=', Number(cid)], ['state', '!=', 'closed']],
      fields: ['id', 'name', 'state', 'start_at'], order: 'id desc', limit: 1,
    });
    if (myToken !== sessionFetchTokenRef.current) return; // a newer read has since started
    if (!r.ok || !Array.isArray(r.data)) {
      // Clear it rather than leaving the previous answer standing: `session` gates the Fiscalize
      // button, and a stale "opened" after a failed read would let an order be posted into a session
      // this page can no longer see the state of.
      setSession(null);
      setSessionStatus({ text: `✘ Could not read the POS session: ${odooError(r)} — treating it as unknown, so nothing can be posted until this read succeeds.`, cls: 'err' });
      return;
    }
    const s = r.data[0] || null;
    setSession(s);
    if (!s) setSessionStatus({ text: 'No open session for this Point of Sale.', cls: 'warn' });
    else if (s.state === 'opened') setSessionStatus({ text: `✔ Session ${s.name || s.id} is open.`, cls: 'ok' });
    else setSessionStatus({ text: `⚠ Session ${s.name || s.id} is in state "${s.state}" — it has to be "opened" before an order can post.`, cls: 'warn' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooSafe, selectedPosConfigId]);

  useEffect(() => {
    // Clear FIRST, unconditionally, then re-read. Only clearing on the empty branch left the previous
    // POS's session and payment method standing while the new POS's read was in flight — and both
    // `sessionReady` and the Fiscalize button are driven off exactly those two values, so an operator
    // switching from a POS with an open session to one without could post an order into the wrong
    // POS's session in that window.
    setSession(null);
    setSessionStatus({ text: '', cls: '' });
    setPaymentMethods([]);
    setSelectedPaymentMethodId('');
    setOnlinePaymentMethodId('');
    if (!odooConfigured || !selectedPosConfigId) return;
    refreshSession(selectedPosConfigId);
    const ids = (selectedConfig && Array.isArray(selectedConfig.payment_method_ids)) ? selectedConfig.payment_method_ids : [];
    if (!ids.length) return;
    // Cancellation guard, like every other async effect on this page. Switching POS A -> B while A's
    // read is still in flight would otherwise let A's methods land last and sit against B's session,
    // which Odoo then rejects at payment time with "The payment method selected is not allowed in the
    // config of the POS session."
    let cancelled = false;
    odooSafe('pos.payment.method', 'read', { ids, fields: ['id', 'name', 'is_cash_count'] }).then((r) => {
      if (cancelled) return;
      if (!r.ok || !Array.isArray(r.data)) { setPaymentMethods([]); return; }
      setPaymentMethods(r.data);
      // A non-cash method is the sensible default for an online/desk ticket sale; a cash payment on a
      // cash-control session also drags in the counted-cash step at close.
      const preferred = r.data.find((m) => !m.is_cash_count) || r.data[0];
      setSelectedPaymentMethodId(preferred ? String(preferred.id) : '');
      // Guess the online/prepayment method by name before falling back to any non-cash one — saves
      // picking it every time on an instance that already has one set up.
      const onlineGuess = r.data.find((m) => /online|prepay|adyen|stripe|web|ecom/i.test(m.name || ''))
        || r.data.find((m) => !m.is_cash_count) || r.data[0];
      setOnlinePaymentMethodId(onlineGuess ? String(onlineGuess.id) : '');
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured, selectedPosConfigId, selectedConfig]);

  async function handleOpenSession() {
    if (!selectedPosConfigId || sessionBusy) return;
    setSessionBusy(true);
    setSessionStatus({ text: 'Opening a session…', cls: '' });
    // Step 1 — create. Note pos.session.create internally calls action_pos_session_open, which despite
    // the name leaves the session in 'opening_control'.
    const created = await odooSafe('pos.session', 'create', { vals_list: [{ config_id: Number(selectedPosConfigId) }] });
    if (!created.ok) {
      setSessionStatus({ text: `✘ Could not create the session: ${odooError(created)}`, cls: 'err' });
      setSessionBusy(false);
      return;
    }
    const sessionId = firstCreatedId(created.data);
    if (!sessionId) {
      setSessionStatus({ text: '✘ Odoo accepted the session create but returned no id — check Point of Sale ▸ Sessions before retrying, so a second one isn\'t created.', cls: 'err' });
      setSessionBusy(false);
      return;
    }
    // Step 2 — the call that actually opens it (header point 3).
    const opened = await odooSafe('pos.session', 'set_opening_control', { ids: [sessionId], cashbox_value: 0, notes: 'Opened from the NGCP Structure Simulator (Odoo ticket booking).' });
    if (!opened.ok) {
      setSessionStatus({ text: `✘ Session ${sessionId} was created but could not be opened: ${odooError(opened)}. It is sitting in "opening control" in Odoo — open or delete it there.`, cls: 'err' });
      setSessionBusy(false);
      return;
    }
    await refreshSession(selectedPosConfigId);
    setSessionBusy(false);
  }

  async function handleCloseSession() {
    if (!session || sessionBusy) return;
    setSessionBusy(true);
    setSessionStatus({ text: 'Closing the session…', cls: '' });
    if (selectedConfig?.cash_control) {
      // Required before close on a cash-control session. 0 is honest here: this page never takes cash,
      // so nothing has been added to the drawer by it.
      const cash = await odooSafe('pos.session', 'post_closing_cash_details', { ids: [session.id], counted_cash: 0 });
      if (!cash.ok) {
        setSessionStatus({ text: `✘ Could not post the closing cash details: ${odooError(cash)}`, cls: 'err' });
        setSessionBusy(false);
        return;
      }
    }
    const closed = await odooSafe('pos.session', 'close_session_from_ui', { ids: [session.id] });
    if (!closed.ok) {
      setSessionStatus({ text: `✘ Could not close the session: ${odooError(closed)}`, cls: 'err' });
    } else if (closed.data && closed.data.successful === false) {
      // close_session_from_ui reports a refusal in the BODY with a 200 — most often "there are still
      // draft orders" — so `ok` alone is not the verdict here.
      setSessionStatus({ text: `✘ Odoo refused to close the session: ${closed.data.message || 'no reason given'}`, cls: 'err' });
    } else {
      setSessionStatus({ text: '✔ Session closed and posted.', cls: 'ok' });
    }
    await refreshSession(selectedPosConfigId);
    setSessionBusy(false);
  }

  // --- partner (only needed for an invoice) -----------------------------------------------------

  async function handleSearchPartner() {
    if (!partnerQuery.trim()) return;
    setPartnerStatus({ text: 'Searching…', cls: '' });
    const r = await odooSafe('res.partner', 'name_search', { name: partnerQuery.trim(), limit: 20 });
    if (!r.ok || !Array.isArray(r.data)) {
      setPartnerStatus({ text: `✘ ${odooError(r)}`, cls: 'err' });
      return;
    }
    setPartnerMatches(r.data.map(([id, name]) => ({ id, name })));
    setPartnerStatus(r.data.length ? { text: '', cls: '' } : { text: 'No match — "Create from the booking details" below makes one.', cls: 'warn' });
  }

  async function handleCreatePartner() {
    const name = customerName.trim() || partnerQuery.trim();
    if (!name) { setPartnerStatus({ text: '✘ Enter a name in step 4 (or in the search box) first.', cls: 'err' }); return; }
    setPartnerStatus({ text: 'Creating…', cls: '' });
    const vals = { name };
    if (customerEmail.trim()) vals.email = customerEmail.trim();
    if (customerPhone.trim()) vals.phone = customerPhone.trim();
    const r = await odooSafe('res.partner', 'create', { vals_list: [vals] });
    const id = r.ok ? firstCreatedId(r.data) : null;
    if (!id) { setPartnerStatus({ text: `✘ Could not create the customer: ${odooError(r)}`, cls: 'err' }); return; }
    setSelectedPartner({ id, name });
    setPartnerStatus({ text: `✔ Created customer ${name} (id ${id}).`, cls: 'ok' });
  }

  // =============================================================================================
  // Cart + hold
  // =============================================================================================

  // Which way the VAT falls for the cart as a whole — 'included' (the catalogue price already contains
  // it), 'excluded' (it is added on top), 'mixed', or 'none'. Read off the lines rather than recomputed,
  // so it can never disagree with the arithmetic that produced the totals.
  const cartTaxMode = useMemo(() => {
    const taxed = cart.filter((l) => l.taxIds && l.taxIds.length);
    if (!taxed.length) return 'none';
    const inc = taxed.filter((l) => l.taxIncluded).length;
    if (inc === taxed.length) return 'included';
    if (inc === 0) return 'excluded';
    return 'mixed';
  }, [cart]);

  const cartTotals = useMemo(() => {
    let excl = 0;
    let incl = 0;
    cart.forEach((l) => { excl += l.subtotalExcl; incl += l.subtotalIncl; });
    const total = round2(incl);
    const untaxed = round2(excl);
    return { untaxed, tax: round2(total - untaxed), total };
  }, [cart]);

  // Ticks once a second only while a hold is live — the countdown display, and the thing that fires the
  // release below.
  useEffect(() => {
    if (!holdExpiresAt) return undefined;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [holdExpiresAt]);

  // Deletes a set of Hapio bookings, reporting exactly which ones refused. Note the `!del.ok` check as
  // well as the try/catch: the proxy resolves rather than throws on a non-2xx, so catching alone would
  // treat a 409/500 from Hapio as a successful release and quietly leave a real booking behind.
  const deleteBookings = useCallback(async (ids) => {
    const failures = [];
    for (const id of ids) {
      try {
        const del = await engineCallCtx('DELETE', `/bookings/${id}`);
        // A 404 means the engine already considers it gone, which is not a stuck booking.
        if (!del.ok && del.status !== 404) failures.push(id);
      } catch {
        failures.push(id);
      }
    }
    return failures;
  }, [engineCallCtx]);

  // Releasing whole cart LINES. One call per line when its seats were held as a group, falling back
  // to one per seat for anything without one. Returns the booking ids it could not release, so the
  // callers' messages are unchanged.
  const releaseCartLines = useCallback(async (lines) => {
    const failures = [];
    for (const line of lines) {
      const ids = line.hapioBookingIds || [];
      if (line.bookingGroupId) {
        try {
          const del = await engineCallCtx('DELETE', `/booking-groups/${line.bookingGroupId}`);
          if (del.ok || del.status === 404) continue;
        } catch { /* fall through to the per-seat path */ }
      }
      failures.push(...await deleteBookings(ids));
    }
    return failures;
  }, [engineCallCtx, deleteBookings]);

  const releaseHold = useCallback(async (reasonText) => {
    const lines = cartRef.current;
    setHoldExpiresAt(null);
    setCart([]);
    // A release ends the sale, so the next Fiscalize must be a NEW order — see startNewSale's comment
    // for what reusing the uuid across two different carts would do.
    startNewSale();
    const ids = lines.flatMap((l) => l.hapioBookingIds);
    const failures = await releaseCartLines(lines);
    if (failures.length) {
      setFiscalStatus({ text: `⚠ ${reasonText} — but ${failures.length} Hapio booking(s) could NOT be released (ids: ${failures.join(', ')}). These are real bookings; cancel them in Hapio.`, cls: 'warn' });
    } else if (ids.length) {
      setFiscalStatus({ text: `${reasonText} — ${ids.length} Hapio booking(s) released.`, cls: 'warn' });
    }
  }, [releaseCartLines, startNewSale]);

  useEffect(() => {
    if (!holdExpiresAt) return;
    // A ref, not the `fiscalBusy` state, so this effect doesn't need to re-run to see the change.
    // Without this guard the countdown can fire DURING a post — sync_from_ui does payment
    // processing, picking creation and (with to_invoice) invoice generation, so taking >3s is normal —
    // and delete the Hapio bookings of a sale that is about to become a paid, fiscalized POS order.
    // handleFiscalize also parks the countdown for the duration; this is the second line of defence.
    if (postInFlightRef.current) return;
    if (nowTick >= holdExpiresAt) releaseHold('The 1-minute hold expired');
  }, [nowTick, holdExpiresAt, releaseHold]);

  // Leaving the page must not orphan a hold. The cart lives in this component (unlike the tcPOS cart,
  // which lives in AppRoot's useCart and survives tab switches), and AppRoot mounts routes
  // conditionally, so any nav click unmounts this page — without this, the Hapio bookings would sit
  // there tagged `ngcp_odoo_cart_hold: 'true'` forever, never released and never sold.
  //
  // Fire-and-forget: the component is going away, so there is nobody to report to and no state to set.
  // Reads cartRef (not `cart`) because the effect is registered once with an empty dep list.
  useEffect(() => () => {
    const lines = cartRef.current;
    const ids = lines.flatMap((l) => l.hapioBookingIds);
    // Don't tear down a sale that is mid-post — an unmount during fiscalization is better left to the
    // server than resolved by deleting the bookings of an order that may already exist.
    if (!ids.length || postInFlightRef.current) return;
    // One call per line where there is a group to cancel, which is also fewer requests to get away
    // during an unmount that nobody can await.
    lines.forEach((l) => {
      if (l.bookingGroupId) {
        hapioCallCtxRef.current('DELETE', `/booking-groups/${l.bookingGroupId}`).catch(() => {});
      } else {
        (l.hapioBookingIds || []).forEach((id) => {
          hapioCallCtxRef.current('DELETE', `/bookings/${id}`).catch(() => {});
        });
      }
    });
  }, []);

  // A full browser reload/close can't be awaited, so it gets a warning rather than a silent orphan.
  useEffect(() => {
    function onBeforeUnload(e) {
      if (!cartRef.current.length) return undefined;
      e.preventDefault();
      e.returnValue = '';
      return '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  async function handleRemoveLine(key) {
    const line = cart.find((l) => l.key === key);
    if (!line) return;
    const remaining = cart.filter((l) => l.key !== key);
    setCart(remaining);
    if (!remaining.length) {
      setHoldExpiresAt(null);
      startNewSale(); // the cart is empty again; whatever comes next is a different sale
    }
    const failures = await releaseCartLines([line]);
    if (failures.length) {
      setFiscalStatus({ text: `⚠ The line was removed, but ${failures.length} of its Hapio booking(s) could NOT be released (ids: ${failures.join(', ')}). These are real bookings; cancel them in Hapio.`, cls: 'warn' });
    }
  }

  // "Add to cart" — identical in shape to the tcPOS page's handleConfirmBooking (fresh availability
  // recheck, then one real Hapio booking per ticket, which IS the hold), but the success path pushes a
  // priced line onto this page's own cart instead of calling into useCart/Medusa.
  async function handleAddToCart() {
    if (addInProgress || !selectedSlot) return;
    if (!customerName.trim() || !customerEmail.trim() || !customerPhone.trim()) {
      setAddStatus({ text: '✘ Fill in name, email and phone first.', cls: 'err' });
      return;
    }
    if (!templateForSelectedService) {
      setAddStatus({ text: '✘ This Service has no Odoo product — map one in step 1b before booking, or the ticket cannot be fiscalized.', cls: 'err' });
      return;
    }
    setAddInProgress(true);
    setAddStatus({ text: 'Reading the Odoo product and price…', cls: '' });

    // Resolve BEFORE creating any Hapio booking. A missing product or an unsupported tax discovered
    // after the bookings exist would mean a rollback for something knowable up front.
    const product = await resolveTemplate(templateForSelectedService);
    if (product.error) {
      setAddStatus({ text: `✘ ${product.error}`, cls: 'err' });
      setAddInProgress(false);
      return;
    }
    // Price the line BEFORE any Hapio booking exists. A pricing failure discovered afterwards would mean
    // rolling back real bookings for something knowable up front.
    setAddStatus({ text: 'Asking Odoo to price the line\u2026', cls: '' });
    const priced = await priceLine(product, quantity);
    if (priced.error) {
      setAddStatus({ text: `✘ ${priced.error}`, cls: 'err' });
      setAddInProgress(false);
      return;
    }

    setAddStatus({ text: 'Confirming this time is still available…', cls: '' });
    let freshFreeResourceIds;
    try {
      const { from, to } = dayRangeForKey(selectedDateKey);
      const freshRaw = await fetchAllBookableSlots(engineCallCtx, selectedServiceId, { from, to, lounge: selectedLocationId });
      const freshSlots = mapAndSortSlots(freshRaw);
      const match = freshSlots.find((s) => s.startsAt === selectedSlot.startsAt && s.endsAt === selectedSlot.endsAt);
      freshFreeResourceIds = match ? match.freeResourceIds : [];
    } catch (e) {
      setAddStatus({ text: `✘ Could not confirm this time is still available (${e.message}) — try again.`, cls: 'err' });
      setAddInProgress(false);
      return;
    }
    if (freshFreeResourceIds.length < quantity) {
      setSelectedSlot(null);
      setAddStatus({
        text: freshFreeResourceIds.length === 0
          ? '✘ This time is no longer available — it was just taken. Pick another time below.'
          : `✘ Only ${freshFreeResourceIds.length} of the ${quantity} requested spot(s) are still free — pick another time, or lower the quantity.`,
        cls: 'err',
      });
      loadDaySlots();
      setAddInProgress(false);
      return;
    }

    setAddStatus({ text: `Booking ${quantity} ticket(s) in BookingEngine…`, cls: '' });
    const resourceIds = freshFreeResourceIds.slice(0, quantity);

    // ONE ATOMIC GROUP for the whole quantity. These are named capacity-1 Resources, so n tickets are
    // n Bookings - but `POST /booking-groups` places them in one transaction under a fixed lock
    // order, so either every ticket is held or none is.
    //
    // The loop this replaced could half-succeed, and the code below then carried the partial result
    // onward: it repriced for however many actually worked and sold THAT. A customer who asked for
    // four and is charged for three has a problem the engine can prevent outright, and the repricing
    // was only ever there because the booking step could come back short.
    let held;
    const failures = [];
    try {
      held = await holdMultiPlayerRideBooking(engineCallCtx, {
        count: resourceIds.length, // multi-player ride booking: the engine chooses the rigs
        productId: selectedServiceId,
        loungeId: selectedLocationId,
        startsAt: selectedSlot.startsAt,
        endsAt: selectedSlot.endsAt,
        holdTtlSeconds: undefined,
        metadata: {
          name: customerName.trim(), email: customerEmail.trim(), phone: customerPhone.trim(),
          // Distinct from the tcPOS cart's `ngcp_cart_hold` so a booking made here is recognisable as
          // belonging to the Odoo-fiscalized flow when looking at the engine directly.
          ngcp_odoo_cart_hold: 'true',
        },
      });
    } catch (e) {
      held = null;
      failures.push(Number.isInteger(e.failedIndex)
        ? `ticket ${e.failedIndex + 1} of ${quantity}: ${e.message}`
        : e.message);
    }

    const bookingIds = held ? held.bookings.map((b) => b.id) : [];
    setSelectedSlot(null);

    if (!bookingIds.length) {
      setAddStatus({
        text: `✘ Booking failed: ${failures.join('; ')}. Nothing was reserved — the tickets are held`
          + ' as one transaction, so a refusal leaves no partial booking behind. Pick a time again to retry.',
        cls: 'err',
      });
      loadDaySlots();
      setAddInProgress(false);
      return;
    }

    const qty = bookingIds.length;
    // Re-price only if fewer tickets were actually booked than asked for. Scaling the earlier figure
    // would reintroduce exactly the rounding error that using Odoo removed.
    let amounts = priced;
    if (qty !== quantity) {
      const repriced = await priceLine(product, qty);
      if (!repriced.error) amounts = repriced;
    }
    const { subtotalExcl, subtotalIncl } = amounts;
    const serviceName = services.find((s) => String(s.id) === String(selectedServiceId))?.name || `Service ${selectedServiceId}`;
    const locationName = locations.find((l) => String(l.id) === String(selectedLocationId))?.name || `Location ${selectedLocationId}`;
    // First line into an empty cart = a new sale = new idempotency keys. This is the airtight half of
    // the rule (releases rotate too, but this catches every other way a cart can have emptied).
    if (!cartRef.current.length) startNewSale();
    setCart((prev) => [...prev, {
      key: newUuid(),
      lineUuid: newUuid(),
      hapioBookingIds: bookingIds,
      // The group the seats were held as - one call releases them all, and it is what makes the
      // line's holds all-or-nothing rather than a set that can rot half-released.
      bookingGroupId: held ? held.groupId : '',
      serviceId: selectedServiceId,
      serviceName,
      locationName,
      startsAt: selectedSlot.startsAt,
      endsAt: selectedSlot.endsAt,
      quantity: qty,
      productId: product.productId,
      productName: product.name,
      priceUnit: product.priceUnit,
      taxIds: product.tax.ids,
      taxLabels: product.tax.labels,
      // Carried per line so the cart can state plainly whether the catalogue price already contains the
      // VAT or not — the single most confusing thing about a POS total, and not something to make the
      // operator infer from the arithmetic.
      taxIncluded: product.tax.included,
      taxRate: product.tax.rate,
      // 'odoo' = priced by account.tax.compute_all; 'local' = the fallback arithmetic, which Odoo will
      // store verbatim without checking, so it is worth showing.
      taxSource: amounts.source || 'odoo',
      subtotalExcl,
      subtotalIncl,
    }]);
    // Restarted on every add, matching the existing cart's behaviour.
    setHoldExpiresAt(Date.now() + CART_HOLD_DURATION_MS);
    setNowTick(Date.now());
    setReceipt(null);
    setInvoiceCheck(null);

    const failedNote = failures.length ? ` (${failures.length} of the ${resourceIds.length} could not be booked: ${failures.join('; ')})` : '';
    setAddStatus({ text: `✔ ${qty} ticket(s) held and added to the Odoo cart — 1 minute to fiscalize.${failedNote}`, cls: failures.length ? 'warn' : 'ok' });
    setCustomerName('');
    setCustomerEmail('');
    setCustomerPhone('');
    loadDaySlots();
    setAddInProgress(false);
  }

  // =============================================================================================
  // Fiscalization — the actual point of this page
  // =============================================================================================

  // Every failure exit from handleFiscalize goes through here. It clears the busy flag — which matters
  // more than it looks, because BOTH the Fiscalize button and the "Release hold & empty cart" button
  // are disabled while busy, so a stuck flag would strand the operator with live Hapio holds, an order
  // of unknown status and no way to act short of reloading — and it restarts the hold that was parked
  // for the duration of the post.
  function restartHold() {
    postInFlightRef.current = false;
    setFiscalBusy(false);
    if (cartRef.current.length) {
      setHoldExpiresAt(Date.now() + CART_HOLD_DURATION_MS);
      setNowTick(Date.now());
    }
  }

  async function handleFiscalize() {
    if (fiscalBusy || !cart.length) return;
    const payNow = paymentMode === 'now';
    // Prepaid: the money is already in, so the order goes in as an OPEN (draft) order that already
    // carries a payment. Confirmed against 19.0 pos_order.py: `payment_ids` is passed straight into
    // create() (only 'name' is stripped, :97-99), so the pos.payment rows are created by the ORM
    // regardless of state; _process_payment_lines then recomputes amount_paid from those rows (:195)
    // for draft orders too; and _process_saved_order skips action_pos_order_paid when draft (:158), so
    // the "Order is not fully paid" check never fires. Net effect at the till: the ride line at full
    // price, the prepayment already registered, remaining due 0.00 — and adding a drink makes only the
    // drink due, because amount_paid is recomputed from the payment rows while amount_total rises.
    const prepaid = paymentMode === 'paid_online';
    // A draft order needs an OPEN session just as much as a paid one does: _process_order rejects a
    // closed/closing session either way, and the order has to belong to the session the till will
    // recall it from.
    if (!session || session.state !== 'opened') {
      setFiscalStatus({ text: '✘ No OPEN POS session — open one in step 1b first.', cls: 'err' });
      return;
    }
    if (payNow && !selectedPaymentMethodId) {
      setFiscalStatus({ text: '✘ Pick a payment method in step 1b first.', cls: 'err' });
      return;
    }
    if (prepaid && !onlinePaymentMethodId) {
      setFiscalStatus({ text: '✘ Pick the payment method that represents the online prepayment (step 5).', cls: 'err' });
      return;
    }
    if (payNow && wantInvoice && !selectedPartner) {
      setFiscalStatus({ text: '✘ An invoice needs a customer — search for or create one in step 5 first.', cls: 'err' });
      return;
    }
    setFiscalBusy(true);
    // Set synchronously, before the first await: the expiry effect and the unmount cleanup both read
    // this ref rather than the state, so the guard is in place the instant this function starts.
    postInFlightRef.current = true;
    // PARK THE COUNTDOWN for the duration of the post. sync_from_ui does payment processing, picking
    // creation and, with to_invoice, invoice generation — several seconds is normal — and a hold that
    // expired mid-post would delete the Hapio bookings of an order that is about to be paid and
    // fiscalized. On a failure below the hold is restarted at its FULL duration rather than restored to
    // whatever was left of it: the operator needs time to read the error and act, and a hold that
    // expires the instant a retry fails is useless.
    setHoldExpiresAt(null);
    setFiscalStatus({ text: payNow ? 'Posting the paid POS order to Odoo…'
      : prepaid ? 'Creating the prepaid POS order in Odoo…'
        : 'Creating the open POS order in Odoo…', cls: '' });

    const now = new Date();
    const stamp = odooDatetime(now);
    const totals = cartTotals;
    // THE ONE LINE THAT DECIDES EVERYTHING DOWNSTREAM. _process_order reads
    // `draft = order.get('state') == 'draft'`, and on the not-draft path alone runs
    // _process_saved_order: _process_payment_lines, action_pos_order_paid, picking creation and, with
    // to_invoice, the invoice. Send 'draft' and Odoo stores the order and stops — which is precisely a
    // recallable, unpaid order, the Odoo equivalent of WOND `operation = S`.
    const order = {
      uuid: orderUuidRef.current,
      session_id: session.id,
      date_order: stamp,
      // 'draft' for BOTH the pay-on-site and the prepaid case: the order has to stay open so the till can
      // recall it and add to it. Prepaid differs only in carrying a payment already.
      state: payNow ? 'paid' : 'draft',
      // Only meaningful on the paid path — an unpaid draft has nothing to invoice, and _process_order
      // never reaches the invoice branch for a draft anyway.
      to_invoice: payNow ? !!wantInvoice : false,
      partner_id: selectedPartner ? selectedPartner.id : false,
      amount_total: totals.total,
      amount_tax: totals.tax,
      // Cosmetic either way — _process_payment_lines overwrites it with sum(payment_ids.amount) because
      // Odoo explicitly does not trust the client here. Sent truthfully all the same.
      amount_paid: (payNow || prepaid) ? totals.total : 0,
      // Non-zero change would require a cash payment method on the session; this page never gives change.
      amount_return: 0,
      lines: cart.map((l) => [0, 0, {
        product_id: l.productId,
        qty: l.quantity,
        price_unit: l.priceUnit,
        discount: 0,
        tax_ids: [[6, false, l.taxIds]],
        price_subtotal: l.subtotalExcl,
        price_subtotal_incl: l.subtotalIncl,
        full_product_name: `${l.productName} — ${l.serviceName} ${new Date(l.startsAt).toLocaleString()}`,
        uuid: l.lineUuid,
        price_type: 'original',
      }]),
      // No payment at all on the on-site path — an empty x2many is a valid value and is what leaves the
      // order genuinely open. (_process_payment_lines, which is the only thing that reads
      // `amount_return`, is never reached for a draft.)
      // Prepaid carries the same single full-amount payment as "pay now" — the only difference is the
      // method (money taken outside Odoo) and that the order stays draft around it.
      payment_ids: (payNow || prepaid) ? [[0, 0, {
        payment_method_id: Number(payNow ? selectedPaymentMethodId : onlinePaymentMethodId),
        amount: totals.total,
        payment_date: stamp,
        ...(prepaid && pspReference.trim() ? { transaction_id: pspReference.trim() } : {}),
        // Stable across retries, rotated with the order uuid — see startNewSale's comment. It matters
        // more than usual here: on a re-sync of an existing order Odoo rewrites a CREATE command whose
        // uuid already exists into an UPDATE (pos_order.py:118-123), and pos.payment has a unique
        // constraint on uuid — so a stable uuid is what stops a retry adding a second payment.
        uuid: paymentUuidRef.current,
      }]] : [],
    };

    // `company_id` is deliberately NOT sent on the order: it is required=True, and Odoo's own
    // _complete_values_from_session fills it from the session's config. Sending `false` because this
    // instance's pos.config happened not to expose company_id to the field probe would fail the create
    // outright, since the key would then exist and setdefault would leave the `false` in place.
    if (companyId) order.company_id = companyId;

    // `generate_pdf: false` matters whenever to_invoice is true: _generate_pos_order_invoice renders and
    // e-mails the invoice PDF on the request thread by default, which over an API call is slow and not
    // wanted here. `device_identifier` is 19.0's spelling — it was `login_number` up to 18.0.
    const context = { device_identifier: 'ngcp-simulator', generate_pdf: false };
    if (companyId) context.allowed_company_ids = [companyId];

    const result = await odooSafe('pos.order', 'sync_from_ui', { orders: [order], context });
    if (!result.ok) {
      // The cart and the Hapio holds are deliberately LEFT ALONE on failure. The order uuid is stable,
      // so pressing the button again is a retry of the same order, not a second one.
      setFiscalStatus({ text: `✘ Odoo refused the order: ${odooError(result)} — the cart and the holds are untouched; fix the cause and press the button again (the same order id is reused, so an immediate retry cannot double-post).`, cls: 'err' });
      restartHold();
      return;
    }

    // 19.0's sync_from_ui returns read_pos_data(...) — a dict keyed by model, not a list of ids (that
    // was <=17). Both shapes are read, because an older instance would otherwise look like a failure.
    const payload = result.data;
    const posted = Array.isArray(payload?.['pos.order']) ? payload['pos.order'][0]
      : (Array.isArray(payload) && typeof payload[0] === 'object' ? payload[0] : null);
    const postedId = posted?.id ?? (Array.isArray(payload) && typeof payload[0] === 'number' ? payload[0] : null);

    if (!postedId) {
      setFiscalStatus({ text: '⚠ Odoo accepted the call but the response did not contain a POS order — the order may or may not exist. Check Point of Sale ▸ Orders before doing anything else: pressing the button again writes to the SAME order (safe), but releasing the cart first and then selling to someone else starts a genuinely new one.', cls: 'warn' });
      restartHold();
      return;
    }

    // Read the order back rather than trusting the echo: this is the fiscal record, and what Odoo says
    // it stored is the only version that matters.
    const back = await odooSafe('pos.order', 'read', {
      ids: [postedId],
      fields: ['id', 'name', 'pos_reference', 'tracking_number', 'state', 'amount_total', 'amount_tax', 'amount_paid', 'date_order', 'account_move', 'partner_id', 'session_id'],
    });
    const record = back.ok && Array.isArray(back.data) ? back.data[0] : posted;
    setReceipt(record || { id: postedId });
    // "Paid" for the purposes of the receipt card means "finalized and fiscal". A prepaid order is
    // settled but still OPEN, so it is not that.
    setReceiptWasPaid(payNow);
    loadOrderLines([postedId]);

    // The holds become permanent here: the bookings stay, the countdown stops, the cart empties.
    const bookedIds = cart.flatMap((l) => l.hapioBookingIds);
    setHoldExpiresAt(null);
    setCart([]);
    startNewSale(); // this sale is done; the next Fiscalize must be a different order

    // Best-effort traceability both ways: stamp the POS receipt number onto each Hapio booking so the
    // booking can be traced to its fiscal document without going through this app. Non-fatal — a Hapio
    // deployment that rejects the PATCH does not invalidate a POS order that already exists.
    let metaFailures = 0;
    for (const id of bookedIds) {
      try {
        const patch = await engineCallCtx('PATCH', `/bookings/${id}`, {
          metadata: {
            ngcp_odoo_cart_hold: 'false',
            ngcp_odoo_pos_order_id: String(postedId),
            ngcp_odoo_pos_reference: String(record?.pos_reference || ''),
            // The number the customer quotes on arrival, and what staff searches the till by.
            ngcp_odoo_tracking_number: String(record?.tracking_number || ''),
            ngcp_odoo_paid: (payNow || prepaid) ? 'true' : 'false',
            ngcp_odoo_order_state: payNow ? 'paid' : 'open',
          },
        });
        if (!patch.ok) metaFailures += 1;
      } catch {
        metaFailures += 1;
      }
    }

    const metaNote = metaFailures ? ` (${metaFailures} Hapio booking(s) could not be stamped with the order number — cosmetic only, the order exists.)` : '';
    if (payNow) {
      setFiscalStatus({ text: `✔ Fiscalized in Odoo POS — receipt ${record?.pos_reference || postedId}, state "${record?.state || 'paid'}".${metaNote}`, cls: 'ok' });
    } else if (prepaid) {
      const stillDue = round2(Number(record?.amount_total ?? totals.total) - Number(record?.amount_paid ?? totals.total));
      setFiscalStatus({
        text: `✔ Prepaid order ${record?.tracking_number ? `#${record.tracking_number}` : record?.pos_reference || postedId} created in Odoo — ${money(record?.amount_paid ?? totals.total, currencyLabel)} already paid, still due ${money(stillDue, currencyLabel)}. It stays open, so the till can add drinks or anything else and only charge the difference.${metaNote}`,
        cls: 'ok',
      });
    } else {
      setFiscalStatus({ text: `✔ Open order ${record?.tracking_number ? `#${record.tracking_number}` : record?.pos_reference || postedId} created in Odoo — unpaid, sitting in session ${session.name || session.id}. Recall it at the till when the customer arrives and tender it there.${metaNote}`, cls: 'ok' });
    }

    // If an invoice was asked for, cross-check it. This is the only genuinely independent check
    // available: the POS order's tax is whatever this page computed and Odoo accepted, but an
    // account.move's tax is computed by Odoo's own engine. A mismatch means the rate used here is wrong.
    const moveId = m2oId(record?.account_move);
    if (payNow && wantInvoice && moveId) await checkInvoice(moveId, record);
    postInFlightRef.current = false;
    setFiscalBusy(false);
    loadOpenOrders(); // the open-orders panel below is now out of date either way
  }

  // One search_read for however many orders are on screen, not one per order — the same
  // don't-search-in-a-loop rule the Products (Odoo) tab's category counts follow. Merged into the
  // existing map rather than replacing it, so a receipt card and the 5b list can both keep their lines.
  const loadOrderLines = useCallback(async (orderIds) => {
    const ids = (orderIds || []).filter((id) => id != null);
    if (!ids.length) return;
    const r = await odooSafe('pos.order.line', 'search_read', {
      domain: [['order_id', 'in', ids]],
      fields: ['id', 'order_id', 'full_product_name', 'product_id', 'qty', 'price_unit', 'discount', 'price_subtotal', 'price_subtotal_incl'],
      order: 'id asc', limit: 500,
    });
    if (!r.ok || !Array.isArray(r.data)) return;
    const grouped = {};
    r.data.forEach((line) => {
      const oid = m2oId(line.order_id);
      if (oid == null) return;
      (grouped[oid] = grouped[oid] || []).push(line);
    });
    setOrderLinesById((prev) => ({ ...prev, ...grouped }));
  }, [odooSafe]);

  // --- Open (unpaid) orders in this session ---------------------------------------------------
  // The proof that "create it now, pay on-site later" actually landed: these are read straight back out
  // of Odoo, not remembered locally, so what shows here is what the till will find. In Odoo these appear
  // in the POS's own order/ticket list for the session; this panel exists so the round trip can be
  // checked without opening Odoo.
  const loadOpenOrders = useCallback(async () => {
    // Token-guarded like refreshSession and the slot/month readers. Without it, a read started for POS A
    // can resolve after one for POS B and leave A's rows on screen against B's session — and "Settle
    // now" would then push A's order uuid with B's session_id, which Odoo honours by MOVING the order
    // into session B (pos_order.py:105-106).
    const myToken = ++openOrdersTokenRef.current;
    if (!session) { setOpenOrders([]); return; }
    setOpenOrdersStatus({ text: 'Reading the session\u2019s open orders\u2026', cls: '' });
    const r = await odooSafe('pos.order', 'search_read', {
      domain: [['session_id', '=', session.id], ['state', '=', 'draft']],
      fields: ['id', 'name', 'pos_reference', 'tracking_number', 'amount_total', 'amount_paid', 'date_order', 'partner_id', 'uuid'],
      order: 'id desc', limit: 50,
    });
    if (myToken !== openOrdersTokenRef.current) return; // a newer read has since started
    if (!r.ok || !Array.isArray(r.data)) {
      setOpenOrdersStatus({ text: `✘ ${odooError(r)}`, cls: 'err' });
      return;
    }
    setOpenOrders(r.data);
    const due = r.data.reduce((sum, o) => sum + round2(Number(o.amount_total || 0) - Number(o.amount_paid || 0)), 0);
    setOpenOrdersStatus(r.data.length
      ? { text: `${r.data.length} open order(s) in this session — ${money(round2(due), currencyLabel)} still to collect.`, cls: 'warn' }
      : { text: 'No open orders in this session.', cls: 'ok' });
    loadOrderLines(r.data.map((o) => o.id));
  }, [odooSafe, session, loadOrderLines, currencyLabel]);

  useEffect(() => { loadOpenOrders(); }, [loadOpenOrders]);

  // Settles an open order from here instead of at the till. Normally the till does this — the button
  // exists so the recall-and-pay half of the round trip can be proven from the API side too.
  //
  // It works by pushing the SAME uuid back through sync_from_ui with state 'paid' and a payment.
  // _get_open_order matches on uuid and updates the existing order; only a DRAFT order can be updated
  // that way (a non-draft match is silently discarded), which is exactly the safety property wanted
  // here: settling twice cannot produce a second payment, it just does nothing the second time.
  async function handleSettleOpenOrder(row) {
    if (settlingId) return;
    if (!row.uuid) {
      // Without a uuid, _get_open_order matches nothing and Odoo would treat the patch as a NEW order —
      // creating a line-less order carrying a total. Refuse rather than manufacture one.
      setOpenOrdersStatus({ text: `✘ Order ${row.tracking_number || row.id} has no uuid in Odoo — settle it at the till instead.`, cls: 'err' });
      return;
    }
    setSettlingId(row.id);
    setOpenOrdersStatus({ text: `Checking order ${row.tracking_number || row.id}…`, cls: '' });

    // RE-READ BEFORE BUILDING THE PATCH. The row on screen came from a search_read that can be minutes
    // old, and the till may well have touched the order since — that is the whole point of a recallable
    // order. Two things go wrong if the stale row is trusted:
    //   • the amount. Staff add a CHF 5 drink to a 35.00 prepaid order; the stale row still says
    //     total 35 / paid 35, so the button reads "Close (nothing due)" and the patch would write
    //     amount_total = 35 back over the real 40 (pos_order.py:138 does a plain write, and amount_total
    //     is a stored field with no compute). action_pos_order_paid then compares the STALE total and
    //     passes, so the order closes, the drink is given away, and the order's total no longer matches
    //     the sum of its own lines.
    //   • the state. If the till already tendered it, sync_from_ui silently discards a push against a
    //     non-draft order, the read-back says "paid", and this would report money as collected that
    //     never was.
    const fresh = await odooSafe('pos.order', 'read', {
      ids: [row.id], fields: ['id', 'uuid', 'state', 'amount_total', 'amount_paid', 'tracking_number'],
    });
    const cur = fresh.ok && Array.isArray(fresh.data) ? fresh.data[0] : null;
    if (!cur) {
      setOpenOrdersStatus({ text: `✘ Could not re-read order ${row.tracking_number || row.id} before settling: ${odooError(fresh)}`, cls: 'err' });
      setSettlingId(null);
      return;
    }
    if (cur.state !== 'draft') {
      setOpenOrdersStatus({ text: `⚠ Order ${cur.tracking_number || row.id} is already "${cur.state}" — it was settled elsewhere, probably at the till. Nothing was charged here.`, cls: 'warn' });
      setSettlingId(null);
      loadOpenOrders();
      return;
    }

    const remaining = round2(Number(cur.amount_total || 0) - Number(cur.amount_paid || 0));
    if (remaining > 0 && !selectedPaymentMethodId) {
      setOpenOrdersStatus({ text: `✘ ${money(remaining, currencyLabel)} is still due on this order — pick a payment method in step 1b first.`, cls: 'err' });
      setSettlingId(null);
      return;
    }

    setOpenOrdersStatus({ text: `Settling order ${cur.tracking_number || row.id}…`, cls: '' });
    const stamp = odooDatetime(new Date());
    // Only `state` and the payment are sent. Deliberately NOT sent:
    //   • `lines` — the order already has them, and [0,0,{...}] commands would append duplicates.
    //     (An empty array is skipped entirely by `if order.get(field)`, so it is a no-op either way.)
    //   • `amount_total` — already correct on the record, and writing a possibly-stale copy over it is
    //     finding #1 above.
    //   • `amount_paid` — Odoo overwrites it from the payment rows regardless ("we don't trust the
    //     client", pos_order.py:195).
    const patch = {
      uuid: cur.uuid || row.uuid,
      session_id: session.id,
      state: 'paid',
      amount_return: 0,
      lines: [],
      // Only the REMAINDER is tendered. A prepaid order already carries its payment, so charging the
      // full total again would double-collect; a fully prepaid one gets no new payment at all and is
      // simply closed — action_pos_order_paid is already satisfied by the payment row that exists.
      //
      // The payment uuid is DERIVED from the order uuid rather than random, so retrying a settle that
      // half-failed updates the same payment instead of adding a second one (pos_order.py:118-123 turns
      // a CREATE whose uuid already exists into an UPDATE, and pos.payment.uuid is unique).
      payment_ids: remaining > 0 ? [[0, 0, {
        payment_method_id: Number(selectedPaymentMethodId),
        amount: remaining,
        payment_date: stamp,
        uuid: `${cur.uuid || row.uuid}-settle`,
      }]] : [],
    };
    if (companyId) patch.company_id = companyId;
    const context = { device_identifier: 'ngcp-simulator', generate_pdf: false };
    if (companyId) context.allowed_company_ids = [companyId];
    const r = await odooSafe('pos.order', 'sync_from_ui', { orders: [patch], context });
    if (!r.ok) {
      setOpenOrdersStatus({ text: `✘ Could not settle order ${cur.tracking_number || row.id}: ${odooError(r)}`, cls: 'err' });
      setSettlingId(null);
      return;
    }
    const back = await odooSafe('pos.order', 'read', {
      ids: [row.id],
      fields: ['id', 'name', 'pos_reference', 'tracking_number', 'state', 'amount_total', 'amount_tax', 'amount_paid', 'date_order', 'account_move', 'partner_id', 'session_id'],
    });
    const rec = back.ok && Array.isArray(back.data) ? back.data[0] : null;
    if (rec && (rec.state === 'paid' || rec.state === 'done')) {
      setReceipt(rec);
      setReceiptWasPaid(true);
      setInvoiceCheck(null); // the panel below belongs to whatever was shown before; it is not this order's
      loadOrderLines([rec.id]);
      setOpenOrdersStatus({
        text: `✔ Order ${rec.tracking_number || rec.id} is now "${rec.state}"${remaining > 0
          ? ` — ${money(remaining, currencyLabel)} collected`
          : ' — it was already fully prepaid, so nothing more was charged'}. See the fiscal record below.`,
        cls: 'ok',
      });
    } else {
      setOpenOrdersStatus({ text: `⚠ Odoo accepted the call but order ${rec?.tracking_number || row.id} is still "${rec?.state || 'unknown'}". Check it in Point of Sale ▸ Orders.`, cls: 'warn' });
    }
    setSettlingId(null);
    loadOpenOrders();
  }

  async function checkInvoice(moveId, posRecord) {
    const inv = await odooSafe('account.move', 'read', {
      ids: [moveId], fields: ['id', 'name', 'state', 'amount_untaxed', 'amount_tax', 'amount_total', 'invoice_date'],
    });
    if (!inv.ok || !Array.isArray(inv.data) || !inv.data[0]) {
      setInvoiceCheck({ error: `Could not read the invoice back: ${odooError(inv)}` });
      return;
    }
    const move = inv.data[0];
    const posTotal = Number(posRecord?.amount_total ?? 0);
    const posTax = Number(posRecord?.amount_tax ?? 0);
    const diffTotal = round2(Number(move.amount_total) - posTotal);
    const diffTax = round2(Number(move.amount_tax) - posTax);
    setInvoiceCheck({ move, diffTotal, diffTax, matches: Math.abs(diffTotal) < 0.01 && Math.abs(diffTax) < 0.01 });
  }

  async function handleInvoiceAfterwards() {
    if (!receipt?.id || fiscalBusy) return;
    if (!selectedPartner) { setFiscalStatus({ text: '✘ An invoice needs a customer — search for or create one below first.', cls: 'err' }); return; }
    setFiscalBusy(true);
    setFiscalStatus({ text: 'Creating the customer invoice…', cls: '' });
    // `generate_pdf: false` keeps Odoo from rendering and e-mailing the PDF on the request thread —
    // _generate_pos_order_invoice does that by default, which over an API call is slow and unwanted.
    const r = await odooSafe('pos.order', 'action_pos_order_invoice', { ids: [receipt.id], context: { generate_pdf: false } });
    if (!r.ok) {
      setFiscalStatus({ text: `✘ Could not invoice the order: ${odooError(r)}`, cls: 'err' });
      setFiscalBusy(false);
      return;
    }
    const back = await odooSafe('pos.order', 'read', {
      ids: [receipt.id], fields: ['id', 'name', 'pos_reference', 'tracking_number', 'state', 'amount_total', 'amount_tax', 'amount_paid', 'date_order', 'account_move', 'partner_id', 'session_id'],
    });
    const record = back.ok && Array.isArray(back.data) ? back.data[0] : receipt;
    setReceipt(record);
    const moveId = m2oId(record?.account_move);
    if (moveId) {
      await checkInvoice(moveId, record);
      setFiscalStatus({ text: '✔ Invoice created.', cls: 'ok' });
    } else {
      setFiscalStatus({ text: '⚠ Odoo accepted the call but the order still has no invoice — check it in Point of Sale ▸ Orders.', cls: 'warn' });
    }
    setFiscalBusy(false);
  }

  // =============================================================================================
  // Render
  // =============================================================================================
  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const todayK = dateKeyFromDate(new Date());
  const calendarCells = [];
  for (let i = 0; i < firstWeekday; i++) calendarCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) calendarCells.push(d);

  // null when the figure genuinely isn't known (a failed read-back leaves `receipt` as a bare {id}), so
  // the render can show an em dash instead of a made-up 0.00.
  const receiptTotal = Number(receipt?.amount_total);
  const receiptPaid = Number(receipt?.amount_paid);
  const receiptTax = Number(receipt?.amount_tax);
  const receiptUntaxed = (Number.isFinite(receiptTotal) && Number.isFinite(receiptTax)) ? round2(receiptTotal - receiptTax) : null;
  const receiptStillDue = (Number.isFinite(receiptTotal) && Number.isFinite(receiptPaid)) ? round2(receiptTotal - receiptPaid) : null;

  // The customer picker, shared by step 5 (before a pay-now sale) and step 6 (invoicing an order that
  // was already posted). It has to exist in BOTH places: step 5's copy lives inside the cart block, and
  // the cart is always empty by the time step 6's invoice button appears — so without a second copy
  // that button could only ever answer "an invoice needs a customer" with no way to pick one.
  const partnerPicker = (
    <div style={{ marginTop: 10, paddingLeft: 12, borderLeft: '2px solid var(--border)' }}>
      <div className="conn-grid">
        <div style={{ flex: '1 1 260px' }}>
          <label>Find an existing customer</label>
          <input value={partnerQuery} onChange={(e) => setPartnerQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSearchPartner(); }} placeholder="name or email" />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={handleSearchPartner}>Search</button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={handleCreatePartner}>Create from the booking details</button>
        </div>
      </div>
      {!!partnerMatches.length && (
        <div style={{ marginTop: 8 }}>
          {partnerMatches.map((p) => (
            <button key={p.id} className={`btn tiny ${selectedPartner?.id === p.id ? '' : 'secondary'}`}
              style={{ marginRight: 6, marginBottom: 6 }} onClick={() => setSelectedPartner(p)}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      {selectedPartner && <p className="desc" style={{ margin: '6px 0 0' }}>✔ Invoice to <strong>{selectedPartner.name}</strong> (id {selectedPartner.id}).</p>}
      {partnerStatus.text && <div className={`status-line ${partnerStatus.cls}`}>{partnerStatus.text}</div>}
    </div>
  );

  // True if ANY line fell back to local arithmetic — one such line makes the whole total provisional.
  const cartComputedLocally = cart.some((l) => l.taxSource === 'local');
  // The selected POS's company rounding, only when it is the one that can cause a cent of drift.
  const roundGloballyWarning = !!companyId && companyRounding[companyId] === 'round_globally';

  const secondsLeft = holdExpiresAt ? Math.max(0, Math.ceil((holdExpiresAt - nowTick) / 1000)) : 0;
  const sessionReady = !!session && session.state === 'opened';
  const invoiceJournalMissing = !!selectedConfig && Object.prototype.hasOwnProperty.call(selectedConfig, 'invoice_journal_id') && !selectedConfig.invoice_journal_id;

  return (
    <div className="page">
      <div className="card">
        <h2>Odoo ticket booking</h2>
        <p className="desc">
          The Odoo-only twin of "Hapio Ticket Booking": the same Hapio availability flow, but the sale
          becomes a real <strong>Odoo POS order</strong> (<code>pos.order</code>) instead of a WOND/tcPOS
          transaction — either left <strong>open and unpaid</strong> for the till to recall and tender when
          the customer arrives (the default, and the Odoo equivalent of WOND <code>operation = S</code>), or
          paid and fiscalized here and now. Nothing on this page calls tcPOS, Kumo, WOND or Medusa — it
          exists to answer "can Odoo 19's POS do the job on its own?". The existing tcPOS booking page is
          untouched, so the two can be run side by side.
        </p>
        {!engineConfigured && (
          <div className="status-line err">✘ Hapio isn't configured — enter a base URL and API token in "Connection settings" at the top of the page.</div>
        )}
        {!odooConfigured && (
          <div className="status-line err">✘ Odoo isn't configured — enter a base URL and API key in "Connection settings" at the top of the page.</div>
        )}
      </div>

      {engineConfigured && odooConfigured && (
        <>
          {/* ---------------------------------------------------------------- 1. Location & service */}
          <div className="card">
            <h2>1. Location &amp; service</h2>
            <div className="conn-grid">
              <div style={{ flex: '1 1 240px' }}>
                <label>Location</label>
                <select value={selectedLocationId} onChange={(e) => { setSelectedLocationId(e.target.value); resetDownstream(); }}>
                  <option value="">{locationsLoading ? 'Loading…' : '— Select a location —'}</option>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name || `Id ${l.id}`}</option>)}
                </select>
                {locationsError && <div className="status-line err">✘ {locationsError}</div>}
              </div>
              <div style={{ flex: '1 1 240px' }}>
                <label>Service</label>
                <select value={selectedServiceId} onChange={(e) => { setSelectedServiceId(e.target.value); setServiceResources([]); setResourcesError(''); resetDownstream(); }}>
                  <option value="">{servicesLoading ? 'Loading…' : '— Select a service —'}</option>
                  {services.map((s) => <option key={s.id} value={s.id}>{s.name || `Id ${s.id}`}</option>)}
                </select>
                {servicesError && <div className="status-line err">✘ {servicesError}</div>}
              </div>
              <div style={{ flex: '0 0 auto' }}>
                <label>Tickets</label>
                <input type="number" min={1} value={quantity} style={{ width: 80 }}
                  onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))} />
              </div>
            </div>
            {selectedServiceId && (
              <p className="desc" style={{ marginTop: 10 }}>
                {resourcesLoading ? 'Loading resources for this service…'
                  : resourcesError ? `✘ ${resourcesError}`
                    : `${serviceResources.length} resource(s) available for this service in total.`}
                {!resourcesLoading && !resourcesError && serviceResources.length > 0 && quantity > serviceResources.length && (
                  <span style={{ color: 'var(--err)' }}> {quantity} tickets requested — no time can ever fit that many; lower the quantity or pick another service.</span>
                )}
              </p>
            )}
          </div>

          {/* ------------------------------------------------- 1b. Odoo POS, session, product mapping */}
          <div className="card">
            <h2>1b. Odoo Point of Sale</h2>
            <p className="desc">
              The POS whose session the ticket is rung up in — the Odoo equivalent of picking a tcPOS Shop
              on the other page. A session must be <strong>open</strong> before any order can post; Odoo's own
              <code> pos.session.create</code> leaves it in "opening control", so the "Open session" button
              below does both steps.
            </p>
            <div className="conn-grid">
              <div style={{ flex: '1 1 260px' }}>
                <label>Point of Sale</label>
                <select value={selectedPosConfigId} onChange={(e) => setSelectedPosConfigId(e.target.value)}>
                  <option value="">{posConfigFields === null ? 'Loading…' : '— Select a Point of Sale —'}</option>
                  {posConfigs.map((c) => <option key={c.id} value={c.id}>{c.name || `Id ${c.id}`}</option>)}
                </select>
                {posConfigsStatus.text && <div className={`status-line ${posConfigsStatus.cls}`}>{posConfigsStatus.text}</div>}
              </div>
              <div style={{ flex: '1 1 220px' }}>
                <label>Payment method</label>
                <select value={selectedPaymentMethodId} onChange={(e) => setSelectedPaymentMethodId(e.target.value)} disabled={!paymentMethods.length}>
                  <option value="">{paymentMethods.length ? '— Select —' : 'No method on this POS'}</option>
                  {paymentMethods.map((m) => <option key={m.id} value={m.id}>{m.name}{m.is_cash_count ? ' (cash)' : ''}</option>)}
                </select>
              </div>
            </div>

            {selectedConfig && (
              <>
                <table className="mini">
                  <tbody>
                    <tr><th style={{ width: 200 }}>Company</th><td>{m2oLabel(selectedConfig.company_id) || '—'}</td></tr>
                    <tr><th>Currency</th><td>{currencyLabel || '—'}</td></tr>
                    <tr><th>Pricelist</th><td>{m2oLabel(selectedConfig.pricelist_id) || '—'}</td></tr>
                    <tr><th>Invoice journal</th><td>{m2oLabel(selectedConfig.invoice_journal_id) || <span style={{ color: 'var(--err)' }}>not set</span>}</td></tr>
                    <tr><th>Cash control</th><td>{selectedConfig.cash_control ? 'Yes — counted cash is posted at close' : 'No'}</td></tr>
                    <tr><th>Session</th><td>{session ? `${session.name || session.id} — ${session.state}` : 'none open'}</td></tr>
                  </tbody>
                </table>
                {invoiceJournalMissing && (
                  <div className="status-line err" style={{ display: 'block', marginTop: 8 }}>
                    ✘ This Point of Sale has no invoice journal. Odoo refuses <em>every</em> order on such a POS —
                    including orders that aren't being invoiced — so set one in Point of Sale ▸ Configuration
                    before trying to fiscalize.
                  </div>
                )}
                <div className="btn-row">
                  <button className="btn" disabled={sessionBusy || sessionReady} onClick={handleOpenSession}>
                    {sessionBusy ? 'Working…' : 'Open session'}
                  </button>
                  <button className="btn secondary" disabled={sessionBusy || !session} onClick={handleCloseSession}>Close session</button>
                  {!!openOrders.length && (
                    <span className="status-line warn">⚠ {openOrders.length} open order(s) — Odoo will refuse to close until they are settled or cancelled (see 5b).</span>
                  )}
                  <button className="btn muted" disabled={sessionBusy} onClick={() => refreshSession(selectedPosConfigId)}>↻ Refresh</button>
                  {sessionStatus.text && <span className={`status-line ${sessionStatus.cls}`}>{sessionStatus.text}</span>}
                </div>
              </>
            )}

            <h2 style={{ marginTop: 18 }}>Service → Odoo product</h2>
            <p className="desc">
              A POS line needs an Odoo product, and the page resolves one without being asked wherever it can.
              In order of strength: a choice made here for this Service (kept <strong>in this browser
              only</strong>), then the <strong>NGCP hub row</strong> (<code>ngcp_article_medusa_link</code>,
              which already carries both <code>hapio_service_id</code> and <code>odoo_product_tmpl_id</code> —
              set it on "Manage Articles"), then an <strong>automatic match</strong> on the Service's exact name
              or internal reference. Only a single unambiguous automatic match is applied; several are offered
              as buttons instead. Whichever one applied is named on the label below, so a real link is never
              mistaken for a guess.
            </p>
            {hubLinksStatus.text && <div className={`status-line ${hubLinksStatus.cls}`}>{hubLinksStatus.text}</div>}
            {selectedServiceId && (
              <>
                <div className="conn-grid" style={{ marginTop: 10 }}>
                  <div style={{ flex: '1 1 320px' }}>
                    <label>
                      Odoo product for this Service
                      {matchSource === 'override' && ' — chosen here (local override)'}
                      {matchSource === 'link' && ' — from the NGCP link'}
                      {matchSource === 'name' && ' — matched automatically by name'}
                      {matchSource === 'reference' && ' — matched automatically by internal reference'}
                    </label>
                    <select
                      value={String(templateForSelectedService || '')}
                      onChange={(e) => {
                        const next = { ...productOverrides };
                        if (e.target.value) next[String(selectedServiceId)] = Number(e.target.value);
                        else delete next[String(selectedServiceId)];
                        setProductOverrides(next);
                        saveProductOverrides(next);
                      }}
                    >
                      <option value="">— none mapped —</option>
                      {odooProductChoices.map((p) => (
                        <option key={p.id} value={p.id}>{p.default_code ? `[${p.default_code}] ` : ''}{p.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {matchSource === 'link' && (
                  <div className="status-line ok">
                    ✔ Matched from the NGCP link row — this Service and this Odoo product are already paired on
                    the Articles page, so nothing needs picking here.
                  </div>
                )}
                {(matchSource === 'name' || matchSource === 'reference') && (
                  <div className="status-line warn">
                    ⚠ Matched automatically, by {matchSource === 'name' ? 'an exact name match' : 'the internal reference'} —
                    there is no recorded link between this Service and any Odoo product. It is a guess and it
                    lives only in this browser. Pair them properly on "Manage Articles" so every other part of
                    NGCP sees the same link.
                  </div>
                )}
                {!templateForSelectedService && autoMatches.candidates.length > 1 && (
                  <div style={{ marginTop: 8 }}>
                    <div className="status-line warn" style={{ display: 'block' }}>
                      ⚠ {autoMatches.candidates.length} Odoo products share this Service's {autoMatches.by === 'name' ? 'name' : 'reference'} —
                      picking one automatically would be a coin toss, so choose:
                    </div>
                    {autoMatches.candidates.map((c) => (
                      <button key={c.id} className="btn tiny secondary" style={{ marginRight: 6, marginTop: 6 }}
                        onClick={() => {
                          const next = { ...productOverrides, [String(selectedServiceId)]: Number(c.id) };
                          setProductOverrides(next);
                          saveProductOverrides(next);
                        }}>
                        {c.default_code ? `[${c.default_code}] ` : ''}{c.name}
                      </button>
                    ))}
                  </div>
                )}
                {productForSelectedService && (
                  <p className="desc" style={{ marginTop: 8 }}>
                    ✔ <strong>{productForSelectedService.name}</strong> — {money(productForSelectedService.priceUnit, currencyLabel)} per ticket
                    {/* The three no-single-rate cases are spelled out rather than collapsed into a
                        rate, because each means something different and "no tax on the product" is
                        wrong for two of them. Listing every company's tax here is what produced the
                        48.1% this page used to charge. */}
                    {productForSelectedService.tax.ambiguousWithoutCompany
                      ? ', tax not yet known — pick a Point of Sale'
                      : productForSelectedService.tax.noneForCompany
                        ? ', no tax for this company'
                        : productForSelectedService.tax.labels.length
                          ? `, ${productForSelectedService.tax.labels.join(' + ')}${productForSelectedService.tax.included ? ' (price includes tax)' : ''}`
                          : ', no tax on the product'}
                  </p>
                )}
                {resolveStatus.text && <div className={`status-line ${resolveStatus.cls}`}>{resolveStatus.text}</div>}
              </>
            )}
          </div>

          {/* ---------------------------------------------------------------------------- 2. Date */}
          {selectedLocationId && selectedServiceId && (
            <div className="card">
              <h2>2. Date</h2>
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button className="btn tiny" onClick={() => { const d = new Date(viewYear, viewMonth - 1, 1); setViewYear(d.getFullYear()); setViewMonth(d.getMonth()); }}>‹ Prev</button>
                <strong>{monthLabel}</strong>
                <button className="btn tiny" onClick={() => { const d = new Date(viewYear, viewMonth + 1, 1); setViewYear(d.getFullYear()); setViewMonth(d.getMonth()); }}>Next ›</button>
                {monthLoading && <span className="status-line">Loading availability…</span>}
                {monthError && <span className="status-line err">✘ {monthError}</span>}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, maxWidth: 420, marginTop: 10 }}>
                {WEEKDAY_LABELS.map((w) => (
                  <div key={w} style={{ textAlign: 'center', fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>{w}</div>
                ))}
                {calendarCells.map((d, i) => {
                  if (d === null) return <div key={`blank${i}`} />;
                  const key = dateKey(viewYear, viewMonth, d);
                  const available = monthAvailableDays.has(key);
                  const isPast = key < todayK;
                  const isSelected = key === selectedDateKey;
                  return (
                    <button
                      key={key}
                      className="btn tiny"
                      disabled={isPast || !available}
                      onClick={() => handleSelectDate(key)}
                      style={{
                        opacity: isPast ? 0.35 : (available ? 1 : 0.4),
                        background: isSelected ? 'var(--accent)' : (available && !isPast ? '#fff' : '#f2f2f2'),
                        color: isSelected ? '#fff' : (available && !isPast ? 'var(--accent)' : 'var(--muted)'),
                        border: `1px solid ${available && !isPast ? 'var(--accent)' : 'var(--border)'}`,
                      }}
                      title={available ? 'Has availability' : 'No availability'}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ----------------------------------------------------------------- 3. Available times */}
          {selectedDateKey && (
            <div className="card">
              <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>3. Available times ({quantity} ticket{quantity === 1 ? '' : 's'})</h2>
                <button className="btn tiny secondary" disabled={slotsLoading} onClick={() => loadDaySlots()}>↻ Refresh availability</button>
              </div>
              {slotsLoading && <div className="status-line">Checking availability for this date…</div>}
              {slotsError && <div className="status-line warn">⚠ {slotsError}</div>}
              {!slotsLoading && filteredSlots.length === 0 && (
                <p className="desc">
                  {rawSlots.length === 0
                    ? 'No availability at all on this date.'
                    : `This date has availability, but not for ${quantity} ticket(s) at once at any time — try a lower quantity or a different date.`}
                </p>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {filteredSlots.map((s) => {
                  const start = new Date(s.startsAt);
                  const end = new Date(s.endsAt);
                  const label = `${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – ${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
                  const isSelected = selectedSlot && selectedSlot.startsAt === s.startsAt;
                  return (
                    <button key={s.startsAt} className={`btn ${isSelected ? '' : 'secondary'}`} onClick={() => setSelectedSlot(s)}
                      title={`${s.freeResourceIds.length} resource(s) free`}>
                      {label} ({s.freeResourceIds.length} free)
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* --------------------------------------------------------------------- 4. Add to cart */}
          {selectedSlot && (
            <div className="card">
              <h2>4. Hold {quantity} ticket{quantity === 1 ? '' : 's'}</h2>
              <p className="desc">
                {new Date(selectedSlot.startsAt).toLocaleString()} – {new Date(selectedSlot.endsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })},
                {' '}using {quantity} of the {selectedSlot.freeResourceIds.length} free resource(s) for this time. Confirming creates one real
                Hapio booking per ticket — those bookings <em>are</em> the hold — and puts a priced line in the Odoo cart below.
              </p>
              <div className="conn-grid">
                <div><label>Name</label><input value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></div>
                <div><label>Email</label><input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} /></div>
                <div><label>Phone</label><input type="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} /></div>
              </div>
              {!templateForSelectedService && (
                <p className="desc" style={{ color: 'var(--err)' }}>✘ This Service has no Odoo product mapped — see step 1b.</p>
              )}
              <div className="btn-row">
                <button className="btn" disabled={addInProgress || !templateForSelectedService} onClick={handleAddToCart}>
                  {addInProgress ? 'Working…' : `Add ${quantity} ticket${quantity === 1 ? '' : 's'} to the Odoo cart`}
                </button>
              </div>
              <div className={`status-line ${addStatus.cls}`}>{addStatus.text}</div>
            </div>
          )}

          {/* ------------------------------------------------------- 5. The parallel cart + receipt */}
          <div className="card">
            <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0 }}>5. Odoo cart{cart.length ? ` (${cart.length} line${cart.length === 1 ? '' : 's'})` : ''}</h2>
              {holdExpiresAt && (
                <strong style={{ color: secondsLeft <= 15 ? 'var(--err)' : 'var(--accent)' }}>
                  hold: {secondsLeft}s
                </strong>
              )}
            </div>
            {!cart.length && <p className="desc">Empty. Book a slot above to put a line in it.</p>}
            {!!cart.length && (
              <>
                <table className="mini">
                  <thead>
                    <tr>
                      <th>Product</th><th>Booking</th><th style={{ textAlign: 'right' }}>Qty</th>
                      <th style={{ textAlign: 'right' }}>Unit</th><th>Tax</th>
                      <th style={{ textAlign: 'right' }}>Net</th><th style={{ textAlign: 'right' }}>Gross</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {cart.map((l) => (
                      <tr key={l.key}>
                        <td>{l.productName}</td>
                        <td>{l.serviceName} — {l.locationName}<br /><span style={{ color: 'var(--muted)' }}>{new Date(l.startsAt).toLocaleString()}</span></td>
                        <td style={{ textAlign: 'right' }}>{l.quantity}</td>
                        <td style={{ textAlign: 'right' }}>{money(l.priceUnit, '')}</td>
                        <td>
                          {l.taxLabels.length
                            ? `${l.taxLabels.join(' + ')} ${l.taxIncluded ? '(in the price)' : '(added on top)'}`
                            : '—'}
                          {l.taxSource === 'local' && <span className="pill">computed here, not by Odoo</span>}
                        </td>
                        <td style={{ textAlign: 'right' }}>{money(l.subtotalExcl, '')}</td>
                        <td style={{ textAlign: 'right' }}>{money(l.subtotalIncl, '')}</td>
                        <td><button className="remove-x" title="Remove and release its Hapio bookings" onClick={() => handleRemoveLine(l.key)}>×</button></td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'right', fontWeight: 600 }}>Untaxed</td>
                      <td colSpan={2} style={{ textAlign: 'right' }}>{money(cartTotals.untaxed, currencyLabel)}</td><td />
                    </tr>
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'right', fontWeight: 600 }}>Tax</td>
                      <td colSpan={2} style={{ textAlign: 'right' }}>{money(cartTotals.tax, currencyLabel)}</td><td />
                    </tr>
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'right', fontWeight: 700 }}>Total</td>
                      <td colSpan={2} style={{ textAlign: 'right', fontWeight: 700 }}>{money(cartTotals.total, currencyLabel)}</td><td />
                    </tr>
                  </tbody>
                </table>
                <div className={`status-line ${cartTaxMode === 'excluded' ? 'warn' : ''}`} style={{ display: 'block', marginTop: 10 }}>
                  {cartTaxMode === 'included' && <>✔ VAT is <strong>included</strong> in the catalogue price — the Total is what the customer pays, and the Untaxed line is it backed out.</>}
                  {cartTaxMode === 'excluded' && <>⚠ VAT is <strong>added on top</strong> of the catalogue price, because the tax on these products is configured price-<em>excluded</em> in Odoo.</>}
                  {cartTaxMode === 'mixed' && <>⚠ The lines in this cart mix price-included and price-excluded taxes — check each line's Tax column.</>}
                  {cartTaxMode === 'none' && <>No tax is configured on these products in Odoo.</>}
                </div>
                {cartTaxMode === 'excluded' && (
                  <p className="desc" style={{ marginTop: 6 }}>
                    If your shelf price is meant to already contain the VAT — which is the norm for a
                    consumer-facing price in Switzerland — that is an Odoo setting, not something to fix here:
                    open the tax in <strong>Accounting ▸ Configuration ▸ Taxes</strong> and turn on
                    <strong> "Included in Price"</strong>. A CHF 35.00 price then becomes 32.38 + 2.62 VAT = 35.00
                    instead of 35.00 + 2.84 = 37.84. (The POS's own
                    <code> iface_tax_included</code> setting only changes how the till <em>displays</em> the
                    figures; it does not change which side the tax falls on.)
                  </p>
                )}
                <p className="desc" style={{ marginTop: 6 }}>
                  {cartComputedLocally ? (
                    <>
                      ⚠ These amounts were computed <strong>by this page</strong>, not by Odoo — the
                      <code> account.tax.compute_all</code> call failed, so the local percentage arithmetic took
                      over. Odoo stores whatever total it is handed without rechecking it, so treat these as
                      provisional and fix the connection before relying on the receipt.
                    </>
                  ) : (
                    <>
                      These amounts come from <strong>Odoo's own tax engine</strong>
                      (<code>account.tax.compute_all</code>), not from arithmetic here — so price-included vs
                      price-excluded, non-percentage taxes and Odoo's own rounding are all handled the way the
                      rest of Odoo handles them. This page only decides <em>which</em> product and quantity;
                      Odoo decides the money.
                    </>
                  )}
                </p>
                {roundGloballyWarning && (
                  <p className="desc" style={{ color: 'var(--warn)' }}>
                    ⚠ This company is set to <strong>Round per Tax</strong> (<code>round_globally</code>, the
                    Odoo 19 default). Odoo prices each line on its own here, but reconciles rounding across all
                    lines when it books a document — so on a multi-line order the invoice's tax can differ from
                    this order's by a cent. That is Odoo's own behaviour, not a fault in the figures above.
                    Setting the company to "Round per Line" removes the discrepancy.
                  </p>
                )}

                <h2 style={{ fontSize: 14, marginTop: 18 }}>When is this paid?</h2>
                <div className="mode-toggle">
                  <label className={paymentMode === 'on_site' ? 'active' : ''}>
                    <input type="radio" name="odoo-payment-mode" checked={paymentMode === 'on_site'}
                      onChange={() => setPaymentMode('on_site')} />
                    Create the order now, pay on-site
                  </label>
                  <label className={paymentMode === 'paid_online' ? 'active' : ''}>
                    <input type="radio" name="odoo-payment-mode" checked={paymentMode === 'paid_online'}
                      onChange={() => setPaymentMode('paid_online')} />
                    Already paid online
                  </label>
                  <label className={paymentMode === 'now' ? 'active' : ''}>
                    <input type="radio" name="odoo-payment-mode" checked={paymentMode === 'now'}
                      onChange={() => setPaymentMode('now')} />
                    Pay now (fiscalize immediately)
                  </label>
                </div>
                <p className="desc" style={{ marginTop: 6 }}>
                  {paymentMode === 'on_site' ? (
                    <>
                      The order is written into Odoo straight away as an <strong>open, unpaid</strong> POS order
                      (<code>state: 'draft'</code>) in the session selected above. It shows up in the POS's own
                      order list, so staff recall it at the till when the customer arrives and tender it there —
                      the till produces the fiscal receipt, not this page. This is the Odoo equivalent of WOND's
                      <code> operation = S</code>, and the same reasoning as commerce_architecture.md §5d: nothing
                      closes and nothing dispatches to production before the customer is actually in the building.
                      The Hapio bookings stay; the countdown stops.
                    </>
                  ) : paymentMode === 'paid_online' ? (
                    <>
                      For a ticket the customer already paid for on the web. The order goes into Odoo
                      <strong> open</strong> (<code>state: 'draft'</code>) <strong>with the payment already
                      recorded on it</strong>, so the till shows the ride at its full price, the prepayment
                      registered against it, and <strong>{money(0, currencyLabel)} still due</strong>. Because it
                      stays open, staff can add a drink or a second ride at the venue and the till charges only
                      the difference — Odoo recomputes <code>amount_paid</code> from the payment rows while the
                      total rises. Nothing about the ride's price or VAT is faked: the revenue is booked in the
                      POS exactly as for a walk-in, and the payment simply says the money arrived elsewhere.
                    </>
                  ) : (
                    <>
                      The order is written <strong>and paid</strong> in one call: one payment for the full amount
                      with the method chosen in step 1b, which finalizes the order and produces a receipt number
                      immediately and closes it. Use this for a desk sale where nothing more will be added.
                    </>
                  )}
                </p>
                {paymentMode !== 'now' && (
                  <p className="desc" style={{ color: 'var(--warn)' }}>
                    ⚠ An open order blocks closing the session — Odoo refuses to close a session that still has
                    draft orders, prepaid ones included. Either close them at the till (or in step 5b below) or
                    cancel them in Odoo first. For a prepaid no-show that means someone still has to close the
                    order at the end of the day.
                  </p>
                )}

                {paymentMode === 'paid_online' && (
                  <div style={{ marginTop: 10, paddingLeft: 12, borderLeft: '2px solid var(--border)' }}>
                    <div className="conn-grid">
                      <div style={{ flex: '1 1 240px' }}>
                        <label>Payment method for the online prepayment</label>
                        <select value={onlinePaymentMethodId} onChange={(e) => setOnlinePaymentMethodId(e.target.value)} disabled={!paymentMethods.length}>
                          <option value="">{paymentMethods.length ? '— Select —' : 'No method on this POS'}</option>
                          {paymentMethods.map((m) => <option key={m.id} value={m.id}>{m.name}{m.is_cash_count ? ' (cash)' : ''}</option>)}
                        </select>
                        <div className="hint">
                          Give the webshop its own method (Point of Sale ▸ Configuration ▸ Payment Methods,
                          e.g. "Online prepayment") so the session breakdown separates money collected online
                          from money collected at this till.
                        </div>
                        {onlinePaymentMethodId && onlinePaymentMethodId === selectedPaymentMethodId && (
                          <div className="status-line warn">
                            ⚠ This is the same method the till uses, so the session report won't tell online
                            prepayments apart from cash-desk takings. Fine for a test; create a dedicated
                            method before this is used for real.
                          </div>
                        )}
                      </div>
                      <div style={{ flex: '1 1 220px' }}>
                        <label>PSP reference (optional)</label>
                        <input value={pspReference} onChange={(e) => setPspReference(e.target.value)} placeholder="Adyen / Stripe reference" />
                        <div className="hint">Stored on the POS payment's <code>transaction_id</code>.</div>
                      </div>
                    </div>
                  </div>
                )}

                {paymentMode === 'now' && (
                  <div className="checkbox-line">
                    <input id="odoo-want-invoice" type="checkbox" checked={wantInvoice} onChange={(e) => setWantInvoice(e.target.checked)} style={{ width: 'auto' }} />
                    <label htmlFor="odoo-want-invoice" style={{ margin: 0 }}>Also create a customer invoice (needs a customer)</label>
                  </div>
                )}

                {paymentMode === 'now' && wantInvoice && partnerPicker}

                <div className="btn-row">
                  <button
                    className="btn"
                    disabled={fiscalBusy || !sessionReady
                      || (paymentMode === 'now' && !selectedPaymentMethodId)
                      || (paymentMode === 'paid_online' && !onlinePaymentMethodId)}
                    onClick={handleFiscalize}
                  >
                    {fiscalBusy
                      ? (paymentMode === 'now' ? 'Posting…' : 'Creating…')
                      : (paymentMode === 'now'
                        ? `Fiscalize ${money(cartTotals.total, currencyLabel)} in Odoo POS`
                        : paymentMode === 'paid_online'
                          ? `Create the ${money(cartTotals.total, currencyLabel)} order in Odoo (already paid)`
                          : `Create the ${money(cartTotals.total, currencyLabel)} order in Odoo (pay on-site)`)}
                  </button>
                  <button className="btn danger" disabled={fiscalBusy} onClick={() => releaseHold('Hold released manually')}>
                    Release hold &amp; empty cart
                  </button>
                  {!sessionReady && <span className="status-line err">✘ No open POS session — see step 1b.</span>}
                  {paymentMode === 'now' && !selectedPaymentMethodId && sessionReady && (
                    <span className="status-line err">✘ No payment method selected — see step 1b.</span>
                  )}
                  {paymentMode === 'paid_online' && !onlinePaymentMethodId && sessionReady && (
                    <span className="status-line err">✘ No method selected for the online prepayment — see just above.</span>
                  )}
                </div>
              </>
            )}
            {fiscalStatus.text && <div className={`status-line ${fiscalStatus.cls}`} style={{ display: 'block', marginTop: 10 }}>{fiscalStatus.text}</div>}
          </div>

          {/* --------------------------------------------- 5b. Open orders waiting to be paid on-site */}
          {sessionReady && (
            <div className="card">
              <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>5b. Open orders in this session</h2>
                <button className="btn tiny secondary" disabled={!!settlingId} onClick={loadOpenOrders}>↻ Refresh</button>
              </div>
              <p className="desc" style={{ marginTop: 0 }}>
                Read straight back out of Odoo (<code>pos.order</code> where <code>state = 'draft'</code>), not
                remembered here — so what this lists is exactly what the till will find. In Odoo these appear in
                the POS's own order list for the session; staff recall one, add anything else the customer wants,
                and tender it. The <strong>order number</strong> is what the customer quotes on arrival.
              </p>
              {openOrdersStatus.text && <div className={`status-line ${openOrdersStatus.cls}`} style={{ display: 'block' }}>{openOrdersStatus.text}</div>}
              {!!openOrders.length && (
                <table className="mini">
                  <thead>
                    <tr>
                      <th>Order no.</th><th>Receipt ref.</th><th>Created (UTC)</th><th>Customer</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Already paid</th>
                      <th style={{ textAlign: 'right' }}>Still due</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {openOrders.map((o) => (
                      <Fragment key={o.id}>
                        <tr>
                          <td><strong>{o.tracking_number || '—'}</strong></td>
                          <td>{o.pos_reference || o.name || `id ${o.id}`}</td>
                          <td>{o.date_order || '—'}</td>
                          <td>{m2oLabel(o.partner_id) || '— (anonymous)'}</td>
                          <td style={{ textAlign: 'right' }}>{money(o.amount_total, currencyLabel)}</td>
                          <td style={{ textAlign: 'right' }}>
                            {Number(o.amount_paid) > 0
                              ? <>{money(o.amount_paid, '')}<span className="pill">prepaid</span></>
                              : '—'}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <strong>{money(round2(Number(o.amount_total || 0) - Number(o.amount_paid || 0)), '')}</strong>
                          </td>
                          <td>
                            <button className="btn tiny secondary" disabled={!!settlingId} onClick={() => handleSettleOpenOrder(o)}>
                              {settlingId === o.id
                                ? 'Settling…'
                                : (round2(Number(o.amount_total || 0) - Number(o.amount_paid || 0)) > 0 ? 'Settle now' : 'Close order')}
                            </button>
                          </td>
                        </tr>
                        <tr>
                          <td colSpan={8} style={{ paddingLeft: 18, background: '#fafbff' }}>
                            <OrderLinesTable lines={orderLinesById[o.id]} currency={currencyLabel} />
                          </td>
                        </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="desc" style={{ marginTop: 10 }}>
                "Settle now" is here to prove the recall-and-pay half of the round trip from the API side; in
                real life the till does this. It re-pushes the same order <code>uuid</code> through
                <code> sync_from_ui</code> with a payment, which Odoo matches to the existing order — and since
                only a <em>draft</em> order can be updated that way, settling twice cannot produce a second
                payment. It does not resend the lines (that would append duplicates), only the state and the
                payment.
              </p>
            </div>
          )}

          {/* ------------------------------------------------------------------------- 6. Receipt */}
          {receipt && (
            <div className="card">
              <h2>6. {receiptWasPaid ? 'Fiscal record in Odoo' : 'Open order in Odoo'}</h2>
              {!receiptWasPaid && (
                <p className="desc">
                  Created and <strong>still open</strong> — not a fiscal receipt yet; it becomes one when the till
                  closes it. Give the customer the <strong>order number</strong> below; staff recalls it in the POS
                  order list on arrival, adds anything else they want, and tenders whatever is still due.
                </p>
              )}
              <table className="mini">
                <tbody>
                  <tr><th style={{ width: 200 }}>POS order</th><td>{receipt.name || `id ${receipt.id}`}</td></tr>
                  <tr><th>Receipt number</th><td><strong>{receipt.pos_reference || '—'}</strong></td></tr>
                  <tr><th>Order number (KDS)</th><td>{receipt.tracking_number || '—'}</td></tr>
                  <tr><th>State</th><td>{receipt.state || '—'}</td></tr>
                  <tr><th>Date (UTC)</th><td>{receipt.date_order || '—'}</td></tr>
                  <tr><th>Session</th><td>{m2oLabel(receipt.session_id) || '—'}</td></tr>
                  <tr><th>Customer</th><td>{m2oLabel(receipt.partner_id) || '— (anonymous)'}</td></tr>
                  <tr><th>Untaxed</th><td>{money(receiptUntaxed, currencyLabel)}</td></tr>
                  <tr><th>Tax</th><td>{money(receipt.amount_tax, currencyLabel)}</td></tr>
                  <tr><th>Total</th><td><strong>{money(receipt.amount_total, currencyLabel)}</strong></td></tr>
                  <tr><th>Paid</th><td>{money(receipt.amount_paid, currencyLabel)}</td></tr>
                  <tr>
                    <th>Still due</th>
                    <td>
                      <strong>{money(receiptStillDue, currencyLabel)}</strong>
                      {/* Only labelled when the amounts are actually known — a read-back that failed leaves
                          `receipt` as a bare {id}, and calling that "prepaid" would be a confident lie. */}
                      {!receiptWasPaid && receiptStillDue !== null && receiptStillDue <= 0
                        && <span className="pill">prepaid — open for extras</span>}
                      {!receiptWasPaid && receiptStillDue !== null && receiptStillDue > 0
                        && <span className="pill">collect at the till</span>}
                    </td>
                  </tr>
                  <tr><th>Invoice</th><td>{m2oLabel(receipt.account_move) || '— (not invoiced)'}</td></tr>
                </tbody>
              </table>
              <h2 style={{ fontSize: 14, marginTop: 16 }}>What was bought</h2>
              <OrderLinesTable lines={orderLinesById[receipt.id]} currency={currencyLabel} />

              <p className="desc" style={{ marginTop: 10 }}>
                Read back from Odoo after posting, not echoed from what was sent. "draft" is an open, unpaid
                order the till can still recall and change; "paid" means it is closed and countable in the
                session; "done" means it has also been invoiced, or the session has been closed and posted.
              </p>
              {receiptWasPaid && !m2oId(receipt.account_move) && (
                <>
                  <h2 style={{ fontSize: 14, marginTop: 16 }}>Invoice this order</h2>
                  <p className="desc" style={{ marginBottom: 0 }}>
                    Odoo cannot invoice without a customer, so pick or create one here first.
                  </p>
                  {partnerPicker}
                  <div className="btn-row">
                    <button className="btn secondary" disabled={fiscalBusy || !selectedPartner} onClick={handleInvoiceAfterwards}>
                      Create a customer invoice for this order
                    </button>
                    {!selectedPartner && <span className="status-line warn">⚠ No customer selected yet.</span>}
                  </div>
                </>
              )}
              {!receiptWasPaid && (
                <p className="desc" style={{ marginTop: 10 }}>
                  No invoice is offered here: Odoo generates the invoice when the order is finalized, so there is
                  nothing to invoice until it is paid. Settle it in step 5b (or at the till) first.
                </p>
              )}
              {invoiceCheck && (
                <div style={{ marginTop: 12 }}>
                  <h2 style={{ fontSize: 14 }}>Invoice cross-check</h2>
                  {invoiceCheck.error ? (
                    <div className="status-line err">✘ {invoiceCheck.error}</div>
                  ) : (
                    <>
                      <table className="mini">
                        <tbody>
                          <tr><th style={{ width: 200 }}>Invoice</th><td>{invoiceCheck.move.name} ({invoiceCheck.move.state})</td></tr>
                          <tr><th>Untaxed</th><td>{money(invoiceCheck.move.amount_untaxed, currencyLabel)}</td></tr>
                          <tr><th>Tax (computed by Odoo)</th><td>{money(invoiceCheck.move.amount_tax, currencyLabel)}</td></tr>
                          <tr><th>Total</th><td>{money(invoiceCheck.move.amount_total, currencyLabel)}</td></tr>
                        </tbody>
                      </table>
                      <div className={`status-line ${invoiceCheck.matches ? 'ok' : 'err'}`} style={{ display: 'block', marginTop: 8 }}>
                        {invoiceCheck.matches
                          ? '✔ Odoo\'s own tax engine agrees with the amounts this page computed — the rate used for the POS order is right.'
                          : `✘ Odoo's invoice differs from the POS order by ${money(invoiceCheck.diffTotal, currencyLabel)} total / ${money(invoiceCheck.diffTax, currencyLabel)} tax. The POS order's tax was computed by this page and is wrong; treat the invoice as the truth and check the product's tax configuration.`}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
