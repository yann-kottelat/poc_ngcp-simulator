import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Permanent conversions" tab — the neighboring,
// simpler sibling of "Scheduled conversions" (ShopScheduledConversionsTab.jsx).
// Per a screenshot of the real Admin screen, this tab actually has THREE
// parts, not one:
//   1. The price-level conversion grid — no Day of week/From time/To time,
//      just a flat "use this Pricelevel instead of the till's own default, at
//      all times, for this shop" override. Backed by tcPOS's real
//      `ShopPlevelConversions` entity: `{ Id, ConcurrencyCode, ShopId,
//      FromPricelevelId, ToPricelevelId }` (both FK → Pricelevels, both
//      required) — confirmed from kumo_api_reference_full_v2.md.
//   2. "Approve price change" checkbox — per the manual, this activates a
//      FrontEnd confirmation prompt before selling at a changed price. This
//      is NOT a field on `ShopPlevelConversions` (that entity has no such
//      column) — it's `Shops.ApprovePriceChange` itself, a plain boolean on
//      the Shop record that the real Admin screen happens to render on this
//      tab. This app already sends it (hardcoded `false`) at shop-create
//      time via `SHOP_FIXED_DEFAULTS`; this is the first place it becomes
//      user-editable, via a direct GET+PUT on `Shops/{shopId}`.
//   3. A **read-only** "Currencies override" grid, automatically filled from
//      the region the shop's Location belongs to (manual: "Data in this grid
//      is retrieved from ... ADMIN > Environment > Regions > tab Currency
//      Payments"). Reconstructed here as a join across three real entities
//      (no single "CurrencyOverrides" entity exists in the swagger for this
//      exact shape):
//        `CurrencyParamsOverrides` (RegionId, ShopId nullable, CurrencyId,
//          PaymentId, RoundFactor, Decimals, RoundingMethod, PrintOnBill,
//          ChangeGiven, UseSecondDrawer) — filtered to RegionId = this shop's
//          region AND ShopId == null, since the manual is explicit this grid
//          is the *region's* Currency Payments config, not a shop-specific
//          override — defines which currencies appear as rows at all.
//        `CurrencyRates` (CurrencyId, RegionId, ValidFrom, LocalValue,
//          Change, OperatorId, LastModification) — left-joined onto each row
//          above by (CurrencyId, RegionId); a currency with a
//          CurrencyParamsOverrides row but no matching CurrencyRates row is
//          shown "not defined" (dashes, reddish row), matching the manual's
//          "fields in red ... currency rate is set to NULL, currency not
//          usable in the shop."
//      This reconstruction hasn't been confirmed against a live GET (no
//      single entity in the swagger matches the manual's 14-column grid
//      1:1) — same "flag it and move on" treatment as this app's other
//      unconfirmed joins/enum decodes.
//
// Same "save the shop first" gate as ShopTypesOwnersTab.jsx/
// ShopScheduledConversionsTab.jsx — pass shopId={null} while still in create
// mode.
const SHOP_PLEVEL_CONVERSIONS_PATH = '/api/erp/1.0/ShopPlevelConversions';
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
const SHOPS_PATH = '/api/erp/1.0/Shops';
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
const REGIONS_PATH = '/api/erp/1.0/Regions';
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
const CURRENCY_RATES_PATH = '/api/erp/1.0/CurrencyRates';
const CURRENCY_PARAMS_OVERRIDES_PATH = '/api/erp/1.0/CurrencyParamsOverrides';
const OPERATORS_PATH = '/api/erp/1.0/Operators';
const PAYMENTS_PATH = '/api/erp/1.0/Payments';

const ROUNDING_METHOD_LABELS = { 1: 'Mathematical', 2: 'Round up', 3: 'Round down' };

function pricelevelLabel(items, id) {
  if (id === null || id === undefined || id === '') return '—';
  const it = (items || []).find((x) => x.Id === Number(id));
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter((v) => v !== null && v !== undefined && v !== '').join(' — ') || `#${id}`;
}

function codeLabel(items, id) {
  if (id === null || id === undefined || id === '') return '—';
  const it = (items || []).find((x) => x.Id === Number(id));
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter((v) => v !== null && v !== undefined && v !== '').join(' — ') || `#${id}`;
}

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString().slice(0, 10);
}

function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString().slice(0, 16).replace('T', ' ');
}

function boolMark(value) {
  return value ? '✓' : '—';
}

export default function ShopPermanentConversionsTab({ proxyCall, shopId }) {
  const [pricelevels, setPricelevels] = useState([]);
  const [rows, setRows] = useState([]);
  const [shop, setShop] = useState(null);
  const [locations, setLocations] = useState([]);
  const [regions, setRegions] = useState([]);
  const [currencies, setCurrencies] = useState([]);
  const [currencyRates, setCurrencyRates] = useState([]);
  const [currencyParamsOverrides, setCurrencyParamsOverrides] = useState([]);
  const [operators, setOperators] = useState([]);
  const [payments, setPayments] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  // Edit-in-place for the price-level conversion grid — same
  // editingId/editXxx/startEdit/cancelEdit/handleSaveEdit shape used by
  // ShopScheduledConversionsTab.jsx's ConversionGrid and SubsidiesManagerPage.jsx's
  // three child grids. No Day/time here — just the two Pricelevel FKs.
  const [editingId, setEditingId] = useState(null);
  const [editFromId, setEditFromId] = useState('');
  const [editToId, setEditToId] = useState('');

  const [approveStatus, setApproveStatus] = useState({ text: '', cls: '' });

  async function loadPricelevels() {
    const result = await fetchKumoEntities(proxyCall, PRICELEVELS_PATH);
    if (result.ok && Array.isArray(result.data)) setPricelevels(result.data);
  }
  async function loadRows() {
    const result = await fetchKumoEntities(proxyCall, SHOP_PLEVEL_CONVERSIONS_PATH);
    if (result.ok && Array.isArray(result.data)) setRows(result.data);
  }
  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (result.ok) setShop(result.data);
  }
  async function loadLocations() {
    const result = await fetchKumoEntities(proxyCall, LOCATIONS_PATH);
    if (result.ok && Array.isArray(result.data)) setLocations(result.data);
  }
  async function loadRegions() {
    const result = await fetchKumoEntities(proxyCall, REGIONS_PATH);
    if (result.ok && Array.isArray(result.data)) setRegions(result.data);
  }
  async function loadCurrencies() {
    const result = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
    if (result.ok && Array.isArray(result.data)) setCurrencies(result.data);
  }
  async function loadCurrencyRates() {
    const result = await fetchKumoEntities(proxyCall, CURRENCY_RATES_PATH);
    if (result.ok && Array.isArray(result.data)) setCurrencyRates(result.data);
  }
  async function loadCurrencyParamsOverrides() {
    const result = await fetchKumoEntities(proxyCall, CURRENCY_PARAMS_OVERRIDES_PATH);
    if (result.ok && Array.isArray(result.data)) setCurrencyParamsOverrides(result.data);
  }
  async function loadOperators() {
    const result = await fetchKumoEntities(proxyCall, OPERATORS_PATH);
    if (result.ok && Array.isArray(result.data)) setOperators(result.data);
  }
  async function loadPayments() {
    const result = await fetchKumoEntities(proxyCall, PAYMENTS_PATH);
    if (result.ok && Array.isArray(result.data)) setPayments(result.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([
      loadPricelevels(), loadRows(), loadShop(), loadLocations(), loadRegions(),
      loadCurrencies(), loadCurrencyRates(), loadCurrencyParamsOverrides(), loadOperators(), loadPayments(),
    ]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to set a permanent price-level
        conversion.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Pricelevels / Currencies…</p>;

  const mine = rows.filter((r) => r.ShopId === shopId);

  async function handleAdd() {
    if (!fromId || !toId) {
      setStatus({ text: 'From pricelevel and To pricelevel are both required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, SHOP_PLEVEL_CONVERSIONS_PATH, {
      ShopId: shopId, FromPricelevelId: Number(fromId), ToPricelevelId: Number(toId),
    });
    if (result.ok) {
      await loadRows();
      setFromId('');
      setToId('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SHOP_PLEVEL_CONVERSIONS_PATH, row.Id);
    if (result.ok) {
      await loadRows();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditFromId(row.FromPricelevelId == null ? '' : String(row.FromPricelevelId));
    setEditToId(row.ToPricelevelId == null ? '' : String(row.ToPricelevelId));
    setStatus({ text: '', cls: '' });
  }

  function cancelEdit() {
    setEditingId(null);
  }

  async function handleSaveEdit(row) {
    if (!editFromId || !editToId) {
      setStatus({ text: 'From pricelevel and To pricelevel are both required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SHOP_PLEVEL_CONVERSIONS_PATH, row.Id, {
      FromPricelevelId: Number(editFromId), ToPricelevelId: Number(editToId),
    });
    if (result.ok) {
      await loadRows();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleApprovePriceChange(checked) {
    setApproveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, { ApprovePriceChange: checked });
    if (result.ok) {
      setShop((prev) => ({ ...prev, ApprovePriceChange: checked }));
      setApproveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setApproveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  const shopLocation = locations.find((l) => l.Id === shop?.LocationId);
  const shopRegionId = shopLocation ? shopLocation.RegionId : null;

  // Region-level Currency Payments rows for this shop's region (ShopId ==
  // null, per the manual — a *shop-specific* CurrencyParamsOverrides row, if
  // any, isn't what this read-only grid shows).
  const regionCurrencyParams = shopRegionId == null
    ? []
    : currencyParamsOverrides.filter((c) => c.RegionId === shopRegionId && c.ShopId == null);

  const currencyOverrideRows = regionCurrencyParams.map((paramRow) => {
    const rate = currencyRates.find((r) => r.CurrencyId === paramRow.CurrencyId && r.RegionId === shopRegionId);
    return { paramRow, rate, notDefined: !rate };
  });

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Unlike "Scheduled conversions", the price-level override below applies at all times, to every till in
        this shop, and — per the manual — actually changes the transaction's own price level (not just an
        article-level price lookup).
      </p>
      <div className="location-group">
        <div className="location-group-header">Permanent price-level conversion</div>
        {mine.length === 0 ? (
          <p className="desc" style={{ margin: '4px 0' }}>No permanent conversion set for this shop.</p>
        ) : (
          <table className="summary-table" style={{ marginTop: 6 }}>
            <thead><tr><th>From pricelevel</th><th>To pricelevel</th><th /></tr></thead>
            <tbody>
              {mine.map((row) => {
                const isEditing = editingId === row.Id;
                if (!isEditing) {
                  return (
                    <tr key={row.Id}>
                      <td>{pricelevelLabel(pricelevels, row.FromPricelevelId)}</td>
                      <td>{pricelevelLabel(pricelevels, row.ToPricelevelId)}</td>
                      <td>
                        <button className="edit-pencil" title="Edit this row" onClick={() => startEdit(row)}>✎</button>
                        <button className="remove-x" title="Remove this row" onClick={() => handleRemove(row)}>×</button>
                      </td>
                    </tr>
                  );
                }
                return (
                  <tr key={row.Id}>
                    <td>
                      <select value={editFromId} onChange={(e) => setEditFromId(e.target.value)}>
                        <option value="">From pricelevel…</option>
                        {pricelevels.map((it) => <option key={it.Id} value={it.Id}>{pricelevelLabel(pricelevels, it.Id)}</option>)}
                      </select>
                    </td>
                    <td>
                      <select value={editToId} onChange={(e) => setEditToId(e.target.value)}>
                        <option value="">To pricelevel…</option>
                        {pricelevels.map((it) => <option key={it.Id} value={it.Id}>{pricelevelLabel(pricelevels, it.Id)}</option>)}
                      </select>
                    </td>
                    <td>
                      <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                      <button className="btn muted tiny" style={{ marginLeft: 4 }} onClick={cancelEdit}>Cancel</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="list-row" style={{ marginTop: 10, background: '#fff', flexWrap: 'wrap' }}>
          <select className="grow" value={fromId} onChange={(e) => setFromId(e.target.value)}>
            <option value="">From pricelevel…</option>
            {pricelevels.map((it) => <option key={it.Id} value={it.Id}>{pricelevelLabel(pricelevels, it.Id)}</option>)}
          </select>
          <span>→</span>
          <select className="grow" value={toId} onChange={(e) => setToId(e.target.value)}>
            <option value="">To pricelevel…</option>
            {pricelevels.map((it) => <option key={it.Id} value={it.Id}>{pricelevelLabel(pricelevels, it.Id)}</option>)}
          </select>
          <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
        </div>
        {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
      </div>

      <label className="checkbox-line" style={{ marginTop: 12 }}>
        <input
          type="checkbox"
          checked={!!shop?.ApprovePriceChange}
          onChange={(e) => handleToggleApprovePriceChange(e.target.checked)}
        />
        <span>
          Approve price change (FrontEnd shows a confirmation prompt to the operator before selling an
          article whose price changed — only takes effect for articles that also have this flag set on their
          own Vats/flags tab)
        </span>
      </label>
      {approveStatus.text && <div className={`status-line ${approveStatus.cls}`} style={{ marginTop: 4 }}>{approveStatus.text}</div>}

      <div className="location-group" style={{ marginTop: 16 }}>
        <div className="location-group-header">Currencies override (read-only)</div>
        <p className="desc" style={{ margin: '4px 0' }}>
          Retrieved from the region this shop's Location belongs to (Admin › Environment › Regions › tab
          Currency Payments) — not editable here. Rows with no matching currency rate are shown "not
          defined" below, same as the manual's own red-row treatment.
        </p>
        {shopRegionId == null ? (
          <p className="desc" style={{ margin: '4px 0' }}>This shop's Location has no Region set — nothing to show.</p>
        ) : currencyOverrideRows.length === 0 ? (
          <p className="desc" style={{ margin: '4px 0' }}>No Currency Payments configured for this shop's region.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="summary-table" style={{ marginTop: 6 }}>
              <thead>
                <tr>
                  <th>Currency</th><th>Defined in region</th><th>Valid from</th><th>Local value</th><th>Change</th>
                  <th>Operator</th><th>Last modification</th><th>Round factor</th><th>Decimals</th><th>Payment</th>
                  <th>Rounding method</th><th>Print on bill</th><th>Change given</th><th>Use 2nd drawer</th>
                </tr>
              </thead>
              <tbody>
                {currencyOverrideRows.map(({ paramRow, rate, notDefined }) => (
                  <tr key={paramRow.Id} style={notDefined ? { background: '#fdeaea', color: '#8a2f2f' } : undefined}>
                    <td>{codeLabel(currencies, paramRow.CurrencyId)}</td>
                    <td>{codeLabel(regions, shopRegionId)}</td>
                    <td>{rate ? formatDate(rate.ValidFrom) : '—'}</td>
                    <td>{rate ? rate.LocalValue : '—'}</td>
                    <td>{rate?.Change ?? '—'}</td>
                    <td>{rate?.OperatorId != null ? codeLabel(operators, rate.OperatorId) : '—'}</td>
                    <td>{rate ? formatDateTime(rate.LastModification) : '—'}</td>
                    <td>{paramRow.RoundFactor ?? '—'}</td>
                    <td>{paramRow.Decimals ?? '—'}</td>
                    <td>{paramRow.PaymentId != null ? codeLabel(payments, paramRow.PaymentId) : '—'}</td>
                    <td>{ROUNDING_METHOD_LABELS[paramRow.RoundingMethod] ?? '—'}</td>
                    <td>{boolMark(paramRow.PrintOnBill)}</td>
                    <td>{boolMark(paramRow.ChangeGiven)}</td>
                    <td>{boolMark(paramRow.UseSecondDrawer)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
