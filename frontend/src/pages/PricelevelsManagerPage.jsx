import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';
import TranslationsPopup from '../components/TranslationsPopup.jsx';

const LAN_PRICELEVELS_PATH = '/api/erp/1.0/LanPricelevels';

// Admin › Sale items › Pricelevels — same generic FIELDS-driven list+detail
// shape as VatsManagerPage.jsx (`.split-layout`: compact list on the left,
// one row's detail panel on the right). Pricelevels were previously only
// ever fetched read-only elsewhere in this app (the From/To dropdowns in
// ShopScheduledConversionsTab.jsx/ShopPermanentConversionsTab.jsx) — this is
// the first place they're actually managed (create/edit/archive/delete).
//
// Field set/enum decodes are all from the manual ("Admin - Price levels -
// Definition"), cross-checked against kumo_api_reference_full_v2.md's
// `Pricelevels` schema (12 fields; 6 required: Code, Description,
// GlobalPricelevel, VisibilityCriteriaId, ApplyVat, TaxMode) — **not**
// live-confirmed against a real deployment, same "flag it and move on"
// treatment as DAY_OF_WEEK_OPTIONS in constants.js:
//   `ApplyVat` enum(0-4): manual lists exactly 5 options — [Use current],
//   [1]..[4] (uses the article's own VAT-1..VAT-4 rate) — mapped 0-4 in that
//   same order.
//   `TaxMode` enum(1-3): manual lists 4 bracketed options, but the first
//   ("Not available") is explicitly described as search-filter-only, not a
//   storable value, leaving 3 *storable* values. CORRECTED 2026-08-31 against
//   a screenshot of the real Admin dropdown (see TAX_MODE_OPTIONS below for
//   the full story) — the real order is 1 GST excluded, 2 VAT included, 3
//   "Any" (= Country default tax management), NOT the manual-prose-order
//   guess this comment used to state.
// `GroupId` (optional FK → Groups) is shown unfiltered — the manual says
// Admin filters the combo to Groups whose GroupCategory is named "Pricelevel"
// by convention, but GroupCategories are just free-text Code/Description
// records a deployment defines itself, so there's no reliable enum/flag to
// filter on; same "show the full list, no fancy filtering" choice this app
// already makes for VisibilityCriteria comboboxes elsewhere.
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const GROUPS_PATH = '/api/erp/1.0/Groups';

const APPLY_VAT_OPTIONS = [
  ['0', 'Use current'],
  ['1', 'VAT 1 (article’s own rate)'],
  ['2', 'VAT 2 (article’s own rate)'],
  ['3', 'VAT 3 (article’s own rate)'],
  ['4', 'VAT 4 (article’s own rate)'],
];

// "Not available" is what the real Admin form shows as a *placeholder* on a
// blank/new record (confirmed from a screenshot of an actual Insert-mode
// Pricelevels form) — not a storable value (the manual is explicit: "Select
// this value only when searching, to exclude this field from search
// filters"). So this stays an unpicked '' option here too, forcing an actual
// choice before create/save, same as the real form requires.
//
// CORRECTION 2026-08-31: the order below used to be 1 VAT included / 2 GST excluded / 3 Country
// default — inferred (per this file's own top-of-file comment) from the MANUAL's prose listing
// order, minus "Not available". That guess was wrong. A screenshot of the real Admin "Tax model"
// dropdown, open, shows the actual combo order top to bottom: Not available, GST Excluded, VAT
// Included, Any. Same convention as every other tcPOS enum combo confirmed live so far (Till Type,
// etc.) — the combo lists options in ascending stored-value order — so the 3 storable values are
// now: 1 GST excluded, 2 VAT included, 3 = "Any" (the real UI's own label for what the manual calls
// "Country default tax management" — kept both, real label first). This is now CONFIRMED, not a
// guess — swap it back only if a live save proves otherwise.
const TAX_MODE_OPTIONS = [
  ['', 'Not available'],
  ['1', 'GST excluded (GST management)'],
  ['2', 'VAT included (VAT management)'],
  ['3', 'Any (Country default tax management)'],
];

// Field set AND order both confirmed 1:1 against a screenshot of the real
// Admin "Pricelevels definition > Main Parameters" tab — Code, Description,
// Visibility criteria, Global pricelevel, Notes, Apply VAT, Tax model,
// Service percent, Calculated price percent, Group is the exact order and
// exact field list shown there. That's all 10 non-system fields of the
// `Pricelevels` schema (12 total minus server-managed `Id`/`ConcurrencyCode`)
// — nothing in the schema is missing from this form. The screenshot's
// "Extended search" checkbox next to Visibility criteria is deliberately
// NOT included as a field here — it's a search-panel-only widen-the-filter
// toggle, not part of the Pricelevels record itself.
const FIELDS = [
  { key: 'Code', label: 'Code', required: true, placeholder: 'MAIN', maxLength: 20 },
  { key: 'Description', label: 'Description', required: true, placeholder: 'Main price level', maxLength: 40, translatable: true },
  { key: 'VisibilityCriteriaId', label: 'Visibility criteria', type: 'select', default: 0, required: true },
  { key: 'GlobalPricelevel', label: 'Global price level (visible to every operator, ignoring visibility criteria)', type: 'checkbox', default: false },
  { key: 'Notes1', label: 'Notes', maxLength: 40 },
  { key: 'ApplyVat', label: 'Apply VAT', type: 'select', default: 0, required: true },
  { key: 'TaxMode', label: 'Tax model', type: 'select', required: true },
  { key: 'ServicePercent', label: 'Service percent', type: 'number', step: '0.001', optionalHint: 'not applied if left blank' },
  { key: 'CalculatedPricePercent', label: 'Calculated price %', type: 'number', step: '0.001', optionalHint: 'vs. main price level, if no article-level price/formula is set' },
  { key: 'GroupId', label: 'Group', type: 'select' },
];

function vcLabel(vc) {
  const parts = [vc.Code, vc.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${vc.Id}`;
}

function groupLabel(g) {
  const parts = [g.Code, g.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${g.Id}`;
}

function parseFieldValue(field, raw) {
  if (field.type === 'checkbox') return !!raw;
  if (field.type === 'number' || field.type === 'select') return raw === '' || raw === undefined ? undefined : Number(raw);
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState() {
  const state = {};
  for (const f of FIELDS) {
    if (f.type === 'checkbox') { state[f.key] = f.default ?? false; continue; }
    state[f.key] = f.default !== undefined ? String(f.default) : '';
  }
  return state;
}

function formStateFromRow(row) {
  const state = {};
  for (const f of FIELDS) {
    if (f.type === 'checkbox') { state[f.key] = !!row[f.key]; continue; }
    state[f.key] = row[f.key] !== undefined && row[f.key] !== null ? String(row[f.key]) : '';
  }
  return state;
}

function FieldInput({ field, value, onChange, options }) {
  if (field.type === 'checkbox') {
    return <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
  }
  if (field.type === 'select') {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {(options || []).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    );
  }
  return (
    <input
      type={field.type === 'number' ? 'number' : 'text'}
      step={field.step}
      maxLength={field.maxLength}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder}
    />
  );
}

export default function PricelevelsManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(() => defaultFormState());
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  // Which translatable field's popup is currently open (edit panel only —
  // there's no record Id to attach translations to in the create form yet).
  const [translateOpenField, setTranslateOpenField] = useState(null);

  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [groups, setGroups] = useState([]);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.pricelevels || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Pricelevels…', cls: '' });
    const [result, vcRes, groupsRes] = await Promise.all([
      fetchKumoEntities(proxyCall, PRICELEVELS_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, GROUPS_PATH),
    ]);
    if (myToken !== loadTokenRef.current) return;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Pricelevels — see Activity log.', cls: 'err' });
    }
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
    setGroups(groupsRes.ok && Array.isArray(groupsRes.data) ? groupsRes.data : []);
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    const body = {};
    for (const f of FIELDS) {
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = FIELDS.filter((f) => f.required && f.type !== 'checkbox' && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, PRICELEVELS_PATH, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => [...(prev || []), result.data]);
      setCreateForm(defaultFormState());
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below.`, cls: 'ok' });
      selectRow(result.data);
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setTranslateOpenField(null);
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm(formStateFromRow(row));
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = {};
    for (const f of FIELDS) {
      const parsed = parseFieldValue(f, editForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, PRICELEVELS_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('pricelevel', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Pricelevel ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, PRICELEVELS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere (e.g. a ShopPlevelConversions/PricelevelConversions/Article price record using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('pricelevel', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  // Same "0 always stays selectable" sentinel VatsManagerPage.jsx uses.
  const visibilityCriteriaOptions = [
    ...(visibilityCriteria.some((vc) => vc.Id === 0) ? [] : [['0', '0 — Default (no specific criteria)']]),
    ...visibilityCriteria.slice().sort((a, b) => a.Id - b.Id).map((vc) => [String(vc.Id), vcLabel(vc)]),
  ];
  const groupOptions = [
    ['', '— none —'],
    ...groups.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((g) => [String(g.Id), groupLabel(g)]),
  ];
  const fieldOptions = {
    VisibilityCriteriaId: visibilityCriteriaOptions,
    ApplyVat: APPLY_VAT_OPTIONS,
    TaxMode: TAX_MODE_OPTIONS,
    GroupId: groupOptions,
  };

  // `entityId` is null in the create form (nothing to attach translations to
  // until the Pricelevel is saved — same "save first" gate every other
  // per-record sub-feature in this app uses) and the real Id in the edit
  // panel, where the "文A" button becomes clickable.
  function renderFields(form, onChange, entityId) {
    return (
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {FIELDS.map((f) => (
          <div key={f.key} style={f.translatable ? { position: 'relative' } : undefined}>
            <label className={f.required ? '' : 'opt'}>{f.label}</label>
            {f.translatable ? (
              <div className="translate-field-row">
                <div>
                  <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
                </div>
                <button
                  type="button"
                  className="translate-btn"
                  title={entityId == null ? 'Save the Pricelevel first to add translations' : `Translations for ${f.label}`}
                  disabled={entityId == null}
                  onClick={() => setTranslateOpenField((prev) => (prev === f.key ? null : f.key))}
                >
                  文A
                </button>
                {entityId != null && translateOpenField === f.key && (
                  <TranslationsPopup
                    proxyCall={proxyCall}
                    lanPath={LAN_PRICELEVELS_PATH}
                    parentId={entityId}
                    fieldName={f.key}
                    baseValue={form[f.key]}
                    title={`${f.label} translations`}
                    onClose={() => setTranslateOpenField(null)}
                  />
                )}
              </div>
            ) : (
              <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
            )}
            {f.optionalHint && <p className="hint" style={{ margin: '2px 0 0' }}>{f.optionalHint}</p>}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Price levels — manage</h2>
      <p className="desc">
        Every Pricelevel in your tcPOS deployment (Admin › Sale items › Pricelevels) — create, edit, archive
        (hide from this app's own comboboxes only) or delete (a real DELETE against tcPOS). Previously only
        ever fetched read-only elsewhere in this app (the Shop conversion tabs' From/To dropdowns) — this is
        the first place Pricelevels are actually managed.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Pricelevels.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new Pricelevel:</p>
          {renderFields(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)}
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create Pricelevel</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — every field is editable from its detail panel.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadItems}>Refresh list</button>
            <label className="checkbox-line" style={{ marginTop: 0 }}>
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              <span>Show archived</span>
            </label>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : visibleItems.length === 0 ? (
                <p className="desc">No Pricelevels {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Global</th><th>Tax model</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      const taxModeLabel = (TAX_MODE_OPTIONS.find(([v]) => v === String(row.TaxMode)) || [])[1] ?? '—';
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description ?? '—'}</td>
                            <td>{row.GlobalPricelevel ? '✓' : '—'}</td>
                            <td>{taxModeLabel}</td>
                            <td>{isArchived ? <span className="pill archived">archived</span> : <span className="pill">active</span>}</td>
                            <td>
                              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                                {isArchived ? (
                                  <button className="btn secondary tiny" onClick={() => handleToggleArchive(row, false)}>Unarchive</button>
                                ) : (
                                  <button className="btn muted tiny" onClick={() => handleToggleArchive(row, true)}>Archive</button>
                                )}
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
                          {status && (
                            <tr key={`${key}-status`}>
                              <td colSpan={7}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="split-detail">
              {selectedId == null ? (
                <p className="placeholder">Select a Pricelevel from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    {renderFields(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)}
                    <div className="btn-row">
                      <button className="btn tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                      <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
