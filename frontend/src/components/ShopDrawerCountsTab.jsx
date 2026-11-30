import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Drawer counts and services" tab — per two
// screenshots of the real Admin screen (Cover charge / Service type / Tip
// article / Drawer count parameters / "Drawer count tolerance check" grid
// (15 rows) / "Drawer Warnings" grid (0 rows, empty)). Same nested-under-
// the-open-Shop shape as every other Shop tab here — pass shopId={null}
// while still in create mode and this just explains that instead of
// rendering the form.
//
// Almost every scalar field on this tab lives directly on the `Shops`
// entity itself (confirmed 1:1 against kumo_api_reference_full_v2.md's
// 94-field `Shops` listing) — this tab is a second, focused editor over a
// handful of those same 94 fields, via the same GET-merge-PUT
// `updateKumoEntity(proxyCall, SHOPS_PATH, shopId, {...})` used by
// ShopPermanentConversionsTab.jsx's "Approve price change" checkbox.
// Two child grids underneath, each its own real Kumo entity, filtered by
// ShopId (same "client-side filter by parent FK" pattern as every other
// child grid in this app):
//   DrawerCountTolerances  — the "Drawer count tolerance check" grid.
//   ShopDrawerWarnings     — the "Drawer Warnings" grid.
// See the per-field/per-grid comments below for what's confirmed vs. an
// explicitly-flagged guess — same "confirm before guessing, and never
// silently assume" discipline as the rest of this app (Subsidy type fix,
// System parameters, Subsidies manager, etc).
const SHOPS_PATH = '/api/erp/1.0/Shops';
const ARTICLES_PATH = '/api/erp/1.0/Articles';
const POPUP_LAYERS_PATH = '/api/erp/1.0/PopupLayers';
const PRINTOUT_TEMPLATES_PATH = '/api/erp/1.0/PrintoutTemplates';
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
const PAYMENTS_PATH = '/api/erp/1.0/Payments';
const DRAWER_COUNT_TOLERANCES_PATH = '/api/erp/1.0/DrawerCountTolerances';
const SHOP_DRAWER_WARNINGS_PATH = '/api/erp/1.0/ShopDrawerWarnings';

// Several fields on this tab (Tip article, Drawer count template, Drawer
// count Journal template) need to be filtered to a specific "type" of a
// lookup entity (Articles.ArticleType / PrintoutTemplates.TemplateType) —
// but neither enum has ANY label metadata anywhere in Kumo: the raw
// OpenAPI/swagger schema for both (`ArticlesArticleTypeEnum`,
// `PrintoutTemplatesTemplateTypeEnum`, checked directly in `KUMO
// swagger.json`) is just a bare `{ enum: [1,2,3,...] }` with no name/
// description attached to any member. The manual documents what each raw
// number MEANS in prose, but never states the number itself next to the
// label — so hardcoding "ArticleType 2 = Tip" or "TemplateType 10 = Drawer
// count" as a source-code constant would be encoding a guess (however
// well-reasoned) as if it were a documented fact, and that guess could be
// wrong for a different tcPOS version/installation.
//
// Instead of guessing a number, this derives the correct type(s) at runtime
// from what THIS live installation has already assigned: it fetches every
// Shop (not just the one open here) and, for each Shop that already has the
// field in question set (TipArticleId / DrawerCountTemplateId /
// DrawerJournalTemplateId), looks up that assigned record's own real type
// value. Whatever type(s) are actually in live use for that purpose become
// the filter — self-correcting against however this specific installation
// really uses these enums, no baked-in number anywhere. If nothing has ever
// been assigned system-wide (a brand-new install with none of these fields
// set on any Shop), there's no live signal to derive from — the dropdown
// falls back to the full, unfiltered list rather than silently applying an
// unconfirmed guess.
function discoverUsedTypes(shops, lookupItems, shopFkField, typeField) {
  const types = new Set();
  (shops || []).forEach((s) => {
    const id = s[shopFkField];
    if (id == null) return;
    const item = (lookupItems || []).find((it) => it.Id === id);
    if (item && item[typeField] != null) types.add(item[typeField]);
  });
  return types;
}

// `Shops.ServiceType` — enum (0,1,2,3,4), confirmed real field, confirmed
// options+order from the manual's own "§ Options" list for this exact
// field (manual page ~762).
const SERVICE_TYPE_OPTIONS = [
  ['0', 'No service'],
  ['1', 'Calculate on VAT net (included in price)'],
  ['2', 'Calculate on VAT gross (included in price)'],
  ['3', 'Fixed supplement'],
  ['4', 'Variable supplement'],
];

// `Shops.DrawerCashMode` — enum (0,1,2), confirmed real field, confirmed
// options+order from the manual's own "§ Options" list ("Cash input mode").
const CASH_MODE_OPTIONS = [
  ['0', 'Enter notes and coins'],
  ['1', 'Enter total cash amount'],
  ['2', 'Choose total or detailed cash amount'],
];

// Everything below this point on the "Drawer count tolerance check" grid is
// an UNCONFIRMED reconstruction — flagging clearly rather than guessing
// silently. `DrawerCountTolerances.CountType` is typed `double` in the
// swagger reference (not FK-annotated, not enum-constrained the way its
// sibling `DrawerCountItems.CountType` is — `enum (1,3,4,5,8)`), but the
// real Admin screenshot shows a small, fixed set of "Type" rows (Drawer
// total, Notes and coins, Credit Cards, Vouchers, Cheques, Foreign
// currencies, then one row per foreign currency e.g. "2-EUR"/"3-GBP"/
// "4-USD" — 15 rows total in the screenshot). This label map is
// reconstructed from that sibling enum plus the screenshot's own row order
// — NOT independently confirmed against a live GET of this exact entity.
// If a live GET ever shows different raw values, fix this map, not the
// grid's behavior.
const DRAWER_COUNT_TYPE_LABELS = {
  0: 'Drawer total',
  1: 'Notes and coins',
  3: 'Credit Cards',
  4: 'Vouchers',
  5: 'Cheques',
  8: 'Foreign currencies',
};
const DRAWER_COUNT_TYPE_OPTIONS = Object.entries(DRAWER_COUNT_TYPE_LABELS);
// The screenshot's per-currency rows (e.g. "2-EUR") only ever appear under
// the "Foreign currencies" bucket with a CurrencyId set — reconstructed
// display convention: show "{CurrencyId}-{CurrencyCode}" for any row that
// has a CurrencyId, otherwise fall back to the plain Type label above.
function drawerCountTypeLabel(row, currencies) {
  if (row.CurrencyId != null) {
    const cur = (currencies || []).find((c) => c.Id === row.CurrencyId);
    return `${row.CurrencyId}-${cur ? cur.Code : '?'}`;
  }
  return DRAWER_COUNT_TYPE_LABELS[Number(row.CountType)] ?? `#${row.CountType}`;
}

function boolFromDouble(v) {
  return Number(v) === 1;
}

function currencyLabel(items, id) {
  if (id === null || id === undefined || id === '') return '—';
  const it = (items || []).find((x) => x.Id === Number(id));
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter((v) => v !== null && v !== undefined && v !== '').join(' — ') || `#${id}`;
}

function articleLabel(items, id) {
  if (id === null || id === undefined || id === '') return '—';
  const it = (items || []).find((x) => x.Id === Number(id));
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter((v) => v !== null && v !== undefined && v !== '').join(' — ') || `#${id}`;
}

// "Drawer count tolerance check" grid — Type/Currency identify the row (not
// edited in place, since they're the row's own identity), Enabled/Warning/
// Error are the actual per-row settings, editable in place. Add/remove is
// offered too (the manual isn't explicit that this is a fixed, un-editable
// row set — offering add/remove is a superset of capability either way);
// if the real Admin turns out to only ever show a fixed seeded set of rows
// per shop, hide the Add row / remove button here rather than removing the
// whole grid.
function DrawerCountToleranceGrid({ shopId, rows, currencies, proxyCall, onRefresh }) {
  const [addType, setAddType] = useState(DRAWER_COUNT_TYPE_OPTIONS[0][0]);
  const [addCurrencyId, setAddCurrencyId] = useState('');
  const [addWarning, setAddWarning] = useState('0');
  const [addError, setAddError] = useState('0');
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [editingId, setEditingId] = useState(null);
  const [editEnabled, setEditEnabled] = useState(false);
  const [editWarning, setEditWarning] = useState('0');
  const [editError, setEditError] = useState('0');

  const mine = (rows || []).filter((r) => r.ShopId === shopId);

  function startEdit(row) {
    setEditingId(row.Id);
    setEditEnabled(boolFromDouble(row.Enabled));
    setEditWarning(row.WarningTolerance == null ? '0' : String(row.WarningTolerance));
    setEditError(row.ErrorTolerance == null ? '0' : String(row.ErrorTolerance));
    setStatus({ text: '', cls: '' });
  }
  function cancelEdit() {
    setEditingId(null);
  }
  async function handleSaveEdit(row) {
    setStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, DRAWER_COUNT_TOLERANCES_PATH, row.Id, {
      Enabled: editEnabled ? 1 : 0,
      WarningTolerance: Number(editWarning) || 0,
      ErrorTolerance: Number(editError) || 0,
    });
    if (result.ok) {
      await onRefresh();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  async function handleAdd() {
    setStatus({ text: 'Adding…', cls: '' });
    const body = {
      ShopId: shopId,
      CountType: Number(addType),
      Enabled: 1,
      WarningTolerance: Number(addWarning) || 0,
      ErrorTolerance: Number(addError) || 0,
    };
    if (addCurrencyId) body.CurrencyId = Number(addCurrencyId);
    const result = await createKumoEntity(proxyCall, DRAWER_COUNT_TOLERANCES_PATH, body);
    if (result.ok) {
      await onRefresh();
      setAddCurrencyId('');
      setAddWarning('0');
      setAddError('0');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, DRAWER_COUNT_TOLERANCES_PATH, row.Id);
    if (result.ok) {
      await onRefresh();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div className="location-group">
      <div className="location-group-header">Drawer count tolerance check</div>
      <p className="desc" style={{ margin: '4px 0' }}>
        Per-type thresholds controlling the "Drawer count tolerance check" pop-up FrontEnd shows when a final
        drawer count differs from the calculated total by more than the threshold below.
        <strong> Type/Currency reconstruction is unconfirmed</strong> — see the code comment in
        ShopDrawerCountsTab.jsx.
      </p>
      {mine.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No tolerance rows configured for this shop yet.</p>
      ) : (
        <table className="summary-table" style={{ marginTop: 6 }}>
          <thead><tr><th>Type</th><th>Enabled</th><th>Warning</th><th>Error</th><th /></tr></thead>
          <tbody>
            {mine.map((row) => {
              const isEditing = editingId === row.Id;
              if (!isEditing) {
                return (
                  <tr key={row.Id}>
                    <td>{drawerCountTypeLabel(row, currencies)}</td>
                    <td>{boolFromDouble(row.Enabled) ? '✓' : '—'}</td>
                    <td>{row.WarningTolerance ?? '—'}</td>
                    <td>{row.ErrorTolerance ?? '—'}</td>
                    <td>
                      <button className="edit-pencil" title="Edit this row" onClick={() => startEdit(row)}>✎</button>
                      <button className="remove-x" title="Remove this row" onClick={() => handleRemove(row)}>×</button>
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={row.Id}>
                  <td>{drawerCountTypeLabel(row, currencies)}</td>
                  <td><input type="checkbox" checked={editEnabled} onChange={(e) => setEditEnabled(e.target.checked)} /></td>
                  <td><input type="number" step="0.01" style={{ width: 90 }} value={editWarning} onChange={(e) => setEditWarning(e.target.value)} /></td>
                  <td><input type="number" step="0.01" style={{ width: 90 }} value={editError} onChange={(e) => setEditError(e.target.value)} /></td>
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
        <select value={addType} onChange={(e) => setAddType(e.target.value)}>
          {DRAWER_COUNT_TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select value={addCurrencyId} onChange={(e) => setAddCurrencyId(e.target.value)}>
          <option value="">(no specific currency)</option>
          {currencies.map((c) => <option key={c.Id} value={c.Id}>{currencyLabel(currencies, c.Id)}</option>)}
        </select>
        <span>Warning</span>
        <input type="number" step="0.01" style={{ width: 90 }} value={addWarning} onChange={(e) => setAddWarning(e.target.value)} />
        <span>Error</span>
        <input type="number" step="0.01" style={{ width: 90 }} value={addError} onChange={(e) => setAddError(e.target.value)} />
        <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// "Drawer Warnings" grid — `ShopDrawerWarnings { Id, ConcurrencyCode,
// ShopId, CounterType, CurrencyId, WarningAmount }`, confirmed real from
// kumo_api_reference_full_v2.md, and genuinely empty-by-default (the
// screenshot shows "Record 0 of 0") — a plain user-populated child grid,
// no ambiguity about add/remove here the way the tolerance grid above has.
// `CounterType` is a bare unconstrained int32 (unlike its
// DrawerCountTolerances cousin, which is enum-shaped) — the manual is
// explicit this dropdown lists real rows "contained in the related table"
// at ADMIN > Sale items > Payments, so this is treated as `Payments.Id`
// rather than the small fixed CountType enum above. Flagged as inferred
// (not FK-annotated in the swagger reference) but well-grounded in the
// manual's own text.
function DrawerWarningsGrid({ shopId, rows, payments, currencies, proxyCall, onRefresh }) {
  const [addPaymentId, setAddPaymentId] = useState('');
  const [addCurrencyId, setAddCurrencyId] = useState('');
  const [addAmount, setAddAmount] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [editingId, setEditingId] = useState(null);
  const [editPaymentId, setEditPaymentId] = useState('');
  const [editCurrencyId, setEditCurrencyId] = useState('');
  const [editAmount, setEditAmount] = useState('');

  const mine = (rows || []).filter((r) => r.ShopId === shopId);

  function startEdit(row) {
    setEditingId(row.Id);
    setEditPaymentId(row.CounterType == null ? '' : String(row.CounterType));
    setEditCurrencyId(row.CurrencyId == null ? '' : String(row.CurrencyId));
    setEditAmount(row.WarningAmount == null ? '' : String(row.WarningAmount));
    setStatus({ text: '', cls: '' });
  }
  function cancelEdit() {
    setEditingId(null);
  }
  async function handleSaveEdit(row) {
    if (!editPaymentId) {
      setStatus({ text: 'Counter type (payment) is required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Saving…', cls: '' });
    const body = { CounterType: Number(editPaymentId), WarningAmount: Number(editAmount) || 0 };
    body.CurrencyId = editCurrencyId ? Number(editCurrencyId) : null;
    const result = await updateKumoEntity(proxyCall, SHOP_DRAWER_WARNINGS_PATH, row.Id, body);
    if (result.ok) {
      await onRefresh();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  async function handleAdd() {
    if (!addPaymentId) {
      setStatus({ text: 'Counter type (payment) is required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Adding…', cls: '' });
    const body = { ShopId: shopId, CounterType: Number(addPaymentId), WarningAmount: Number(addAmount) || 0 };
    if (addCurrencyId) body.CurrencyId = Number(addCurrencyId);
    const result = await createKumoEntity(proxyCall, SHOP_DRAWER_WARNINGS_PATH, body);
    if (result.ok) {
      await onRefresh();
      setAddPaymentId('');
      setAddCurrencyId('');
      setAddAmount('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SHOP_DRAWER_WARNINGS_PATH, row.Id);
    if (result.ok) {
      await onRefresh();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div className="location-group" style={{ marginTop: 12 }}>
      <div className="location-group-header">Drawer Warnings</div>
      <p className="desc" style={{ margin: '4px 0' }}>
        Once a payment type's counted total in the drawer count exceeds the threshold below, FrontEnd asks the
        operator to make a withdrawal.
      </p>
      {mine.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No drawer warnings configured for this shop yet.</p>
      ) : (
        <table className="summary-table" style={{ marginTop: 6 }}>
          <thead><tr><th>Counter type</th><th>Currency</th><th>Warning amount</th><th /></tr></thead>
          <tbody>
            {mine.map((row) => {
              const isEditing = editingId === row.Id;
              if (!isEditing) {
                return (
                  <tr key={row.Id}>
                    <td>{currencyLabel(payments, row.CounterType)}</td>
                    <td>{row.CurrencyId != null ? currencyLabel(currencies, row.CurrencyId) : '—'}</td>
                    <td>{row.WarningAmount ?? '—'}</td>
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
                    <select value={editPaymentId} onChange={(e) => setEditPaymentId(e.target.value)}>
                      <option value="">Counter type…</option>
                      {payments.map((p) => <option key={p.Id} value={p.Id}>{currencyLabel(payments, p.Id)}</option>)}
                    </select>
                  </td>
                  <td>
                    <select value={editCurrencyId} onChange={(e) => setEditCurrencyId(e.target.value)}>
                      <option value="">(any)</option>
                      {currencies.map((c) => <option key={c.Id} value={c.Id}>{currencyLabel(currencies, c.Id)}</option>)}
                    </select>
                  </td>
                  <td><input type="number" step="0.01" style={{ width: 100 }} value={editAmount} onChange={(e) => setEditAmount(e.target.value)} /></td>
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
        <select value={addPaymentId} onChange={(e) => setAddPaymentId(e.target.value)}>
          <option value="">Counter type (payment)…</option>
          {payments.map((p) => <option key={p.Id} value={p.Id}>{currencyLabel(payments, p.Id)}</option>)}
        </select>
        <select value={addCurrencyId} onChange={(e) => setAddCurrencyId(e.target.value)}>
          <option value="">(any currency)</option>
          {currencies.map((c) => <option key={c.Id} value={c.Id}>{currencyLabel(currencies, c.Id)}</option>)}
        </select>
        <span>Warning amount</span>
        <input type="number" step="0.01" style={{ width: 100 }} value={addAmount} onChange={(e) => setAddAmount(e.target.value)} />
        <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

export default function ShopDrawerCountsTab({ proxyCall, shopId }) {
  const [shop, setShop] = useState(null);
  const [articles, setArticles] = useState([]);
  const [popupLayers, setPopupLayers] = useState([]);
  const [printoutTemplates, setPrintoutTemplates] = useState([]);
  const [currencies, setCurrencies] = useState([]);
  const [payments, setPayments] = useState([]);
  const [tolerances, setTolerances] = useState([]);
  const [warnings, setWarnings] = useState([]);
  // Every Shop, fetched read-only purely so discoverUsedTypes() above can
  // scan the whole installation's existing TipArticleId/
  // DrawerCountTemplateId/DrawerJournalTemplateId assignments — see the
  // comment on that function for why this replaces a hardcoded enum guess.
  const [allShops, setAllShops] = useState([]);
  const [loaded, setLoaded] = useState(false);

  // Local form state, seeded from the loaded Shop record — same idea as
  // SystemParametersPage.jsx's singleton-record editor. Cover charge is
  // handled via a local-only radio ("none"/"fixedArticle"/"selectionPopup")
  // that decides which of CoverArticleId/CoverPopupId gets sent (and which
  // gets nulled out), matching the real Admin screen's mutually-exclusive
  // radio-button pair shown in the screenshot.
  const [coverChargeMode, setCoverChargeMode] = useState('none');
  const [coverArticleId, setCoverArticleId] = useState('');
  const [coverPopupId, setCoverPopupId] = useState('');
  const [serviceType, setServiceType] = useState('0');
  const [tipArticleId, setTipArticleId] = useState('');
  const [drawerCreditcardsDetails, setDrawerCreditcardsDetails] = useState(false);
  const [drawerChequesDetails, setDrawerChequesDetails] = useState(false);
  const [drawerFilterPayments, setDrawerFilterPayments] = useState(false);
  const [initialDrawerCountMandatory, setInitialDrawerCountMandatory] = useState(false);
  const [finalDrawerCountMandatory, setFinalDrawerCountMandatory] = useState(false);
  const [drawerExcludeNodrawerart, setDrawerExcludeNodrawerart] = useState(false);
  const [excludeOpenDrwCtrl, setExcludeOpenDrwCtrl] = useState(false);
  const [drawerCountTemplateId, setDrawerCountTemplateId] = useState('');
  const [drawerJournalTemplateId, setDrawerJournalTemplateId] = useState('');
  const [drawerCashMode, setDrawerCashMode] = useState('0');
  const [drawerCountRetries, setDrawerCountRetries] = useState('');
  const [maxCashDifference, setMaxCashDifference] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setShop(s);
    setCoverChargeMode(s.CoverArticleId != null ? 'fixedArticle' : s.CoverPopupId != null ? 'selectionPopup' : 'none');
    setCoverArticleId(s.CoverArticleId == null ? '' : String(s.CoverArticleId));
    setCoverPopupId(s.CoverPopupId == null ? '' : String(s.CoverPopupId));
    setServiceType(String(s.ServiceType ?? '0'));
    setTipArticleId(s.TipArticleId == null ? '' : String(s.TipArticleId));
    setDrawerCreditcardsDetails(!!s.DrawerCreditcardsDetails);
    setDrawerChequesDetails(!!s.DrawerChequesDetails);
    setDrawerFilterPayments(!!s.DrawerFilterPayments);
    setInitialDrawerCountMandatory(!!s.InitialDrawerCountMandatory);
    setFinalDrawerCountMandatory(!!s.FinalDrawerCountMandatory);
    setDrawerExcludeNodrawerart(Number(s.DrawerExcludeNodrawerart) === 1);
    setExcludeOpenDrwCtrl(!!s.ExcludeOpenDrwCtrl);
    setDrawerCountTemplateId(s.DrawerCountTemplateId == null ? '' : String(s.DrawerCountTemplateId));
    setDrawerJournalTemplateId(s.DrawerJournalTemplateId == null ? '' : String(s.DrawerJournalTemplateId));
    setDrawerCashMode(String(s.DrawerCashMode ?? '0'));
    setDrawerCountRetries(s.DrawerCountRetries == null ? '' : String(s.DrawerCountRetries));
    setMaxCashDifference(s.MaxCashDifference == null ? '' : String(s.MaxCashDifference));
  }
  async function loadArticles() {
    const result = await fetchKumoEntities(proxyCall, ARTICLES_PATH);
    if (result.ok && Array.isArray(result.data)) setArticles(result.data);
  }
  async function loadPopupLayers() {
    const result = await fetchKumoEntities(proxyCall, POPUP_LAYERS_PATH);
    if (result.ok && Array.isArray(result.data)) setPopupLayers(result.data);
  }
  async function loadPrintoutTemplates() {
    const result = await fetchKumoEntities(proxyCall, PRINTOUT_TEMPLATES_PATH);
    if (result.ok && Array.isArray(result.data)) setPrintoutTemplates(result.data);
  }
  async function loadCurrencies() {
    const result = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
    if (result.ok && Array.isArray(result.data)) setCurrencies(result.data);
  }
  async function loadPayments() {
    const result = await fetchKumoEntities(proxyCall, PAYMENTS_PATH);
    if (result.ok && Array.isArray(result.data)) setPayments(result.data);
  }
  async function loadTolerances() {
    const result = await fetchKumoEntities(proxyCall, DRAWER_COUNT_TOLERANCES_PATH);
    if (result.ok && Array.isArray(result.data)) setTolerances(result.data);
  }
  async function loadWarnings() {
    const result = await fetchKumoEntities(proxyCall, SHOP_DRAWER_WARNINGS_PATH);
    if (result.ok && Array.isArray(result.data)) setWarnings(result.data);
  }
  async function loadAllShops() {
    const result = await fetchKumoEntities(proxyCall, SHOPS_PATH);
    if (result.ok && Array.isArray(result.data)) setAllShops(result.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([
      loadShop(), loadArticles(), loadPopupLayers(), loadPrintoutTemplates(),
      loadCurrencies(), loadPayments(), loadTolerances(), loadWarnings(), loadAllShops(),
    ]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure drawer counts and
        services.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Articles / Popup layers / Templates / Currencies / Payments / Shops…</p>;

  // Tip article dropdown — filtered to whichever ArticleType(s) are already
  // in live use as a Tip article somewhere in this installation (see
  // discoverUsedTypes() above for why this isn't a hardcoded enum number).
  // If literally no Shop anywhere has a TipArticleId set yet, there's no
  // live signal to filter by — fall back to every Valid article rather than
  // guessing. Either way, the shop's own currently-saved TipArticleId is
  // always kept visible even if it falls outside the derived filter, so the
  // dropdown never silently shows a blank/wrong selection for an
  // already-saved value.
  const tipArticleTypes = discoverUsedTypes(allShops, articles, 'TipArticleId', 'ArticleType');
  const tipArticleOptions = tipArticleTypes.size > 0
    ? articles.filter((a) => tipArticleTypes.has(a.ArticleType) && a.IsValid)
    : articles.filter((a) => a.IsValid);
  if (tipArticleId && !tipArticleOptions.some((a) => String(a.Id) === tipArticleId)) {
    const current = articles.find((a) => String(a.Id) === tipArticleId);
    if (current) tipArticleOptions.push(current);
  }

  // Same live-discovery + "keep the current value visible" treatment for
  // the two template dropdowns, each scanning a different Shops field.
  const drawerCountTemplateTypes = discoverUsedTypes(allShops, printoutTemplates, 'DrawerCountTemplateId', 'TemplateType');
  const drawerCountTemplateOptions = drawerCountTemplateTypes.size > 0
    ? printoutTemplates.filter((t) => drawerCountTemplateTypes.has(t.TemplateType))
    : printoutTemplates;
  if (drawerCountTemplateId && !drawerCountTemplateOptions.some((t) => String(t.Id) === drawerCountTemplateId)) {
    const current = printoutTemplates.find((t) => String(t.Id) === drawerCountTemplateId);
    if (current) drawerCountTemplateOptions.push(current);
  }
  const drawerJournalTemplateTypes = discoverUsedTypes(allShops, printoutTemplates, 'DrawerJournalTemplateId', 'TemplateType');
  const drawerJournalTemplateOptions = drawerJournalTemplateTypes.size > 0
    ? printoutTemplates.filter((t) => drawerJournalTemplateTypes.has(t.TemplateType))
    : printoutTemplates;
  if (drawerJournalTemplateId && !drawerJournalTemplateOptions.some((t) => String(t.Id) === drawerJournalTemplateId)) {
    const current = printoutTemplates.find((t) => String(t.Id) === drawerJournalTemplateId);
    if (current) drawerJournalTemplateOptions.push(current);
  }

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      CoverArticleId: coverChargeMode === 'fixedArticle' && coverArticleId ? Number(coverArticleId) : null,
      CoverPopupId: coverChargeMode === 'selectionPopup' && coverPopupId ? Number(coverPopupId) : null,
      ServiceType: Number(serviceType),
      TipArticleId: tipArticleId ? Number(tipArticleId) : null,
      DrawerCreditcardsDetails: drawerCreditcardsDetails,
      DrawerChequesDetails: drawerChequesDetails,
      DrawerFilterPayments: drawerFilterPayments,
      InitialDrawerCountMandatory: initialDrawerCountMandatory,
      FinalDrawerCountMandatory: finalDrawerCountMandatory,
      DrawerExcludeNodrawerart: drawerExcludeNodrawerart ? 1 : 0,
      ExcludeOpenDrwCtrl: excludeOpenDrwCtrl,
      DrawerCountTemplateId: drawerCountTemplateId ? Number(drawerCountTemplateId) : null,
      DrawerJournalTemplateId: drawerJournalTemplateId ? Number(drawerJournalTemplateId) : null,
      DrawerCashMode: Number(drawerCashMode),
      DrawerCountRetries: drawerCountRetries === '' ? null : Number(drawerCountRetries),
      MaxCashDifference: maxCashDifference === '' ? null : Number(maxCashDifference),
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, body);
    if (result.ok) {
      setShop((prev) => ({ ...prev, ...body }));
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against a real Admin screenshot ("Drawer counts and services" tab) and against
        kumo_api_reference_full_v2.md's own field list for the <code>Shops</code> entity — every scalar field
        below is a real, confirmed <code>Shops</code> column. The two grids at the bottom (Drawer count
        tolerance check / Drawer Warnings) are real child entities too (<code>DrawerCountTolerances</code> /
        <code>ShopDrawerWarnings</code>), but their exact Type/Currency semantics are a flagged, unconfirmed
        reconstruction — see the code comments in ShopDrawerCountsTab.jsx before trusting the "Type" column
        literally.
      </p>

      <div className="location-group">
        <div className="location-group-header">Cover charge</div>
        <div className="list-row" style={{ background: '#fff' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="radio" name="coverChargeMode" checked={coverChargeMode === 'none'} onChange={() => setCoverChargeMode('none')} />
            <span>None</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="radio" name="coverChargeMode" checked={coverChargeMode === 'fixedArticle'} onChange={() => setCoverChargeMode('fixedArticle')} />
            <span>Fixed article</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="radio" name="coverChargeMode" checked={coverChargeMode === 'selectionPopup'} onChange={() => setCoverChargeMode('selectionPopup')} />
            <span>Selection popup</span>
          </label>
        </div>
        {coverChargeMode === 'fixedArticle' && (
          <div className="list-row" style={{ marginTop: 6, background: '#fff' }}>
            <select className="grow" value={coverArticleId} onChange={(e) => setCoverArticleId(e.target.value)}>
              <option value="">— select article —</option>
              {articles.map((a) => <option key={a.Id} value={a.Id}>{articleLabel(articles, a.Id)}</option>)}
            </select>
          </div>
        )}
        {coverChargeMode === 'selectionPopup' && (
          <div className="list-row" style={{ marginTop: 6, background: '#fff' }}>
            <select className="grow" value={coverPopupId} onChange={(e) => setCoverPopupId(e.target.value)}>
              <option value="">— select popup layer —</option>
              {popupLayers.map((p) => <option key={p.Id} value={p.Id}>{articleLabel(popupLayers, p.Id)}</option>)}
            </select>
          </div>
        )}
        <p className="desc" style={{ margin: '6px 0 0' }}>
          The article sold automatically as a "Cover charge" — either a fixed Article, or picked by the
          operator from a Popup layer. Can be overridden per-Hall (Admin › Outlets › Halls) — not covered here.
        </p>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label>Service type</label>
          <select value={serviceType} onChange={(e) => setServiceType(e.target.value)}>
            {SERVICE_TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Tip article</label>
          <select value={tipArticleId} onChange={(e) => setTipArticleId(e.target.value)}>
            <option value="">None</option>
            {tipArticleOptions.map((a) => <option key={a.Id} value={a.Id}>{articleLabel(articles, a.Id)}</option>)}
          </select>
          <p className="desc" style={{ margin: '2px 0 0' }}>
            Filtered to Valid Articles of whichever type is already used as a Tip article somewhere in this
            installation (derived live from existing Shops — no hardcoded ArticleType number).
          </p>
        </div>
      </div>

      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">Drawer count parameters</div>
        <label className="checkbox-line">
          <input type="checkbox" checked={drawerCreditcardsDetails} onChange={(e) => setDrawerCreditcardsDetails(e.target.checked)} />
          <span>Drawer count credit cards details (mandatory detailed inclusion, vs. one summarized "Credit card" line)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={drawerChequesDetails} onChange={(e) => setDrawerChequesDetails(e.target.checked)} />
          <span>Drawer count cheques details (mandatory detailed inclusion, vs. one summarized "Cheques" line)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={drawerFilterPayments} onChange={(e) => setDrawerFilterPayments(e.target.checked)} />
          <span>Drawer count filter unused payments (only show payment types actually used on the tills)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={initialDrawerCountMandatory} onChange={(e) => setInitialDrawerCountMandatory(e.target.checked)} />
          <span>Initial drawer count mandatory (forces the till-fund count at first login of the shift)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={finalDrawerCountMandatory} onChange={(e) => setFinalDrawerCountMandatory(e.target.checked)} />
          <span>Final drawer count mandatory (forces the count at the end-of-shift closing)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={drawerExcludeNodrawerart} onChange={(e) => setDrawerExcludeNodrawerart(e.target.checked)} />
          <span>Deduct "No drawer, no turnover" articles from cash total</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={excludeOpenDrwCtrl} onChange={(e) => setExcludeOpenDrwCtrl(e.target.checked)} />
          <span>Exclude open drawer control on primary shift closing</span>
        </label>

        <div className="row" style={{ marginTop: 10 }}>
          <div>
            <label className="opt">Drawer count template</label>
            <select value={drawerCountTemplateId} onChange={(e) => setDrawerCountTemplateId(e.target.value)}>
              <option value="">None</option>
              {drawerCountTemplateOptions.map((t) => <option key={t.Id} value={t.Id}>{articleLabel(printoutTemplates, t.Id)}</option>)}
            </select>
          </div>
          <div>
            <label className="opt">Drawer count Journal template</label>
            <select value={drawerJournalTemplateId} onChange={(e) => setDrawerJournalTemplateId(e.target.value)}>
              <option value="">None</option>
              {drawerJournalTemplateOptions.map((t) => <option key={t.Id} value={t.Id}>{articleLabel(printoutTemplates, t.Id)}</option>)}
            </select>
          </div>
        </div>
        <p className="desc" style={{ margin: '2px 0 0' }}>
          Each dropdown is filtered to whichever <code>PrintoutTemplates</code> "type" is already used for
          that exact purpose somewhere in this installation (derived live from existing Shops — no
          hardcoded <code>TemplateType</code> number; falls back to the full list if nothing's been
          assigned anywhere yet).
        </p>

        <div className="row" style={{ marginTop: 10 }}>
          <div>
            <label className="opt">Cash input mode</label>
            <select value={drawerCashMode} onChange={(e) => setDrawerCashMode(e.target.value)}>
              {CASH_MODE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className="opt">Drawer count retries</label>
            <input type="number" min={-99} max={99} value={drawerCountRetries} onChange={(e) => setDrawerCountRetries(e.target.value)} />
          </div>
          <div>
            <label className="opt">Maximum cash difference</label>
            <input type="number" step="0.01" value={maxCashDifference} onChange={(e) => setMaxCashDifference(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>

      <DrawerCountToleranceGrid
        shopId={shopId} rows={tolerances} currencies={currencies}
        proxyCall={proxyCall} onRefresh={loadTolerances}
      />
      <DrawerWarningsGrid
        shopId={shopId} rows={warnings} payments={payments} currencies={currencies}
        proxyCall={proxyCall} onRefresh={loadWarnings}
      />
    </div>
  );
}

// Named exports so `ShopDrawerContentCheckTab.jsx` (the real Admin's separate
// "Drawer content check" tab, which shows this SAME `DrawerCountTolerances`
// grid alongside its own Drawer-check-specific fields) can reuse this exact
// grid component instead of re-implementing tolerance-row editing a second
// time against the same entity — single source of truth for this grid.
export { DrawerCountToleranceGrid, DRAWER_COUNT_TOLERANCES_PATH, CURRENCIES_PATH };
