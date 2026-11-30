import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, deleteKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Licensed modules" tab — per a screenshot of
// the real Admin screen: "Select licensed modules per shop" (a Module/Shop
// checkbox grid, modules grouped under bold "Category" header rows like
// "Category: Web applications") and "Select licensed modules per shop
// tills" (a Module × one-column-per-Till checkbox grid).
//
// Confirmed real Kumo entities (kumo_api_reference_full_v2.md + raw
// KUMO swagger.json `paths`, full CRUD confirmed on all three — get/post
// on the collection, delete/put/patch on `/{key}/{concurrencycode}`):
//  - `AdLicenseDetails` — the global catalog of licensable modules:
//    `{ Id, ConcurrencyCode, ModuleId (string), ModuleDescription (string),
//    IsGlobal, LicenseMode, TillTypeFilter, GlobalActive, NumTills,
//    ShowExtraNumber, ExtraNumber }`.
//  - `AdLicenseDetShops` — join table: `{ Id, ConcurrencyCode,
//    LicenseDetailId (FK→AdLicenseDetails), ShopId (FK→Shops) }` — a row's
//    presence means that module is licensed for that Shop.
//  - `AdLicenseDetTills` — join table: `{ Id, ConcurrencyCode,
//    LicenseDetailId (FK→AdLicenseDetails), TillId (FK→Tills) }` — same
//    idea, per-Till instead of per-Shop.
//  - `Tills` (`{ Id, ConcurrencyCode, Code, ShopId (FK→Shops), Description,
//    ... }`, 126 fields total, only these four used here) — fetched
//    filtered client-side by `ShopId` to build the till-columns grid.
//  - **`AdLicenseDetails`/`AdLicenseDetShops`/`AdLicenseDetTills` also have
//    "46"-suffixed sibling entities** (`AdLicenseDetails46` etc.) — this
//    tab deliberately uses the NON-"46" versions throughout, since
//    `AdLicenseDetails` is the one shown as `_Referenced by:_` the other
//    non-46 join tables in the reference doc; the "46" family's exact
//    relationship to this one (a different license-schema version?) is
//    unconfirmed and not used here.
//  - **The screenshot's "Category: Web applications" / "Category: Advanced
//    modules" grouping headers have NO corresponding field anywhere on
//    `AdLicenseDetails`** — checked directly, absent from both the
//    reference doc and the raw swagger schema properties. Rendered here as
//    a FLAT list (no category grouping) rather than guessing a
//    category-derivation rule; if the real category comes from
//    `ModuleId`'s own naming convention or another entity entirely, revisit
//    this once that's confirmed.
const AD_LICENSE_DETAILS_PATH = '/api/erp/1.0/AdLicenseDetails';
const AD_LICENSE_DET_SHOPS_PATH = '/api/erp/1.0/AdLicenseDetShops';
const AD_LICENSE_DET_TILLS_PATH = '/api/erp/1.0/AdLicenseDetTills';
const TILLS_PATH = '/api/erp/1.0/Tills';

export default function ShopLicensedModulesTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);
  const [modules, setModules] = useState([]);
  const [shopLinks, setShopLinks] = useState([]);
  const [tillLinks, setTillLinks] = useState([]);
  const [tills, setTills] = useState([]);
  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadAll() {
    const [modRes, shopLinkRes, tillLinkRes, tillRes] = await Promise.all([
      fetchKumoEntities(proxyCall, AD_LICENSE_DETAILS_PATH),
      fetchKumoEntities(proxyCall, AD_LICENSE_DET_SHOPS_PATH),
      fetchKumoEntities(proxyCall, AD_LICENSE_DET_TILLS_PATH),
      fetchKumoEntities(proxyCall, TILLS_PATH),
    ]);
    if (modRes.ok && Array.isArray(modRes.data)) setModules(modRes.data);
    if (shopLinkRes.ok && Array.isArray(shopLinkRes.data)) setShopLinks(shopLinkRes.data.filter((r) => r.ShopId === shopId));
    if (tillRes.ok && Array.isArray(tillRes.data)) setTills(tillRes.data.filter((t) => t.ShopId === shopId));
    if (tillLinkRes.ok && Array.isArray(tillLinkRes.data)) setTillLinks(tillLinkRes.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    loadAll().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to select licensed modules.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function toggleShopModule(moduleId, checked) {
    setStatus({ text: 'Saving…', cls: '' });
    if (checked) {
      const result = await createKumoEntity(proxyCall, AD_LICENSE_DET_SHOPS_PATH, { LicenseDetailId: moduleId, ShopId: shopId });
      if (!result.ok) { setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' }); return; }
    } else {
      const link = shopLinks.find((l) => l.LicenseDetailId === moduleId);
      if (link) {
        const result = await deleteKumoEntity(proxyCall, AD_LICENSE_DET_SHOPS_PATH, link.Id);
        if (!result.ok) { setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' }); return; }
      }
    }
    const result = await fetchKumoEntities(proxyCall, AD_LICENSE_DET_SHOPS_PATH);
    if (result.ok && Array.isArray(result.data)) setShopLinks(result.data.filter((r) => r.ShopId === shopId));
    setStatus({ text: '✔ Saved', cls: 'ok' });
  }

  async function toggleTillModule(moduleId, tillId, checked) {
    setStatus({ text: 'Saving…', cls: '' });
    if (checked) {
      const result = await createKumoEntity(proxyCall, AD_LICENSE_DET_TILLS_PATH, { LicenseDetailId: moduleId, TillId: tillId });
      if (!result.ok) { setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' }); return; }
    } else {
      const link = tillLinks.find((l) => l.LicenseDetailId === moduleId && l.TillId === tillId);
      if (link) {
        const result = await deleteKumoEntity(proxyCall, AD_LICENSE_DET_TILLS_PATH, link.Id);
        if (!result.ok) { setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' }); return; }
      }
    }
    const result = await fetchKumoEntities(proxyCall, AD_LICENSE_DET_TILLS_PATH);
    if (result.ok && Array.isArray(result.data)) setTillLinks(result.data);
    setStatus({ text: '✔ Saved', cls: 'ok' });
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against a real Admin screenshot ("Licensed modules" tab) and the real
        <code> AdLicenseDetails</code>/<code>AdLicenseDetShops</code>/<code>AdLicenseDetTills</code>{' '}
        entities (full CRUD confirmed directly against the raw swagger <code>paths</code>). The
        screenshot's "Category" grouping has no backing field — shown as a flat list here.
      </p>

      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }}>
          <div className="location-group-header">Select licensed modules per shop</div>
          <table className="summary-table">
            <thead><tr><th>Module</th><th>Shop</th></tr></thead>
            <tbody>
              {modules.map((m) => {
                const checked = shopLinks.some((l) => l.LicenseDetailId === m.Id);
                return (
                  <tr key={m.Id}>
                    <td>{m.ModuleDescription || m.ModuleId}</td>
                    <td><input type="checkbox" checked={checked} onChange={(e) => toggleShopModule(m.Id, e.target.checked)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div style={{ flex: 2 }}>
          <div className="location-group-header">Select licensed modules per shop tills</div>
          <table className="summary-table">
            <thead>
              <tr>
                <th>Module</th>
                {tills.map((t) => <th key={t.Id}>{[t.Code, t.Description].filter(Boolean).join(' ')}</th>)}
              </tr>
            </thead>
            <tbody>
              {modules.map((m) => (
                <tr key={m.Id}>
                  <td>{m.ModuleDescription || m.ModuleId}</td>
                  {tills.map((t) => {
                    const checked = tillLinks.some((l) => l.LicenseDetailId === m.Id && l.TillId === t.Id);
                    return (
                      <td key={t.Id}>
                        <input type="checkbox" checked={checked} onChange={(e) => toggleTillModule(m.Id, t.Id, e.target.checked)} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {tills.length === 0 && <p className="desc">No tills found for this shop.</p>}
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
