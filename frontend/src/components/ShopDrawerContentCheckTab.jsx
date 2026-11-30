import { useEffect, useState } from 'react';
import { fetchKumoEntities, updateKumoEntity } from '../api.js';
import { DrawerCountToleranceGrid, DRAWER_COUNT_TOLERANCES_PATH, CURRENCIES_PATH } from './ShopDrawerCountsTab.jsx';

// Admin › Outlets › Outlets › "Drawer content check" tab — per a screenshot
// of the real Admin screen: "Drawer check template" dropdown / "Cash input
// mode" dropdown / "Inherit drawer tolerance" checkbox, then the SAME
// "Drawer checks tolerances" grid (Type/Enabled/Warning/Error, 15 rows —
// Drawer total/Notes and coins/Credit Cards/Vouchers/Cheques/Foreign
// currencies/per-currency rows) already built for "Drawer counts and
// services" (`ShopDrawerCountsTab.jsx`'s `DrawerCountToleranceGrid`,
// backed by the real `DrawerCountTolerances` entity). Reused here via a
// named export rather than re-implemented, since it's genuinely the same
// entity/rows — editing from either tab affects the same data.
//
// Confirmed real `Shops` fields (kumo_api_reference_full_v2.md + raw
// KUMO swagger.json, both checked directly): `DrawerCheckTemplateId`
// (int32, nullable, FK→PrintoutTemplates by naming convention — same family
// as `DrawerCountTemplateId`/`DrawerJournalTemplateId` on the "Drawer counts
// and services" tab), `DrawerCheckCashMode` (enum 0,1,2 — same shape as the
// other tab's `DrawerCashMode`, reusing its manual-confirmed 3-option label
// list since both fields document the identical "§ Options" wording:
// Enter notes and coins / Enter total cash amount / Choose total or
// detailed cash amount), `DrawerCheckInhTolerances` (boolean).
//
// **`DrawerCheckTemplateId` is NOT filtered via `discoverUsedTypes()`
// here** — unlike `DrawerCountTemplateId`/`DrawerJournalTemplateId` on the
// other tab (point 18's fix), this dropdown shows the full unfiltered
// `PrintoutTemplates` list. Flagged as a deliberate scope-cut for this
// round, not a design decision — if this needs the same live-discovery
// treatment, reuse `discoverUsedTypes(allShops, printoutTemplates,
// 'DrawerCheckTemplateId', 'TemplateType')` the same way the other tab does.
const SHOPS_PATH = '/api/erp/1.0/Shops';
const PRINTOUT_TEMPLATES_PATH = '/api/erp/1.0/PrintoutTemplates';

const CASH_MODE_OPTIONS = [
  ['0', 'Enter notes and coins'],
  ['1', 'Enter total cash amount'],
  ['2', 'Choose total or detailed cash amount'],
];

export default function ShopDrawerContentCheckTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);
  const [printoutTemplates, setPrintoutTemplates] = useState([]);
  const [currencies, setCurrencies] = useState([]);
  const [tolerances, setTolerances] = useState([]);

  const [drawerCheckTemplateId, setDrawerCheckTemplateId] = useState('');
  const [drawerCheckCashMode, setDrawerCheckCashMode] = useState('0');
  const [drawerCheckInhTolerances, setDrawerCheckInhTolerances] = useState(false);

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setDrawerCheckTemplateId(s.DrawerCheckTemplateId == null ? '' : String(s.DrawerCheckTemplateId));
    setDrawerCheckCashMode(String(s.DrawerCheckCashMode ?? '0'));
    setDrawerCheckInhTolerances(!!s.DrawerCheckInhTolerances);
  }
  async function loadPrintoutTemplates() {
    const result = await fetchKumoEntities(proxyCall, PRINTOUT_TEMPLATES_PATH);
    if (result.ok && Array.isArray(result.data)) setPrintoutTemplates(result.data);
  }
  async function loadCurrencies() {
    const result = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
    if (result.ok && Array.isArray(result.data)) setCurrencies(result.data);
  }
  async function loadTolerances() {
    const result = await fetchKumoEntities(proxyCall, DRAWER_COUNT_TOLERANCES_PATH);
    if (result.ok && Array.isArray(result.data)) setTolerances(result.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([loadShop(), loadPrintoutTemplates(), loadCurrencies(), loadTolerances()]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure the drawer content
        check.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      DrawerCheckTemplateId: drawerCheckTemplateId === '' ? null : Number(drawerCheckTemplateId),
      DrawerCheckCashMode: Number(drawerCheckCashMode),
      DrawerCheckInhTolerances: drawerCheckInhTolerances,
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
        Confirmed against a real Admin screenshot ("Drawer content check" tab) and against
        kumo_api_reference_full_v2.md's own field list for the <code>Shops</code> entity. The tolerances grid
        below is the same <code>DrawerCountTolerances</code> entity/rows shown on "Drawer counts and
        services" — editing here affects the same data.
      </p>

      <div className="row">
        <div>
          <label className="opt">Drawer check template</label>
          <select value={drawerCheckTemplateId} onChange={(e) => setDrawerCheckTemplateId(e.target.value)}>
            <option value="">None</option>
            {printoutTemplates.map((t) => <option key={t.Id} value={t.Id}>{[t.Code, t.Description].filter(Boolean).join(' — ') || `#${t.Id}`}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Cash input mode</label>
          <select value={drawerCheckCashMode} onChange={(e) => setDrawerCheckCashMode(e.target.value)}>
            {CASH_MODE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>
      <label className="checkbox-line">
        <input type="checkbox" checked={drawerCheckInhTolerances} onChange={(e) => setDrawerCheckInhTolerances(e.target.checked)} />
        <span>Inherit drawer tolerance (use the tolerances defined at a higher level instead of the ones below)</span>
      </label>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Drawer checks tolerances</div>
        <DrawerCountToleranceGrid shopId={shopId} rows={tolerances} currencies={currencies} proxyCall={proxyCall} onRefresh={loadTolerances} />
      </div>
    </div>
  );
}
