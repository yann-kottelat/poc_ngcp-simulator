import { useEffect, useState } from 'react';
import { fetchWondShop } from './wondShop.js';

// Admin › Outlets › Outlets › "Order Delivery Deposit" tab — per a
// screenshot of the real Admin screen: a "Deposit parameters" box (Percent
// amount / Article / Payment / Delete Order dropdowns, Mandatory/Modifiable
// checkboxes).
//
// **Still has NO backing anywhere in Kumo** — confirmed directly: no field
// on the 94-field `Shops` entity resembling "deposit" (percent, article,
// payment, delete-order), and a full sweep of the raw `KUMO swagger.json`
// `paths` (~5223 schemas) for anything containing "deposit" returned zero
// matches. The Kumo REST API genuinely has none of this.
//
// **UPDATE: this data IS real, and IS live-readable — just through WOND, a
// completely separate API, not Kumo.** Per the tcPOS WOND protocol document
// (v1.150) the user supplied (wond_api_reference.md/wondprotocol.pdf):
// WOND's `getShops` method (one of its "base data" methods — no auth token
// required at all) returns a `depositParameters` struct per shop:
// `isEnabled`/`isMandatory`/`isModifiable`/`percentAmount`/`deleteOrder`
// (an enum — seen values `DepositDoNotReturn`/`DepositVoid` in the
// protocol doc's own examples) — a near-exact match for this screenshot's
// Mandatory/Modifiable/Percent amount/Delete Order fields. **This is
// READ-ONLY**, per WOND's own documentation: "Writes: Orders, customers,
// prepay only — everything else read-only." So even with WOND configured
// (see WondConnectionPanel.jsx), this tab only ever DISPLAYS the live
// value — it never saves anything back through WOND. Edit these values in
// the real Admin.
//
// "Article" and "Payment" are still genuinely unconfirmed anywhere — the
// protocol doc only describes a "deposit article" narratively ("a new
// transaction is created with a single article (deposit article)"), never
// as a queryable field with an id. Left disabled/flagged.
//
// Matching this app's Shop to a WOND `shopList` entry is done by `code`
// (see wondShop.js) — flagged as the best available correlation, not
// independently confirmed against a live WOND deployment by this session.
export default function ShopOrderDeliveryDepositTab({ shopId, shopCode, wondCall }) {
  const [loaded, setLoaded] = useState(false);
  const [wondState, setWondState] = useState({ configured: false, ok: false, shop: null, error: null });

  useEffect(() => {
    if (shopId == null) return;
    let cancelled = false;
    setLoaded(false);
    fetchWondShop(wondCall, { shopCode, shopId }).then((state) => {
      if (!cancelled) { setWondState(state); setLoaded(true); }
    });
    return () => { cancelled = true; };
  }, [shopId, shopCode, wondCall]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here.
      </p>
    );
  }

  const dep = wondState.shop?.depositParameters || null;

  return (
    <div style={{ marginTop: 4 }}>
      {!loaded && (
        <p className="desc" style={{ marginTop: 0 }}>Checking WOND for live deposit data…</p>
      )}
      {loaded && !wondState.configured && (
        <p className="desc" style={{ color: '#b00020' }}>
          Not backed by Kumo — no "deposit" field or entity exists anywhere in the Kumo API this app talks
          to. This data DOES exist in WOND (Web Order and Delivery)'s <code>getShops</code> method, but WOND
          isn't configured yet — see "WOND connection (optional)" under Connection settings at the top of
          the page. Shown disabled for visual parity only until then.
        </p>
      )}
      {loaded && wondState.configured && !wondState.ok && (
        <p className="desc" style={{ color: '#b00020' }}>
          WOND is configured but the request failed: {wondState.error}. Check <code>wond-calls.log</code> next
          to the backend for the raw response. Shown disabled for visual parity only.
        </p>
      )}
      {loaded && wondState.configured && wondState.ok && !wondState.shop && (
        <p className="desc" style={{ color: '#b00020' }}>
          WOND is reachable, but no entry for this shop (code {shopCode ?? '—'}) came back from
          <code> getShops</code> — this shop may not have a Web Order and Delivery virtual till configured.
          Shown disabled for visual parity only.
        </p>
      )}
      {loaded && wondState.configured && wondState.ok && wondState.shop && (
        <p className="desc" style={{ color: 'var(--ok)' }}>
          Live from WOND (<code>getShops</code>), <strong>read-only</strong> — WOND does not support writing
          shop configuration; edit these values in the real Admin. "Article"/"Payment" below are still
          unconfirmed anywhere and stay disabled.
        </p>
      )}
      <div className="location-group" style={{ opacity: dep ? 1 : 0.55 }}>
        <div className="location-group-header">Deposit parameters</div>
        {dep && (
          <p className="hint" style={{ marginTop: 0 }}>
            Deposit management for this shop is currently: <strong>{dep.isEnabled ? 'Enabled' : 'Disabled'}</strong>
            {' '}(live from WOND — not a control in the original screenshot, shown here for context).
          </p>
        )}
        <div className="row">
          <div>
            <label className="opt">Percent amount</label>
            <input type="text" disabled value={dep && dep.percentAmount != null ? String(dep.percentAmount) : ''} placeholder={dep ? '—' : ''} />
          </div>
          <div>
            <label className="opt">Article</label>
            <select disabled><option>— not confirmed anywhere —</option></select>
          </div>
        </div>
        <div className="row">
          <div>
            <label className="opt">Payment</label>
            <select disabled><option>— not confirmed anywhere —</option></select>
          </div>
          <div>
            <label className="opt">Delete Order</label>
            <input type="text" disabled value={dep && dep.deleteOrder ? String(dep.deleteOrder) : ''} placeholder={dep ? '—' : ''} />
          </div>
        </div>
        <label className="checkbox-line"><input type="checkbox" checked={!!(dep && dep.isMandatory)} disabled /><span>Mandatory</span></label>
        <label className="checkbox-line"><input type="checkbox" checked={!!(dep && dep.isModifiable)} disabled /><span>Modifiable</span></label>
      </div>
    </div>
  );
}
