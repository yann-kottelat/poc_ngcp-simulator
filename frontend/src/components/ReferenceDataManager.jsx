import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';

// Generic list + create + edit + archive/unarchive + delete manager for a
// Kumo reference-data entity (Currency, Vat, Region — the three the Quick
// Create page's comboboxes pull from — plus Visibility Criteria, which
// doesn't feed Quick Create but is structurally identical). One component,
// config-driven, instead of one near-identical page per entity, since all of
// them are the same operation against a different Kumo entity path.
//
// "Archive" here is purely NGCP-side bookkeeping (see /api/ngcp/archived in
// Program.cs) — Kumo has no native active/inactive flag on these entities,
// so archiving never touches the real record, only hides its id from this
// app's own comboboxes/lists. "Delete" is a real DELETE against tcPOS
// (fetch current ConcurrencyCode first, same optimistic-concurrency contract
// already used for Location/Shop delete) — two-click confirm, same pattern
// as the Lounges step, since it's the one destructive, hard-to-undo action
// here.
function parseFieldValue(field, raw) {
  if (field.type === 'number') return raw === '' || raw === undefined ? undefined : Number(raw);
  if (field.type === 'checkbox') return raw === 'true';
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState(fields) {
  const state = {};
  for (const f of fields) state[f.key] = f.default !== undefined ? String(f.default) : '';
  return state;
}

function FieldInput({ field, value, onChange, disabled }) {
  if (field.type === 'select') {
    const opts = typeof field.options === 'function' ? field.options() : field.options;
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {field.includeEmptyOption && <option value="">{field.emptyLabel || 'None'}</option>}
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    );
  }
  if (field.type === 'checkbox') {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="true">true</option>
        <option value="false">false</option>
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
      disabled={disabled}
    />
  );
}

export default function ReferenceDataManager({
  proxyCall, kumoSignedIn, entityLabel, entityLabelPlural, apiPath, archiveKey, idField = 'Id',
  columns, fields, description,
}) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(() => defaultFormState(fields));
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  // A single in-flight loadItems() GET can take a moment (network round
  // trip to Kumo). If a create/edit/delete/archive happens locally while
  // that GET is still pending, the GET's result reflects the *pre-mutation*
  // state — and if it resolves after the local mutation, naively calling
  // setItems(result.data) would silently clobber the just-created/edited row
  // with stale data. loadTokenRef guards against this: every loadItems()
  // call captures the current token, and every local mutation bumps it,
  // so a stale in-flight load's result is discarded (rather than applied)
  // once something newer has already changed `items`.
  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    const key = archiveKey === 'currency' ? 'currencies'
      : archiveKey === 'vat' ? 'vats'
      : archiveKey === 'region' ? 'regions'
      : 'visibilityCriteria';
    setArchivedIds(new Set(result?.[key] || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: `Loading ${entityLabelPlural}…`, cls: '' });
    const result = await fetchKumoEntities(proxyCall, apiPath);
    if (myToken !== loadTokenRef.current) return; // superseded by a newer load or a local mutation — discard
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: `Could not load ${entityLabelPlural} — see Activity log.`, cls: 'err' });
    }
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  function setCreateField(key, value) { setCreateForm((f) => ({ ...f, [key]: value })); }

  async function handleCreate() {
    const body = {};
    for (const f of fields) {
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = fields.filter((f) => f.required && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, apiPath, body);
    if (result.ok) {
      loadTokenRef.current += 1; // invalidate any in-flight loadItems so it can't clobber this new row
      setItems((prev) => [...(prev || []), result.data]);
      setCreateForm(defaultFormState(fields));
      setCreateStatus({ text: `✔ Created — Id ${result.data[idField]}`, cls: 'ok' });
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function startEdit(row) {
    setEditingId(row[idField]);
    const state = {};
    for (const f of fields) state[f.key] = row[f.key] !== undefined && row[f.key] !== null ? String(row[f.key]) : '';
    setEditForm(state);
  }

  function setEditField(key, value) { setEditForm((f) => ({ ...f, [key]: value })); }

  async function handleSaveEdit(row) {
    const key = `row-${row[idField]}`;
    const body = {};
    for (const f of fields) {
      const parsed = parseFieldValue(f, editForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    setRowStatus((prev) => ({ ...prev, [key]: { text: 'Saving…', cls: '' } }));
    const result = await updateKumoEntity(proxyCall, apiPath, row[idField], body);
    if (result.ok) {
      loadTokenRef.current += 1; // invalidate any in-flight loadItems so it can't clobber this edit
      setItems((prev) => prev.map((it) => (it[idField] === row[idField] ? { ...it, ...body } : it)));
      setEditingId(null);
      setRowStatus((prev) => ({ ...prev, [key]: { text: '✔ Saved', cls: 'ok' } }));
    } else {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' } }));
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived(archiveKey, row[idField], archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row[idField]); else next.delete(row[idField]);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row[idField]}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting ${entityLabel} ${row[idField]} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, apiPath, row[idField]);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere (e.g. a Region/Location/Shop using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1; // invalidate any in-flight loadItems so it can't resurrect this deleted row
    setItems((prev) => prev.filter((it) => it[idField] !== row[idField]));
    await ngcpSetArchived(archiveKey, row[idField], false); // best-effort bookkeeping cleanup
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row[idField]); return next; });
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it[idField]));

  return (
    <div className="card">
      <h2>{entityLabelPlural} — manage</h2>
      {description && <p className="desc">{description}</p>}

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage {entityLabelPlural.toLowerCase()}.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new {entityLabel.toLowerCase()}:</p>
          <div className="row">
            {fields.map((f) => (
              <div key={f.key}>
                <label className={f.required ? '' : 'opt'}>{f.label}</label>
                <FieldInput field={f} value={createForm[f.key]} onChange={(v) => setCreateField(f.key, v)} />
              </div>
            ))}
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create {entityLabel.toLowerCase()}</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadItems}>Refresh list</button>
            <label className="checkbox-line" style={{ marginTop: 0 }}>
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              <span>Show archived</span>
            </label>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          {items === null ? null : visibleItems.length === 0 ? (
            <p className="desc">No {entityLabelPlural.toLowerCase()} {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
          ) : (
            <table className="summary-table" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  {columns.map((c) => <th key={c.key}>{c.label}</th>)}
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((row) => {
                  const rid = row[idField];
                  const isArchived = archivedIds.has(rid);
                  const key = `row-${rid}`;
                  const status = rowStatus[key];
                  const isEditing = editingId === rid;
                  return (
                    <Fragment key={rid}>
                      <tr className={isArchived ? 'archived' : ''}>
                        {columns.map((c) => (
                          <td key={c.key}>
                            {isEditing && fields.some((f) => f.key === c.key)
                              ? <FieldInput field={fields.find((f) => f.key === c.key)} value={editForm[c.key] ?? ''} onChange={(v) => setEditField(c.key, v)} />
                              : (c.render ? c.render(row) : (row[c.key] ?? '—'))}
                          </td>
                        ))}
                        <td>{isArchived ? <span className="pill archived">archived</span> : <span className="pill">active</span>}</td>
                        <td>
                          <span className="row-actions">
                            {isEditing ? (
                              <>
                                <button className="btn tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                                <button className="btn muted tiny" onClick={() => setEditingId(null)}>Cancel</button>
                              </>
                            ) : (
                              <button className="btn secondary tiny" onClick={() => startEdit(row)}>Edit</button>
                            )}
                            {isArchived ? (
                              <button className="btn secondary tiny" onClick={() => handleToggleArchive(row, false)}>Unarchive</button>
                            ) : (
                              <button className="btn muted tiny" onClick={() => handleToggleArchive(row, true)}>Archive</button>
                            )}
                            {confirmDeleteId === rid ? (
                              <>
                                <button className="btn danger tiny" onClick={() => handleDelete(row)}>Confirm delete</button>
                                <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                              </>
                            ) : (
                              <button className="btn danger tiny" onClick={() => setConfirmDeleteId(rid)}>Delete</button>
                            )}
                          </span>
                        </td>
                      </tr>
                      {status && (
                        <tr>
                          <td colSpan={columns.length + 2}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
