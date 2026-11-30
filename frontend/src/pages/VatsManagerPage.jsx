import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';

// Same list-then-select shape as Currency/Region/Visibility Criteria/Shop
// Owner/Shop Type (`.split-layout` — compact list on the left, one row's
// detail panel on the right), replacing the old generic-`ReferenceDataManager`
// in-place-per-row version — VAT was the last entity still on that older
// pattern. Field set is unchanged from that version — mirrors VatStep.jsx's
// own field set exactly (Code/VAT%/Visibility criteria/Description/Notes).
// Like Currency, VAT has no join tables or hierarchy of its own, so the
// detail panel is just this same flat field set laid out over a couple of
// rows instead of one row's worth of table cells.
const VATS_PATH = '/api/erp/1.0/Vats';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';

const FIELDS = [
  { key: 'Code', label: 'Code', required: true, placeholder: 'DE-STD', maxLength: 20 },
  { key: 'VatPercent', label: 'VAT %', type: 'number', step: '0.001', required: true, placeholder: '19.0' },
  { key: 'VisibilityCriteriaId', label: 'Visibility criteria', type: 'select', default: 0, required: true },
  { key: 'Description', label: 'Description', placeholder: 'Germany standard rate', maxLength: 40 },
  { key: 'Notes', label: 'Notes', maxLength: 255 },
];

// Same "Code — Description" clear-name convention every other Visibility
// Criteria combobox in this app uses (see VisibilityCriteriaManagerPage.jsx's
// own labelFor) — falls back to a bare #Id only for the rare row missing
// both fields.
function vcLabel(vc) {
  const parts = [vc.Code, vc.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${vc.Id}`;
}

function parseFieldValue(field, raw) {
  if (field.type === 'number' || field.type === 'select') return raw === '' || raw === undefined ? undefined : Number(raw);
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState() {
  const state = {};
  for (const f of FIELDS) state[f.key] = f.default !== undefined ? String(f.default) : '';
  return state;
}

function formStateFromRow(row) {
  const state = {};
  for (const f of FIELDS) state[f.key] = row[f.key] !== undefined && row[f.key] !== null ? String(row[f.key]) : '';
  return state;
}

function FieldInput({ field, value, onChange, options }) {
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

export default function VatsManagerPage({ proxyCall, kumoSignedIn }) {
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
  // Fetched purely so the "Visibility criteria" combobox (both Create and
  // each row's edit panel) can show tcPOS's own clear name instead of a raw
  // numeric Id — same real Kumo entity every other Visibility Criteria
  // combobox in this app (ShopTypesManagerPage/ShopOwnersManagerPage) reads.
  const [visibilityCriteria, setVisibilityCriteria] = useState([]);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.vats || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading VATs…', cls: '' });
    const [result, vcRes] = await Promise.all([
      fetchKumoEntities(proxyCall, VATS_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
    ]);
    if (myToken !== loadTokenRef.current) return;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load VATs — see Activity log.', cls: 'err' });
    }
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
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
    const missing = FIELDS.filter((f) => f.required && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, VATS_PATH, body);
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
    const result = await updateKumoEntity(proxyCall, VATS_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('vat', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting VAT ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, VATS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere (e.g. a RegionTaxes/VatOverrides record using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('vat', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  // 0 always stays selectable — the same tcPOS-wide "no specific criteria"
  // sentinel this page has always defaulted new VATs to — even when the
  // fetched list has no Id-0 row of its own.
  const visibilityCriteriaOptions = [
    ...(visibilityCriteria.some((vc) => vc.Id === 0) ? [] : [['0', '0 — Default (no specific criteria)']]),
    ...visibilityCriteria.slice().sort((a, b) => a.Id - b.Id).map((vc) => [String(vc.Id), vcLabel(vc)]),
  ];
  const fieldOptions = { VisibilityCriteriaId: visibilityCriteriaOptions };

  return (
    <div className="card">
      <h2>VATs — manage</h2>
      <p className="desc">
        Every VAT rate in your tcPOS deployment — create, edit, archive (hide from this app's own
        comboboxes only) or delete (a real DELETE against tcPOS). Click a row in the list below to open it
        and manage its details.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage VATs.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new VAT:</p>
          <div className="row">
            {FIELDS.map((f) => (
              <div key={f.key}>
                <label className={f.required ? '' : 'opt'}>{f.label}</label>
                <FieldInput field={f} value={createForm[f.key]} onChange={(v) => setCreateForm((prev) => ({ ...prev, [f.key]: v }))} options={fieldOptions[f.key]} />
              </div>
            ))}
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create VAT</button>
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
                <p className="desc">No VATs {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>VAT %</th><th>Description</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.VatPercent ?? '—'}</td>
                            <td>{row.Description ?? '—'}</td>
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
                              <td colSpan={6}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
                <p className="placeholder">Select a VAT from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    <div className="row">
                      {FIELDS.map((f) => (
                        <div key={f.key}>
                          <label className={f.required ? '' : 'opt'}>{f.label}</label>
                          <FieldInput field={f} value={editForm[f.key] ?? ''} onChange={(v) => setEditForm((prev) => ({ ...prev, [f.key]: v }))} options={fieldOptions[f.key]} />
                        </div>
                      ))}
                    </div>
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
