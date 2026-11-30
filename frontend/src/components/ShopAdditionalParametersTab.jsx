import { useEffect, useState } from 'react';
import { updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Additional parameters" tab — per a screenshot
// of the real Admin screen: a single "Search article by group" box with
// three checkboxes (Show code / Show price / Show print notes instead of
// description). Confirmed via the manual's own "Admin - Outlets - Additional
// parameters" section (manual page ~779, "This form is used to define the
// display mode of the search result form in FrontEnd") — all three fields
// documented there, in this exact order, all described as plain optional
// flags. Confirmed real on the 94-field `Shops` entity
// (kumo_api_reference_full_v2.md): `SagpShowCode`, `SagpShowPrice`,
// `SagpShowPrintnotes` (all plain, non-nullable booleans — "Sagp" = Search
// Article by GrouP, matching the box's own title). Same "save the shop
// first" gate and `updateKumoEntity(proxyCall, SHOPS_PATH, shopId, {...})`
// GET-merge-PUT pattern as every other focused Shops-field editor in this
// app (ShopParametersTab.jsx, ShopP2pParametersTab.jsx).
const SHOPS_PATH = '/api/erp/1.0/Shops';

export default function ShopAdditionalParametersTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);

  const [sagpShowCode, setSagpShowCode] = useState(false);
  const [sagpShowPrice, setSagpShowPrice] = useState(false);
  const [sagpShowPrintnotes, setSagpShowPrintnotes] = useState(false);

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setSagpShowCode(!!s.SagpShowCode);
    setSagpShowPrice(!!s.SagpShowPrice);
    setSagpShowPrintnotes(!!s.SagpShowPrintnotes);
  }

  useEffect(() => {
    if (shopId == null) return;
    loadShop().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure additional parameters.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      SagpShowCode: sagpShowCode,
      SagpShowPrice: sagpShowPrice,
      SagpShowPrintnotes: sagpShowPrintnotes,
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, body);
    if (result.ok) {
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against a real Admin screenshot ("Additional parameters" tab) and against
        kumo_api_reference_full_v2.md's own field list for the <code>Shops</code> entity — defines the
        display mode of the "Search article by group" result form in FrontEnd.
      </p>

      <div className="location-group">
        <div className="location-group-header">Search article by group</div>
        <div className="row">
          <div>
            <label className="checkbox-line">
              <input type="checkbox" checked={sagpShowCode} onChange={(e) => setSagpShowCode(e.target.checked)} />
              <span>Show code (displays the article code column in the FrontEnd search result form)</span>
            </label>
          </div>
          <div>
            <label className="checkbox-line">
              <input type="checkbox" checked={sagpShowPrice} onChange={(e) => setSagpShowPrice(e.target.checked)} />
              <span>Show price (displays the article price column in the FrontEnd search result form)</span>
            </label>
          </div>
        </div>
        <label className="checkbox-line">
          <input type="checkbox" checked={sagpShowPrintnotes} onChange={(e) => setSagpShowPrintnotes(e.target.checked)} />
          <span>
            Show print notes instead of description (falls back to the description if the article's own
            printout notes field is empty)
          </span>
        </label>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
