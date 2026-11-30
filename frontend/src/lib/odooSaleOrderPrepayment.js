// SIMULATED ONLINE CARD PAYMENT ON A SALES ORDER, BOOKED AS A DOWN PAYMENT — added 2026-10-05 for the
// "Odoo Ticket Booking — Sales Order" tab, per: "When paying online, I want to push a sales order with an
// actual paid voucher … The goal is to redeem the voucher at checkout on the day the service is given …
// Simulate that the payment is taken online by credit card (and not by a payment link) … Keep the payment
// link option as well", clarified as: "a prepaid voucher attached to the sales order. Like it is done in
// other tabs already. When taking the payment, it will be shown as a downpayment."
//
// WHAT ODOO ITSELF DOES WHEN A CARD PAYMENT COMES IN ON A SALES ORDER (sale/models/payment_transaction.py,
// 19.0, `_invoice_sale_orders`): a PARTIALLY paid confirmed order gets a DOWN-PAYMENT invoice for the
// transaction amount (`_generate_downpayment_invoices` → `sale.advance.payment.inv` with
// advance_payment_method 'fixed'), the invoice is posted, and an account.payment on the provider's journal
// is reconciled against it. This module reproduces exactly that chain through PUBLIC methods only, because
// the transaction post-processing itself (`_post_process`, `_set_done`) is private and unreachable over
// JSON-2. The one deliberate difference: Odoo would issue a FINAL invoice for a FULLY paid order; here the
// payment is always a down payment, as asked, so the rides are not invoiced online — they are sold on the
// service day, at the till.
//
//   1. sale.order/action_confirm                      the order must be confirmed (state 'sale')
//   2. sale.advance.payment.inv/create + create_invoices  advance_payment_method 'fixed', fixed_amount =
//                                                     the amount paid, TAX INCLUDED (`_reduce_base_lines_
//                                                     to_target_amount` targets total_excluded + tax).
//                                                     Adds a "Down Payments" section + an is_downpayment
//                                                     line to the order and creates a draft invoice.
//   3. account.move/action_post                       posts the down-payment invoice
//   4. account.payment.register/create + action_create_payments   the card payment, on a journal the
//                                                     operator picks, memo carrying the simulated
//                                                     reference, reconciled against the invoice
//
// WHY THIS IS THE "VOUCHER" THAT IS REDEEMED AT CHECKOUT. In the POS, Quotation/Order ▸ "Settle the order"
// (pos_sale/static/src/app/services/pos_store.js `settleSO`) copies every order line onto the POS order,
// the down-payment line included — with its quantity reversed, so it arrives as a NEGATIVE line for the
// amount already paid. The till charges only what is left (0 for a fully prepaid booking). `amount_unpaid`
// (pos_sale) is the order's "Amount To Pay In POS" and already deducts the posted down-payment invoice.
// Prerequisite at the till: the Point of Sale needs a Down Payment Product (pos.config
// `down_payment_product_id`), which settleSO swaps onto the down-payment line.
//
// NO GIFT CARD, ON PURPOSE. A loyalty.card voucher was the first idea; the down payment is what was asked
// for and it needs no reward line, no programme attached to the till and no loyalty method allow-listed
// (see project notes on the gift-card route and its _updateRewardLines trap).
//
// RETRY SAFETY. Each step is idempotent on what Odoo already holds, so the operator can press "retry"
// after any failure without paying twice:
//   • a DRAFT customer invoice already on the order → it is posted, never a second one created;
//   • a POSTED invoice with something still to pay  → only its residual is paid;
//   • an account.payment whose memo already carries THIS payment's reference → nothing is paid again.
//
// FEWER ROUND TRIPS (2026-10-06). The first version made 13 sequential Odoo calls for a new order (19 with
// the page's own), and every JSON-2 call here cost ~2 s wall-clock (api-calls.log, 2026-10-06 07:24:52 →
// 07:25:37: 45 s for one paid seat). Without weakening any of the guarantees above:
//   • `newOrder` — the caller created this order a moment ago, in the same press of the button, and hands
//     over its read-back. The initial order read is skipped, and so is the reference search: a payment
//     for an order that did not exist two seconds ago cannot already be in Odoo. NEVER passed on a retry
//     or for a reused order, which keep the full check.
//   • `create_invoices` answers with an act_window whose `res_id` is the new invoice when there is exactly
//     one — seen in the log: {"res_model": "account.move", "res_id": 350890}. That id is used, so the order
//     re-read + invoice read are skipped; an invoice fresh out of the wizard is always a draft. No res_id
//     (several invoices, another Odoo version) → the old reads, unchanged.
//   • A freshly created and posted invoice owes its whole total, so the post read-back is skipped and the
//     register wizard is created WITHOUT an amount: Odoo then pays the invoice's residual itself, which is
//     exactly the figure the old read-back used to pass in.
//   • `action_create_payments` answers {"res_model": "account.payment", "res_id": <id>} for one payment, so
//     the payment search is skipped when that id is there.
//   • The closing invoice + order reads run in parallel.
// New order paid by card: 6 round trips instead of 13. Retries and step-7 payments take the same
// shortcuts where Odoo's answers allow it, and the old reads wherever they do not.
//
// It is a SIMULATION: no acquirer is contacted. The reference is generated by the caller (`pi_sim_…`) and
// the memo says SIMULATED, because a reference that looks real in a ledger a year from now is worse than
// none.

function err(r) {
  return r?.data?.message || r?.error || r?.statusText || `Odoo call failed (HTTP ${r?.status})`;
}

function firstId(data) {
  if (Array.isArray(data)) return data[0] ?? null;
  if (typeof data === 'number') return data;
  if (data && typeof data === 'object' && typeof data.id === 'number') return data.id;
  return null;
}

// The record id an Odoo action points at, when it points at exactly one record of `model`; else null.
export function actionResId(data, model) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.res_model !== model) return null;
  return typeof data.res_id === 'number' && data.res_id > 0 ? data.res_id : null;
}

function r2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function newSimulatedPaymentRef() {
  const hex = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `pi_sim_${hex}`;
}

// The memo written on the account.payment. The reference comes FIRST so the idempotency search below can
// match it with a plain prefix, whatever Odoo appends.
export function simulatedPaymentMemo({ reference, brand, last4, orderName }) {
  const card = [brand ? String(brand).toUpperCase() : '', last4 ? `**** ${last4}` : ''].filter(Boolean).join(' ');
  return `${reference} · ${card || 'card'} · SIMULATED online card payment — no acquirer contacted${orderName ? ` · ${orderName}` : ''}`;
}

export const INVOICE_READ_FIELDS = ['id', 'name', 'state', 'move_type', 'payment_state', 'amount_total', 'amount_residual', 'ref', 'invoice_date'];

// Customer invoices and credit notes of one order, cancelled ones dropped.
async function readOrderInvoices(call, ctx, invoiceIds) {
  const ids = (invoiceIds || []).filter((x) => x != null);
  if (!ids.length) return { ok: true, invoices: [] };
  const r = await call('account.move', 'read', { ids, fields: INVOICE_READ_FIELDS, context: ctx });
  if (!r.ok || !Array.isArray(r.data)) return { ok: false, error: err(r) };
  return { ok: true, invoices: r.data.filter((m) => m.state !== 'cancel' && (m.move_type === 'out_invoice' || m.move_type === 'out_refund')) };
}

// What is left to pay on the order. pos_sale's `amount_unpaid` is the till's own figure when present;
// otherwise: order total minus what the non-cancelled customer invoices already cover.
export function remainingOnOrder(order, invoices) {
  if (order && order.amount_unpaid !== undefined && order.amount_unpaid !== null && order.amount_unpaid !== false) {
    return r2(Math.max(0, Number(order.amount_unpaid) || 0));
  }
  const invoiced = (invoices || []).reduce((s, m) => s + (m.move_type === 'out_refund' ? -1 : 1) * (Number(m.amount_total) || 0), 0);
  return r2(Math.max(0, (Number(order?.amount_total) || 0) - invoiced));
}

/**
 * Record a simulated online card payment on a sales order as a down payment.
 *
 * @param {object}   p
 * @param {Function} p.call        (model, method, body) => Promise<{ok, status, data}>  — never throws
 * @param {object}   p.ctx         Odoo context (allowed_company_ids …)
 * @param {number}   p.orderId
 * @param {number|null} p.amount   amount paid, TAX INCLUDED; null = everything still due
 * @param {number}   p.journalId   bank/card journal the payment lands on
 * @param {string}   p.reference   the simulated acquirer reference (pi_sim_…)
 * @param {string}   [p.brand]     card brand, for the memo
 * @param {string}   [p.last4]     card last 4, for the memo
 * @param {string[]} [p.orderFields] fields to read on sale.order (the caller knows if amount_unpaid exists)
 * @param {object}   [p.newOrder]  ONLY for an order the caller created in this same press of the button:
 *                                 its read-back. Skips the first order read and the reference search (see
 *                                 header, "FEWER ROUND TRIPS"). Never pass it on a retry or a reused order.
 * @param {Function} [p.onStep]    (text) => void, progress for the status line
 * @returns {Promise<{ok:boolean, error?:string, step?:string, order?:object, invoice?:object,
 *                    amount?:number, memo?:string, paymentId?:number|null, createdInvoice?:boolean,
 *                    alreadyPaid?:boolean, notes:string[]}>}
 */
export async function recordSimulatedCardDownPayment({
  call, ctx, orderId, amount = null, journalId, reference, brand = '', last4 = '',
  orderFields = ['id', 'name', 'state', 'amount_total', 'invoice_ids'], newOrder = null, onStep = () => {},
}) {
  const notes = [];
  const fail = (step, error, extra = {}) => ({ ok: false, step, error, notes, ...extra });
  const fields = Array.from(new Set([...orderFields, 'id', 'name', 'state', 'amount_total', 'invoice_ids']));

  if (!orderId) return fail('input', 'no sales order to pay.');
  if (!journalId) return fail('input', 'no journal picked for the card payment to land on.');
  if (!reference) return fail('input', 'no payment reference.');

  const readOrder = async () => {
    const r = await call('sale.order', 'read', { ids: [orderId], fields, context: ctx });
    return r.ok && Array.isArray(r.data) && r.data[0] ? { ok: true, order: r.data[0] } : { ok: false, error: err(r) };
  };

  // --- 0. what Odoo already holds ------------------------------------------------------------------
  // A brand-new order (created by the caller in this same press) cannot carry a payment yet, so neither
  // check below can find anything on it. Its read-back is used as is when it is complete enough to rely
  // on; a partial one (the caller's read failed) is simply read again.
  const isNew = !!(newOrder && Number(newOrder.id) === Number(orderId));
  let order = isNew && typeof newOrder.state === 'string' && Array.isArray(newOrder.invoice_ids)
    && newOrder.amount_total !== undefined && newOrder.name ? newOrder : null;
  let o;
  if (!order) {
    onStep('Reading the sales order and its invoices…');
    o = await readOrder();
    if (!o.ok) return fail('read', `could not read the sales order (${o.error}).`);
    order = o.order;
  }

  // A payment already recorded under THIS reference means an earlier attempt got all the way through
  // (its read-back is what failed). Paying again would charge twice. If this search cannot run, stop:
  // "could not check" must never become "assume not paid".
  if (!isNew) {
    const prior = await call('account.payment', 'search_read', {
      domain: [['memo', '=like', `${reference}%`]], fields: ['id', 'name', 'amount', 'state'], limit: 1, context: ctx,
    });
    if (!prior.ok) return fail('check', `could not check whether this payment was already recorded (${err(prior)}), so nothing was paid rather than risking a double payment.`);
    if (Array.isArray(prior.data) && prior.data[0]) {
      const inv = await readOrderInvoices(call, ctx, order.invoice_ids);
      notes.push(`payment ${prior.data[0].name || prior.data[0].id} already carries reference ${reference} — nothing was paid again`);
      return { ok: true, alreadyPaid: true, order, invoice: inv.ok ? inv.invoices.slice(-1)[0] || null : null, amount: Number(prior.data[0].amount), paymentId: prior.data[0].id, notes };
    }
  }

  // --- 1. confirmed? --------------------------------------------------------------------------------
  if (order.state === 'draft' || order.state === 'sent') {
    onStep('Confirming the sales order…');
    const c = await call('sale.order', 'action_confirm', { ids: [orderId], context: ctx });
    if (!c.ok) return fail('confirm', `the order could not be confirmed (${err(c)}); a down payment needs a confirmed order.`, { order });
    o = await readOrder();
    if (!o.ok) return fail('read', `could not re-read the order after confirming it (${o.error}).`);
    order = o.order;
  }
  if (order.state !== 'sale') return fail('confirm', `the order is "${order.state}", not a confirmed sales order — nothing was paid.`, { order });

  // No call at all when the order has no invoice yet (a new order).
  let inv = await readOrderInvoices(call, ctx, order.invoice_ids);
  if (!inv.ok) return fail('read', `could not read the order's invoices (${inv.error}).`, { order });

  // --- 2. the down-payment invoice: reuse an unfinished one, else create it -------------------------
  let invoice = inv.invoices.find((m) => m.move_type === 'out_invoice' && m.state === 'draft')
    || inv.invoices.find((m) => m.move_type === 'out_invoice' && m.state === 'posted' && Number(m.amount_residual) > 0.0001)
    || null;
  let createdInvoice = false;
  // Set when the invoice was created here AND identified from create_invoices' answer: nothing about it
  // was read, but it is known to be a fresh draft for exactly `want`.
  let freshWant = null;

  if (invoice) {
    notes.push(`invoice ${invoice.name || invoice.id} was already on the order (${invoice.state}) and was reused, not duplicated`);
  } else {
    const due = remainingOnOrder(order, inv.invoices);
    const want = amount === null || amount === undefined || amount === '' ? due : r2(amount);
    if (!(want > 0)) {
      return fail('amount', due > 0 ? 'the amount to pay must be above zero.' : `nothing is left to pay on ${order.name} — it is already covered.`, { order });
    }
    if (want - due > 0.0049) {
      return fail('amount', `${want.toFixed(2)} is more than the ${due.toFixed(2)} still due on ${order.name}; a down payment cannot exceed the order.`, { order });
    }
    onStep(`Creating the down-payment invoice (${want.toFixed(2)})…`);
    const before = new Set(order.invoice_ids || []);
    const wctx = { ...ctx, active_model: 'sale.order', active_ids: [orderId], active_id: orderId };
    const w = await call('sale.advance.payment.inv', 'create', {
      vals_list: [{ advance_payment_method: 'fixed', fixed_amount: want, sale_order_ids: [[6, 0, [orderId]]] }],
      context: wctx,
    });
    const wizId = w.ok ? firstId(w.data) : null;
    if (!wizId) return fail('downpayment', `Odoo refused the down-payment wizard (${err(w)}).`, { order });
    const ci = await call('sale.advance.payment.inv', 'create_invoices', { ids: [wizId], context: wctx });
    if (!ci.ok) return fail('downpayment', `the down-payment invoice could not be created (${err(ci)}).`, { order });
    const newInvId = actionResId(ci.data, 'account.move');
    if (newInvId && !before.has(newInvId)) {
      invoice = { id: newInvId, name: false, state: 'draft', move_type: 'out_invoice' };
      freshWant = want;
    } else {
      o = await readOrder();
      if (!o.ok) return fail('read', `the down payment was created but the order could not be re-read (${o.error}). Retrying is safe: the draft invoice is found and reused.`);
      order = o.order;
      const fresh = (order.invoice_ids || []).filter((id) => !before.has(id));
      inv = await readOrderInvoices(call, ctx, fresh.length ? fresh : order.invoice_ids);
      if (!inv.ok) return fail('read', `could not read the new invoice (${inv.error}). Retrying is safe.`, { order });
      invoice = inv.invoices.find((m) => m.move_type === 'out_invoice' && m.state === 'draft') || inv.invoices.slice(-1)[0] || null;
      if (!invoice) return fail('downpayment', 'Odoo reported success but no new invoice is linked to the order.', { order });
    }
    createdInvoice = true;
  }

  // --- 3. post ---------------------------------------------------------------------------------------
  if (invoice.state === 'draft') {
    onStep(`Posting ${invoice.name && invoice.name !== '/' ? invoice.name : 'the down-payment invoice'}…`);
    const p = await call('account.move', 'action_post', { ids: [invoice.id], context: ctx });
    if (!p.ok) return fail('post', `the down-payment invoice could not be posted (${err(p)}). It is left as a draft on the order; retrying posts that same draft.`, { order, invoice });
    if (freshWant !== null) {
      invoice = { ...invoice, state: 'posted' };
    } else {
      const back = await call('account.move', 'read', { ids: [invoice.id], fields: INVOICE_READ_FIELDS, context: ctx });
      if (back.ok && Array.isArray(back.data) && back.data[0]) invoice = back.data[0];
    }
  }
  // A fresh invoice owes all of `want`; anything else says what it owes from its own read.
  const toPay = freshWant !== null ? freshWant : r2(invoice.amount_residual ?? invoice.amount_total);
  if (!(toPay > 0)) {
    notes.push(`invoice ${invoice.name} has nothing left to pay`);
    return { ok: true, alreadyPaid: true, order, invoice, amount: 0, createdInvoice, notes };
  }

  // --- 4. the simulated card payment -----------------------------------------------------------------
  const memo = simulatedPaymentMemo({ reference, brand, last4, orderName: order.name });
  onStep(`Registering the simulated card payment of ${toPay.toFixed(2)}…`);
  const pctx = { ...ctx, active_model: 'account.move', active_ids: [invoice.id], active_id: invoice.id };
  // For a fresh invoice the amount is left to Odoo, which defaults it to the invoice's residual — the
  // invoice's own figure, so a rounding cent between `want` and the posted total can never be left open.
  const regVals = { journal_id: Number(journalId), communication: memo };
  if (freshWant === null) regVals.amount = toPay;
  const reg = await call('account.payment.register', 'create', { vals_list: [regVals], context: pctx });
  const regId = reg.ok ? firstId(reg.data) : null;
  if (!regId) return fail('payment', `Odoo refused the payment (${err(reg)}). The invoice ${invoice.name || invoice.id} is posted and unpaid; retrying pays exactly its residual.`, { order, invoice, memo });
  const pay = await call('account.payment.register', 'action_create_payments', { ids: [regId], context: pctx });
  if (!pay.ok) return fail('payment', `the payment could not be registered (${err(pay)}). The invoice ${invoice.name || invoice.id} is posted and unpaid; retrying pays exactly its residual.`, { order, invoice, memo });
  let paymentId = actionResId(pay.data, 'account.payment');

  // --- 5. read back — in parallel ----------------------------------------------------------------------
  const [invBack, ob, found] = await Promise.all([
    call('account.move', 'read', { ids: [invoice.id], fields: INVOICE_READ_FIELDS, context: ctx }),
    readOrder(),
    paymentId ? Promise.resolve(null) : call('account.payment', 'search_read', {
      domain: [['memo', '=like', `${reference}%`]], fields: ['id', 'name'], limit: 1, context: ctx,
    }),
  ]);
  if (invBack.ok && Array.isArray(invBack.data) && invBack.data[0]) invoice = invBack.data[0];
  else notes.push('the payment was registered but the invoice could not be re-read');
  if (invoice.payment_state && !['paid', 'in_payment'].includes(invoice.payment_state)) {
    notes.push(`Odoo reports the invoice as "${invoice.payment_state}", not paid`);
  }
  if (!paymentId) paymentId = found && found.ok && Array.isArray(found.data) && found.data[0] ? found.data[0].id : null;
  if (ob.ok) order = ob.order;
  // What was paid: for a fresh invoice, Odoo's posted total (it paid the whole residual), else toPay.
  const paid = freshWant !== null && invBack.ok && Number.isFinite(Number(invoice.amount_total)) ? r2(invoice.amount_total) : toPay;
  return { ok: true, order, invoice, amount: paid, memo, paymentId, createdInvoice, notes };
}
