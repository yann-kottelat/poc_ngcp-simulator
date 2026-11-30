// Shared Odoo POS order construction — extracted 2026-09-17 from OdooTicketBookingPage.jsx so that the
// Ride Booking tab can send its "pay at the lounge" order **the same way as the old Odoo booking**
// (Yann, explicitly). Copying that page's payload into a second page would have been the easy version
// and the wrong one: the rules encoded here are the difference between a right and a wrong FISCAL
// record, and pos.order stores whatever total it is handed without rechecking it — a drift between two
// copies would surface weeks later as a mismatched invoice, not as an error.
//
// Everything in this file was read out of the real Odoo 19.0 source (addons/point_of_sale/models/
// pos_order.py, pos_session.py, pos_payment.py) when the ticket booking page was built; the comments
// that carry that reasoning travel with the code rather than being left behind in the page.
//
// THE RULES THAT MATTER
//
//  1. The push method is `pos.order.sync_from_ui(orders)` — NOT `create_from_ui` (renamed in 18.0) and
//     NOT `pos.order/create`, which skips payment processing, the paid-state transition, picking
//     creation and invoicing. The backend allow-lists sync_from_ui and deliberately not create.
//  2. A session must be in state 'opened'. `pos.session/create` calls action_pos_session_open itself,
//     which lands the session in 'opening_control'; the call that actually opens it is
//     `set_opening_control(cashbox_value, notes)`. Miss it and every order is refused.
//  3. `state: 'draft'` is the one line that decides everything downstream. _process_order reads
//     `draft = order.get('state') == 'draft'` and runs _process_saved_order (payments, paid-state,
//     picking, invoice) only on the other branch. A draft is precisely a recallable, unpaid order —
//     which is what "pay at the lounge" means.
//  4. `uuid` is the idempotency key: sync_from_ui dedupes on it, rewriting a CREATE whose uuid already
//     exists into an UPDATE. A stable uuid makes a retry a retry rather than a second order.
//  5. Amounts are rounded to 2 decimals BEFORE they are summed, never after, so the sum of the lines is
//     exactly the order total. The other order is how a one-cent float drift becomes "Order is not
//     fully paid."
//  6. `company_id` is not sent unless it is known: it is required=True and Odoo's own
//     _complete_values_from_session fills it from the session's config, but an explicit `false` would
//     defeat that setdefault and fail the create outright.

import { odooError } from './odooForm.js';

export const WANTED_TAX_FIELDS = ['name', 'amount', 'amount_type', 'price_include', 'price_include_override', 'company_id'];
export const WANTED_VARIANT_FIELDS = ['display_name', 'lst_price', 'list_price', 'taxes_id', 'product_tmpl_id', 'uom_id'];

// --- small numeric / formatting helpers -------------------------------------------------------------

// Every amount that goes to Odoo is rounded to 2 decimals before it is summed, not after (rule 5).
export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

// Odoo stores datetimes as naive UTC — "2026-09-15 08:04:00", no offset, no 'T', no 'Z'. Sending a
// local or ISO timestamp lands the order in the wrong hour (or the wrong day, near midnight), which
// then misfiles it against the session's business date.
export function odooDatetime(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} `
    + `${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}`;
}

export function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Odoo returns a many2one as [id, display_name], an empty one as `false`.
export function m2oId(value) {
  if (Array.isArray(value)) return value[0] ?? null;
  if (typeof value === 'number') return value;
  return null;
}
export function m2oLabel(value) {
  if (Array.isArray(value)) return value[1] ?? String(value[0] ?? '');
  return '';
}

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
export function taxLabel(t) {
  const amt = fmtAmount(t.amount);
  const name = cleanTaxName(t.name, t.amount);
  return name ? `${amt}% ${name}` : `${amt}%`;
}

// `companyId` is the company of the SELECTED Point of Sale, and filtering by it is not a refinement —
// it is the difference between a right and a wrong fiscal record.
//
// In a multi-company Odoo a product's `taxes_id` holds ONE SALES TAX PER COMPANY, and reading it over
// the API without a company in the context returns every one of them. A ticket priced 35.00 CHF came
// back carrying `Sales 8.1%` (CH), `21% S` and `Umsatzsteuer 19%` (DE) together; summing all three gave
// net 23.63 instead of 32.38 — an 8.74 CHF error per line, booked, because pos.order stores whatever
// total it is handed. Note what did NOT catch it: the mixed included/excluded guard below. Three
// price-included taxes from three companies pass that cleanly. The question it never asked was "whose
// tax is this".
export function summariseTaxes(taxRecords, companyId) {
  const all = Array.isArray(taxRecords) ? taxRecords : [];
  // A tax with no company_id is kept: account.tax.company_id is required in Odoo, so this only happens
  // when the field could not be read at all, and dropping every tax would be worse than keeping them.
  const list = companyId
    ? all.filter((t) => { const c = m2oId(t.company_id); return c === null || Number(c) === Number(companyId); })
    : all;
  const foreign = all.filter((t) => !list.includes(t))
    .map((t) => `${taxLabel(t)} (${m2oLabel(t.company_id) || 'another company'})`);
  const companies = new Set(all.map((t) => m2oId(t.company_id)).filter((c) => c !== null).map(Number));
  const ambiguousWithoutCompany = !companyId && companies.size > 1;
  const unsupported = list.filter((t) => t.amount_type !== 'percent')
    .map((t) => `${t.name || `tax ${t.id}`} (${t.amount_type})`);
  const percent = list.filter((t) => t.amount_type === 'percent');
  const isIncluded = (t) => t.price_include === true || t.price_include_override === 'tax_included';
  const rate = percent.reduce((sum, t) => sum + (Number(t.amount) || 0), 0) / 100;
  // MIXED price-included and price-excluded percent taxes on one product are refused, not
  // approximated: summing them into one rate and calling the whole thing "included" silently produces a
  // wrong total, and a wrong total on a pos.order is ACCEPTED by Odoo.
  if (percent.length > 1 && percent.some(isIncluded) && percent.some((t) => !isIncluded(t))) {
    unsupported.push('a mix of price-included and price-excluded percentage taxes on one product');
  }
  return {
    rate,
    included: percent.length > 0 && percent.every(isIncluded),
    unsupported,
    labels: percent.map(taxLabel),
    ids: list.map((t) => t.id),
    foreign,
    noneForCompany: all.length > 0 && list.length === 0,
    ambiguousWithoutCompany,
  };
}

// One line's amounts. `priceUnit` is the raw catalogue price exactly as Odoo's POS stores it on the
// line: tax-INCLUSIVE when the tax is price-included, tax-exclusive otherwise.
//
// ROUNDING ORDER MATTERS, and only one order is right. Whichever side the catalogue price is quoted on
// is rounded first; the other is derived from that rounded figure. Rounding the net first and
// re-grossing it, on a tax-included product, does not come back to the shelf price: CHF 149.00 incl.
// 8.1% → net 137.84 → ×1.081 → 149.01, a cent more than the customer was quoted.
export function lineAmounts(priceUnit, qty, tax) {
  const unit = Number(priceUnit) || 0;
  const quantity = Number(qty) || 0;
  const rate = Number(tax?.rate) || 0;
  if (tax?.included && rate > -1) {
    const subtotalIncl = round2(unit * quantity);
    return { subtotalExcl: round2(subtotalIncl / (1 + rate)), subtotalIncl };
  }
  const subtotalExcl = round2(unit * quantity);
  return { subtotalExcl, subtotalIncl: round2(subtotalExcl * (1 + rate)) };
}

// --- the field probe the extraction must not drop ---------------------------------------------------
//
// `search_read`/`read` fail the WHOLE call with a 400 if asked for ONE field the instance does not
// have, and the field lists above are not portable across versions — `price_include_override` only
// exists from 18.0, `lst_price` and `list_price` differ by install. The ticket page probes with
// fields_get and intersects; dropping that here would have been invisible on this instance and fatal on
// another, and worse than fatal on this page: the probe failure happens AFTER the slot is held, so
// every attempt would leave an orphaned booking.
//
// Cached per model for the life of the tab — a schema does not change under a session.
const fieldProbeCache = new Map();

// The cache is keyed by model alone, which is right for one instance and wrong the moment the Odoo
// connection is repointed at another — a probe result from the old database would then decide which
// fields are sent to the new one. Pages that can have their connection changed under them call this
// when that happens.
export function resetFieldProbeCache() {
  fieldProbeCache.clear();
}

// `allowEmpty` is the difference between two genuinely different questions:
//   - "which of these fields I NEED does this instance have" (allowEmpty false): an empty intersection
//     means the probe told us something implausible, so fall back to asking for them all and let the
//     real call report the real error.
//   - "which of these OPTIONAL extras does it have" (allowEmpty true): an empty intersection is a real
//     answer — this instance has none of them — and falling back would send exactly the unknown field
//     the probe exists to avoid.
export async function probeFields(odooCall, model, wanted, { allowEmpty = false } = {}) {
  const cached = fieldProbeCache.get(model);
  if (cached) {
    const keptFromCache = wanted.filter((f) => cached.has(f));
    return keptFromCache.length || allowEmpty ? keptFromCache : wanted;
  }
  const r = await odooCall(model, 'fields_get', { attributes: ['type'] });
  if (!r.ok || !r.data || typeof r.data !== 'object') {
    // The probe itself failed (not allow-listed, 403, connection gone). For fields the call NEEDS,
    // asking for them all and letting the real call report the real error is better than asking for
    // nothing. For optional extras it is the opposite: sending an unknown field would fail the whole
    // write over something that only adds information — and on the ride booking page that write
    // happens after every hold has been finalised.
    return allowEmpty ? [] : wanted;
  }
  const present = new Set(Object.keys(r.data));
  fieldProbeCache.set(model, present);
  const kept = wanted.filter((f) => present.has(f));
  return kept.length || allowEmpty ? kept : wanted;
}

// --- resolving a template to something a POS line can name ------------------------------------------

// pos.order.line.product_id is a VARIANT (product.product), never a template — this is where that hop
// happens, together with the taxes that decide the total.
export async function resolvePosProduct(odooCall, tmplId, companyId) {
  if (!tmplId) return { error: 'No Odoo product mapped to this product.' };
  const variantFields = await probeFields(odooCall, 'product.product', WANTED_VARIANT_FIELDS);
  const vr = await odooCall('product.product', 'search_read', {
    domain: [['product_tmpl_id', '=', Number(tmplId)]],
    fields: ['id', ...variantFields], order: 'id asc', limit: 1,
  });
  if (!vr.ok || !Array.isArray(vr.data)) return { error: `Could not read the Odoo product: ${odooError(vr)}` };
  if (!vr.data.length) return { error: `Odoo product template ${tmplId} has no variant — nothing sellable to put on a POS line.` };
  const variant = vr.data[0];

  const priceUnit = Number(variant.lst_price ?? variant.list_price ?? 0);
  const taxIds = Array.isArray(variant.taxes_id) ? variant.taxes_id : [];
  let tax = { rate: 0, included: false, unsupported: [], labels: [], ids: [], foreign: [] };
  if (taxIds.length) {
    const taxFields = await probeFields(odooCall, 'account.tax', WANTED_TAX_FIELDS);
    const tr = await odooCall('account.tax', 'read', { ids: taxIds, fields: ['id', ...taxFields] });
    if (!tr.ok || !Array.isArray(tr.data)) return { error: `Could not read the product's taxes: ${odooError(tr)}` };
    tax = summariseTaxes(tr.data, companyId);
  }
  return {
    templateId: Number(tmplId),
    productId: variant.id,
    name: variant.display_name || `Product ${variant.id}`,
    priceUnit,
    tax,
  };
}

// `account.tax.compute_all` is PUBLIC in 19.0 (no underscore, no @api.private), so it is reachable over
// JSON-2 and is what prices the line. Only total_excluded / total_included are read — deliberately not
// total_void (seeded with total_excluded, equal to it on a normal tax) and not taxes[], which carries
// one row per tax REPARTITION line, so a split tax yields several rows for one tax id.
export async function computeLineViaOdoo(odooCall, taxIds, priceUnit, qty, cache) {
  const unit = Number(priceUnit) || 0;
  const quantity = Number(qty) || 0;
  if (!Array.isArray(taxIds) || !taxIds.length) {
    const flat = round2(unit * quantity);
    return { subtotalExcl: flat, subtotalIncl: flat, source: 'odoo' };
  }
  const key = `${[...taxIds].sort((a, b) => a - b).join(',')}|${unit}|${quantity}`;
  if (cache && cache.has(key)) return cache.get(key);

  const r = await odooCall('account.tax', 'compute_all', { ids: taxIds, price_unit: unit, quantity });
  const excl = Number(r?.data?.total_excluded);
  const incl = Number(r?.data?.total_included);
  if (!r.ok || !Number.isFinite(excl) || !Number.isFinite(incl)) return { error: odooError(r) };
  const out = { subtotalExcl: round2(excl), subtotalIncl: round2(incl), source: 'odoo' };
  if (cache) cache.set(key, out);
  return out;
}

// Odoo first; the local percentage arithmetic only if that call fails. The caller is told which was
// used, because a locally-computed total is a guess that Odoo will nonetheless store verbatim.
export async function priceLine(odooCall, product, qty, cache) {
  if (product.tax?.ambiguousWithoutCompany) {
    return { error: `${product.name} carries taxes for several companies and no company is selected, so the rate is unknown.` };
  }
  if (product.tax?.noneForCompany) {
    return { error: `${product.name} has no sales tax for this Point of Sale's company. It carries ${(product.tax.foreign || []).join(', ')}. Fix the product in Odoo rather than booking an untaxed line.` };
  }
  const viaOdoo = await computeLineViaOdoo(odooCall, product.tax?.ids || [], product.priceUnit, qty, cache);
  if (!viaOdoo.error) return viaOdoo;
  if (product.tax?.unsupported?.length) {
    return { error: `${viaOdoo.error} — and this product's taxes (${product.tax.unsupported.join(', ')}) cannot be computed here either, so the total would be wrong. Fix the Odoo connection rather than guessing.` };
  }
  return { ...lineAmounts(product.priceUnit, qty, product.tax), source: 'local', localReason: viaOdoo.error };
}

// --- the session an order has to belong to ----------------------------------------------------------

export async function findOpenSession(odooCall, posConfigId) {
  const r = await odooCall('pos.session', 'search_read', {
    // `!= closed`, not `in (opening_control, opened)`: a session in `closing_control` must be SEEN.
    // Reporting "no session" for one and then offering to create another is a dead end — Odoo refuses
    // a create while a session is unclosed, and the operator is left with a button that cannot work.
    domain: [['config_id', '=', Number(posConfigId)], ['state', '!=', 'closed']],
    fields: ['id', 'name', 'state', 'start_at', 'user_id'],
    order: 'id desc', limit: 1,
  });
  if (!r.ok || !Array.isArray(r.data)) return { error: odooError(r) };
  return { session: r.data[0] || null };
}

// Two calls, and the second is the one people forget (rule 2): pos.session/create lands the session in
// 'opening_control' despite calling action_pos_session_open, and set_opening_control is what actually
// opens it. A session left in opening_control refuses every order.
export async function openSession(odooCall, posConfigId, note) {
  const created = await odooCall('pos.session', 'create', { vals_list: [{ config_id: Number(posConfigId) }] });
  const id = Array.isArray(created.data) ? created.data[0] : (typeof created.data === 'number' ? created.data : null);
  if (!created.ok || !id) return { error: `Could not create the POS session: ${odooError(created)}` };
  const opened = await odooCall('pos.session', 'set_opening_control', {
    ids: [id], cashbox_value: 0, notes: note || 'Opened from the NGCP Structure Simulator.',
  });
  if (!opened.ok) return { error: `Session ${id} was created but could not be opened: ${odooError(opened)} — open it in Odoo before selling.`, sessionId: id };
  const back = await odooCall('pos.session', 'read', { ids: [id], fields: ['id', 'name', 'state'] });
  return { session: (back.ok && Array.isArray(back.data) ? back.data[0] : null) || { id, name: `#${id}`, state: 'opened' } };
}

// Finds an open session on this Point of Sale, opening one only if asked. Returning the reason rather
// than opening silently matters: opening a session is a real till event with a business date on it.
export async function ensureOpenSession(odooCall, posConfigId, { openIfMissing = false, note } = {}) {
  const found = await findOpenSession(odooCall, posConfigId);
  if (found.error) return found;
  if (found.session && found.session.state === 'opened') return { session: found.session };
  if (found.session && found.session.state === 'opening_control') {
    const opened = await odooCall('pos.session', 'set_opening_control', {
      ids: [found.session.id], cashbox_value: 0, notes: note || 'Opened from the NGCP Structure Simulator.',
    });
    if (!opened.ok) return { error: `Session ${found.session.id} is stuck in opening control: ${odooError(opened)}` };
    return { session: { ...found.session, state: 'opened' } };
  }
  if (!openIfMissing) return { session: null };
  return openSession(odooCall, posConfigId, note);
}

// --- how a till is allowed to be paid ---------------------------------------------------------------

// The methods enabled on THIS Point of Sale, with the two account fields that decide where the money
// lands. Both are read because they are easy to confuse and only one of them is what an order's
// validation touches:
//
//   receivable_account_id  "Intermediary Account"  ← the SESSION CLOSING ENTRY debits this
//   outstanding_account_id "Outstanding Account"   ← the bank-matching side, later
//
// `type` is 'cash' | 'bank' | 'pay_later'. A prepayment taken online is never cash, so the caller is
// given the type rather than a filtered list — refusing a method is the caller's decision to explain.
export async function listPosPaymentMethods(odooCall, posConfigId) {
  const cfg = await odooCall('pos.config', 'read', {
    ids: [Number(posConfigId)], fields: ['id', 'name', 'payment_method_ids'],
  });
  if (!cfg.ok || !Array.isArray(cfg.data) || !cfg.data.length) {
    return { error: `Could not read the Point of Sale: ${odooError(cfg)}` };
  }
  const ids = Array.isArray(cfg.data[0].payment_method_ids) ? cfg.data[0].payment_method_ids : [];
  if (!ids.length) return { methods: [] };
  const wanted = await probeFields(odooCall, 'pos.payment.method',
    ['name', 'type', 'journal_id', 'receivable_account_id', 'outstanding_account_id', 'company_id'],
    { allowEmpty: true });
  const r = await odooCall('pos.payment.method', 'read', { ids, fields: ['id', ...wanted] });
  if (!r.ok || !Array.isArray(r.data)) return { error: `Could not read the payment methods: ${odooError(r)}` };
  return {
    methods: r.data.map((m) => ({
      id: m.id,
      name: m.name || `Method ${m.id}`,
      type: m.type || '',
      journal: m2oLabel(m.journal_id),
      // The parked-ledger destination, named so it can be shown rather than assumed.
      intermediaryAccount: m2oLabel(m.receivable_account_id),
      outstandingAccount: m2oLabel(m.outstanding_account_id),
      companyId: m2oId(m.company_id),
    })),
  };
}

// --- the order itself -------------------------------------------------------------------------------

// A DRAFT order: no payment, nothing finalized, recallable at the till. This is the Odoo equivalent of
// WOND `operation = S`, and it is what "pay at the lounge" means — the customer pays at the counter, on
// the till, where a drink can still be added to the same order.
//
// TAKES A LIST OF LINES (2026-09-18): one order can carry several experiences, each with its own
// quantity, price and taxes. The order's totals are the SUM OF THE ALREADY-ROUNDED LINES (rule 5), not
// a re-rounding of a raw sum — that is what keeps sum(lines) == amount_total to the cent.
//
// WHAT DATE THE ORDER IS *FOR*, which is not the date it was placed:
//
// `date_order` is when the sale happened and `pos.session` carries the business date, so neither
// answers "this ride is next Saturday". The service date therefore travels in **`internal_note`** (one
// TAG per experience — see the warning below) and in each line's `full_product_name`.
//
// ⚠ `internal_note` IS JSON, NOT TEXT. This was proven the hard way on 2026-09-18, by catching the
// error inside the live POS client:
//
//     SyntaxError: Unexpected token 'B', "Booked exp"... is not valid JSON
//         at JSON.parse (<anonymous>)
//         at OrderDisplay.getInternalNotes (point_of_sale.assets_prod.js)
//
// The field is a char column server-side, and the POS renders it as a tag list:
//
//     getInternalNotes() { return JSON.parse(this.props.order.internal_note || "[]"); }
//     <TagsList tags="getInternalNotes()"/>
//
// so its value must be a JSON array of `{text, colorIndex}`. Prose in there throws on EVERY render of
// the order detail — which is why the POS showed "Oops!" and never drew the Load Order button. The
// notes are therefore built as one tag per experience by `internalNoteTags()` below, and nothing else
// may be written to this field.
//
// ⚠ `preset_time` WAS USED FOR THIS AND IS NOT ANY MORE (2026-09-18). It looks like the right field —
// label "Hour", datetime, stored, writable — but it is one half of Odoo's PRESET mechanism, not a
// free-standing scheduled time: `pos.order.preset_id` → `pos.preset` (`use_timing`,
// `slots_per_interval`, `interval_time`), switched on per till by `pos.config.use_presets`. An order
// carrying an hour with no preset behind it is a shape the POS front-end does not expect, and it
// **crashed the POS client's order list** with an Owl lifecycle error the moment such an order existed:
//
//     Error: An error occured in the owl lifecycle   (point_of_sale.assets_prod.js)
//
// The back office was fine — it is the POS client that renders the hour through the preset. Setting
// `preset_id` too would mean inventing a preset, which is a till CONFIGURATION decision and not one a
// booking tab should make on someone's behalf. So the field is left alone, and the date lives where it
// cannot break a screen. On the sale.order side `commitment_date` ("Delivery Date") is a back-office
// field and stays.
// One tag per line of the note. `colorIndex: 0` is the POS's own default (grey); the shape is what
// `<TagsList>` consumes. Anything not a string is dropped rather than stringified — a tag whose text is
// "[object Object]" is worse than no tag.
export function internalNoteTags(lines) {
  const texts = (Array.isArray(lines) ? lines : String(lines || '').split('\n'))
    .map((l) => String(l == null ? '' : l).trim())
    .filter(Boolean);
  return texts.map((text) => ({ text, colorIndex: 0 }));
}

// ── PAYMENTS TURN A DRAFT INTO A SETTLED ORDER (2026-09-18) ───────────────────────────────────────
//
// Passing `payments` flips the order from `draft` to `paid` and attaches `pos.payment` rows. That is
// what an ALREADY-PAID booking looks like: the money was taken online days earlier, so the POS order
// records the service rather than asking for payment.
//
// WHY A PAYMENT LINE AND NOT THE GIFT-CARD / LOYALTY ROUTE — proven live on 2026-09-18 against
// upgradetestru-19. A `pos.order.line` carrying `is_reward_line` + `coupon_id` is DELETED by the POS
// client the instant the order is selected in the ticket screen. `PosOrder._updateRewardLines()`
// deletes every reward line unconditionally and re-applies only those whose coupon sits in
// `_code_activated_coupon_ids` (declared `local: true`, never persisted) or in
// `uiState.couponPointChanges` (client-only UI state) — neither of which an order written over the API
// can carry. Order 66995 went in with a −35 reward line and came back out `paid` at 35 with the line
// gone and the card untouched. A `pos.payment` row has no such machinery behind it and survived recall
// and validation intact (orders 66998 / 66999).
//
// WHERE THE MONEY PARKS is decided by the payment METHOD, not by anything written here:
// `pos.payment.method.receivable_account_id` ("Intermediary Account") is the account the session
// closing entry debits. Read off a real posted entry, `P$CHA/2026/09/0009`:
//
//     1112221 Cash in Transit POS  | POS/06045 - Prepaid | D 120  C 0
//     3114114 Sales: Rides: 45 Min |                     | D 0    C 346.90
//
// Point that field at a `liability_current` account — this database already has
// `2141024 Deferred income — Prepaid Rides` — and the prepayment sits parked there from the moment the
// customer pays until the session containing the ride closes. `outstanding_account_id` is the
// bank-matching side and is NOT what validation touches; the two read as interchangeable and are not.
export function buildDraftPosOrder({
  sessionId, companyId, partnerId, orderUuid, lines, now, note, floatingOrderName, supportedFields,
  payments,
}) {
  const stamp = odooDatetime(now || new Date());
  const has = (f) => !supportedFields || supportedFields.has(f);

  const orderLines = (lines || []).map((l) => [0, 0, {
    product_id: Number(l.productId),
    qty: Number(l.quantity),
    price_unit: Number(l.priceUnit),
    discount: 0,
    tax_ids: [[6, false, l.taxIds || []]],
    price_subtotal: round2(l.subtotalExcl),
    price_subtotal_incl: round2(l.subtotalIncl),
    full_product_name: l.fullProductName,
    // A REAL uuid. The POS indexes pos.order.line by this field (`models[...].getBy("uuid", …)`) and
    // uses it directly as the preparation key (`get preparationKey() { return this.uuid }`), which is
    // also the KEY of each entry in last_order_preparation_change.lines. A composite string that merely
    // happens to be unique is not what any of that expects.
    uuid: l.lineUuid,
    // The POS writes "" here, never false. `line.getNote()` feeds string comparisons
    // (`changeNote.trim() !== lineNote.trim()`), so an empty string is the shape the client produces.
    note: '',
    price_type: 'original',
  }]);

  const totalIncl = round2((lines || []).reduce((sum, l) => sum + round2(l.subtotalIncl), 0));
  const totalExcl = round2((lines || []).reduce((sum, l) => sum + round2(l.subtotalExcl), 0));

  // A payment row is only ever built from an amount the CALLER computed from Odoo's own line totals.
  // Nothing here derives an amount, because a payment that disagrees with the lines is a broken order
  // and Odoo will store it verbatim.
  const paymentRows = (payments || [])
    .filter((p) => p && p.paymentMethodId && Number.isFinite(Number(p.amount)))
    .map((p) => {
      const row = {
        payment_method_id: Number(p.paymentMethodId),
        amount: round2(Number(p.amount)),
      };
      // `payment_date` is READONLY on pos.payment — Odoo stamps it at creation. The real acquirer
      // timestamp therefore travels in `ticket`, which is free text, rather than being silently lost.
      if (p.transactionId) row.transaction_id = String(p.transactionId);
      if (p.reference) row.payment_ref_no = String(p.reference);
      if (p.ticket) row.ticket = String(p.ticket);
      if (p.cardBrand) row.card_brand = String(p.cardBrand);
      if (p.cardLast4) row.card_no = String(p.cardLast4);
      return [0, 0, row];
    });
  const paidTotal = round2(paymentRows.reduce((sum, r) => sum + r[2].amount, 0));
  const settled = paymentRows.length > 0;

  const order = {
    uuid: orderUuid,
    session_id: Number(sessionId),
    date_order: stamp,
    // rule 3 — the line that decides everything downstream. `paid` once money is attached: an order
    // with payments still sitting in `draft` is a half-tendered order the till would try to finish.
    state: settled ? 'paid' : 'draft',
    to_invoice: false,       // a draft has nothing to invoice; _process_order never reaches that branch
    partner_id: partnerId ? Number(partnerId) : false,
    amount_total: totalIncl,
    amount_tax: round2(totalIncl - totalExcl),
    amount_paid: settled ? paidTotal : 0,
    amount_return: 0,
    lines: orderLines,
    // An empty x2many is a valid value and is what leaves the order genuinely open.
    payment_ids: paymentRows,
    // ── MATCHING WHAT THE POS ITSELF WRITES ────────────────────────────────────────────────────
    // Read off real records in this database on 2026-09-18, comparing an order this app pushed with
    // one the POS created seconds earlier. The client tolerates `false` for both of these (its order
    // constructor does `vals.general_customer_note || ""` and rebuilds
    // last_order_preparation_change when falsy — verified in point_of_sale.assets_prod.js), so this is
    // not a bug fix. It is making the record we write indistinguishable from the POS's own, because
    // every difference is a thing that has to be re-verified against the next Odoo version.
    // Plain text — the POS renders this one with `.trim().split('\n')`, not JSON.
    general_customer_note: '',
    // `internal_note` inside this blob is what was last SENT to the preparation tools. A fresh POS
    // order carries "", which is what a never-printed order should say.
    last_order_preparation_change: JSON.stringify({
      lines: {}, metadata: {}, general_customer_note: '', internal_note: '', sittingMode: 0,
    }),
  };
  if (companyId) order.company_id = Number(companyId);   // rule 6
  // JSON, never prose — see the warning at the top of this function.
  const noteTags = internalNoteTags(note);
  if (noteTags.length && has('internal_note')) order.internal_note = JSON.stringify(noteTags);

  // ── WHY THIS ORDER MUST HAVE A NAME (2026-09-18, read out of the POS client) ────────────────────
  //
  // On a RESTAURANT config — which Zürich City is — the POS decides what an order IS from two fields:
  //
  //     get isDirectSaleCandidate() { return module_pos_restaurant && !this.table_id
  //                                          && this.state === "draft" && !this.isRefund; }
  //     get isDirectSale()          { return this.isDirectSaleCandidate && !this.floating_order_name; }
  //     get openOrder()             { return models["pos.order"].find(o => o.state === "draft"
  //                                          && o.isDirectSale) || this.addNewOrder(); }
  //
  // An order we push has no table and was draft and unnamed — so it matched `isDirectSale`, and
  // `pos.openOrder` returned OUR order: the register adopted a booking written by an external system
  // as the counter sale it is currently ringing up. In the ticket list it also showed as "Direct Sale"
  // with no name, because `getName()` returns `floating_order_name || ""`.
  //
  // The POS never leaves such an order unnamed itself. Its own `setPartner` does:
  //
  //     if (this.isDirectSaleCandidate && (this.isDirectSale || isPreviouslyPartnerName)) {
  //         this.floating_order_name = newPartner ? newPartner.name : "";
  //     }
  //
  // — a tableless order with a customer is named after the customer. These orders always have a
  // customer, so that is exactly what is written here: it gives the order a name in the ticket list
  // AND takes it out of the direct-sale role it should never have had.
  if (floatingOrderName && has('floating_order_name')) order.floating_order_name = floatingOrderName;
  return order;
}

// `generate_pdf: false` matters whenever an invoice is involved: _generate_pos_order_invoice renders
// and e-mails the PDF on the request thread. `device_identifier` is 19.0's spelling — it was
// `login_number` up to 18.0.
export async function postPosOrder(odooCall, order, companyId) {
  const context = { device_identifier: 'ngcp-simulator', generate_pdf: false };
  if (companyId) context.allowed_company_ids = [Number(companyId)];

  const result = await odooCall('pos.order', 'sync_from_ui', { orders: [order], context });
  if (!result.ok) return { error: odooError(result) };

  // 19.0's sync_from_ui returns read_pos_data(...) — a dict keyed by model, not a list of ids (that was
  // <=17). Both shapes are read, because an older instance would otherwise look like a failure.
  const payload = result.data;
  const posted = Array.isArray(payload?.['pos.order']) ? payload['pos.order'][0]
    : (Array.isArray(payload) && typeof payload[0] === 'object' ? payload[0] : null);
  const postedId = posted?.id ?? (Array.isArray(payload) && typeof payload[0] === 'number' ? payload[0] : null);
  if (!postedId) return { ambiguous: true };

  // Read the order back rather than trusting the echo: this is the fiscal record, and what Odoo says it
  // stored is the only version that matters.
  const back = await odooCall('pos.order', 'read', {
    ids: [postedId],
    fields: ['id', 'name', 'pos_reference', 'tracking_number', 'state', 'amount_total', 'amount_tax',
             'amount_paid', 'date_order', 'account_move', 'partner_id', 'session_id'],
  });
  return { id: postedId, record: (back.ok && Array.isArray(back.data) ? back.data[0] : posted) || { id: postedId } };
}
