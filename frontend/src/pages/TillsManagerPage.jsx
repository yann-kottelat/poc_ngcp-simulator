import { Fragment, useEffect, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
} from '../api.js';
import { describeError, isDuplicateKeyViolation } from '../lib/loungeActions.js';
import { TILL_FIXED_DEFAULTS } from '../constants.js';

// Added 2026-08-28, per explicit request ("Please add a tab to manage the tills") — a follow-up to two
// earlier questions this session about where a tcPOS Shop's till template lives. Short version of that
// answer, restated here: a till template is NOT a Shop-level setting at all — it's set per-Till
// (`Tills.TillTemplateId`, FK → `TillTemplates`), and until this page there was nowhere in this app to
// create or edit a Till, only a read-only fetch of the existing ones (`ShopLicensedModulesTab.jsx`, for
// the per-till licensed-modules grid). This page is the first place a Till can actually be created,
// edited, or deleted.
//
// Same "start from the parent" shape as `ShopsManagerPage.jsx` (which starts from a Location) — pick a
// Shop below, then add/edit the Till(s) attached to it. No Archive concept here: tcPOS's own `Enabled`
// flag on a Till already serves exactly that purpose in the real Admin screen (an unticked till is kept
// but inactive), so it's just a normal editable field rather than a second, app-local archive layer.
//
// Deliberate scope boundary, same reasoning as ShopsManagerPage.jsx's own field-set narrowing: `Tills`
// has 126 fields across the real Admin screen's ~9 tabs (Main definitions, Amounts and flags, Other
// parameters, Printer parameters, Extra printer parameters, Table service, Events and custom, Template
// scheduling, QR Code Setup). Only the handful of fields an admin actually asked about this session are
// exposed here: Code, Description, Enabled, Till type, Till template, and Default pricelevel. Every other
// required field is silently sent via TILL_FIXED_DEFAULTS (constants.js) so Create still succeeds —
// see that constant's own header comment for exactly where each value came from (the live schema dump's
// own column DEFAULTs, not guesses) and what was deliberately left out.
const TILLS_PATH = '/api/erp/1.0/Tills';
const SHOPS_PATH = '/api/erp/1.0/Shops';
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
const TILL_TEMPLATES_PATH = '/api/erp/1.0/TillTemplates';
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';

// `dbo.tills.code` has its own DB CHECK constraint, `ck_tills_code` — confirmed directly against the live
// SQL Server schema dump: `CHECK ((NOT [code] like '%[^a-zA-Z0-9_/-]%'))`, byte-identical to
// `ck_locations_code` (LocationsManagerPage.jsx) and `ck_shops_code` (ShopsManagerPage.jsx). This also
// retroactively confirms `ck_shops_code`'s regex — added 2026-08-28 as an inferred guess-by-analogy
// (ShopsManagerPage.jsx round, one question ago) — was exactly right, now checked against the schema
// dump directly rather than inferred from an error message alone.
const TILL_CODE_PATTERN = /^[A-Za-z0-9_/-]+$/;
const TILL_CODE_HINT = 'Letters, digits, "_", "/", and "-" only — no spaces (tcPOS\'s own ck_tills_code constraint, confirmed against the live schema dump).';
function tillCodeError(code) {
  if (!code) return 'Code is required.';
  if (!TILL_CODE_PATTERN.test(code)) return `Invalid Code "${code}" — ${TILL_CODE_HINT}`;
  return null;
}

// `TillType` is documented in the Kumo API reference as `enum (1,2,3,4,5,6,7,9,11,12,13)` — unlike most
// other Till fields touched in this app, there is NO matching DB CHECK constraint on `till_type` in the
// live schema dump, so this list is only as trustworthy as the API reference itself, not independently
// confirmed to be exhaustive. The TCPOS.net User Manual (ADMIN > Outlets > Tills > Insert) shows these as
// 8 NAMED categories — Touch Screen, Handheld, Card Loader, Kitchen Monitor, Vending Machine, Info
// Terminal, Virtual Till, Self Ordering — but never prints the underlying numbers next to the names, so
// which of these values maps to which name is NOT known here. Rather than guess a name-to-number pairing
// (and risk silently mislabeling a till), the field itself is a plain free-entry number (see
// `TillFormFields` below) — originally this was a `<select>` restricted to just this list, which turned
// out to be the wrong call: it blocked entering any value this list might be missing (it's undocumented
// whether it's exhaustive) and, per explicit feedback ("Please let me set the till type"), got in the way
// more than it helped. Kept here only as the hint text's "known-documented values" reference, not as an
// enforced allow-list.
const TILL_TYPE_KNOWN_VALUES = [1, 2, 3, 4, 5, 6, 7, 9, 11, 12, 13];

function shopLabel(shops, locations, id) {
  const shop = (shops || []).find((s) => s.Id === id);
  if (!shop) return `#${id}`;
  const loc = (locations || []).find((l) => l.Id === shop.LocationId);
  const locPart = loc ? ` (${loc.Code})` : '';
  return `${shop.Code} — ${shop.Description}${locPart}`;
}

// Confirmed live 2026-08-28 (a real create 400'd with "981400-BatchPayloadValidationError" /
// "[Guid]:[System.String[]]") that `Guid` is NOT safely omittable on create despite `dbo.tills.guid`
// having its own `DEFAULT (newid())` at the DB level — TILL_FIXED_DEFAULTS' original assumption (treating
// it like `Id`, silently server-assigned) was wrong. Kumo's batch-insert validation layer requires a
// value for it regardless of the DB default underneath. Generated fresh per Till here (a constant default
// would collide across every Till created without a page reload) rather than added to TILL_FIXED_DEFAULTS
// itself. `crypto.randomUUID()` needs a secure context (https, or localhost) — falls back to a
// non-cryptographic v4-shaped generator otherwise; either way this is just an identifier, not a security
// token, so the fallback's weaker randomness doesn't matter here.
function generateGuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function tillTemplateLabel(tillTemplates, id) {
  if (id == null) return '— None —';
  const it = (tillTemplates || []).find((t) => t.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

function pricelevelLabel(pricelevels, id) {
  if (id == null) return '— None —';
  const it = (pricelevels || []).find((p) => p.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

function formFromRow(row) {
  return {
    Code: row.Code ?? '',
    Description: row.Description ?? '',
    Enabled: row.Enabled !== false,
    TillType: row.TillType != null ? String(row.TillType) : String(TILL_TYPE_KNOWN_VALUES[0]),
    TillTemplateId: row.TillTemplateId != null ? String(row.TillTemplateId) : '',
    DefaultPricelevelId: row.DefaultPricelevelId != null ? String(row.DefaultPricelevelId) : '',
  };
}

const BLANK_FORM = {
  Code: '', Description: '', Enabled: true, TillType: String(TILL_TYPE_KNOWN_VALUES[0]), TillTemplateId: '', DefaultPricelevelId: '',
};

// Defined at module scope (NOT inside TillsManagerPage's own body) — a component defined inside a parent
// function component gets a brand-new function identity on every parent re-render, so React treats it as
// a different component type each time and remounts its whole DOM subtree, including every <input> in it.
// That's exactly what caused the Code field to drop focus after every single keystroke (each keystroke
// calls setCreateForm/setEditForm, which re-renders TillsManagerPage, which used to redefine
// TillFormFields fresh, remounting the input out from under the cursor) — fixed 2026-08-28 by hoisting
// this out to a stable, module-level function and passing tillTemplates/pricelevels in as props instead
// of closing over them.
function TillFormFields({ form, setField, tillTemplates, pricelevels }) {
  return (
    <>
      <div className="row">
        <div>
          <label>Code</label>
          <input type="text" maxLength={20} placeholder="TILL-01" title={TILL_CODE_HINT} value={form.Code} onChange={(e) => setField('Code', e.target.value)} />
        </div>
        <div>
          <label>Description</label>
          <input type="text" maxLength={40} placeholder="Front bar till" value={form.Description} onChange={(e) => setField('Description', e.target.value)} />
        </div>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>{TILL_CODE_HINT}</p>
      <label className="checkbox-line">
        <input type="checkbox" checked={form.Enabled} onChange={(e) => setField('Enabled', e.target.checked)} />
        <span>Enabled (unticked = kept but inactive — tcPOS's own equivalent of archiving a Till)</span>
      </label>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label>Till type (raw value)</label>
          <input
            type="number"
            min={-99}
            max={99}
            step={1}
            value={form.TillType}
            onChange={(e) => setField('TillType', e.target.value)}
          />
        </div>
        <div>
          <label className="opt">Till template</label>
          <select value={form.TillTemplateId} onChange={(e) => setField('TillTemplateId', e.target.value)}>
            <option value="">— None —</option>
            {tillTemplates.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((t) => (
              <option key={t.Id} value={t.Id}>{tillTemplateLabel(tillTemplates, t.Id)}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="opt">Default pricelevel</label>
          <select value={form.DefaultPricelevelId} onChange={(e) => setField('DefaultPricelevelId', e.target.value)}>
            <option value="">— None —</option>
            {pricelevels.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((p) => (
              <option key={p.Id} value={p.Id}>{pricelevelLabel(pricelevels, p.Id)}</option>
            ))}
          </select>
        </div>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        <strong>Till type</strong> is a required raw number, not confirmed to be named-mapped here — tcPOS's
        own Admin screen (ADMIN &gt; Outlets &gt; Tills &gt; Insert) shows these 8 named categories instead
        of raw numbers: Touch Screen, Handheld, Card Loader, Kitchen Monitor, Vending Machine, Info Terminal,
        Virtual Till, Self Ordering. The Kumo API reference documents 1, 2, 3, 4, 5, 6, 7, 9, 11, 12, and 13
        as valid values (not confirmed to be an exhaustive list) but doesn't say which number is which name.
        If you need a specific one, create/edit a till of that type directly in tcPOS first, note the number
        it saves (visible via "Refresh list" below), then reuse that number here. "Till template" is the
        field this whole tab exists for — it's the FK into "Manage Till templates" (ADMIN &gt; Outlets &gt;
        Till templates in the real Admin screen; not yet its own tab in this app).
      </p>
    </>
  );
}

export default function TillsManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [shops, setShops] = useState([]);
  const [locations, setLocations] = useState([]);
  const [tillTemplates, setTillTemplates] = useState([]);
  const [pricelevels, setPricelevels] = useState([]);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(BLANK_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  // "The edition must start from the shop" — same pattern as ShopsManagerPage.jsx starting from a
  // Location: nothing below is shown until a Shop is picked here.
  const [selectedShopId, setSelectedShopId] = useState(null);
  const [shopSearch, setShopSearch] = useState('');

  const selectedShop = shops.find((s) => s.Id === selectedShopId) || null;

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    setListStatus({ text: 'Loading Tills…', cls: '' });
    const [tillResult, shopResult, locResult, templatesResult, pricelevelsResult] = await Promise.all([
      fetchKumoEntities(proxyCall, TILLS_PATH),
      fetchKumoEntities(proxyCall, SHOPS_PATH),
      fetchKumoEntities(proxyCall, LOCATIONS_PATH),
      fetchKumoEntities(proxyCall, TILL_TEMPLATES_PATH),
      fetchKumoEntities(proxyCall, PRICELEVELS_PATH),
    ]);
    if (Array.isArray(shopResult?.data)) setShops(shopResult.data);
    if (Array.isArray(locResult?.data)) setLocations(locResult.data);
    if (Array.isArray(templatesResult?.data)) setTillTemplates(templatesResult.data);
    if (Array.isArray(pricelevelsResult?.data)) setPricelevels(pricelevelsResult.data);
    if (tillResult.ok && Array.isArray(tillResult.data)) {
      setItems(tillResult.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Tills — see Activity log.', cls: 'err' });
    }
  }

  useEffect(() => {
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    const shopIdNum = Number(selectedShopId);
    if (!Number.isFinite(shopIdNum)) {
      setCreateStatus({ text: 'A Shop must be selected above.', cls: 'err' });
      return;
    }
    const codeError = tillCodeError(createForm.Code);
    if (codeError) { setCreateStatus({ text: codeError, cls: 'err' }); return; }
    const body = {
      ...TILL_FIXED_DEFAULTS,
      Guid: generateGuid(),
      Code: createForm.Code,
      Description: createForm.Description,
      ShopId: shopIdNum,
      Enabled: !!createForm.Enabled,
      TillType: Number(createForm.TillType),
      TillTemplateId: createForm.TillTemplateId === '' ? undefined : Number(createForm.TillTemplateId),
      DefaultPricelevelId: createForm.DefaultPricelevelId === '' ? undefined : Number(createForm.DefaultPricelevelId),
    };
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, TILLS_PATH, body);
    if (result.ok) {
      setItems((prev) => [...(prev || []), { ...result.data, ...body }]);
      setCreateForm(BLANK_FORM);
      setShowCreateForm(false);
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below.`, cls: 'ok' });
      selectRow({ ...result.data, ...body });
    } else {
      setCreateStatus({ text: isDuplicateKeyViolation(result) ? `✘ A Till with Code "${createForm.Code}" already exists.` : `✘ ${result.status}: ${describeError(result.data)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm(formFromRow(row));
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const codeError = tillCodeError(editForm.Code);
    if (codeError) { setSaveStatus({ text: codeError, cls: 'err' }); return; }
    const body = {
      Code: editForm.Code,
      Description: editForm.Description,
      Enabled: !!editForm.Enabled,
      TillType: Number(editForm.TillType),
      TillTemplateId: editForm.TillTemplateId === '' ? null : Number(editForm.TillTemplateId),
      DefaultPricelevelId: editForm.DefaultPricelevelId === '' ? null : Number(editForm.DefaultPricelevelId),
    };
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, TILLS_PATH, row.Id, body);
    if (result.ok) {
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${describeError(result.data)}`, cls: 'err' });
    }
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Till ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, TILLS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}): ${describeError(result.data)}`, cls: 'err' },
      }));
      return;
    }
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const shopTills = selectedShopId == null ? [] : (items || []).filter((it) => it.ShopId === selectedShopId);
  const filteredShops = shops
    .filter((s) => {
      const q = shopSearch.trim().toLowerCase();
      if (!q) return true;
      return String(s.Code ?? '').toLowerCase().includes(q) || String(s.Description ?? '').toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? '')));

  return (
    <div className="card">
      <h2>Tills — manage</h2>
      <p className="desc">
        Select a Shop below, then add or edit the Till(s) attached to it — create, edit, or delete (a real
        DELETE against tcPOS). This is also where a Till's <strong>Till template</strong> gets set — a
        Shop itself has no till-template field; it's set per-Till (see "Till type / Till template" hint
        below the form).
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Tills.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Select a Shop:</p>
          <input
            type="text"
            placeholder="Search by Code or Description…"
            value={shopSearch}
            onChange={(e) => setShopSearch(e.target.value)}
            style={{ marginBottom: 10, maxWidth: 360 }}
          />
          <table className="summary-table" style={{ marginBottom: 18 }}>
            <thead><tr><th>Code</th><th>Description</th><th>Location</th><th>Tills</th><th></th></tr></thead>
            <tbody>
              {filteredShops.length === 0 ? (
                <tr><td colSpan={5}><p className="desc">No shops match "{shopSearch}".</p></td></tr>
              ) : filteredShops.map((s) => {
                const count = (items || []).filter((it) => it.ShopId === s.Id).length;
                const isSelected = selectedShopId === s.Id;
                const loc = locations.find((l) => l.Id === s.LocationId);
                return (
                  <tr
                    key={s.Id}
                    className={`clickable${isSelected ? ' selected' : ''}`}
                    onClick={() => { setSelectedShopId(s.Id); setSelectedId(null); setShowCreateForm(false); }}
                  >
                    <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{s.Code}</td>
                    <td>{s.Description}</td>
                    <td>{loc ? `${loc.Code} — ${loc.Description}` : `#${s.LocationId}`}</td>
                    <td>{count}</td>
                    <td>{isSelected && <span className="pill">selected</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {selectedShopId == null ? (
            <p className="placeholder">Select a Shop above to manage its Till(s).</p>
          ) : (
          <>
          <h3 style={{ marginBottom: 4 }}>Tills at {shopLabel(shops, locations, selectedShopId)}</h3>
          {!showCreateForm ? (
            <div className="btn-row" style={{ marginTop: 4 }}>
              <button className="btn" onClick={() => { setCreateForm(BLANK_FORM); setShowCreateForm(true); }}>+ Add till</button>
            </div>
          ) : (
          <>
          <p className="desc" style={{ marginTop: 4 }}>New till at {selectedShop?.Code}:</p>
          <TillFormFields form={createForm} setField={(key, value) => setCreateForm((f) => ({ ...f, [key]: value }))} tillTemplates={tillTemplates} pricelevels={pricelevels} />
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create till</button>
            <button className="btn muted" onClick={() => { setShowCreateForm(false); setCreateForm(BLANK_FORM); }}>Cancel</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          </>
          )}
          <p className="hint">Click a row below to open it — its fields.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadItems}>Refresh list</button>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : shopTills.length === 0 ? (
                <p className="desc">No tills at this Shop yet.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Type</th><th>Till template</th><th>Enabled</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shopTills.map((row) => {
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      return (
                        <Fragment key={row.Id}>
                          <tr className={`clickable${isSelected ? ' selected' : ''}`} onClick={() => selectRow(row)}>
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description}</td>
                            <td>{row.TillType}</td>
                            <td>{tillTemplateLabel(tillTemplates, row.TillTemplateId)}</td>
                            <td>{row.Enabled === false ? <span className="pill archived">disabled</span> : <span className="pill">enabled</span>}</td>
                            <td>
                              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                                {confirmDeleteId === row.Id ? (
                                  <>
                                    <button className="btn danger tiny" onClick={() => handleDelete(row)}>Confirm delete</button>
                                    <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                                  </>
                                ) : (
                                  <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.Id)}>Delete</button>
                                )}
                              </span>
                            </td>
                          </tr>
                          {isSelected && (
                            <tr>
                              <td colSpan={7}>
                                <div className="split-detail" style={{ margin: '8px 0 16px' }}>
                                  <TillFormFields form={editForm} setField={(key, value) => setEditForm((f) => ({ ...f, [key]: value }))} tillTemplates={tillTemplates} pricelevels={pricelevels} />
                                  <div className="btn-row">
                                    <button className="btn" onClick={() => handleSaveEdit(row)}>Save</button>
                                    <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                                  </div>
                                  {status && <p className={`status-line ${status.cls}`} style={{ marginTop: 8 }}>{status.text}</p>}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          </>
          )}
        </>
      )}
    </div>
  );
}
