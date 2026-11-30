import { useState } from 'react';
import { odooError } from '../lib/odooForm.js';
import { errorMessage } from '../lib/bookingEngineBooking.js';

// Emergency order removal — added 2026-09-18 per "can I remove an order from Odoo with API? please add a
// Emergency order removal tab in the Ride booking. I want to remove it based on the Odoo POS order
// number."
//
// ── WHAT ODOO WILL AND WILL NOT LET YOU DELETE ──────────────────────────────────
//
// Yes, `pos.order.unlink` is callable over the API — but Odoo's own `unlink` on pos.order refuses any
// order that is not in state **draft** or **cancel**:
//
//     "In order to delete a sale, it must be new or cancelled."
//
// That is not a permission this app can widen: a paid, posted or invoiced POS order is a fiscal record
// and stays one. The proxy's allow-list was extended for `unlink` and `action_pos_order_cancel` on
// pos.order ALONE, and the real boundary is still Odoo's.
//
// So this tab offers exactly what the state allows, and says plainly what it will not do:
//
//   draft (an open order this app pushed)   → Cancel (keeps the record, state = cancel) or Delete
//   cancel                                  → Delete
//   paid / done / invoiced                  → NEITHER. The money has been taken and the document is
//                                             fiscal. The answer is a refund at the till, not a
//                                             deletion, and this tab will not pretend otherwise.
//
// CANCEL IS OFFERED FIRST AND DELETE SECOND, on purpose. A cancelled order still answers the question
// "what happened to order #47" three weeks later; a deleted one does not.
//
// ── THE BOOKINGS SOLD ON THAT ORDER ─────────────────────────────────────────────
//
// Removing the order in Odoo does nothing to BookingEngine — the slots stay booked and off sale, which
// in an emergency is usually the opposite of what is wanted. Every booking this app confirms is stamped
// with `ngcp_odoo_pos_order_id`, so they can be found and released here, as a SEPARATE action with its
// own button: "remove the order" and "give the slots back" are two decisions, and a customer whose
// order was written twice wants only the first.
//
// Finding them is a client-side scan, not a query: the engine's Booking list schema declares
// `MetadataKeys = Array.Empty<string>()`, so metadata is returned but cannot be filtered on. The window
// comes from the order's own scheduled time (`preset_time`) and falls back to `date_order`. Adding
// `ngcp_odoo_pos_order_id` to that schema's MetadataKeys in BookingEngine would turn this into one
// exact query and is the clean fix whenever that project is touched again.

const DELETABLE_STATES = new Set(['draft', 'cancel']);
const SEARCH_FIELDS = ['name', 'pos_reference', 'tracking_number', 'state', 'amount_total', 'amount_paid',
                       'date_order', 'partner_id', 'session_id', 'company_id', 'preset_time', 'preset_id',
                       'floating_order_name', 'table_id', 'internal_note'];

function money(n, currency) {
  const value = Number.isFinite(Number(n)) ? Number(n) : 0;
  return `${currency || ''} ${value.toFixed(2)}`.trim();
}
function label(m2o) { return Array.isArray(m2o) ? m2o[1] : ''; }

function stateNote(state) {
  if (state === 'draft') return 'Open (unpaid). Odoo allows this one to be cancelled or deleted.';
  if (state === 'cancel') return 'Already cancelled. It can be deleted.';
  if (state === 'paid') return 'PAID. Odoo refuses to delete a paid order — refund it at the till instead.';
  if (state === 'done') return 'Posted. Odoo refuses to delete it — this is a fiscal record.';
  if (state === 'invoiced') return 'Invoiced. Odoo refuses to delete it — the invoice is an accounting document.';
  return `State "${state}". Odoo only deletes orders that are new or cancelled.`;
}

export default function OdooEmergencyOrderRemoval({ odooCallCtx, engineCallCtx, engineConfigured, companies }) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState(null);      // null = nothing searched yet
  const [selected, setSelected] = useState(null);
  const [lines, setLines] = useState([]);
  const [bookings, setBookings] = useState(null);    // null = not looked for yet
  const [bookingScan, setBookingScan] = useState({ text: '', cls: '' });
  const [confirmText, setConfirmText] = useState('');
  const [overrideThreshold, setOverrideThreshold] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [busy, setBusy] = useState(false);

  const allCompanyIds = (companies || []).map((c) => c.id);
  const ctx = allCompanyIds.length ? { allowed_company_ids: allCompanyIds } : {};

  function reset() {
    setSelected(null); setLines([]); setBookings(null);
    setBookingScan({ text: '', cls: '' }); setConfirmText('');
  }

  async function search() {
    const q = query.trim();
    if (!q || busy) return;
    setSearching(true);
    setStatus({ text: '', cls: '' });
    reset();
    // The operator has "the order number" — which of the three it is depends on where they read it. The
    // POS screen calls `tracking_number` the Order Number and `pos_reference` the Receipt Number, and
    // `name` is what the back office lists. All three are searched rather than making them guess.
    const result = await odooCallCtx('pos.order', 'search_read', {
      domain: ['|', '|',
        ['tracking_number', '=', q],
        ['pos_reference', 'ilike', q],
        ['name', 'ilike', q]],
      fields: SEARCH_FIELDS, limit: 20, order: 'id desc', context: ctx,
    });
    setSearching(false);
    if (!result.ok) {
      setMatches([]);
      setStatus({ text: `✘ The search failed: ${odooError(result)}`, cls: 'err' });
      return;
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    setMatches(rows);
    if (rows.length === 0) {
      setStatus({ text: `No POS order matches "${q}" — checked the order number, the receipt number and the order reference.`, cls: 'warn' });
    } else if (rows.length === 1) {
      openOrder(rows[0]);
    }
  }

  async function openOrder(row) {
    setSelected(row);
    setLines([]); setBookings(null); setConfirmText('');
    setBookingScan({ text: '', cls: '' });
    const r = await odooCallCtx('pos.order.line', 'search_read', {
      domain: [['order_id', '=', row.id]],
      fields: ['full_product_name', 'qty', 'price_unit', 'price_subtotal_incl'],
      limit: 200, context: ctx,
    });
    setLines(r.ok && Array.isArray(r.data) ? r.data : []);
  }

  // The scan described in this file's header comment: the engine cannot filter on metadata, so a window
  // of bookings is read and matched here on the id this app stamped when the order was written.
  async function findBookings() {
    if (!selected || !engineConfigured) return;
    setBookingScan({ text: 'Looking for the bookings sold on this order…', cls: '' });
    const anchor = selected.preset_time || selected.date_order;
    if (!anchor) {
      setBookings([]);
      setBookingScan({ text: '⚠ This order carries no date to search around, so the bookings cannot be found automatically. Cancel them in BookingEngine by hand.', cls: 'warn' });
      return;
    }
    // Odoo hands back naive UTC ("2026-09-20 08:00:00"); the T and Z make it a real instant again.
    const at = new Date(`${String(anchor).replace(' ', 'T')}Z`);
    const from = new Date(at.getTime() - 3 * 24 * 3600 * 1000).toISOString();
    const to = new Date(at.getTime() + 3 * 24 * 3600 * 1000).toISOString();
    try {
      const r = await engineCallCtx('GET', `/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&per_page=100`);
      if (!r.ok) throw new Error(errorMessage(r));
      const rows = Array.isArray(r.data?.data) ? r.data.data : (Array.isArray(r.data) ? r.data : []);
      const mine = rows.filter((b) => String(b.metadata?.ngcp_odoo_pos_order_id || '') === String(selected.id));
      setBookings(mine);
      setBookingScan(mine.length
        ? { text: `${mine.length} booking(s) on this order, found within ±3 days of its scheduled time.`, cls: 'ok' }
        : { text: 'No booking in that window carries this order id. Either the order was not written by this app, or its bookings are outside ±3 days of its scheduled time — check BookingEngine by hand before assuming there are none.', cls: 'warn' });
    } catch (e) {
      setBookings([]);
      setBookingScan({ text: `✘ The bookings could not be read: ${e.message || e}`, cls: 'err' });
    }
  }

  // THE POS-BREAKING FIELD. `preset_time` is half of Odoo's preset mechanism (pos.order.preset_id →
  // pos.preset, switched on by pos.config.use_presets). This app set it for a few hours on 2026-09-18,
  // believing it to be a free-standing "what day is this order for" field. An order carrying an hour
  // with NO preset behind it crashes the POS client's order list — an Owl lifecycle error in
  // point_of_sale.assets_prod.js — for every order in that session, not just the bad one.
  //
  // Clearing the field repairs the screen and keeps the order, which for a lounge with customers booked
  // on it is the right trade. The write sends that one key and nothing else.
  const breaksPos = !!(selected && selected.preset_time && !selected.preset_id);

  // THE OTHER SHAPE THIS APP WROTE BEFORE 2026-09-18. On a restaurant Point of Sale the POS decides
  // what an order IS from two fields: a DRAFT order with no table and no `floating_order_name` is the
  // register's "direct sale" — `pos.openOrder` returns it, so the till adopts an order written by a
  // booking tool as the sale it is currently ringing up, and shows it in the list as "Direct Sale"
  // with no name. The POS never writes one unnamed itself: its `setPartner` names a tableless order
  // after its customer. Giving it that name puts the order back where it belongs.
  const isUnnamedDirectSale = !!(selected && selected.state === 'draft' && !selected.table_id
    && !selected.floating_order_name && selected.partner_id);

  // THE ONE THAT ACTUALLY BROKE THE SCREEN. `internal_note` is not free text: the POS renders it as a
  // tag list and parses it unconditionally —
  //
  //     getInternalNotes() { return JSON.parse(this.props.order.internal_note || "[]"); }
  //     <TagsList tags="getInternalNotes()"/>
  //
  // — so prose in that field throws on every render of the order detail. That is what hid the Load
  // Order button and produced "Oops!" on a double click. Caught live in the POS client on 2026-09-18:
  //
  //     SyntaxError: Unexpected token 'B', "Booked exp"... is not valid JSON
  //         at OrderDisplay.getInternalNotes
  //
  // Converting the prose into one tag per line keeps the information and makes the order render.
  const noteIsBroken = !!(selected && selected.internal_note && (() => {
    try { return !Array.isArray(JSON.parse(selected.internal_note)); } catch { return true; }
  })());

  async function repairNote() {
    if (!selected || busy) return;
    const tags = String(selected.internal_note || '')
      .split('\n').map((l) => l.replace(/^Booked experiences:\s*/, '').trim()).filter(Boolean)
      .map((text) => ({ text, colorIndex: 0 }));
    setBusy(true);
    setStatus({ text: 'Rewriting the note as the POS expects it…', cls: '' });
    const r = await odooCallCtx('pos.order', 'write', {
      ids: [selected.id], vals: { internal_note: JSON.stringify(tags) }, context: ctx,
    });
    setBusy(false);
    if (!r.ok) { setStatus({ text: `✘ Odoo refused the change: ${odooError(r)}`, cls: 'err' }); return; }
    const back = await odooCallCtx('pos.order', 'read', { ids: [selected.id], fields: SEARCH_FIELDS, context: ctx });
    if (back.ok && Array.isArray(back.data)) setSelected(back.data[0]);
    setStatus({ text: `✔ The note is now ${tags.length} tag(s) of valid JSON. Reload the Point of Sale — the order opens and Load Order appears again.`, cls: 'ok' });
  }

  async function nameOrder() {
    if (!selected || busy) return;
    const name = Array.isArray(selected.partner_id) ? selected.partner_id[1] : '';
    if (!name) return;
    setBusy(true);
    setStatus({ text: 'Naming the order after its customer…', cls: '' });
    const r = await odooCallCtx('pos.order', 'write', { ids: [selected.id], vals: { floating_order_name: name }, context: ctx });
    setBusy(false);
    if (!r.ok) { setStatus({ text: `✘ Odoo refused the change: ${odooError(r)}`, cls: 'err' }); return; }
    const back = await odooCallCtx('pos.order', 'read', { ids: [selected.id], fields: SEARCH_FIELDS, context: ctx });
    if (back.ok && Array.isArray(back.data)) setSelected(back.data[0]);
    setStatus({ text: `✔ The order is now named "${name}". Reload the Point of Sale: it will show under that name and is no longer treated as the register's own open sale.`, cls: 'ok' });
  }

  async function clearPresetTime() {
    if (!selected || busy) return;
    setBusy(true);
    setStatus({ text: 'Clearing the scheduled hour…', cls: '' });
    const r = await odooCallCtx('pos.order', 'write', { ids: [selected.id], vals: { preset_time: false }, context: ctx });
    setBusy(false);
    if (!r.ok) {
      setStatus({ text: `✘ Odoo refused the change: ${odooError(r)}`, cls: 'err' });
      return;
    }
    const back = await odooCallCtx('pos.order', 'read', { ids: [selected.id], fields: SEARCH_FIELDS, context: ctx });
    if (back.ok && Array.isArray(back.data)) setSelected(back.data[0]);
    setStatus({ text: '✔ The scheduled hour is cleared. Reload the Point of Sale — its order list should render again. The order itself is untouched.', cls: 'ok' });
  }

  async function cancelOrder() {
    if (!selected || busy) return;
    setBusy(true);
    setStatus({ text: 'Cancelling the order in Odoo…', cls: '' });
    const r = await odooCallCtx('pos.order', 'action_pos_order_cancel', { ids: [selected.id], context: ctx });
    setBusy(false);
    if (!r.ok) {
      setStatus({ text: `✘ Odoo refused to cancel it: ${odooError(r)}`, cls: 'err' });
      return;
    }
    // Read it back: what Odoo says the state is now is the only version that counts.
    const back = await odooCallCtx('pos.order', 'read', { ids: [selected.id], fields: SEARCH_FIELDS, context: ctx });
    const record = back.ok && Array.isArray(back.data) ? back.data[0] : null;
    if (record) setSelected(record);
    setStatus({ text: `✔ Order ${selected.tracking_number || selected.pos_reference || selected.id} is now "${record?.state || 'cancel'}". The record is still there — nothing has been erased.`, cls: 'ok' });
  }

  async function deleteOrder() {
    if (!selected || busy) return;
    setBusy(true);
    setStatus({ text: 'Deleting the order in Odoo…', cls: '' });
    const r = await odooCallCtx('pos.order', 'unlink', { ids: [selected.id], context: ctx });
    setBusy(false);
    if (!r.ok) {
      // Odoo's own words are the useful ones here — its unlink refuses anything past draft/cancel.
      setStatus({ text: `✘ Odoo refused to delete it: ${odooError(r)}`, cls: 'err' });
      return;
    }
    setStatus({
      text: `✔ POS order ${selected.tracking_number || selected.pos_reference || selected.id} is deleted in Odoo. This cannot be undone.`
        + (bookings && bookings.length ? ` Its ${bookings.length} BookingEngine booking(s) are UNTOUCHED — release them below if the slots should go back on sale.` : ''),
      cls: 'ok',
    });
    setMatches((prev) => (prev || []).filter((m) => m.id !== selected.id));
    setSelected(null); setLines([]); setConfirmText('');
  }

  async function releaseBookings() {
    if (!bookings || bookings.length === 0 || busy) return;
    setBusy(true);
    const failures = [];
    for (const b of bookings) {
      try {
        let r = await engineCallCtx('DELETE', `/bookings/${b.id}`);
        // A Booking inside its Product's cancellation threshold is refused unless the override is asked
        // for AND the token carries booking:ignore_cancelation_threshold. Never sent silently — the
        // threshold exists to stop a lounge losing a slot it can no longer resell.
        if (!r.ok && overrideThreshold) {
          r = await engineCallCtx('DELETE', `/bookings/${b.id}?ignore_cancelation_threshold=true`);
        }
        if (!r.ok) failures.push(`${b.id}: ${errorMessage(r)}`);
      } catch (e) {
        failures.push(`${b.id}: ${e.message || e}`);
      }
    }
    setBusy(false);
    setBookingScan(failures.length
      ? { text: `⚠ ${bookings.length - failures.length} of ${bookings.length} released. Not released — ${failures.join(' · ')}`, cls: 'warn' }
      : { text: `✔ All ${bookings.length} booking(s) cancelled in BookingEngine; those slots are back on sale.`, cls: 'ok' });
    if (!failures.length) setBookings([]);
  }

  const deletable = selected && DELETABLE_STATES.has(selected.state);
  const confirmKey = selected ? String(selected.tracking_number || selected.pos_reference || selected.id) : '';
  const confirmed = confirmText.trim() === confirmKey && confirmKey !== '';

  return (
    <div>
      <p className="desc">
        Take a POS order this app pushed back out of Odoo, by its order number. <strong>Odoo decides what
        is possible, not this tab:</strong> its own <code>unlink</code> refuses any order that is not new
        or cancelled, so a paid, posted or invoiced order cannot be deleted here or anywhere else — that
        is what makes it a fiscal record. Refund such an order at the till.
      </p>

      <div className="location-group">
        <strong>1. Find the order</strong>
        <div className="conn-grid" style={{ marginTop: 6, alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 260px' }}>
            <label>Odoo POS order number</label>
            <input
              type="text" value={query} placeholder="order number, receipt number or reference"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') search(); }}
            />
          </div>
          <div style={{ flex: '0 0 auto' }}>
            <button className="btn" onClick={search} disabled={searching || busy || !query.trim()}>
              {searching ? 'Searching…' : 'Find'}
            </button>
          </div>
        </div>
        <p className="hint">
          The POS screen calls <code>tracking_number</code> the Order Number and <code>pos_reference</code>{' '}
          the Receipt Number; the back office lists <code>name</code>. All three are searched, so whichever
          number is in front of you will do.
        </p>
        {status.text && <div className={`status-line ${status.cls}`}>{status.text}</div>}

        {Array.isArray(matches) && matches.length > 1 && (
          <table className="summary-table" style={{ marginTop: 6 }}>
            <thead>
              <tr><th>Order no.</th><th>Reference</th><th>Receipt</th><th>State</th><th>Total</th><th>Date</th><th /></tr>
            </thead>
            <tbody>
              {matches.map((m) => (
                <tr key={m.id}>
                  {/* All three numbers are shown: several orders can share an order number across
                      sessions, and the reference is what tells them apart. */}
                  <td>{m.tracking_number || '—'}</td>
                  <td>{m.name}</td>
                  <td>{m.pos_reference}</td>
                  <td>{m.state}</td>
                  <td>{money(m.amount_total)}</td>
                  <td>{m.date_order}</td>
                  <td>
                    <button className="btn tiny" onClick={() => openOrder(m)} disabled={busy}>Open</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className="location-group" style={{ marginTop: 10 }}>
          <strong>2. What this order is</strong>
          <table className="summary-table" style={{ marginTop: 6 }}>
            <tbody>
              <tr><th style={{ width: 190 }}>Order number</th><td>{selected.tracking_number || '—'}</td></tr>
              <tr><th>Receipt / reference</th><td>{selected.pos_reference || '—'} · {selected.name}</td></tr>
              <tr>
                <th>State</th>
                <td>
                  <strong>{selected.state}</strong> — {stateNote(selected.state)}
                </td>
              </tr>
              <tr><th>Total / paid</th><td>{money(selected.amount_total)} / {money(selected.amount_paid)}</td></tr>
              <tr><th>Placed</th><td>{selected.date_order || '—'}</td></tr>
              <tr><th>Customer</th><td>{label(selected.partner_id) || '—'}</td></tr>
              <tr><th>Session</th><td>{label(selected.session_id) || '—'}</td></tr>
              <tr><th>Company</th><td>{label(selected.company_id) || '—'}</td></tr>
            </tbody>
          </table>
          {lines.length > 0 && (
            <table className="summary-table" style={{ marginTop: 6 }}>
              <thead><tr><th>Line</th><th style={{ width: 60 }}>Qty</th><th style={{ width: 110 }}>Unit</th><th style={{ width: 110 }}>Total</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.full_product_name}</td><td>{l.qty}</td>
                    <td>{money(l.price_unit)}</td><td>{money(l.price_subtotal_incl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {breaksPos && (
        <div className="location-group" style={{ marginTop: 10 }}>
          <strong>⚠ This order breaks the POS order list</strong>
          <p className="hint">
            It carries a scheduled hour (<code>preset_time</code> = {String(selected.preset_time)}) with
            no preset behind it. That field belongs to Odoo's <em>preset</em> mechanism, and the POS
            client renders the hour through the preset — so with none, its order list throws an Owl
            lifecycle error and shows "Oops!". The back office is unaffected. Clearing the hour repairs
            the screen and keeps the order; nothing else about it changes.
          </p>
          <button className="btn" onClick={clearPresetTime} disabled={busy}>
            {busy ? 'Working…' : 'Clear the scheduled hour (repairs the POS list)'}
          </button>
        </div>
      )}

      {noteIsBroken && (
        <div className="location-group" style={{ marginTop: 10 }}>
          <strong>⚠ This order crashes the POS order list</strong>
          <p className="hint">
            Its <code>internal_note</code> is plain text. The POS renders that field as a tag list and
            does <code>JSON.parse</code> on it unconditionally, so anything that is not a JSON array
            throws on every render of the order detail — no Load Order button, and "Oops!" on a double
            click. Rewriting the same text as tags fixes it and keeps the information.
          </p>
          <button className="btn" onClick={repairNote} disabled={busy}>
            {busy ? 'Working…' : 'Rewrite the note as tags (repairs the order list)'}
          </button>
        </div>
      )}

      {isUnnamedDirectSale && (
        <div className="location-group" style={{ marginTop: 10 }}>
          <strong>⚠ The till treats this as its own open sale</strong>
          <p className="hint">
            On a restaurant Point of Sale, a <em>draft</em> order with no table and no name is the
            register's "direct sale" — the POS picks it up as the order it is currently ringing up, and
            lists it as "Direct Sale" with no name. The POS itself never leaves one unnamed: it names a
            tableless order after its customer. Doing the same here puts this order back in the list
            where it belongs. Nothing else about it changes.
          </p>
          <button className="btn" onClick={nameOrder} disabled={busy}>
            {busy ? 'Working…' : `Name it "${Array.isArray(selected.partner_id) ? selected.partner_id[1] : ''}" (the customer)`}
          </button>
        </div>
      )}

      {selected && (
        <div className="location-group" style={{ marginTop: 10 }}>
          <strong>3. The bookings sold on it</strong>
          <p className="hint">
            Removing the order in Odoo does <em>nothing</em> to BookingEngine — the slots stay booked and
            off sale. These are found by scanning ±3 days around the order's scheduled time and matching
            the order id this app stamped onto each booking, because the engine cannot filter on metadata.
          </p>
          {!engineConfigured && (
            <div className="status-line warn">BookingEngine is not configured, so its bookings cannot be looked up or released from here.</div>
          )}
          {engineConfigured && (
            <button className="btn tiny" onClick={findBookings} disabled={busy}>Find the bookings</button>
          )}
          {bookingScan.text && <div className={`status-line ${bookingScan.cls}`}>{bookingScan.text}</div>}
          {Array.isArray(bookings) && bookings.length > 0 && (
            <>
              <table className="summary-table" style={{ marginTop: 6 }}>
                <thead><tr><th>Booking</th><th>Starts</th><th>State</th></tr></thead>
                <tbody>
                  {bookings.map((b) => (
                    <tr key={b.id}>
                      <td><code>{b.id}</code></td>
                      <td>{b.starts_at}</td>
                      <td>{b.is_canceled ? 'cancelled' : b.is_temporary ? 'hold' : 'booked'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <label style={{ display: 'block', marginTop: 6 }}>
                <input type="checkbox" checked={overrideThreshold} onChange={(e) => setOverrideThreshold(e.target.checked)} />
                {' '}Override the cancellation threshold if the engine refuses (needs{' '}
                <code>booking:ignore_cancelation_threshold</code> on the token)
              </label>
              <button className="btn" style={{ marginTop: 6 }} onClick={releaseBookings} disabled={busy}>
                Release {bookings.length} booking(s) — the slots go back on sale
              </button>
            </>
          )}
        </div>
      )}

      {selected && (
        <div className="location-group" style={{ marginTop: 10 }}>
          <strong>4. Remove it</strong>
          {!deletable && (
            <div className="status-line err">
              ✘ Odoo will not delete an order in state <strong>{selected.state}</strong>: <em>"In order to
              delete a sale, it must be new or cancelled."</em> The money has been taken and the document
              is fiscal. Refund it at the till instead — this tab will not pretend to do it.
            </div>
          )}
          {deletable && (
            <>
              <p className="hint">
                <strong>Cancel</strong> keeps the record and marks it cancelled — it still answers "what
                happened to this order" in three weeks' time. <strong>Delete</strong> erases it and cannot
                be undone. Prefer cancelling unless the order must genuinely not exist.
              </p>
              <div className="btn-row" style={{ marginTop: 6 }}>
                {selected.state === 'draft' && (
                  <button className="btn secondary" onClick={cancelOrder} disabled={busy}>
                    Cancel the order (keeps the record)
                  </button>
                )}
              </div>
              <div style={{ marginTop: 10 }}>
                <label>Type <code>{confirmKey}</code> to confirm deletion</label>
                <input
                  type="text" value={confirmText} style={{ maxWidth: 260 }}
                  onChange={(e) => setConfirmText(e.target.value)}
                />
              </div>
              <button className="btn" style={{ marginTop: 6 }} onClick={deleteOrder} disabled={busy || !confirmed}>
                {busy ? 'Working…' : 'Delete this order from Odoo'}
              </button>
              {!confirmed && (
                <p className="hint">The order number has to be typed back before this deletes anything.</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
