import { useEffect, useMemo, useState } from 'react';

// Edits Medusa's `Store` directly — see medusa_store_tcpos_root_region_feasibility.md and the
// (deleted, superseded) medusa_shop_sales_channel_management.md for why this is a genuine singleton:
// the Admin API exposes GET (list/one) and POST (update) for Store, but NO create and NO delete route
// at all. So unlike every Kumo-side manager page in this app (Locations/Shops/Regions/...), there is no
// list+detail split here, no "Create" button, and no "Delete" — just the one Store, fetched once and
// edited in place.
//
// Fields covered here (per AdminStore/AdminUpdateStore in Medusa Admin.yaml):
//   name, supported_locales[], default_sales_channel_id, default_region_id, default_location_id,
//   metadata.
//
// Deliberately NOT covered: `supported_currencies`. Per explicit instruction, currency editing belongs
// only in CurrencyReferenceManagerPage.jsx ("Currencies — reference list", #/manage/currency-reference)
// — its own "Assign currencies to the Medusa Store" section already owns the full
// assign/remove/default/tax-inclusive workflow against this same Store record (it re-reads the Store
// immediately before every write, specifically to avoid clobbering concurrent changes). This tab never
// reads OR sends `supported_currencies` at all, so a Save here can never overwrite whatever that page
// has set, even with a stale snapshot — there's nothing currency-shaped in this form's state to send.
// (This used to be CurrenciesManagerPage.jsx, "Manage Currencies" — that page was removed once Currency
// Reference grew full parity with it; see that page's own history notes in project memory for why.)
//
// Design choice, different from CurrencyReferenceManagerPage.jsx's per-action re-fetch-then-POST
// pattern: this tab loads the Store ONCE into a local edit copy, lets every remaining field be edited
// freely in memory, and writes it back with a single "Save" click — closer to LocationsManagerPage.jsx's
// detail-panel editing than to Currency Reference's immediate-write actions. A "Reload from Medusa"
// button is provided in case something else changed the Store concurrently while this tab was open.
const STORE_FIELDS = '/admin/stores?fields=+supported_locales,+metadata&limit=1';
const SALES_CHANNELS_QUERY = '/admin/sales-channels?limit=1000&fields=id,name';
const REGIONS_QUERY = '/admin/regions?limit=1000&fields=id,name';
const STOCK_LOCATIONS_QUERY = '/admin/stock-locations?limit=1000&fields=id,name';

function emptyForm() {
  return {
    name: '',
    supported_locales: [], // [{ locale_code }]
    default_sales_channel_id: '',
    default_region_id: '',
    default_location_id: '',
    metadataText: '{}',
  };
}

export default function MedusaStoreTab({ medusaCallCtx, medusaSignedIn }) {
  const [storeId, setStoreId] = useState(null);
  const [form, setForm] = useState(emptyForm());
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });

  const [salesChannels, setSalesChannels] = useState([]);
  const [regions, setRegions] = useState([]);
  const [stockLocations, setStockLocations] = useState([]);
  const [newLocaleCode, setNewLocaleCode] = useState('');

  const salesChannelOptions = useMemo(
    () => salesChannels.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).map((c) => [c.id, c.name]),
    [salesChannels]
  );
  const regionOptions = useMemo(
    () => regions.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).map((r) => [r.id, r.name]),
    [regions]
  );
  const stockLocationOptions = useMemo(
    () => stockLocations.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).map((l) => [l.id, l.name]),
    [stockLocations]
  );

  async function loadEverything() {
    if (!medusaSignedIn) { setStoreId(null); setForm(emptyForm()); return; }
    setLoadStatus({ text: 'Loading Store…', cls: '' });
    const [storeResult, scResult, regResult, slResult] = await Promise.all([
      medusaCallCtx('GET', STORE_FIELDS),
      medusaCallCtx('GET', SALES_CHANNELS_QUERY),
      medusaCallCtx('GET', REGIONS_QUERY),
      medusaCallCtx('GET', STOCK_LOCATIONS_QUERY),
    ]);
    if (scResult.ok) setSalesChannels(scResult.data?.sales_channels || []);
    if (regResult.ok) setRegions(regResult.data?.regions || []);
    if (slResult.ok) setStockLocations(slResult.data?.stock_locations || []);

    if (!storeResult.ok) {
      setLoadStatus({ text: `✘ Could not load the Store: ${storeResult.status}`, cls: 'err' });
      return;
    }
    const store = (storeResult.data?.stores || [])[0];
    if (!store) {
      setLoadStatus({ text: '✘ No Medusa Store found — is the backend seeded?', cls: 'err' });
      return;
    }
    setStoreId(store.id);
    setForm({
      name: store.name || '',
      supported_locales: Array.isArray(store.supported_locales)
        ? store.supported_locales.map((l) => ({ locale_code: l.locale_code }))
        : [],
      default_sales_channel_id: store.default_sales_channel_id || '',
      default_region_id: store.default_region_id || '',
      default_location_id: store.default_location_id || '',
      metadataText: JSON.stringify(store.metadata || {}, null, 2),
    });
    setLoadStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadEverything();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  function setField(patch) {
    setForm((f) => ({ ...f, ...patch }));
  }

  function addLocale() {
    const code = newLocaleCode.trim();
    if (!code || form.supported_locales.some((l) => l.locale_code === code)) return;
    setField({ supported_locales: [...form.supported_locales, { locale_code: code }] });
    setNewLocaleCode('');
  }
  function removeLocale(code) {
    setField({ supported_locales: form.supported_locales.filter((l) => l.locale_code !== code) });
  }

  async function handleSave() {
    if (!storeId) { setSaveStatus({ text: 'No Store loaded yet.', cls: 'err' }); return; }
    let metadata;
    try {
      metadata = form.metadataText.trim() ? JSON.parse(form.metadataText) : {};
    } catch (e) {
      setSaveStatus({ text: `✘ Metadata is not valid JSON: ${e.message}`, cls: 'err' });
      return;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    // No `supported_currencies` field here at all — see the top-of-file note. Medusa's update is a
    // partial POST, so omitting a field entirely leaves it untouched server-side.
    const body = {
      name: form.name,
      supported_locales: form.supported_locales,
      default_sales_channel_id: form.default_sales_channel_id || null,
      default_region_id: form.default_region_id || null,
      default_location_id: form.default_location_id || null,
      metadata,
    };
    const result = await medusaCallCtx('POST', `/admin/stores/${storeId}`, body);
    if (result.ok) {
      setSaveStatus({ text: '✔ Saved.', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  if (!medusaSignedIn) {
    return <p className="desc">Sign in to Medusa (see the connection status at the top of the page) to edit the Store.</p>;
  }

  return (
    <div>
      <p className="desc">
        Medusa's single Store record — settings that apply platform-wide (supported locales, and the
        default Sales Channel/Region/Stock Location new sessions fall back to when none is specified).
        There is no create or delete here by design; see the field notes above. Currencies are managed
        under "Currencies — reference list" instead — not here.
      </p>

      <div className="btn-row">
        <button className="btn secondary" onClick={loadEverything}>Reload from Medusa</button>
        <span className={`status-line ${loadStatus.cls}`}>{loadStatus.text}</span>
      </div>

      {storeId && (
        <>
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <label>Name</label>
              <input type="text" value={form.name} onChange={(e) => setField({ name: e.target.value })} />
            </div>
            <div>
              <label>Default sales channel</label>
              <select value={form.default_sales_channel_id} onChange={(e) => setField({ default_sales_channel_id: e.target.value })}>
                <option value="">— none —</option>
                {salesChannelOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label>Default region</label>
              <select value={form.default_region_id} onChange={(e) => setField({ default_region_id: e.target.value })}>
                <option value="">— none —</option>
                {regionOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label>Default stock location</label>
              <select value={form.default_location_id} onChange={(e) => setField({ default_location_id: e.target.value })}>
                <option value="">— none —</option>
                {stockLocationOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>

          <h4 style={{ marginTop: 18 }}>Supported locales</h4>
          <p className="hint">BCP 47 codes, e.g. <code>fr-FR</code>, <code>de-DE</code>.</p>
          <table className="mini">
            <thead><tr><th>Locale</th><th></th></tr></thead>
            <tbody>
              {form.supported_locales.map((l) => (
                <tr key={l.locale_code}>
                  <td>{l.locale_code}</td>
                  <td><button className="btn muted tiny" onClick={() => removeLocale(l.locale_code)}>Remove</button></td>
                </tr>
              ))}
              {form.supported_locales.length === 0 && (
                <tr><td colSpan={2} className="desc">No locales set.</td></tr>
              )}
            </tbody>
          </table>
          <div className="btn-row" style={{ marginTop: 6 }}>
            <input
              type="text"
              placeholder="fr-FR"
              value={newLocaleCode}
              onChange={(e) => setNewLocaleCode(e.target.value)}
              style={{ maxWidth: 140 }}
            />
            <button className="btn secondary" onClick={addLocale} disabled={!newLocaleCode.trim()}>Add locale</button>
          </div>

          <h4 style={{ marginTop: 18 }}>Metadata</h4>
          <p className="hint">Free-form JSON object.</p>
          <textarea
            rows={6}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12.5 }}
            value={form.metadataText}
            onChange={(e) => setField({ metadataText: e.target.value })}
          />

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn" onClick={handleSave}>Save</button>
            <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
          </div>
        </>
      )}
    </div>
  );
}
