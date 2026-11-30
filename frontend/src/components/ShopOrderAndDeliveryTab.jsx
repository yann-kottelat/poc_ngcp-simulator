import { useEffect, useState } from 'react';
import { fetchWondShop } from './wondShop.js';
import { fetchKumoEntities, updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Order and delivery" tab — per a screenshot
// of the real Admin screen: Delivery date type / Maximum day for orders /
// Use Local Shop Service / Behavior / Default Virtual Till / Virtual Shop,
// an "Order Types Availability" grid (Dine-in/Take-away/Delivery/
// ScanAndPay, each with an Enabled checkbox), and an "Order Types
// Overrides" grid (per-order-type behavior overrides, empty in the
// screenshot).
//
// **CORRECTION, 2026-08-28** — this header used to say "Default Virtual
// Till"/"Virtual Shop" have NO backing anywhere in Kumo. That was wrong,
// found the hard way: a live `calculateOrder` for a brand-new Shop this app
// had created failed with WOND errorCode 600, `"Error in switch shop
// context for shop id = 37"` — one of the exact codes the WOND API
// reference's own error-code table buckets as a "shop-context switch
// error". Digging into the live SQL Server schema dump (not just the 94-
// field `kumo_api_reference_full_v2.md`, which is missing every OND/WOND-
// prefixed column on `Shops` — apparently stale/incomplete relative to the
// live schema) turned up both fields, complete with FKs and extended-
// property descriptions confirming exactly what they are:
//   - `shops.ond_default_vtill_id` → FK to `tills.id`, MS_Description
//     "Default virtual till for the shop" — `OndDefaultVtillId` below.
//   - `shops.ond_shop_virtual_id` → FK to `shops.id` (self-referencing),
//     MS_Description "The ID of a virtual shop that is connected to a
//     specific shop." — `OndShopVirtualId` below.
// Neither had ever been set by any Shop-creation path in this app (not
// `SHOP_FIXED_DEFAULTS`, not the wizard, not `ShopsManagerPage.jsx`) — every
// Shop this app has ever created has left `OndDefaultVtillId` unset, which
// is very likely why WOND can't "switch shop context" for it: there's no
// till configured for it to route the order through. This tab now lets you
// set both directly against Kumo (`updateKumoEntity`, same GET-merge-PUT
// pattern as `ShopParametersTab.jsx`) instead of showing disabled
// placeholders.
//
// NOT independently confirmed: whether the live Kumo ERP API actually
// returns/accepts these two field names on `GET`/`PUT /api/erp/1.0/Shops` —
// the DB column, FK, and description are confirmed from the schema dump,
// but the API surface (undocumented in the reference doc this app otherwise
// trusts for Shops) is inferred from the standard column-name-to-PascalCase
// convention every other Shops field in this app already follows. If Save
// here 400s, that mapping is the first thing to check.
//
// Also NOT confirmed: whether `OndDefaultVtillId` must point at a Till of a
// specific type (the WOND admin setup overview's step 9, "POSConnector
// virtual till", suggests a till specifically configured as a virtual
// routing till may be expected, not just any till) — the dropdown below
// lists every Till at this Shop, not just ones of a particular type, since
// which `TillType` value means "Virtual Till" isn't confirmed either (see
// TillsManagerPage.jsx's own header comment). If order calculation still
// fails after setting this to an existing till, try pointing it at a
// dedicated till created specifically for this purpose instead.
//
// **UPDATE: several of the OTHER fields on this tab ARE real and live-
// readable via WOND** — a completely separate API from Kumo (see
// `wondCall`/`WondConnectionPanel.jsx`). WOND's `getShops` method (no auth
// token required) returns, per shop: `maxOrderDays` (matches "Maximum day
// for orders" exactly), `connectToShop` (matches "Use Local Shop Service"
// almost word-for-word — the protocol document's own architecture notes
// call this "connect to shop"/"Use local shop service"), `dateTimeType` (a
// string, e.g. `"DateAndTimeSlot"` — plausibly "Delivery date type", not
// independently confirmed against every possible screenshot value), and
// `pricelevelByOrderTypeIds` (an array of `{orderTypeId, pricelevelId}` —
// plausibly the real shape behind "Order Types Overrides", though the
// screenshot's own label suggests general behavior overrides rather than
// specifically a pricelevel override; flagged as inferred). **This is
// READ-ONLY** — WOND's own docs: "Writes: Orders, customers, prepay only —
// everything else read-only." So even with WOND configured, these fields
// only display the live value, never save anything back through WOND —
// edit these in the real Admin.
//
// "Behavior" and the "Order Types Availability" grid's per-type Enabled
// flags still have no confirmed source anywhere (WOND or Kumo) — left
// disabled/hardcoded exactly as before. `pricelevelByOrderTypeIds` only
// tells you which order types HAVE a pricelevel configured for this shop,
// which may hint at availability but isn't the same confirmed thing — not
// used to derive the Availability grid's checkboxes.
const ORDER_TYPE_LABELS = { 1: 'None', 2: 'DineIn', 3: 'TakeAway', 4: 'OrderAndDelivery', 5: 'ScanAndPay' };
const SHOPS_PATH = '/api/erp/1.0/Shops';
const TILLS_PATH = '/api/erp/1.0/Tills';

function tillLabel(tills, shops, id) {
  if (id == null) return null;
  const it = (tills || []).find((t) => t.Id === id);
  if (!it) return `#${id}`;
  const base = [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
  const shop = (shops || []).find((s) => s.Id === it.ShopId);
  return shop ? `${base} (${shop.Code})` : base;
}

export default function ShopOrderAndDeliveryTab({
  proxyCall, shopId, shopCode, wondCall,
  tcposLabCall, tcposLabConfigured, tcposLabDefaultVirtualTill,
}) {
  const [loaded, setLoaded] = useState(false);
  const [wondState, setWondState] = useState({ configured: false, ok: false, shop: null, error: null });

  // Kumo-backed state — Default Virtual Till / Virtual Shop, both real,
  // editable fields (see the header comment above for how that was found).
  const [kumoLoaded, setKumoLoaded] = useState(false);
  const [tills, setTills] = useState([]);
  const [shops, setShops] = useState([]);
  const [ondDefaultVtillId, setOndDefaultVtillId] = useState('');
  const [ondShopVirtualId, setOndShopVirtualId] = useState('');
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  // Diagnostic added 2026-08-31, in response to: "a virtual till is set in
  // the system, but not shown in the pre-selection in the combo-box" — a
  // clarification that this is NOT (only) the round-23 cross-shop-Till bug
  // (fixed by broadening the dropdown's options), but the pre-selected VALUE
  // itself not reflecting what's really set in tcPOS. The two most likely
  // causes: (a) the field-name guess `OndDefaultVtillId` is simply wrong on
  // the live API (never independently confirmed — see header comment), so
  // the real value lives under a different key and our read comes back
  // `undefined`/blank; or (b) it's present but under different casing/
  // nesting. Rather than guess again, this surfaces every key on the raw
  // GET /Shops/{id} response whose name contains "ond", "till", or
  // "virtual" (case-insensitive) so the actual key and value can be seen
  // directly, instead of only the two names this app happens to guess.
  const [rawShopDiag, setRawShopDiag] = useState(null);

  // TcposLabTillApi — added 2026-08-31, the actual fix for the bug the diagnostic above was built
  // to investigate. That diagnostic confirmed Kumo's own GET never returns this field at all, so
  // `ondDefaultVtillId` above can never be pre-selected correctly from Kumo alone. TcposLabTillApi
  // reads `shops.ond_default_vtill_id` straight from tcPOS's database instead (see
  // api.js's tcposLabCall() header comment for the full background). `tcposLabTill` here is:
  // `undefined` while still loading / not yet known, `null` once confirmed the shop genuinely has
  // no default virtual till set, or the till object `{id, code, description, tillType,
  // isVirtualTillType, enabled}` once confirmed it does.
  //
  // Two ways this gets populated: ShopsManagerPage.jsx fetches the bulk `/virtual-tills/defaults`
  // once and passes each row's value down as `tcposLabDefaultVirtualTill` (avoiding one request per
  // shop) — when that's present (not `undefined`), it's used as-is. Otherwise (e.g. a caller that
  // doesn't have the bulk map handy), this component fetches its own single-shop answer directly.
  const [ownTcposLabTill, setOwnTcposLabTill] = useState(undefined);
  const tcposLabTill = tcposLabDefaultVirtualTill !== undefined ? tcposLabDefaultVirtualTill : ownTcposLabTill;

  useEffect(() => {
    if (shopId == null || !tcposLabConfigured || tcposLabDefaultVirtualTill !== undefined) return;
    let cancelled = false;
    setOwnTcposLabTill(undefined);
    tcposLabCall(`/shops/${shopId}/default-virtual-till`).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setOwnTcposLabTill(result.data?.defaultVirtualTill ?? null);
      }
    });
    return () => { cancelled = true; };
  }, [shopId, tcposLabConfigured, tcposLabDefaultVirtualTill, tcposLabCall]);

  // Once TcposLabTillApi's confirmed-accurate answer is in, it overrides whatever
  // `ondDefaultVtillId` got set to from Kumo's (confirmed-empty) read below — this is what actually
  // fixes the dropdown's pre-selection, rather than the diagnostic panel alone.
  useEffect(() => {
    if (tcposLabTill === undefined) return;
    setOndDefaultVtillId(tcposLabTill?.id != null ? String(tcposLabTill.id) : '');
  }, [tcposLabTill]);

  useEffect(() => {
    if (shopId == null) return;
    let cancelled = false;
    setLoaded(false);
    fetchWondShop(wondCall, { shopCode, shopId }).then((state) => {
      if (!cancelled) { setWondState(state); setLoaded(true); }
    });
    return () => { cancelled = true; };
  }, [shopId, shopCode, wondCall]);

  useEffect(() => {
    if (shopId == null) return;
    let cancelled = false;
    setKumoLoaded(false);
    Promise.all([
      proxyCall('GET', `${SHOPS_PATH}/${shopId}`),
      fetchKumoEntities(proxyCall, TILLS_PATH),
      fetchKumoEntities(proxyCall, SHOPS_PATH),
    ]).then(([shopResult, tillsResult, shopsResult]) => {
      if (cancelled) return;
      if (shopResult.ok) {
        // Only use Kumo's own (confirmed-empty-for-this-field, see the diagnostic below) read as
        // the fallback when TcposLabTillApi isn't configured — when it IS, the effect above owns
        // `ondDefaultVtillId` and this must NOT stomp its value once that fetch resolves (it always
        // will, eventually, since Kumo genuinely never returns this field — setting '' here would
        // silently undo the fix). `OndShopVirtualId` has no TcposLabTillApi equivalent, so it's
        // unaffected and always comes from here.
        if (!tcposLabConfigured) {
          setOndDefaultVtillId(shopResult.data.OndDefaultVtillId != null ? String(shopResult.data.OndDefaultVtillId) : '');
        }
        setOndShopVirtualId(shopResult.data.OndShopVirtualId != null ? String(shopResult.data.OndShopVirtualId) : '');
        const diagEntries = Object.entries(shopResult.data || {}).filter(([k]) => /ond|till|virtual/i.test(k));
        setRawShopDiag(diagEntries);
      } else {
        setRawShopDiag(null);
      }
      if (Array.isArray(tillsResult?.data)) setTills(tillsResult.data);
      if (Array.isArray(shopsResult?.data)) setShops(shopsResult.data);
      setKumoLoaded(true);
    });
    return () => { cancelled = true; };
  }, [shopId, proxyCall, tcposLabConfigured]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here.
      </p>
    );
  }

  const orderTypes = ['Dine-in', 'Take-away', 'Delivery', 'ScanAndPay'];
  const shop = wondState.shop;
  const overrides = Array.isArray(shop?.pricelevelByOrderTypeIds) ? shop.pricelevelByOrderTypeIds : [];
  // Bug found live 2026-08-28 ("the selection is not appearing when editing the shop", reported right
  // after confirming a Default Virtual Till WAS set): this dropdown originally only listed Tills whose
  // own `ShopId` matches the Shop being edited (`shopTills` below). But nothing in the schema actually
  // requires `Shops.OndDefaultVtillId` to point at a Till belonging to that same Shop — the WOND admin
  // setup overview's own step 9 ("POSConnector virtual till") reads more like a single shared routing
  // till than a strictly per-Shop one. If the Till a Shop's `OndDefaultVtillId` actually points to
  // belongs to a DIFFERENT Shop, the old dropdown had no matching `<option>` for it at all — a
  // controlled `<select>` whose `value` matches no `<option>` renders with nothing visibly selected,
  // which is exactly "the selection isn't appearing" even though the value was genuinely saved and is
  // being read back correctly. Fixed by listing every Till system-wide (labeled with its own Shop's Code
  // so it's clear which is which), with this Shop's own Tills sorted first for convenience — not just
  // this Shop's Tills.
  const shopTills = tills.filter((t) => t.ShopId === shopId);
  const otherTills = tills.filter((t) => t.ShopId !== shopId);
  const allTillOptions = [...shopTills, ...otherTills].slice().sort((a, b) => {
    const aMine = a.ShopId === shopId ? 0 : 1;
    const bMine = b.ShopId === shopId ? 0 : 1;
    if (aMine !== bMine) return aMine - bMine;
    return String(a.Code ?? '').localeCompare(String(b.Code ?? ''));
  });

  async function handleSaveKumoFields() {
    setSaveStatus({ text: 'Saving…', cls: '' });
    const body = {
      OndDefaultVtillId: ondDefaultVtillId === '' ? null : Number(ondDefaultVtillId),
      OndShopVirtualId: ondShopVirtualId === '' ? null : Number(ondShopVirtualId),
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, body);
    if (result.ok) {
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4 }}>
      <div className="location-group">
        <div className="location-group-header">Default Virtual Till / Virtual Shop</div>
        {!kumoLoaded ? (
          <p className="desc" style={{ marginTop: 0 }}>Loading…</p>
        ) : (
          <>
            <p className="hint" style={{ marginTop: 0 }}>
              <strong>Default Virtual Till</strong> is the till WOND routes this Shop's orders through — a
              Shop with none set is very likely why a live <code>calculateOrder</code>/<code>createOrder</code>{' '}
              call for it comes back with errorCode 600 ("shop-context switch error"). Not confirmed whether
              it must be a Till of a specific type — see this tab's header comment.
            </p>
            {!tcposLabConfigured ? (
              <p className="desc" style={{ color: '#b00020', marginTop: 0 }}>
                TcposLabTillApi isn't configured (see "Connection settings" at the top of the page) — the
                dropdown below is pre-selected from Kumo's own <code>GET /Shops</code>, which is confirmed to
                never return this field at all, so it will always show "— None —" here regardless of what's
                really set in tcPOS. Configure TcposLabTillApi for an accurate pre-selection, or check the
                diagnostic panel further down.
              </p>
            ) : tcposLabTill === undefined ? (
              <p className="desc" style={{ marginTop: 0 }}>Loading the confirmed value from TcposLabTillApi…</p>
            ) : tcposLabTill == null ? (
              <p className="desc" style={{ marginTop: 0 }}>
                Confirmed via TcposLabTillApi (reading tcPOS's own database directly): this Shop has{' '}
                <strong>no</strong> Default Virtual Till set.
              </p>
            ) : (
              <p className="desc" style={{ color: 'var(--ok)', marginTop: 0 }}>
                Confirmed via TcposLabTillApi: <strong>{[tcposLabTill.code, tcposLabTill.description].filter(Boolean).join(' — ')}</strong>
                {' '}(till_type {tcposLabTill.tillType}{tcposLabTill.isVirtualTillType ? ', a real Virtual Till' : ' — NOT till_type 11, so this isn\'t actually a Virtual Till despite being the configured default'}
                {tcposLabTill.enabled ? '' : ', currently disabled'}).
              </p>
            )}
            <div className="row">
              <div>
                <label>Default Virtual Till</label>
                <select value={ondDefaultVtillId} onChange={(e) => setOndDefaultVtillId(e.target.value)}>
                  <option value="">— None —</option>
                  {allTillOptions.map((t) => (
                    <option key={t.Id} value={t.Id}>
                      {t.ShopId === shopId ? tillLabel(tills, shops, t.Id) : `${tillLabel(tills, shops, t.Id)} — different shop`}
                    </option>
                  ))}
                </select>
                {shopTills.length === 0 && (
                  <p className="hint" style={{ marginTop: 4 }}>
                    No Tills exist at this Shop yet — see "Manage Tills" to create one, or pick one from a
                    different Shop below if this Shop is meant to share another's routing till.
                  </p>
                )}
              </div>
              <div>
                <label className="opt">Virtual Shop</label>
                <select value={ondShopVirtualId} onChange={(e) => setOndShopVirtualId(e.target.value)}>
                  <option value="">— None —</option>
                  {shops.filter((s) => s.Id !== shopId).slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((s) => (
                    <option key={s.Id} value={s.Id}>{[s.Code, s.Description].filter(Boolean).join(' — ')}</option>
                  ))}
                </select>
              </div>
            </div>
            <p className="hint">
              "Virtual Shop" links this Shop to another Shop it's connected to — the live schema only labels
              it that briefly, so its exact purpose in your setup isn't confirmed here. Leave it unset unless
              you know your deployment needs it.
            </p>
            <p className="hint">
              <strong>Save writes through Kumo, not TcposLabTillApi</strong> — TcposLabTillApi is read-only by
              design (see its README), so it can never save anything back. This Save button still attempts
              Kumo's <code>PUT /Shops/{'{'}id{'}'}</code> as before, but that's now doubly unverified: not only
              was the field name always a guess (see this tab's header comment), Kumo's own GET has since been
              confirmed to never return this field at all — which makes it plausible PUT silently ignores it
              too. If Save reports success, re-open this Shop afterward and check whether TcposLabTillApi's
              confirmed value above actually changed; if it doesn't, this field can only be set directly in
              the real tcPOS Admin for now.
            </p>
            <div className="btn-row">
              <button className="btn" onClick={handleSaveKumoFields}>Save</button>
              <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
            </div>
            <details open style={{ marginTop: 10 }}>
              <summary className="hint" style={{ cursor: 'pointer' }}>
                Diagnostic — raw fields from Kumo (matching "ond"/"till"/"virtual") for this Shop
              </summary>
              {!rawShopDiag ? (
                <p className="desc" style={{ marginTop: 6 }}>
                  Couldn't load the raw Shop record from Kumo to check.
                </p>
              ) : rawShopDiag.length === 0 ? (
                <p className="desc" style={{ color: '#b00020', marginTop: 6 }}>
                  No field on the live <code>GET {SHOPS_PATH}/{shopId}</code> response matches "ond", "till",
                  or "virtual" at all — not even <code>OndDefaultVtillId</code> or <code>OndShopVirtualId</code>.
                  This means the field-name guess this tab uses is wrong (or the API doesn't return these
                  columns on Shops), which would explain a set-but-not-shown selection: there's nothing here
                  to read the value from. If you know the till is genuinely set in tcPOS, the real field name
                  is something other than what's guessed here — worth checking the live server's own
                  Swagger/OpenAPI schema for <code>Shops</code>, or asking tcPOS/Kumo support what the field
                  is actually called.
                </p>
              ) : (
                <>
                  <table className="summary-table" style={{ marginTop: 6 }}>
                    <thead><tr><th>Field name (as returned by Kumo)</th><th>Value</th></tr></thead>
                    <tbody>
                      {rawShopDiag.map(([k, v]) => (
                        <tr key={k}>
                          <td><code>{k}</code></td>
                          <td>{v === null ? <em>null</em> : String(v)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!rawShopDiag.some(([k]) => k === 'OndDefaultVtillId') && (
                    <p className="desc" style={{ color: '#b00020', marginTop: 6 }}>
                      None of the fields above is named exactly <code>OndDefaultVtillId</code> (the name this
                      tab reads from) — if one of the names above looks like the real one instead (e.g.
                      different casing), that's very likely why the dropdown shows no selection even though a
                      till is genuinely set: this tab is reading the wrong key and always getting{' '}
                      <code>undefined</code>. Let me know the exact name shown above and I'll fix the field
                      name this tab uses.
                    </p>
                  )}
                </>
              )}
            </details>
          </>
        )}
      </div>

      {!loaded && (
        <p className="desc" style={{ marginTop: 12 }}>Checking WOND for live order-and-delivery data…</p>
      )}
      {loaded && !wondState.configured && (
        <p className="desc" style={{ color: '#b00020', marginTop: 12 }}>
          The fields below are not backed by Kumo — no matching field or entity exists anywhere in the Kumo
          API this app talks to. Some of this data DOES exist in WOND (Web Order and Delivery)'s{' '}
          <code>getShops</code> method, but WOND isn't configured yet — see "WOND connection (optional)"
          under Connection settings at the top of the page. Shown disabled for visual parity only until then.
        </p>
      )}
      {loaded && wondState.configured && !wondState.ok && (
        <p className="desc" style={{ color: '#b00020', marginTop: 12 }}>
          WOND is configured but the request failed: {wondState.error}. Check <code>wond-calls.log</code> next
          to the backend for the raw response. Shown disabled for visual parity only.
        </p>
      )}
      {loaded && wondState.configured && wondState.ok && !shop && (
        <p className="desc" style={{ color: '#b00020', marginTop: 12 }}>
          WOND is reachable, but no entry for this shop (code {shopCode ?? '—'}) came back from
          <code> getShops</code> — this shop may not have a Web Order and Delivery virtual till configured.
          Shown disabled for visual parity only.
        </p>
      )}
      {loaded && wondState.configured && wondState.ok && shop && (
        <p className="desc" style={{ color: 'var(--ok)', marginTop: 12 }}>
          Live from WOND (<code>getShops</code>), <strong>read-only</strong> — WOND does not support writing
          shop configuration; edit these values in the real Admin. "Behavior" below is still unconfirmed
          anywhere and stays disabled.
        </p>
      )}
      <div style={{ opacity: shop ? 1 : 0.55, display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
        <div className="row">
          <div>
            <label className="opt">Delivery date type</label>
            <input type="text" disabled value={shop?.dateTimeType || ''} placeholder={shop ? '—' : 'Date And Time'} />
          </div>
          <label className="checkbox-line" style={{ alignSelf: 'center' }}>
            <input type="checkbox" checked={!!shop?.connectToShop} disabled /><span>Use Local Shop Service</span>
          </label>
        </div>
        <div>
          <label className="opt">Maximum day for orders</label>
          <input type="text" disabled style={{ maxWidth: 200 }} value={shop?.maxOrderDays != null ? String(shop.maxOrderDays) : ''} />
        </div>
        <div>
          <label className="opt">Behavior</label>
          <select disabled><option>Standard</option></select>
        </div>

        <div className="location-group">
          <div className="location-group-header">Order Types Availability</div>
          <table className="summary-table">
            <thead><tr><th>Description</th><th>Enabled</th></tr></thead>
            <tbody>
              {orderTypes.map((t) => (
                <tr key={t}><td>{t}</td><td><input type="checkbox" checked disabled /></td></tr>
              ))}
            </tbody>
          </table>
          <p className="hint">Still not confirmed anywhere — shown checked for visual parity only.</p>
        </div>

        <div className="location-group">
          <div className="location-group-header">Order Types Overrides</div>
          {shop && overrides.length > 0 ? (
            <>
              <p className="hint" style={{ marginTop: 0 }}>
                Live from WOND's <code>pricelevelByOrderTypeIds</code> — per-order-type pricelevel override,
                read-only. The screenshot's own label suggests general behavior overrides; this is the
                closest confirmed match found, flagged as inferred rather than a literal name match.
              </p>
              <table className="summary-table">
                <thead><tr><th>Order type</th><th>Pricelevel Id</th></tr></thead>
                <tbody>
                  {overrides.map((o, i) => (
                    <tr key={i}>
                      <td>{ORDER_TYPE_LABELS[o.orderTypeId] || `#${o.orderTypeId}`}</td>
                      <td>{o.pricelevelId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p className="desc">
              {shop ? 'No per-order-type pricelevel overrides configured for this shop.' : 'No data shown, not backed by Kumo.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
