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
import {
  INVOICE_READ_FIELDS,
  newSimulatedPaymentRef,
  recordSimulatedCardDownPayment,
  remainingOnOrder,
} from '../lib/odooSaleOrderPrepayment.js';


// Odoo Ticket Booking — SALES ORDER — added 2026-09-30, per explicit instruction: "create a new ticket
// booking page the same as the current one, but that will send a sales order instead of a POS order".
// Scope confirmed up front: the base is "Odoo Ticket Booking (BookingEngine + Odoo)"; the order is made
// with the standard `sale.order` create (works on any Odoo 19, production on Odoo.sh included — no
// custom module needed); and payment is "at the lounge (default) or online (payment link)".
//
// WHY THIS PAGE EXISTS. A POS order can only be written into an OPEN POS session (session_id is
// required on pos.order, and _process_order refuses a closed or closing one), and a draft POS order
// blocks that session from closing. NGCP has to be able to push a booking at any hour, whatever the
// lounge's till is doing. A sales order has no session at all, so it can be created at 3 a.m. for a
// ride next Saturday, and the lounge picks it up when the customer arrives.
//
// Same front half as OdooTicketBookingPage.jsx (BookingEngine lounge → product → calendar → slots →
// n tickets held as one engine booking group, the same Service → Odoo product resolution and the same
// Odoo tax preview), different back half:
//
//        OdooTicketBookingPage          this page
//   1b.  Point of Sale + OPEN session   Point of Sale only as the COMPANY/currency/till reference —
//                                       no session is read, opened or needed
//   doc  pos.order/sync_from_ui         sale.order/create (lines as order_line one2many commands)
//   pay  draft / prepaid / paid         'lounge'  → the sales order is left for the till to load
//                                                   (POS ▸ Quotation/Order, from the pos_sale module)
//                                       'card'    → the same sales order, CONFIRMED, + a SIMULATED online
//                                                   card payment booked as a DOWN PAYMENT (2026-10-05,
//                                                   see point 7)
//                                       'online'  → the same sales order + a payment.link.wizard link
//   hold never finalised               FINALISED before the order is written (PATCH is_temporary:
//                                       false), exactly as the Ride Booking page does it
//
// THINGS THAT ARE DIFFERENT FROM A POS ORDER, AND MATTER:
//
//  1. ODOO PRICES A SALES ORDER ITSELF. pos.order stores whatever amount_total it is handed; sale.order
//     computes its own lines, taxes (with the customer's fiscal position) and totals. The cart total on
//     this page is therefore a PREVIEW. After the create, the order is read back and the page says
//     whether Odoo's total agrees with the preview — a difference means a pricelist, a fiscal position
//     or a product tax setting, and Odoo's number is the true one.
//     `price_unit` IS sent (the catalogue price the preview used), so a pricelist rule does not silently
//     change the price the customer was quoted on screen.
//
//  2. A CUSTOMER IS REQUIRED. `partner_id` is required on sale.order (a POS order can be anonymous).
//     The page finds the customer by the e-mail typed at booking time, or creates them.
//
//  3. NO BUILT-IN IDEMPOTENCY. sync_from_ui dedupes on uuid; sale.order/create does not. So every sale
//     gets a reference, stored in the order's `origin` ("Source Document") as `NGCP <uuid>`, and before
//     creating, the page searches for an order with that origin and REUSES it. A retry after a timeout
//     therefore finds the order the first attempt made instead of writing a second one. The reference
//     rotates with the sale exactly like the ticket page's order uuid (startNewSale).
//
//  4. FINALISE FIRST, THEN WRITE THE ORDER. Finalising can only fail for a foreseeable reason (a hold
//     that lapsed) and fails before any money document exists; the reverse risks an order for a slot
//     that just expired. Seats already finalised are remembered (finalisedRef), because re-finalising a
//     booking with no live hold answers 409 exactly like an expiry — without the memory, the retry every
//     failure message promises would read confirmed seats as lost. Once a seat is final, the automatic
//     1-minute expiry no longer releases anything: an unattended timer must never cancel a confirmed
//     booking. Releasing is then only ever the operator's explicit click.
//
//  5. CONFIRMING IS OPTIONAL. `action_confirm` turns the quotation into a sales order (state 'sale').
//     Default ON for the lounge path (the seats are final, so is the order) and OFF for the online path
//     (Odoo confirms a quotation by itself when it is paid through the link, provided online payment is
//     enabled on quotations). A confirm that fails leaves a valid quotation, which the till can still
//     load; the page says so rather than treating it as a failed sale.
//
//  6. `commitment_date` ("Delivery Date") carries the earliest ride time — it answers "which day is this
//     order FOR", which `date_order` (when it was placed) does not. Each line's description also names
//     the lounge product and the slot, so the till shows what the customer booked.
//
//  7. PAID ONLINE BY CARD = A DOWN PAYMENT ON THE ORDER (added 2026-10-05, per "simulate that the payment
//     is taken online by credit card (and not by a payment link) … keep the payment link option as well"
//     and "a prepaid voucher attached to the sales order … when taking the payment, it will be shown as a
//     downpayment"). After the order is written and confirmed, lib/odooSaleOrderPrepayment.js reproduces
//     what Odoo does when a card payment arrives on a sales order: a fixed-amount DOWN-PAYMENT invoice
//     (sale.advance.payment.inv), posted, paid by an account.payment on the journal picked here, its memo
//     carrying a generated `pi_sim_…` reference marked SIMULATED (no acquirer is contacted). The order then
//     shows a "Down Payments" section; on the service day the till's Quotation/Order ▸ Settle copies that
//     line as a NEGATIVE line, so only what is left is charged — the prepayment is redeemed at checkout.
//     The till needs a Down Payment Product in its POS settings for that (checked in step 1b). The SO's
//     Customer Reference (`client_order_ref`) carries the same `pi_sim_…`, so the invoice does too.
//     A payment step that fails leaves a confirmed order and is retried from step 6 with the SAME
//     reference, which the lib uses to never pay twice.
//
//  8. THE NGCP PREPAID FLAG (2026-10-05, per "I want only the sales order pushed by the NGCP simulator
//     to follow that route. Other sales orders must follow the same route as of now" + "adding the flag
//     is better"). When Odoo has the RU module ru_ngcp_prepaid (probed with fields_get), every order this
//     page creates carries `ru_ngcp_prepaid: true`. The module then books that order's down payment on
//     the company's NGCP Prepaid Account (2141024 Deferred income Prepaid Rides at Cham) and releases it
//     from there when the till settles the order — at session closing, one line per order, or at
//     validation when the company has "Invoice NGCP Orders at the Till" on. Orders made elsewhere keep
//     Odoo's standard accounting. No account is chosen here: the page only sets the flag.
//
// WHAT THE TILL DOES WITH IT (to verify on the instance — this page cannot see the POS client):
// in the POS, the "Quotation/Order" control (pos_sale) lists open sales orders of the POS's company;
// staff pick the order, choose to settle it, add anything else the customer wants, and take the payment.
// That creates the POS order and the fiscal receipt at the till, at the moment the money is taken.
//
// NOTHING on this page touches tcPOS, Kumo, WOND or Medusa, and neither the POS-order page nor the Ride
// Booking page is changed: the three can be run side by side and compared.
//
// ---------------------------------------------------------------------------------------------------
// SERVICE → ODOO PRODUCT — identical to OdooTicketBookingPage.jsx, and deliberately sharing its
// browser-local override map (same localStorage key), so a product picked on one page applies on both.
// ---------------------------------------------------------------------------------------------------
// Resolved in this order (strongest first): a LOCAL OVERRIDE picked on the page, then the NGCP HUB ROW
// (`ngcp_article_medusa_link`: `hapio_service_id` + `odoo_product_tmpl_id`), then an AUTOMATIC MATCH on
// the Service's exact name or internal reference — applied only when exactly one Odoo product matches,
// and labelled as a guess on screen.


const ODOO_PRODUCT_MAP_KEY = 'ngcp_odoo_ticket_product_map_v1';

// pos.config fields this page would like. Intersected with `fields_get` before use, exactly like
// OdooProductsManagerPage.jsx does for product.template — Odoo's field set varies by version and by
// installed apps, and search_read fails the WHOLE call with a 400 if asked for one field that isn't
// there, so a single unknown name would turn this page into a blank error instead of degrading.
const WANTED_POS_CONFIG_FIELDS = [
  'name', 'current_session_id', 'current_session_state', 'payment_method_ids', 'invoice_journal_id',
  'pricelist_id', 'company_id', 'currency_id', 'cash_control', 'iface_tax_included', 'active',
  // pos_sale: the product settleSO swaps onto a sales order's down-payment line. Without it the till
  // cannot settle an order that was prepaid online (header point 7).
  'down_payment_product_id',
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

// The lines of one sales order as Odoo stored them — read back, never echoed from the cart, because
// Odoo prices a sales order itself and what it stored is the only version that matters. `name` is the
// line description (product + slot, as written by this page, or whatever the till/back office changed
// it to since).
function SaleOrderLinesTable({ lines, currency }) {
  if (!lines) return <p className="desc" style={{ margin: '6px 0 0' }}>Reading the order lines…</p>;
  if (!lines.length) return <p className="desc" style={{ margin: '6px 0 0' }}>This order has no lines.</p>;
  return (
    <table className="mini">
      <thead>
        <tr>
          <th>Description</th>
          <th style={{ textAlign: 'right', width: 60 }}>Qty</th>
          <th style={{ textAlign: 'right', width: 90 }}>Unit</th>
          <th style={{ textAlign: 'right', width: 90 }}>Net</th>
          <th style={{ textAlign: 'right', width: 90 }}>Gross</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => {
          // The "Down Payments" section Odoo adds above a down-payment line (header point 7).
          if (l.display_type === 'line_section' || l.display_type === 'line_subsection' || l.display_type === 'line_note') {
            return (
              <tr key={l.id}>
                <td colSpan={5} style={{ fontWeight: l.display_type === 'line_note' ? 400 : 600, fontStyle: l.display_type === 'line_note' ? 'italic' : 'normal' }}>
                  {l.name}
                </td>
              </tr>
            );
          }
          // A down-payment line has an ordered quantity of 0 and an INVOICED quantity of 1, so its own
          // subtotal reads 0.00 — what it stands for is price_unit × qty_invoiced (untaxed). The paid,
          // tax-included figure is on its invoice, shown with the order.
          if (l.is_downpayment) {
            return (
              <tr key={l.id}>
                <td>{l.name || 'Down payment'} <span className="pill">down payment — paid online</span></td>
                <td style={{ textAlign: 'right' }} title="ordered / invoiced">{l.product_uom_qty} / {l.qty_invoiced ?? '—'}</td>
                <td style={{ textAlign: 'right' }}>{money(l.price_unit, '')}</td>
                <td style={{ textAlign: 'right' }}>{money(Number(l.price_unit) * Number(l.qty_invoiced ?? 0), '')}</td>
                <td style={{ textAlign: 'right' }}>—</td>
              </tr>
            );
          }
          return (
            <tr key={l.id}>
              <td>{l.name || m2oLabel(l.product_id) || `line ${l.id}`}</td>
              <td style={{ textAlign: 'right' }}>{l.product_uom_qty}</td>
              <td style={{ textAlign: 'right' }}>{money(l.price_unit, '')}</td>
              <td style={{ textAlign: 'right' }}>{money(l.price_subtotal, '')}</td>
              <td style={{ textAlign: 'right' }}>{money(l.price_total, currency)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// The prefix every order made by this page carries in `origin`. Searched on for idempotency (one sale =
// one reference) and for the "Sales orders from this page" list.
const ORIGIN_PREFIX = 'NGCP ';

// sale.order.state → words a lounge operator uses.
const SALE_STATE_LABELS = {
  draft: 'Quotation',
  sent: 'Quotation sent',
  sale: 'Sales order (confirmed)',
  done: 'Locked',
  cancel: 'Cancelled',
};
function saleStateLabel(state) {
  return SALE_STATE_LABELS[state] || state || '—';
}


export default function OdooSaleOrderBookingPage({ engineCallCtx, engineConfigured, odooCallCtx, odooConfigured }) {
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

  // 'lounge' = the sales order is left for the till to load and settle when the customer arrives.
  // 'card'   = the same sales order, confirmed, with a SIMULATED online card payment booked on it as a
  //            down payment (header point 7).
  // 'online' = the same sales order, plus a hosted Odoo checkout link (payment.link.wizard).
  const [payMode, setPayMode] = useState('lounge');
  // See header point 5. Follows the pay mode until the operator touches it themselves. The card path
  // ALWAYS confirms (a down payment is taken on a confirmed order), whatever the checkbox says.
  const [confirmNow, setConfirmNow] = useState(true);
  const confirmTouchedRef = useRef(false);
  useEffect(() => {
    if (!confirmTouchedRef.current) setConfirmNow(payMode !== 'online');
  }, [payMode]);
  const willConfirm = payMode === 'card' || confirmNow;

  // --- the simulated card payment (header point 7) ---------------------------------------------
  // Journals the payment can land on, for the selected company. null = not read yet.
  const [payJournals, setPayJournals] = useState(null);
  const [payJournalsStatus, setPayJournalsStatus] = useState({ text: '', cls: '' });
  const [payJournalId, setPayJournalId] = useState('');
  const [cardBrand, setCardBrand] = useState('visa');
  const [cardLast4, setCardLast4] = useState('4242');
  // Full = everything Odoo says is due on the order; otherwise a deposit of `depositAmount` (tax incl.).
  const [payFull, setPayFull] = useState(true);
  const [depositAmount, setDepositAmount] = useState('');
  // The company's Down Payment account, when this Odoo has the setting — where the prepayment parks.
  const [downpaymentAccount, setDownpaymentAccount] = useState(null);
  // Does sale.order carry pos_sale's `amount_unpaid` ("Amount To Pay In POS") here? null = not probed.
  const [hasAmountUnpaid, setHasAmountUnpaid] = useState(null);
  // Does sale.order carry ru_ngcp_prepaid (RU module ru_ngcp_prepaid) here? null = not probed. When it
  // does, EVERY order this page creates is flagged, and the module parks its down payment on the
  // company's NGCP prepaid account until the till settles it (header point 8).
  const [hasNgcpFlag, setHasNgcpFlag] = useState(null);
  // The company's NGCP prepaid account (null = unknown, false = none set) and its invoice-at-till option.
  const [ngcpPrepaidAccount, setNgcpPrepaidAccount] = useState(null);
  const [ngcpInvoiceAtTill, setNgcpInvoiceAtTill] = useState(false);
  // order id -> account.move rows (its customer invoices), for step 6 and the list.
  const [invoicesByOrderId, setInvoicesByOrderId] = useState({});
  // order id -> { busy } | { ok, ... } | { error }, for the per-order "simulate card payment" in step 7.
  const [cardPayByOrderId, setCardPayByOrderId] = useState({});

  // The customer. REQUIRED on sale.order (partner_id is required), unlike on a POS order.
  const [partnerQuery, setPartnerQuery] = useState('');
  const [partnerMatches, setPartnerMatches] = useState([]);
  const [selectedPartner, setSelectedPartner] = useState(null); // { id, name }
  const [partnerStatus, setPartnerStatus] = useState({ text: '', cls: '' });

  const [fiscalBusy, setFiscalBusy] = useState(false);
  // "An order is being written right now" — read by the expiry effect and the unmount cleanup, which
  // must never release the bookings of a sale that is mid-write.
  const postInFlightRef = useRef(false);
  const [fiscalStatus, setFiscalStatus] = useState({ text: '', cls: '' });
  // The last order written: { order, link, linkError, confirmError, bookingIds, stampFailures, preview }
  const [result, setResult] = useState(null);

  // Orders made by this page (origin starts with "NGCP "), read back from Odoo.
  const [recentOrders, setRecentOrders] = useState([]);
  const recentTokenRef = useRef(0);
  const [recentStatus, setRecentStatus] = useState({ text: '', cls: '' });
  // order id -> its sale.order.line rows, shared by the list and the result card.
  const [orderLinesById, setOrderLinesById] = useState({});
  // order id -> payment link, generated on request from the list.
  const [linksByOrderId, setLinksByOrderId] = useState({});
  const [linkBusyId, setLinkBusyId] = useState(null);

  // THE IDEMPOTENCY KEY (header point 3) — one per sale, rotated by startNewSale exactly like the
  // ticket page's order uuid: whenever a line goes into an empty cart, and whenever a release empties it.
  const saleRefRef = useRef(newUuid());
  // Booking ids already finalised for THIS sale (header point 4). Rotated with the sale.
  const finalisedRef = useRef(new Set());
  // The simulated acquirer reference of THIS sale's card payment. Rotated with the sale, so a retry of
  // the same sale reuses it — which is what lets the payment step recognise a payment it already made.
  const simRefRef = useRef(newSimulatedPaymentRef());
  // The last sale's background seat stamping (resolves to its failure count) — awaited by the step-6
  // payment retry so the two never write the same booking's metadata in the wrong order.
  const seatStampRef = useRef(Promise.resolve(0));
  const startNewSale = useCallback(() => {
    saleRefRef.current = newUuid();
    finalisedRef.current = new Set();
    simRefRef.current = newSimulatedPaymentRef();
    // Per-SALE, not per-session: left alone, one customer ends up on the next person's order.
    setSelectedPartner(null);
    setPartnerMatches([]);
    setPartnerQuery('');
    setPartnerStatus({ text: '', cls: '' });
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

  // --- customer (REQUIRED on a sales order) -----------------------------------------------------

  // The details typed when the first line was booked. Kept ON THE CART LINE at add time, because the
  // step-4 fields are cleared after every add — reading them here would usually find them empty.
  const bookingCustomer = cart.find((l) => l.customer && (l.customer.email || l.customer.name))?.customer || null;

  async function handleSearchPartner() {
    if (!partnerQuery.trim()) return;
    setPartnerStatus({ text: 'Searching…', cls: '' });
    const r = await odooSafe('res.partner', 'name_search', { name: partnerQuery.trim(), limit: 20 });
    if (!r.ok || !Array.isArray(r.data)) {
      setPartnerStatus({ text: `✘ ${odooError(r)}`, cls: 'err' });
      return;
    }
    setPartnerMatches(r.data.map(([id, name]) => ({ id, name })));
    setPartnerStatus(r.data.length ? { text: '', cls: '' } : { text: 'No match — "Use the booking’s customer" below finds or creates one from the booking details.', cls: 'warn' });
  }

  // Find the customer by the booking's e-mail (case-insensitive, exact), and create them only when
  // nobody has it. Searching first is the point: creating on every booking would fill Odoo with one
  // duplicate contact per ride.
  async function handleUseBookingCustomer() {
    const c = bookingCustomer;
    if (!c) { setPartnerStatus({ text: '✘ The cart has no booking details — search for a customer instead.', cls: 'err' }); return; }
    const email = (c.email || '').trim();
    const name = (c.name || '').trim() || email;
    if (!name) { setPartnerStatus({ text: '✘ The booking has neither a name nor an e-mail.', cls: 'err' }); return; }
    setPartnerStatus({ text: email ? `Looking for ${email} in Odoo…` : 'Creating the customer…', cls: '' });
    if (email) {
      const found = await odooSafe('res.partner', 'search_read', {
        domain: [['email', '=ilike', email]], fields: ['id', 'name', 'email'], limit: 5,
      });
      if (!found.ok || !Array.isArray(found.data)) {
        setPartnerStatus({ text: `✘ Could not search the customers: ${odooError(found)}`, cls: 'err' });
        return;
      }
      if (found.data.length === 1) {
        setSelectedPartner({ id: found.data[0].id, name: found.data[0].name });
        setPartnerStatus({ text: `✔ Existing customer ${found.data[0].name} (id ${found.data[0].id}) found by e-mail.`, cls: 'ok' });
        return;
      }
      if (found.data.length > 1) {
        // Several contacts share it — picking one silently would be a coin toss, so offer them.
        setPartnerMatches(found.data.map((p) => ({ id: p.id, name: `${p.name} <${p.email}>` })));
        setPartnerStatus({ text: `⚠ ${found.data.length} Odoo contacts have ${email} — pick the right one.`, cls: 'warn' });
        return;
      }
    }
    const vals = { name };
    if (email) vals.email = email;
    if ((c.phone || '').trim()) vals.phone = c.phone.trim();
    const r = await odooSafe('res.partner', 'create', { vals_list: [vals] });
    const id = r.ok ? firstCreatedId(r.data) : null;
    if (!id) { setPartnerStatus({ text: `✘ Could not create the customer: ${odooError(r)}`, cls: 'err' }); return; }
    setSelectedPartner({ id, name });
    setPartnerStatus({ text: `✔ New customer ${name} created in Odoo (id ${id}).`, cls: 'ok' });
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
      setFiscalStatus({ text: `⚠ ${reasonText} — but ${failures.length} BookingEngine booking(s) could NOT be released (ids: ${failures.join(', ')}). These are real bookings; cancel them in BookingEngine.`, cls: 'warn' });
    } else if (ids.length) {
      setFiscalStatus({ text: `${reasonText} — ${ids.length} BookingEngine booking(s) released.`, cls: 'warn' });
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
    // A confirmed (finalised) seat is never released by a timer — only by the operator's click.
    if (finalisedRef.current.size) return;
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
    // Confirmed seats are left alone: an unmount is not the operator deciding to cancel a booking.
    // Only the still-temporary holds are released, one by one (a group call would take the confirmed
    // members with it).
    if (finalisedRef.current.size) {
      ids.filter((id) => !finalisedRef.current.has(id)).forEach((id) => {
        hapioCallCtxRef.current('DELETE', `/bookings/${id}`).catch(() => {});
      });
      return;
    }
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
    (line.hapioBookingIds || []).forEach((id) => finalisedRef.current.delete(id));
    if (failures.length) {
      setFiscalStatus({ text: `⚠ The line was removed, but ${failures.length} of its BookingEngine booking(s) could NOT be released (ids: ${failures.join(', ')}). These are real bookings; cancel them in BookingEngine.`, cls: 'warn' });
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
      setAddStatus({ text: '✘ This Service has no Odoo product — map one in step 1b before booking, or it cannot go on a sales order.', cls: 'err' });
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
      // Kept on the line: the step-4 fields are cleared after every add, and the sales order needs a
      // customer (see handleUseBookingCustomer).
      customer: { name: customerName.trim(), email: customerEmail.trim(), phone: customerPhone.trim() },
    }]);
    // Restarted on every add, matching the existing cart's behaviour.
    setHoldExpiresAt(Date.now() + CART_HOLD_DURATION_MS);
    setNowTick(Date.now());
    setResult(null);

    const failedNote = failures.length ? ` (${failures.length} of the ${resourceIds.length} could not be booked: ${failures.join('; ')})` : '';
    setAddStatus({ text: `✔ ${qty} ticket(s) held and added to the Odoo cart — 1 minute to create the sales order.${failedNote}`, cls: failures.length ? 'warn' : 'ok' });
    setCustomerName('');
    setCustomerEmail('');
    setCustomerPhone('');
    loadDaySlots();
    setAddInProgress(false);
  }

  // =============================================================================================
  // The sales order — the actual point of this page
  // =============================================================================================

  // Every failure exit from handleCreateSaleOrder goes through here: it clears the busy flag (both the
  // Create button and the "Release" button are disabled while busy, so a stuck flag would strand the
  // operator with live holds) and restarts the countdown that was parked for the duration of the write.
  // EXCEPT once a seat is final (header point 4): from then on no timer runs, because the only thing an
  // expiring timer could do is cancel a confirmed booking.
  function restartHold() {
    postInFlightRef.current = false;
    setFiscalBusy(false);
    if (cartRef.current.length && !finalisedRef.current.size) {
      setHoldExpiresAt(Date.now() + CART_HOLD_DURATION_MS);
      setNowTick(Date.now());
    }
  }

  const odooCtx = useCallback((extra) => {
    const ctx = { ...(extra || {}) };
    if (companyId) {
      ctx.allowed_company_ids = [Number(companyId)];
      ctx.default_company_id = Number(companyId);
    }
    return ctx;
  }, [companyId]);

  const loadOrderLines = useCallback(async (orderIds) => {
    const ids = (orderIds || []).filter((id) => id != null);
    if (!ids.length) return;
    const r = await odooSafe('sale.order.line', 'search_read', {
      domain: [['order_id', 'in', ids]],
      fields: ['id', 'order_id', 'name', 'product_id', 'product_uom_qty', 'price_unit', 'price_subtotal', 'price_total',
        'display_type', 'is_downpayment', 'qty_invoiced'],
      order: 'id asc', limit: 500,
      context: odooCtx(),
    });
    if (!r.ok || !Array.isArray(r.data)) return;
    const grouped = {};
    ids.forEach((id) => { grouped[id] = []; });
    r.data.forEach((line) => {
      const oid = m2oId(line.order_id);
      if (oid == null) return;
      (grouped[oid] = grouped[oid] || []).push(line);
    });
    setOrderLinesById((prev) => ({ ...prev, ...grouped }));
  }, [odooSafe, odooCtx]);

  // `amount_unpaid` (pos_sale) only when this Odoo has it — one unknown field fails the whole read.
  const SALE_ORDER_READ_FIELDS = useMemo(() => [
    'id', 'name', 'state', 'partner_id', 'amount_untaxed', 'amount_tax', 'amount_total',
    'currency_id', 'commitment_date', 'date_order', 'origin', 'invoice_status', 'company_id',
    'invoice_ids', 'client_order_ref',
    ...(hasAmountUnpaid ? ['amount_unpaid'] : []),
    ...(hasNgcpFlag ? ['ru_ngcp_prepaid'] : []),
  ], [hasAmountUnpaid, hasNgcpFlag]);

  // Probed once: does sale.order carry amount_unpaid here?
  useEffect(() => {
    if (!odooConfigured || hasAmountUnpaid !== null) return;
    let cancelled = false;
    (async () => {
      const r = await odooSafe('sale.order', 'fields_get', { allfields: ['amount_unpaid', 'ru_ngcp_prepaid'], attributes: ['type'] });
      if (cancelled) return;
      const got = r.ok && r.data && typeof r.data === 'object' ? r.data : {};
      setHasAmountUnpaid(!!got.amount_unpaid);
      setHasNgcpFlag(!!got.ru_ngcp_prepaid);
    })();
    return () => { cancelled = true; };
  }, [odooConfigured, hasAmountUnpaid, odooSafe]);

  // The journals a simulated card payment can land on, for the selected company — bank and credit-card
  // journals (an online card payment is not cash in a drawer, so cash journals are left out). One that
  // looks like the acquirer's (Stripe, Adyen, card, online…) is preselected; the operator decides.
  useEffect(() => {
    let cancelled = false;
    setPayJournals(null);
    setPayJournalId('');
    setDownpaymentAccount(null);
    if (!odooConfigured || !companyId) { setPayJournalsStatus({ text: '', cls: '' }); return undefined; }
    (async () => {
      setPayJournalsStatus({ text: 'Reading the payment journals…', cls: '' });
      const r = await odooSafe('account.journal', 'search_read', {
        domain: [['type', 'in', ['bank', 'credit']], ['company_id', '=', Number(companyId)]],
        fields: ['id', 'name', 'type', 'code'], order: 'sequence asc, id asc', limit: 100,
        context: odooCtx(),
      });
      if (cancelled) return;
      if (!r.ok || !Array.isArray(r.data)) {
        setPayJournals([]);
        setPayJournalsStatus({ text: `✘ Could not read the journals: ${odooError(r)}`, cls: 'err' });
        return;
      }
      setPayJournals(r.data);
      const guess = r.data.find((j) => /stripe|adyen|viva|card|carte|online|e-?shop|web/i.test(j.name)) || r.data[0];
      if (guess) setPayJournalId(String(guess.id));
      setPayJournalsStatus(r.data.length
        ? { text: '', cls: '' }
        : { text: '✘ This company has no bank or credit-card journal for the payment to land on.', cls: 'err' });
      // Odoo 18+: Accounting ▸ Settings ▸ Down Payments account. Optional — an older Odoo has no field,
      // and the read failing just means nothing is shown.
      const c = await odooSafe('res.company', 'read', { ids: [Number(companyId)], fields: ['downpayment_account_id'], context: odooCtx() });
      if (cancelled) return;
      if (c.ok && Array.isArray(c.data) && c.data[0]) setDownpaymentAccount(c.data[0].downpayment_account_id || false);
    })();
    return () => { cancelled = true; };
  }, [odooConfigured, companyId, odooSafe, odooCtx]);

  // The NGCP prepaid settings of the company — only asked once the module is known to be there,
  // because naming a field Odoo doesn't have fails the whole read.
  useEffect(() => {
    let cancelled = false;
    setNgcpPrepaidAccount(null);
    setNgcpInvoiceAtTill(false);
    if (!odooConfigured || !companyId || !hasNgcpFlag) return undefined;
    (async () => {
      const c = await odooSafe('res.company', 'read', {
        ids: [Number(companyId)], fields: ['ru_ngcp_prepaid_account_id', 'ru_ngcp_invoice_at_till'], context: odooCtx(),
      });
      if (cancelled) return;
      if (c.ok && Array.isArray(c.data) && c.data[0]) {
        setNgcpPrepaidAccount(c.data[0].ru_ngcp_prepaid_account_id || false);
        setNgcpInvoiceAtTill(!!c.data[0].ru_ngcp_invoice_at_till);
      }
    })();
    return () => { cancelled = true; };
  }, [odooConfigured, companyId, hasNgcpFlag, odooSafe, odooCtx]);

  const loadInvoices = useCallback(async (orders) => {
    const all = (orders || []).flatMap((o) => (Array.isArray(o.invoice_ids) ? o.invoice_ids : []));
    if (!all.length) {
      setInvoicesByOrderId((prev) => {
        const next = { ...prev };
        (orders || []).forEach((o) => { next[o.id] = []; });
        return next;
      });
      return;
    }
    const r = await odooSafe('account.move', 'read', { ids: all, fields: INVOICE_READ_FIELDS, context: odooCtx() });
    if (!r.ok || !Array.isArray(r.data)) return;
    const byId = new Map(r.data.map((m) => [m.id, m]));
    setInvoicesByOrderId((prev) => {
      const next = { ...prev };
      (orders || []).forEach((o) => {
        next[o.id] = (o.invoice_ids || []).map((id) => byId.get(id)).filter(Boolean);
      });
      return next;
    });
  }, [odooSafe, odooCtx]);

  // Orders this page made, for the selected company, newest first. Token-guarded like every other
  // reader on the page: switching company while a read is in flight must not paint the previous
  // company's orders under the new one.
  const loadRecentOrders = useCallback(async () => {
    const myToken = ++recentTokenRef.current;
    if (!companyId) { setRecentOrders([]); setRecentStatus({ text: '', cls: '' }); return; }
    setRecentStatus({ text: 'Reading the sales orders made from this page…', cls: '' });
    const r = await odooSafe('sale.order', 'search_read', {
      domain: [['origin', '=like', `${ORIGIN_PREFIX}%`], ['company_id', '=', Number(companyId)]],
      fields: SALE_ORDER_READ_FIELDS,
      order: 'id desc', limit: 20,
      context: odooCtx(),
    });
    if (myToken !== recentTokenRef.current) return;
    if (!r.ok || !Array.isArray(r.data)) {
      setRecentStatus({ text: `✘ ${odooError(r)}`, cls: 'err' });
      return;
    }
    setRecentOrders(r.data);
    setRecentStatus(r.data.length
      ? { text: `${r.data.length} most recent sales order(s) made from this page in this company.`, cls: 'ok' }
      : { text: 'No sales order made from this page in this company yet.', cls: 'ok' });
    loadOrderLines(r.data.map((o) => o.id));
    loadInvoices(r.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooSafe, odooCtx, companyId, loadOrderLines, loadInvoices, SALE_ORDER_READ_FIELDS]);

  useEffect(() => { if (odooConfigured) loadRecentOrders(); }, [odooConfigured, loadRecentOrders]);

  // A hosted Odoo checkout link for an order. `link` is computed and unstored on the wizard: reading it
  // is what builds the URL with its access token. The amount is the ORDER'S OWN total, read back from
  // Odoo — never the cart preview, which Odoo may have priced differently (header point 1).
  // Since 2026-10-05 an order can already carry a down payment paid by card (header point 7), so the
  // link is for what is LEFT — pos_sale's amount_unpaid when this Odoo has it, else the total minus the
  // order's customer invoices. A link for the full total on a prepaid order would charge twice.
  const createPaymentLink = useCallback(async (order, invoices) => {
    const amount = remainingOnOrder(order, invoices || []);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { error: Number(order?.amount_total) > 0
        ? `nothing is left to pay on ${order?.name || 'this order'} — it is already covered (down payment / invoice).`
        : `Odoo reports no payable total on ${order?.name || 'this order'}, so no link was generated rather than one for a guessed amount.` };
    }
    const partnerId = m2oId(order.partner_id);
    const wiz = await odooSafe('payment.link.wizard', 'create', {
      vals_list: [{ res_model: 'sale.order', res_id: order.id, amount, ...(partnerId ? { partner_id: partnerId } : {}) }],
      context: odooCtx(),
    });
    if (!wiz.ok) return { error: `the payment link could not be generated (${wiz.status}): ${odooError(wiz)}` };
    const wizardId = firstCreatedId(wiz.data);
    const read = await odooSafe('payment.link.wizard', 'read', { ids: [wizardId], fields: ['link', 'amount'], context: odooCtx() });
    const link = read.ok && Array.isArray(read.data) ? read.data[0]?.link : null;
    if (!link) return { error: 'Odoo returned no payment link — check that a payment provider is enabled (Invoicing/Website ▸ Configuration ▸ Payment Providers).' };
    return { link };
  }, [odooSafe, odooCtx]);

  async function handleLinkForOrder(order) {
    if (linkBusyId) return;
    setLinkBusyId(order.id);
    const known = invoicesByOrderId[order.id];
    const out = (order.invoice_ids?.length && !known && !hasAmountUnpaid)
      ? { error: 'the order’s invoices have not been read yet, so what is left to pay is unknown — press ↻ Refresh and try again.' }
      : await createPaymentLink(order, known);
    setLinksByOrderId((prev) => ({ ...prev, [order.id]: out }));
    setLinkBusyId(null);
  }

  // What the card settings say is wrong, or '' when a simulated card payment can be recorded.
  const cardSettingsProblem = (() => {
    if (!payJournalId) return 'pick the journal the card payment lands on';
    if (!/^\d{4}$/.test(String(cardLast4).trim())) return 'the card’s last 4 digits must be 4 digits';
    if (!payFull) {
      const v = Number(String(depositAmount).replace(',', '.'));
      if (!(Number.isFinite(v) && v > 0)) return 'the deposit amount must be a positive number';
    }
    return '';
  })();

  // One simulated card payment on one order (header point 7), through the shared lib. `reference` is
  // passed in, never generated here: the SAME reference on a retry is what stops a double payment.
  // `newOrder` only from handleCreateSaleOrder, for an order it created in the same press (the lib then
  // skips its first read and the reference search) — never from a retry or step 7.
  const runCardPayment = useCallback(async (orderId, { reference, amount, onStep, newOrder = null }) => {
    return recordSimulatedCardDownPayment({
      call: odooSafe,
      ctx: odooCtx(),
      orderId,
      amount,
      journalId: Number(payJournalId),
      reference,
      brand: cardBrand,
      last4: String(cardLast4).trim(),
      orderFields: SALE_ORDER_READ_FIELDS,
      newOrder,
      onStep,
    });
  }, [odooSafe, odooCtx, payJournalId, cardBrand, cardLast4, SALE_ORDER_READ_FIELDS]);

  const journalLabel = (id) => {
    const j = (payJournals || []).find((x) => String(x.id) === String(id));
    return j ? `${j.name}${j.code ? ` (${j.code})` : ''}` : (id ? `journal ${id}` : '—');
  };

  // Stamp the seats of a sale with the outcome of its card payment. Cosmetic if refused.
  const stampPaid = useCallback(async (bookingIds, pay, reference) => {
    let failures = 0;
    for (const id of bookingIds || []) {
      try {
        const r = await engineCallCtx('PATCH', `/bookings/${id}`, {
          metadata: {
            ngcp_odoo_paid: 'true',
            ngcp_payment_reference: reference,
            ngcp_payment_simulated: 'true',
            ngcp_odoo_downpayment_invoice: String(pay?.invoice?.name || pay?.invoice?.id || ''),
          },
        });
        if (!r.ok || r.data?.success === false) failures += 1;
      } catch { failures += 1; }
    }
    return failures;
  }, [engineCallCtx]);

  // Step 6 "retry the payment": same order, SAME reference, same amount request.
  async function handleRetryResultPayment() {
    if (!result?.order?.id || fiscalBusy) return;
    if (cardSettingsProblem) { setFiscalStatus({ text: `✘ Fix the card payment first: ${cardSettingsProblem}.`, cls: 'err' }); return; }
    setFiscalBusy(true);
    const pay = await runCardPayment(result.order.id, {
      reference: result.payRef, amount: result.payAmountRequested,
      onStep: (t) => setFiscalStatus({ text: t, cls: '' }),
    });
    // The sale's own seat stamping runs in the background (handleCreateSaleOrder, step 6) and writes
    // ngcp_odoo_paid:'false' after a failed payment; it must land BEFORE this one's 'true', never after.
    const firstStampFailures = await seatStampRef.current;
    let added = 0;
    if (pay.ok) added = await stampPaid(result.bookingIds, pay, result.payRef);
    setResult((prev) => (prev ? {
      ...prev, pay, order: pay.order || prev.order,
      stampFailures: Math.max(prev.stampFailures || 0, firstStampFailures || 0) + added,
      payJournal: journalLabel(payJournalId), payCard: `${String(cardBrand).toUpperCase()} **** ${String(cardLast4).trim()}`,
    } : prev));
    if (pay.order) loadInvoices([pay.order]);
    loadOrderLines([result.order.id]);
    loadRecentOrders();
    setFiscalBusy(false);
    setFiscalStatus(pay.ok
      ? { text: `✔ Card payment recorded on ${pay.order?.name || result.order.name}: ${money(pay.amount, currencyLabel)} as a down payment (${pay.invoice?.name || 'invoice'}).${pay.notes.length ? ` Note: ${pay.notes.join('; ')}.` : ''}`, cls: pay.notes.length ? 'warn' : 'ok' }
      : { text: `✘ The card payment step failed again: ${pay.error}`, cls: 'err' });
  }

  // Step 7: a simulated card payment on an order already in the list — what is left on it, a NEW
  // reference each time (a deliberate new payment, not a retry).
  async function handleCardPayForOrder(order) {
    if (cardPayByOrderId[order.id]?.busy) return;
    if (cardSettingsProblem) {
      setCardPayByOrderId((prev) => ({ ...prev, [order.id]: { error: `fix the card settings above first: ${cardSettingsProblem}.` } }));
      return;
    }
    const reference = newSimulatedPaymentRef();
    setCardPayByOrderId((prev) => ({ ...prev, [order.id]: { busy: true, text: 'Starting…' } }));
    const pay = await runCardPayment(order.id, {
      reference, amount: null,
      onStep: (t) => setCardPayByOrderId((prev) => ({ ...prev, [order.id]: { busy: true, text: t } })),
    });
    setCardPayByOrderId((prev) => ({ ...prev, [order.id]: pay.ok ? { ...pay, reference } : { error: pay.error } }));
    loadOrderLines([order.id]);
    loadRecentOrders();
  }

  async function handleCreateSaleOrder() {
    if (fiscalBusy || !cart.length) return;
    if (!companyId) {
      setFiscalStatus({ text: '✘ Pick the Point of Sale in step 1b first — it decides the company, currency and taxes of the order.', cls: 'err' });
      return;
    }
    if (!selectedPartner) {
      setFiscalStatus({ text: '✘ A sales order needs a customer — use the booking’s customer or search for one just above.', cls: 'err' });
      return;
    }
    // Checked BEFORE anything is finalised: a card sale with nowhere for the money to land must not get
    // as far as confirming seats.
    if (payMode === 'card' && cardSettingsProblem) {
      setFiscalStatus({ text: `✘ Online card payment: ${cardSettingsProblem}.`, cls: 'err' });
      return;
    }
    const payRef = simRefRef.current;
    const payAmountRequested = payMode === 'card' && !payFull ? round2(Number(String(depositAmount).replace(',', '.'))) : null;
    setFiscalBusy(true);
    postInFlightRef.current = true; // before the first await, so the timer and the unmount see it at once
    setHoldExpiresAt(null); // park the countdown for the duration of the write

    const lines = cartRef.current;
    const preview = cartTotals.total;
    const origin = `${ORIGIN_PREFIX}${saleRefRef.current}`;

    // 1. FINALISE THE SEATS (header point 4).
    setFiscalStatus({ text: 'Finalising the held seats in BookingEngine…', cls: '' });
    const allIds = lines.flatMap((l) => l.hapioBookingIds || []);
    const failed = [];
    for (const id of allIds) {
      if (finalisedRef.current.has(id)) continue;
      let r;
      try {
        r = await engineCallCtx('PATCH', `/bookings/${id}`, {
          is_temporary: false,
          metadata: { ngcp_odoo_cart_hold: 'false', ngcp_stage: 'confirmed', ngcp_sale_ref: origin },
        });
      } catch (e) {
        r = { ok: false, error: e?.message };
      }
      // This engine can answer 200 with `success:false`; that is not a finalised seat.
      if (r && r.ok && r.data?.success !== false) finalisedRef.current.add(id);
      else failed.push({ id, reason: errorMessage(r || {}) });
    }
    if (failed.length) {
      const doneCount = finalisedRef.current.size;
      setFiscalStatus({
        text: `✘ ${failed.length} of ${allIds.length} seat(s) could not be finalised — most likely the hold ran out: ${failed[0].reason}. NO sales order was created. `
          + (doneCount
            ? `${doneCount} seat(s) ARE now confirmed bookings, so the automatic release is off. Remove the lost line (×) and press the button again, or release the cart to cancel everything.`
            : 'Remove the expired line and book that slot again.'),
        cls: 'err',
      });
      restartHold();
      return;
    }

    // 2. IDEMPOTENCY: an order already written for THIS sale (a previous attempt that timed out, say) is
    // reused, never duplicated (header point 3).
    setFiscalStatus({ text: 'Seats confirmed. Writing the sales order in Odoo…', cls: '' });
    const existing = await odooSafe('sale.order', 'search_read', {
      domain: [['origin', '=', origin]], fields: ['id', 'state'], limit: 1, context: odooCtx(),
    });
    if (!existing.ok) {
      setFiscalStatus({ text: `✘ Could not check whether this sale already has an order (${odooError(existing)}), so nothing was written rather than risking a duplicate. The seats ARE confirmed — press the button again.`, cls: 'err' });
      restartHold();
      return;
    }
    let orderId = Array.isArray(existing.data) && existing.data[0] ? existing.data[0].id : null;
    const reused = !!orderId;

    if (!orderId) {
      const earliest = lines.reduce((min, l) => (!min || l.startsAt < min ? l.startsAt : min), null);
      // No default_get first (removed 2026-10-06, one round trip ≈ 2 s): `create` applies every field's
      // default itself, in the same context (allowed_company_ids + default_company_id), so date_order,
      // picking_policy and the company's warehouse come out exactly as the explicit defaults did.
      const created = await odooSafe('sale.order', 'create', {
        vals_list: [{
          partner_id: selectedPartner.id,
          company_id: Number(companyId),
          origin,
          // Card path: the simulated acquirer reference as the Customer Reference, so the down-payment
          // invoice (whose `ref` Odoo copies from it) names the payment too (header point 7).
          ...(payMode === 'card' ? { client_order_ref: payRef } : {}),
          // Header point 8: every order this page writes is an NGCP order. Sent only when Odoo has
          // the field (module ru_ngcp_prepaid) — an unknown field would fail the whole create.
          ...(hasNgcpFlag ? { ru_ngcp_prepaid: true } : {}),
          ...(earliest ? { commitment_date: odooDatetime(new Date(earliest)) } : {}),
          // Lines go in the same create as one2many commands — which is why sale.order.line needs no
          // allow-list entry of its own. Taxes are NOT sent: Odoo applies the product's taxes through the
          // customer's fiscal position itself (header point 1). price_unit IS sent, so the price is the
          // one the customer was shown.
          order_line: lines.map((l) => [0, 0, {
            product_id: l.productId,
            name: `${l.productName} — ${l.serviceName}, ${l.locationName} — ${new Date(l.startsAt).toLocaleString()}`,
            product_uom_qty: l.quantity,
            price_unit: Number(l.priceUnit) || 0,
          }]),
        }],
        context: odooCtx(),
      });
      orderId = created.ok ? firstCreatedId(created.data) : null;
      if (!orderId) {
        setFiscalStatus({
          text: created.ok
            ? '⚠ Odoo accepted the call but returned no order id — the order may exist. Check Sales ▸ Orders for Source Document "' + origin + '" before anything else; pressing the button again FINDS that order instead of writing a second one.'
            : `✘ Odoo refused the sales order (${created.status}): ${odooError(created)}. The seats ARE confirmed (${[...finalisedRef.current].join(', ')}) — fix the cause and press the button again, or release the cart to cancel them.`,
          cls: created.ok ? 'warn' : 'err',
        });
        restartHold();
        return;
      }
    }

    // 3. confirm, when asked (header point 5). A failure here leaves a valid quotation, not a lost sale.
    let confirmError = '';
    if (willConfirm) {
      // An order created a moment ago is a quotation — no read needed to know it. A REUSED one (an
      // earlier attempt of this sale) may already be confirmed, so it is still read.
      let state = 'draft';
      if (reused) {
        const cur = await odooSafe('sale.order', 'read', { ids: [orderId], fields: ['state'], context: odooCtx() });
        state = cur.ok && Array.isArray(cur.data) ? cur.data[0]?.state : null;
      }
      if (state === 'draft' || state === 'sent') {
        const c = await odooSafe('sale.order', 'action_confirm', { ids: [orderId], context: odooCtx() });
        if (!c.ok) confirmError = odooError(c);
      }
    }

    // 4. read back what Odoo actually stored and priced.
    const back = await odooSafe('sale.order', 'read', { ids: [orderId], fields: SALE_ORDER_READ_FIELDS, context: odooCtx() });
    const order = back.ok && Array.isArray(back.data) && back.data[0] ? back.data[0] : { id: orderId };

    // 5. the payment link, online path only.
    let link = null;
    let linkError = '';
    if (payMode === 'online') {
      setFiscalStatus({ text: 'Asking Odoo for a payment link…', cls: '' });
      const out = await createPaymentLink(order);
      link = out.link || null;
      linkError = out.error || '';
    }

    // 5b. the simulated online card payment, card path only (header point 7). Taken on ODOO's total
    // (or the deposit asked for), never the cart preview. A failure here does not undo anything: the
    // seats and the confirmed order stand, and step 6 retries the payment with the same reference.
    let pay = null;
    let finalOrder = order;
    if (payMode === 'card') {
      pay = await runCardPayment(orderId, {
        reference: payRef, amount: payAmountRequested,
        onStep: (t) => setFiscalStatus({ text: t, cls: '' }),
        // Only an order THIS press created: a reused one may have been paid by the earlier attempt, and
        // keeps the lib's full reference check.
        newOrder: reused ? null : order,
      });
      if (pay.order) finalOrder = { ...order, ...pay.order };
    }

    // 6. traceability both ways: each booking names the order it was sold on. Cosmetic if refused — so,
    // since 2026-10-06, it no longer holds up the result: it runs AFTER the outcome is on screen (below),
    // and only a failure is reported, appended to the status line.
    const paid = !!(pay && pay.ok);
    const stampSeats = async () => {
      let failures = 0;
      for (const id of allIds) {
        try {
          const r = await engineCallCtx('PATCH', `/bookings/${id}`, {
            metadata: {
              ngcp_odoo_sale_order_id: String(orderId),
              ngcp_odoo_sale_order_name: String(finalOrder.name || ''),
              ngcp_odoo_paid: paid ? 'true' : 'false',
              ngcp_odoo_order_state: String(finalOrder.state || 'draft'),
              ...(paid ? {
                ngcp_payment_reference: payRef,
                ngcp_payment_simulated: 'true',
                ngcp_odoo_downpayment_invoice: String(pay.invoice?.name || pay.invoice?.id || ''),
              } : {}),
            },
          });
          if (!r.ok || r.data?.success === false) failures += 1;
        } catch { failures += 1; }
      }
      return failures;
    };

    // The sale is done: the bookings stay, the cart empties, the next sale gets a new reference.
    postInFlightRef.current = false;
    setHoldExpiresAt(null);
    setCart([]);
    startNewSale();
    const thisSaleDone = saleRefRef.current; // rotates again as soon as the next sale starts
    setResult({
      order: finalOrder, link, linkError, confirmError, bookingIds: allIds, stampFailures: 0, preview, reused, payMode,
      pay, payRef, payAmountRequested, payJournal: payMode === 'card' ? journalLabel(payJournalId) : '',
      payCard: payMode === 'card' ? `${String(cardBrand).toUpperCase()} **** ${String(cardLast4).trim()}` : '',
    });
    loadOrderLines([orderId]);
    loadInvoices([finalOrder]);
    loadRecentOrders();
    setFiscalBusy(false);

    const label = order.name || `id ${orderId}`;
    const odooTotal = Number(order.amount_total);
    const drift = Number.isFinite(odooTotal) ? round2(odooTotal - preview) : null;
    const notes = [];
    if (reused) notes.push('an order already existed for this sale and was reused, not duplicated');
    if (confirmError) notes.push(`it could not be confirmed (${confirmError}) and is left as a quotation, which the till can still load`);
    if (drift !== null && Math.abs(drift) >= 0.01) notes.push(`Odoo priced it at ${money(odooTotal, currencyLabel)}, ${money(Math.abs(drift), '')} ${drift > 0 ? 'more' : 'less'} than the preview — see step 6`);
    if (pay && pay.ok && pay.notes.length) notes.push(...pay.notes);
    // Started here, not awaited: every setFiscalStatus below runs before its first answer can arrive (no
    // await between here and the end of this function), so a failure note is appended to the final text.
    // Not appended once the next sale has started — that status line is someone else's by then.
    const stamping = stampSeats();
    seatStampRef.current = stamping;
    stamping.then((failures) => {
      if (!failures) return;
      setResult((prev) => (prev && prev.order?.id === orderId ? { ...prev, stampFailures: Math.max(prev.stampFailures || 0, failures) } : prev));
      if (saleRefRef.current !== thisSaleDone) return;
      setFiscalStatus((prev) => ({
        text: `${prev?.text || ''} Note: ${failures} booking(s) could not be stamped with the order number — cosmetic only.`,
        cls: prev?.cls === 'ok' ? 'warn' : (prev?.cls || 'warn'),
      }));
    });
    const tail = notes.length ? ` Note: ${notes.join('; ')}.` : '';
    if (payMode === 'card') {
      const left = pay?.order ? remainingOnOrder(pay.order, []) : null;
      setFiscalStatus(pay && pay.ok
        ? { text: `✔ ${allIds.length} seat(s) confirmed. Sales order ${label} created and confirmed, and the simulated card payment of ${money(pay.amount, currencyLabel)} is booked on it as a down payment (${pay.invoice?.name || 'invoice'}, ${pay.invoice?.payment_state || 'paid'}).${hasAmountUnpaid && left !== null ? ` Still to pay at the till: ${money(left, currencyLabel)}.` : ''} On the day, the till settles the order and the down payment comes off.${tail}`, cls: notes.length ? 'warn' : 'ok' }
        : { text: `⚠ ${allIds.length} seat(s) confirmed and sales order ${label} exists, but the card payment step failed: ${pay?.error || 'unknown error'} Nothing was charged twice — use "Retry the card payment" in step 6.${tail}`, cls: 'warn' });
      return;
    }
    if (payMode === 'online') {
      setFiscalStatus(link
        ? { text: `✔ ${allIds.length} seat(s) confirmed. Sales order ${label} created — send the customer the payment link in step 6; Odoo takes the money.${tail}`, cls: notes.length ? 'warn' : 'ok' }
        : { text: `⚠ ${allIds.length} seat(s) confirmed and sales order ${label} exists, but ${linkError} Send the order from Odoo instead; nothing is lost.${tail}`, cls: 'warn' });
    } else {
      setFiscalStatus({ text: `✔ ${allIds.length} seat(s) confirmed. Sales order ${label} created for ${m2oLabel(order.partner_id) || selectedPartner.name} — the till loads it when the customer arrives (Point of Sale ▸ Quotation/Order).${tail}`, cls: notes.length ? 'warn' : 'ok' });
    }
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

  // True if ANY line fell back to local arithmetic — the preview is then provisional (Odoo prices the
  // sales order itself either way, see header point 1).
  const cartComputedLocally = cart.some((l) => l.taxSource === 'local');
  const roundGloballyWarning = !!companyId && companyRounding[companyId] === 'round_globally';
  const secondsLeft = holdExpiresAt ? Math.max(0, Math.ceil((holdExpiresAt - nowTick) / 1000)) : 0;
  const anyFinalised = cart.some((l) => (l.hapioBookingIds || []).some((id) => finalisedRef.current.has(id)));

  const resultOrder = result?.order || null;
  const resultTotal = Number(resultOrder?.amount_total);
  const resultDrift = (result && Number.isFinite(resultTotal)) ? round2(resultTotal - result.preview) : null;

  // The simulated card's settings — shown in step 5 for a new sale (full = with the amount choice and
  // the accounting notes) and in step 7 for paying an order already in the list.
  const cardSettingsPanel = (full) => (
    <div style={{ marginTop: 10, paddingLeft: 12, borderLeft: '2px solid var(--border)' }}>
      <div className="conn-grid">
        <div style={{ flex: '1 1 240px' }}>
          <label>Payment lands on (journal)</label>
          <select value={payJournalId} onChange={(e) => setPayJournalId(e.target.value)} disabled={!payJournals || !payJournals.length}>
            <option value="">{payJournals === null ? 'Loading…' : '— Select a journal —'}</option>
            {(payJournals || []).map((j) => <option key={j.id} value={j.id}>{j.name}{j.code ? ` (${j.code})` : ''} — {j.type}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 1 140px' }}>
          <label>Card</label>
          <select value={cardBrand} onChange={(e) => setCardBrand(e.target.value)}>
            <option value="visa">Visa</option>
            <option value="mastercard">Mastercard</option>
            <option value="amex">American Express</option>
            <option value="maestro">Maestro</option>
          </select>
        </div>
        <div style={{ flex: '0 1 110px' }}>
          <label>Last 4 digits</label>
          <input value={cardLast4} maxLength={4} onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, ''))} />
        </div>
      </div>
      {payJournalsStatus.text && <div className={`status-line ${payJournalsStatus.cls}`}>{payJournalsStatus.text}</div>}
      {full && (
        <>
          <div className="mode-toggle" style={{ marginTop: 8 }}>
            <label className={payFull ? 'active' : ''}>
              <input type="radio" name="odoo-so-card-amount" checked={payFull} onChange={() => setPayFull(true)} />
              Paid in full
            </label>
            <label className={!payFull ? 'active' : ''}>
              <input type="radio" name="odoo-so-card-amount" checked={!payFull} onChange={() => setPayFull(false)} />
              Deposit only
            </label>
          </div>
          {!payFull && (
            <div className="conn-grid">
              <div style={{ flex: '0 1 200px' }}>
                <label>Deposit paid online (tax incl., {currencyLabel || 'currency'})</label>
                <input value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder="e.g. 20.00" />
              </div>
            </div>
          )}
          <p className="desc" style={{ margin: '6px 0 0' }}>
            {payFull
              ? <>The amount is <strong>Odoo&rsquo;s own total</strong> of the order once written — not the preview above — so the down payment covers it to the cent and nothing is left for the till.</>
              : <>The rest stays due and is paid at the till when the order is settled.</>}
            {' '}Reference for this sale: <code>{simRefRef.current}</code> (also the order&rsquo;s Customer Reference).
          </p>
          {hasNgcpFlag && ngcpPrepaidAccount ? (
            <p className="desc" style={{ margin: '6px 0 0' }}>
              Where the money parks: this order is flagged <strong>NGCP prepaid</strong>, so the down-payment
              invoice books to the company&rsquo;s <strong>NGCP prepaid account</strong> {m2oLabel(ngcpPrepaidAccount)}
              {' '}(module <code>ru_ngcp_prepaid</code>), carrying the order&rsquo;s taxes in proportion. It is released
              from there to the rides&rsquo; revenue when the till settles the order —{' '}
              {ngcpInvoiceAtTill
                ? <>the till invoices NGCP orders automatically, so <strong>at the moment the cashier validates</strong>.</>
                : <>in the <strong>session closing entry</strong> of the service day (one line per order).</>}
            </p>
          ) : (
            <p className="desc" style={{ margin: '6px 0 0' }}>
              Where the money parks: the down-payment invoice books to
              {downpaymentAccount
                ? <> the company&rsquo;s <strong>Down Payment account</strong> {m2oLabel(downpaymentAccount)}</>
                : downpaymentAccount === false
                  ? <> the products&rsquo; down-payment / income account (the company has <strong>no Down Payment account</strong> set — Accounting ▸ Settings)</>
                  : <> the down-payment account Odoo resolves (company setting or product income account)</>}
              , carrying the order&rsquo;s taxes in proportion, and is reversed when the till settles the order and books the rides.
            </p>
          )}
          {hasNgcpFlag && ngcpPrepaidAccount === false && (
            <div className="status-line warn" style={{ display: 'block', marginTop: 6 }}>
              ⚠ <code>ru_ngcp_prepaid</code> is installed and the order will be flagged, but this company has no
              <strong> NGCP Prepaid Account</strong> (Accounting ▸ Settings ▸ NGCP Prepaid Bookings) — so the down payment
              books like any other order&rsquo;s, i.e. to revenue.
            </div>
          )}
          {hasNgcpFlag === false && (
            <div className="status-line warn" style={{ display: 'block', marginTop: 6 }}>
              ⚠ This Odoo has no <code>ru_ngcp_prepaid</code> module, so the order cannot be flagged NGCP prepaid and
              the down payment books like any other order&rsquo;s.
            </div>
          )}
          <div className="status-line warn" style={{ display: 'block', marginTop: 6 }}>
            ⚠ This writes real accounting in the connected Odoo: a <strong>posted</strong> customer invoice and a
            registered payment. Use a test database for trials — a posted invoice is undone with a credit note, not deleted.
          </div>
        </>
      )}
    </div>
  );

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
          <button className="btn secondary" disabled={!bookingCustomer} onClick={handleUseBookingCustomer}
            title={bookingCustomer ? `${bookingCustomer.name || ''} ${bookingCustomer.email ? `<${bookingCustomer.email}>` : ''}` : 'No booking details in the cart'}>
            Use the booking&rsquo;s customer{bookingCustomer?.email ? ` (${bookingCustomer.email})` : ''}
          </button>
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
      {selectedPartner
        ? <p className="desc" style={{ margin: '6px 0 0' }}>✔ Order for <strong>{selectedPartner.name}</strong> (Odoo contact id {selectedPartner.id}).</p>
        : <p className="desc" style={{ margin: '6px 0 0', color: 'var(--err)' }}>✘ No customer yet — a sales order cannot be created without one.</p>}
      {partnerStatus.text && <div className={`status-line ${partnerStatus.cls}`}>{partnerStatus.text}</div>}
    </div>
  );

  return (
    <div className="page">
      <div className="card">
        <h2>Odoo ticket booking — sales order</h2>
        <p className="desc">
          The same booking flow as "Odoo Ticket Booking (BookingEngine + Odoo)", but the sale becomes an
          Odoo <strong>sales order</strong> (<code>sale.order</code>) instead of a POS order. A sales order
          needs <strong>no open POS session</strong>, so a booking can be pushed at any time — the lounge&rsquo;s
          till loads it when the customer arrives (<em>Point of Sale ▸ Quotation/Order</em>) and takes the
          payment there; or the customer pays online — by card (simulated here, booked on the order as a
          <strong> down payment</strong> that the till deducts when it settles the order on the day) or through
          an Odoo payment link. The seats are
          <strong> finalised</strong> in BookingEngine before the order is written. The POS-order page is
          untouched, so the two can be compared side by side.
        </p>
        {!engineConfigured && (
          <div className="status-line err">✘ BookingEngine isn't configured — enter its base URL and key in "Connection settings" at the top of the page.</div>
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

          {/* ------------------------------------------------ 1b. Company (via the POS) + product mapping */}
          <div className="card">
            <h2>1b. Odoo company &amp; till</h2>
            <p className="desc">
              Pick the Point of Sale of the lounge that will <strong>settle</strong> the order. It is used for
              its <strong>company</strong> (a sales order belongs to one), its currency and its company&rsquo;s
              taxes — nothing is written to it, and <strong>no session is read or needed</strong>. In the POS,
              the order appears under <em>Quotation/Order</em> for any till of the same company.
            </p>
            <div className="conn-grid">
              <div style={{ flex: '1 1 260px' }}>
                <label>Point of Sale (lounge)</label>
                <select value={selectedPosConfigId} onChange={(e) => setSelectedPosConfigId(e.target.value)} disabled={cart.length > 0}>
                  <option value="">{posConfigFields === null ? 'Loading…' : '— Select a Point of Sale —'}</option>
                  {posConfigs.map((c) => <option key={c.id} value={c.id}>{c.name || `Id ${c.id}`}</option>)}
                </select>
                {cart.length > 0 && <div className="hint">Locked while the cart has lines — a sales order belongs to one company.</div>}
                {posConfigsStatus.text && <div className={`status-line ${posConfigsStatus.cls}`}>{posConfigsStatus.text}</div>}
              </div>
            </div>
            {selectedConfig && (
              <table className="mini">
                <tbody>
                  <tr><th style={{ width: 200 }}>Company</th><td>{m2oLabel(selectedConfig.company_id) || '—'}</td></tr>
                  <tr><th>Currency</th><td>{currencyLabel || '—'}</td></tr>
                  <tr><th>POS pricelist</th><td>{m2oLabel(selectedConfig.pricelist_id) || '—'}<span className="hint" style={{ marginLeft: 8 }}>(shown for reference; the sales order uses the customer&rsquo;s own pricelist, and the price typed below)</span></td></tr>
                  {selectedConfig.down_payment_product_id !== undefined && (
                    <tr>
                      <th>Down payment product</th>
                      <td>
                        {selectedConfig.down_payment_product_id
                          ? <>{m2oLabel(selectedConfig.down_payment_product_id)} <span className="hint" style={{ marginLeft: 8 }}>(what the till puts on a prepaid order&rsquo;s down-payment line when it settles it)</span></>
                          : <span style={{ color: 'var(--err)' }}>✘ none set — this till cannot settle an order paid online by card (Point of Sale ▸ Settings ▸ Sales ▸ Down Payment Product)</span>}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
            <h2 style={{ marginTop: 18 }}>Service → Odoo product</h2>
            <p className="desc">
              A sales-order line needs an Odoo product, and the page resolves one without being asked wherever it can.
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

          {/* ------------------------------------------------------- 5. The cart + the sales order */}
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
                      provisional — Odoo prices the sales order itself anyway, and step 6 shows its figure.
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

                <h2 style={{ fontSize: 14, marginTop: 18 }}>Customer</h2>
                <p className="desc" style={{ marginBottom: 0 }}>
                  Required: <code>partner_id</code> is mandatory on a sales order. The booking&rsquo;s e-mail is looked
                  up first, so a returning customer is not created twice.
                </p>
                {partnerPicker}

                <h2 style={{ fontSize: 14, marginTop: 18 }}>When is this paid?</h2>
                <div className="mode-toggle">
                  <label className={payMode === 'lounge' ? 'active' : ''}>
                    <input type="radio" name="odoo-so-pay-mode" checked={payMode === 'lounge'} onChange={() => setPayMode('lounge')} />
                    At the lounge
                  </label>
                  <label className={payMode === 'card' ? 'active' : ''}>
                    <input type="radio" name="odoo-so-pay-mode" checked={payMode === 'card'} onChange={() => setPayMode('card')} />
                    Online — credit card (simulated)
                  </label>
                  <label className={payMode === 'online' ? 'active' : ''}>
                    <input type="radio" name="odoo-so-pay-mode" checked={payMode === 'online'} onChange={() => setPayMode('online')} />
                    Online (Odoo payment link)
                  </label>
                </div>
                <p className="desc" style={{ marginTop: 6 }}>
                  {payMode === 'card' ? (
                    <>
                      Pretends the customer <strong>already paid by card online</strong> and books it in Odoo the way
                      Odoo books a card payment on a sales order: the order is <strong>confirmed</strong>, a
                      <strong> down-payment invoice</strong> for the amount paid is created and posted, and a
                      payment on the journal below is registered against it. The order then carries a
                      <em> Down Payments</em> line — the prepaid voucher. On the service day the till opens
                      <strong> Quotation/Order</strong> ▸ settles the order: the down payment comes off as a negative
                      line and only what is left (nothing, if fully prepaid) is charged. Nothing is sent to Stripe or
                      any acquirer — the reference is generated here and the payment memo says <em>SIMULATED</em>.
                    </>
                  ) : payMode === 'lounge' ? (
                    <>
                      The sales order waits in Odoo. When the customer arrives, the till opens
                      <strong> Quotation/Order</strong>, picks this order, adds anything else they want and takes
                      the payment — the POS order and the fiscal receipt are made at the till, at that moment. It
                      does not matter whether a session is open when the order is created here.
                    </>
                  ) : (
                    <>
                      The same sales order, plus a <strong>hosted Odoo checkout link</strong> for its total
                      (<code>payment.link.wizard</code>). Send it to the customer; Odoo takes the money through
                      whichever payment provider is enabled, and this app never sees a card. Odoo&rsquo;s checkout
                      lives in web controllers, not the ORM, so a link is as far as an API integration can go.
                    </>
                  )}
                </p>
                {payMode === 'card' && cardSettingsPanel(true)}
                <div className="checkbox-line">
                  <input id="odoo-so-confirm" type="checkbox" checked={willConfirm} disabled={payMode === 'card'} style={{ width: 'auto' }}
                    onChange={(e) => { confirmTouchedRef.current = true; setConfirmNow(e.target.checked); }} />
                  <label htmlFor="odoo-so-confirm" style={{ margin: 0 }}>
                    Confirm it now (quotation → sales order)
                    {payMode === 'online' ? ' — usually left off: Odoo confirms it when the link is paid' : ''}
                    {payMode === 'card' ? ' — always, a down payment is taken on a confirmed order' : ''}
                  </label>
                </div>

                <div className="btn-row">
                  <button className="btn" disabled={fiscalBusy || !companyId || !selectedPartner || (payMode === 'card' && !!cardSettingsProblem)} onClick={handleCreateSaleOrder}>
                    {fiscalBusy
                      ? 'Working…'
                      : payMode === 'online'
                        ? `Confirm the seats and create the sales order + payment link (${money(cartTotals.total, currencyLabel)})`
                        : payMode === 'card'
                          ? `Confirm the seats, create the sales order and book the card payment (${payFull ? money(cartTotals.total, currencyLabel) : `deposit ${money(Number(String(depositAmount).replace(',', '.')) || null, currencyLabel)}`}, simulated)`
                          : `Confirm the seats and create the sales order (${money(cartTotals.total, currencyLabel)}, pay at the lounge)`}
                  </button>
                  <button className="btn danger" disabled={fiscalBusy}
                    onClick={() => releaseHold(anyFinalised ? 'Cart released — confirmed seats cancelled' : 'Hold released manually')}>
                    {anyFinalised ? 'Release & cancel the confirmed seats' : 'Release hold & empty cart'}
                  </button>
                  {!companyId && <span className="status-line err">✘ No Point of Sale picked — see step 1b.</span>}
                  {companyId && !selectedPartner && <span className="status-line err">✘ No customer yet — see just above.</span>}
                  {companyId && selectedPartner && payMode === 'card' && cardSettingsProblem && <span className="status-line err">✘ Card payment: {cardSettingsProblem}.</span>}
                </div>
                {anyFinalised && (
                  <div className="status-line warn" style={{ display: 'block', marginTop: 8 }}>
                    ⚠ Some seats in this cart are already <strong>confirmed</strong> bookings (an earlier attempt got
                    that far), so the 1-minute automatic release is off. Pressing the button again finishes the same
                    sale; releasing the cart cancels them.
                  </div>
                )}
              </>
            )}
            {fiscalStatus.text && <div className={`status-line ${fiscalStatus.cls}`} style={{ display: 'block', marginTop: 10 }}>{fiscalStatus.text}</div>}
          </div>

          {/* --------------------------------------------------------------------- 6. Result */}
          {resultOrder && (
            <div className="card">
              <h2>6. Sales order in Odoo</h2>
              <table className="mini">
                <tbody>
                  <tr><th style={{ width: 200 }}>Order</th><td><strong>{resultOrder.name || `id ${resultOrder.id}`}</strong>{result.reused && <span className="pill">reused, not duplicated</span>}</td></tr>
                  <tr><th>State</th><td>{saleStateLabel(resultOrder.state)}</td></tr>
                  <tr><th>Customer</th><td>{m2oLabel(resultOrder.partner_id) || '—'}</td></tr>
                  <tr><th>For (delivery date, UTC)</th><td>{resultOrder.commitment_date || '—'}</td></tr>
                  <tr><th>Source document</th><td><code>{resultOrder.origin || '—'}</code></td></tr>
                  <tr><th>Untaxed</th><td>{money(resultOrder.amount_untaxed, currencyLabel)}</td></tr>
                  <tr><th>Tax (computed by Odoo)</th><td>{money(resultOrder.amount_tax, currencyLabel)}</td></tr>
                  <tr><th>Total</th><td><strong>{money(resultOrder.amount_total, currencyLabel)}</strong></td></tr>
                  <tr><th>Preview on this page</th><td>{money(result.preview, currencyLabel)}</td></tr>
                  <tr><th>Invoice status</th><td>{resultOrder.invoice_status || '—'}</td></tr>
                  <tr><th>Seats confirmed</th><td>{result.bookingIds.length} ({result.bookingIds.join(', ')})</td></tr>
                </tbody>
              </table>
              {resultDrift !== null && Math.abs(resultDrift) >= 0.01 ? (
                <div className="status-line warn" style={{ display: 'block', marginTop: 8 }}>
                  ⚠ Odoo&rsquo;s total differs from this page&rsquo;s preview by {money(resultDrift, currencyLabel)}. Odoo prices a
                  sales order itself — the customer&rsquo;s <strong>fiscal position</strong> can swap the tax, and a
                  company set to round globally can move a cent. Odoo&rsquo;s figure is the one the customer is charged.
                </div>
              ) : resultDrift !== null && (
                <div className="status-line ok" style={{ display: 'block', marginTop: 8 }}>✔ Odoo priced the order exactly as the preview did.</div>
              )}
              {result.confirmError && (
                <div className="status-line warn" style={{ display: 'block', marginTop: 8 }}>
                  ⚠ Not confirmed: {result.confirmError}. It is a valid quotation — the till can still load it, or confirm it in Sales.
                </div>
              )}
              {result.payMode === 'card' && (
                <>
                  <h2 style={{ fontSize: 14, marginTop: 16 }}>Online card payment (simulated) → down payment</h2>
                  {result.pay?.ok ? (
                    <table className="mini">
                      <tbody>
                        <tr><th style={{ width: 200 }}>Paid</th><td><strong>{money(result.pay.amount, currencyLabel)}</strong>{result.pay.alreadyPaid && <span className="pill">already recorded — not paid twice</span>}</td></tr>
                        <tr><th>Card</th><td>{result.payCard || '—'} <span className="pill">simulated — no acquirer contacted</span></td></tr>
                        <tr><th>Reference</th><td><code>{result.payRef}</code></td></tr>
                        <tr><th>Journal</th><td>{result.payJournal || '—'}</td></tr>
                        <tr><th>NGCP prepaid flag</th><td>{resultOrder.ru_ngcp_prepaid === undefined ? 'not available (module ru_ngcp_prepaid not installed)' : resultOrder.ru_ngcp_prepaid ? '✔ set — the down payment is parked on the NGCP prepaid account until the till settles the order' : 'not set'}</td></tr>
                        <tr><th>Down-payment invoice</th><td>{result.pay.invoice ? <>{result.pay.invoice.name} — {result.pay.invoice.state}, payment {result.pay.invoice.payment_state || '—'}, {money(result.pay.invoice.amount_total, currencyLabel)}</> : '—'}</td></tr>
                        {result.pay.memo && <tr><th>Payment memo</th><td><code>{result.pay.memo}</code></td></tr>}
                        {result.pay.order?.amount_unpaid !== undefined && (
                          <tr><th>Still to pay at the till</th><td><strong>{money(result.pay.order.amount_unpaid, currencyLabel)}</strong> <span className="hint">(pos_sale&rsquo;s &ldquo;Amount To Pay In POS&rdquo;)</span></td></tr>
                        )}
                      </tbody>
                    </table>
                  ) : (
                    <>
                      <div className="status-line err" style={{ display: 'block', marginTop: 8 }}>
                        ✘ The card payment was not booked{result.pay?.step ? ` (step: ${result.pay.step})` : ''}: {result.pay?.error || 'unknown error'}
                      </div>
                      <p className="desc" style={{ marginTop: 6 }}>
                        The seats and the sales order stand. Retrying uses the same reference <code>{result.payRef}</code>:
                        a draft invoice already made is posted rather than duplicated, a posted one is paid for its residual
                        only, and a payment already carrying this reference is never paid again.
                      </p>
                      {cardSettingsPanel(false)}
                      <div className="btn-row">
                        <button className="btn" disabled={fiscalBusy || !!cardSettingsProblem} onClick={handleRetryResultPayment}>
                          {fiscalBusy ? 'Working…' : 'Retry the card payment'}
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
              {result.payMode === 'online' && (
                result.link ? (
                  <>
                    <h2 style={{ fontSize: 14, marginTop: 16 }}>Payment link for the customer</h2>
                    <p className="desc" style={{ marginBottom: 4 }}>
                      <a href={result.link} target="_blank" rel="noreferrer">{result.link}</a>
                    </p>
                    <button className="btn tiny secondary" onClick={() => { try { navigator.clipboard.writeText(result.link); } catch { /* ignore */ } }}>Copy link</button>
                  </>
                ) : (
                  <div className="status-line warn" style={{ display: 'block', marginTop: 8 }}>⚠ No payment link: {result.linkError}</div>
                )
              )}
              <h2 style={{ fontSize: 14, marginTop: 16 }}>What was ordered</h2>
              <SaleOrderLinesTable lines={orderLinesById[resultOrder.id]} currency={currencyLabel} />
              <p className="desc" style={{ marginTop: 10 }}>
                Read back from Odoo after writing, not echoed from the cart.
                {result.payMode === 'lounge' && <> At the lounge: <strong>Point of Sale ▸ Quotation/Order</strong> ▸ find {resultOrder.name} ▸ settle it, add extras, take the payment.</>}
                {result.payMode === 'card' && <> On the service day: <strong>Point of Sale ▸ Quotation/Order</strong> ▸ find {resultOrder.name} ▸ <em>Settle the order</em>. The down-payment line arrives negative, so the prepaid amount is redeemed; add any extras and charge only what is due.</>}
                {result.stampFailures > 0 && <> {result.stampFailures} booking(s) could not be stamped with the order number — cosmetic only.</>}
              </p>
            </div>
          )}

          {/* ------------------------------------------------------- 7. Orders made from this page */}
          {companyId && (
            <div className="card">
              <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>7. Sales orders made from this page</h2>
                <button className="btn tiny secondary" onClick={loadRecentOrders}>↻ Refresh</button>
              </div>
              <p className="desc" style={{ marginTop: 0 }}>
                Read straight from Odoo: orders of this company whose Source Document starts with
                <code> {ORIGIN_PREFIX.trim()}</code>. The state shows what happened since — a quotation
                confirmed, an order settled at the till (invoice status moves), or cancelled. <strong>Paid
                online</strong> is what the order&rsquo;s customer invoices cover (a down payment paid by card,
                typically); <strong>Due</strong> is what is left for the till or a payment link.
              </p>
              <details style={{ margin: '4px 0 8px' }}>
                <summary className="desc" style={{ cursor: 'pointer' }}>Simulated card payment settings for the buttons below</summary>
                {cardSettingsPanel(false)}
                <p className="desc" style={{ margin: '6px 0 0' }}>
                  <em>Card payment</em> on a row books what is still due on that order as a down payment, with a
                  new reference each time — the same chain as step 5 (confirm if needed, down-payment invoice,
                  post, payment). The seats of an order paid this way are not re-stamped.
                </p>
              </details>
              {recentStatus.text && <div className={`status-line ${recentStatus.cls}`} style={{ display: 'block' }}>{recentStatus.text}</div>}
              {!!recentOrders.length && (
                <table className="mini">
                  <thead>
                    <tr>
                      <th>Order</th><th>Customer</th><th>For (UTC)</th><th>State</th><th>Invoice status</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Paid online</th>
                      <th style={{ textAlign: 'right' }}>Due</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {recentOrders.map((o) => {
                      const lk = linksByOrderId[o.id];
                      const cp = cardPayByOrderId[o.id];
                      const invs = invoicesByOrderId[o.id];
                      const invsKnown = Array.isArray(invs) || !(o.invoice_ids || []).length;
                      const activeInvs = (invs || []).filter((m) => m.state !== 'cancel');
                      // What the order's customer invoices cover, net of credit notes. Before settlement at
                      // the till, on an order from this page, that is the down payment paid online.
                      const paidOnline = activeInvs.reduce((sum, m) => sum + (m.move_type === 'out_refund' ? -1 : 1)
                        * ((Number(m.amount_total) || 0) - (m.state === 'posted' ? (Number(m.amount_residual) || 0) : Number(m.amount_total) || 0)), 0);
                      const due = (o.amount_unpaid !== undefined || invsKnown) ? remainingOnOrder(o, activeInvs) : null;
                      const payable = o.state !== 'cancel' && Number(o.amount_total) > 0 && (due === null || due > 0);
                      const cardPayable = payable && due !== null && due > 0 && o.state !== 'done';
                      return (
                        <Fragment key={o.id}>
                          <tr>
                            <td><strong>{o.name}</strong></td>
                            <td>{m2oLabel(o.partner_id) || '—'}</td>
                            <td>{o.commitment_date || '—'}</td>
                            <td>{saleStateLabel(o.state)}</td>
                            <td>{o.invoice_status || '—'}</td>
                            <td style={{ textAlign: 'right' }}>{money(o.amount_total, currencyLabel)}</td>
                            <td style={{ textAlign: 'right' }}>{invsKnown ? money(round2(paidOnline), '') : '…'}</td>
                            <td style={{ textAlign: 'right' }}>{due === null ? '…' : money(due, '')}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              {cardPayable && (
                                <button className="btn tiny" disabled={!!cp?.busy} onClick={() => handleCardPayForOrder(o)}
                                  title={cardSettingsProblem ? `Fix the card settings first: ${cardSettingsProblem}` : `Book ${money(due, currencyLabel)} as a simulated online card payment (down payment)`}>
                                  {cp?.busy ? 'Working…' : 'Card payment'}
                                </button>
                              )}
                              {payable && (
                                <button className="btn tiny secondary" style={{ marginLeft: 4 }} disabled={!!linkBusyId} onClick={() => handleLinkForOrder(o)}>
                                  {linkBusyId === o.id ? 'Working…' : 'Payment link'}
                                </button>
                              )}
                            </td>
                          </tr>
                          {cp && (
                            <tr>
                              <td colSpan={9} style={{ paddingLeft: 18 }}>
                                {cp.busy
                                  ? <span className="status-line">{cp.text}</span>
                                  : cp.ok
                                    ? <span className="status-line ok">✔ {money(cp.amount, currencyLabel)} booked as a down payment ({cp.invoice?.name || 'invoice'}, {cp.invoice?.payment_state || 'paid'}), reference <code>{cp.reference}</code>{cp.notes?.length ? ` — ${cp.notes.join('; ')}` : ''}.</span>
                                    : <span className="status-line err">✘ {cp.error}</span>}
                              </td>
                            </tr>
                          )}
                          {lk && (
                            <tr>
                              <td colSpan={9} style={{ paddingLeft: 18 }}>
                                {lk.link
                                  ? <a href={lk.link} target="_blank" rel="noreferrer">{lk.link}</a>
                                  : <span className="status-line warn">⚠ {lk.error}</span>}
                              </td>
                            </tr>
                          )}
                          {!!activeInvs.length && (
                            <tr>
                              <td colSpan={9} style={{ paddingLeft: 18 }}>
                                {activeInvs.map((m) => (
                                  <div key={m.id} className="desc" style={{ margin: 0 }}>
                                    {m.move_type === 'out_refund' ? 'Credit note' : 'Invoice'} <strong>{m.name}</strong> — {m.state}, payment {m.payment_state || '—'},
                                    {' '}{money(m.amount_total, currencyLabel)}{m.ref ? <> · ref <code>{m.ref}</code></> : null}
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )}
                          <tr>
                            <td colSpan={9} style={{ paddingLeft: 18, background: '#fafbff' }}>
                              <SaleOrderLinesTable lines={orderLinesById[o.id]} currency={currencyLabel} />
                            </td>
                          </tr>
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
