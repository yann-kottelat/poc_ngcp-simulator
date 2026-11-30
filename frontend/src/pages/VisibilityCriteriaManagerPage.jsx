import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';

// Real shape confirmed against a live TCPOS.net Admin screenshot ("Visibility
// criteria definition", Environment tab > Visibility group > Visibility
// criteria): the flat Kumo `VisibilityCriteria` record (Code, Description,
// VisibilityCategoryId — kumo_api_reference_full.md) is only the header.
// Four separate many-to-many join tables attach EXISTING Locations/Regions/
// ShopTypes/ShopOwners to it, matching the four grids on that screen:
//   LocationCriteria  { VisibilityCriteriaId, LocationId  }
//   RegionCriteria    { VisibilityCriteriaId, RegionId    }
//   ShopTypeCriteria  { VisibilityCriteriaId, ShopTypeId  }
//   ShopOwnerCriteria { VisibilityCriteriaId, ShopOwnerId }
// Per explicit instruction, creating Locations/Regions/ShopTypes/ShopOwners
// themselves is OUT OF SCOPE here — this page only lets you pick from
// whatever already exists in tcPOS (multiple per group, per criteria), the
// same way the real Admin screen's four grids work. Because a join row
// needs a real VisibilityCriteriaId to point at, associations can only be
// managed on a criteria that's already been created — save Code/Description
// first, then attach from that same row.
//
// List-then-select: the table itself stays compact (Id/Code/Description/
// Category/Status), and clicking a row opens a single detail panel below
// the table for that one criteria — its Code/Description/Category edit
// fields plus the four association groups, so whatever's already assigned
// is visible immediately once a row is selected (no separate "Manage
// associations" click within the panel itself). Selecting a different row
// swaps the panel to that row instead; clicking the same row again closes
// it. After every add/remove, the affected group's junction list is
// re-fetched directly from Kumo (not just patched optimistically in local
// state) so what's on screen is always the server's current truth, not an
// assumption about what the write did.
const VC_PATH = '/api/erp/1.0/VisibilityCriteria';
const CATEGORIES_PATH = '/api/erp/1.0/VisibilityCategories';

const GROUPS = [
  { key: 'locations', label: 'Locations', singular: 'Location', criteriaPath: '/api/erp/1.0/LocationCriteria', fkField: 'LocationId', lookupPath: '/api/erp/1.0/Locations' },
  { key: 'regions', label: 'Regions', singular: 'Region', criteriaPath: '/api/erp/1.0/RegionCriteria', fkField: 'RegionId', lookupPath: '/api/erp/1.0/Regions' },
  { key: 'shopTypes', label: 'Shop types', singular: 'Shop type', criteriaPath: '/api/erp/1.0/ShopTypeCriteria', fkField: 'ShopTypeId', lookupPath: '/api/erp/1.0/ShopTypes' },
  { key: 'shopOwners', label: 'Shop owner', singular: 'Shop owner', criteriaPath: '/api/erp/1.0/ShopOwnerCriteria', fkField: 'ShopOwnerId', lookupPath: '/api/erp/1.0/ShopOwners' },
];

// Locations/Regions/ShopTypes/ShopOwners all share the same Code+Description
// shape — same "100 Ticino" / "10 TCPOS SA" display convention seen on the
// real screen.
function labelFor(lookupItems, id) {
  const it = (lookupItems || []).find((x) => x.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' ') || `#${id}`;
}

function AssociationGroup({ group, row, junctionRows, lookupItems, status, onAdd, onRemove }) {
  const [pickId, setPickId] = useState('');
  const assigned = (junctionRows || []).filter((j) => j.VisibilityCriteriaId === row.Id);
  const assignedIds = new Set(assigned.map((j) => j[group.fkField]));
  const available = (lookupItems || []).filter((it) => !assignedIds.has(it.Id));

  return (
    <div className="location-group">
      <div className="location-group-header">{group.label}</div>
      {assigned.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>None assigned.</p>
      ) : (
        assigned.map((j) => (
          <div className="list-row" key={j.Id}>
            <span className="grow">{labelFor(lookupItems, j[group.fkField])}</span>
            <button className="remove-x" title={`Remove this ${group.singular.toLowerCase()}`} onClick={() => onRemove(row, group, j)}>×</button>
          </div>
        ))
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff' }}>
        <select className="grow" value={pickId} onChange={(e) => setPickId(e.target.value)} disabled={available.length === 0}>
          <option value="">{available.length === 0 ? `No more ${group.label.toLowerCase()} to add` : `Add existing ${group.singular.toLowerCase()}…`}</option>
          {available.map((it) => <option key={it.Id} value={it.Id}>{labelFor(lookupItems, it.Id)}</option>)}
        </select>
        <button
          className="btn secondary tiny"
          disabled={!pickId}
          onClick={() => { onAdd(row, group, pickId); setPickId(''); }}
        >
          Add
        </button>
      </div>
      {status && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

export default function VisibilityCriteriaManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [categories, setCategories] = useState([]);
  const [lookups, setLookups] = useState({});
  const [junctions, setJunctions] = useState({});

  const [createForm, setCreateForm] = useState({ Code: '', Description: '', VisibilityCategoryId: '' });
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  // Which single row's detail panel (edit fields + association groups) is
  // open, if any — clicking a row selects it; clicking the same row again,
  // or Close in the panel, clears it.
  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const [assocStatus, setAssocStatus] = useState({});

  // Same stale-load guard used by ReferenceDataManager — see that file's
  // comment for why: a slow in-flight loadAll() shouldn't be allowed to
  // clobber a local mutation that already landed while it was pending.
  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.visibilityCriteria || []));
  }

  async function loadAll() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Visibility Criteria…', cls: '' });

    const criteriaRes = await fetchKumoEntities(proxyCall, VC_PATH);
    if (myToken !== loadTokenRef.current) return;
    if (criteriaRes.ok && Array.isArray(criteriaRes.data)) {
      setItems(criteriaRes.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Visibility Criteria — see Activity log.', cls: 'err' });
    }

    const catRes = await fetchKumoEntities(proxyCall, CATEGORIES_PATH);
    if (myToken !== loadTokenRef.current) return;
    setCategories(catRes.ok && Array.isArray(catRes.data) ? catRes.data : []);

    const newLookups = {};
    const newJunctions = {};
    for (const g of GROUPS) {
      // eslint-disable-next-line no-await-in-loop
      const lookupRes = await fetchKumoEntities(proxyCall, g.lookupPath);
      // eslint-disable-next-line no-await-in-loop
      const juncRes = await fetchKumoEntities(proxyCall, g.criteriaPath);
      if (myToken !== loadTokenRef.current) return;
      newLookups[g.key] = lookupRes.ok && Array.isArray(lookupRes.data) ? lookupRes.data : [];
      newJunctions[g.key] = juncRes.ok && Array.isArray(juncRes.data) ? juncRes.data : [];
    }
    setLookups(newLookups);
    setJunctions(newJunctions);
  }

  useEffect(() => {
    loadArchived();
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    if (!createForm.Code || !createForm.Description) {
      setCreateStatus({ text: 'Code and Description required.', cls: 'err' });
      return;
    }
    const body = { Code: createForm.Code, Description: createForm.Description };
    if (createForm.VisibilityCategoryId !== '') body.VisibilityCategoryId = Number(createForm.VisibilityCategoryId);
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, VC_PATH, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => [...(prev || []), result.data]);
      setCreateForm({ Code: '', Description: '', VisibilityCategoryId: '' });
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below — pick from the Locations/Regions/Shop types/Shop owner groups to attach any.`, cls: 'ok' });
      selectRow(result.data);
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  // Clicking a row opens its detail panel (edit fields + association
  // groups); clicking the already-selected row again closes it.
  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm({
        Code: row.Code ?? '',
        Description: row.Description ?? '',
        VisibilityCategoryId: row.VisibilityCategoryId != null ? String(row.VisibilityCategoryId) : '',
      });
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = { Code: editForm.Code, Description: editForm.Description };
    body.VisibilityCategoryId = editForm.VisibilityCategoryId === '' ? null : Number(editForm.VisibilityCategoryId);
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, VC_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('visibilityCriteria', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Visibility Criteria ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, VC_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced (its own Location/Region/Shop-type/Shop-owner associations, or another entity's VisibilityCriteriaId). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('visibilityCriteria', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  // Re-fetches one group's junction table directly from Kumo and replaces
  // that slice of state with the response — called after every add/remove
  // so the assigned list always reflects what the server actually has, not
  // an optimistic guess about what the write did.
  async function refreshGroupJunctions(group) {
    const result = await fetchKumoEntities(proxyCall, group.criteriaPath);
    if (result.ok && Array.isArray(result.data)) {
      setJunctions((prev) => ({ ...prev, [group.key]: result.data }));
    }
    return result;
  }

  async function handleAddAssociation(row, group, pickedId) {
    if (!pickedId) return;
    const key = `${row.Id}-${group.key}`;
    setAssocStatus((prev) => ({ ...prev, [key]: { text: 'Adding…', cls: '' } }));
    const body = { VisibilityCriteriaId: row.Id, [group.fkField]: Number(pickedId) };
    const result = await createKumoEntity(proxyCall, group.criteriaPath, body);
    if (result.ok) {
      await refreshGroupJunctions(group);
      setAssocStatus((prev) => ({ ...prev, [key]: { text: '✔ Added', cls: 'ok' } }));
    } else {
      setAssocStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' } }));
    }
  }

  async function handleRemoveAssociation(row, group, junctionRow) {
    const key = `${row.Id}-${group.key}`;
    setAssocStatus((prev) => ({ ...prev, [key]: { text: 'Removing…', cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, group.criteriaPath, junctionRow.Id);
    if (result.ok) {
      await refreshGroupJunctions(group);
      setAssocStatus((prev) => ({ ...prev, [key]: { text: '✔ Removed', cls: 'ok' } }));
    } else {
      setAssocStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' } }));
    }
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));

  return (
    <div className="card">
      <h2>Visibility Criteria — manage</h2>
      <p className="desc">
        Compared against an operator's own criteria (Locations, Regions, Outlet types, Shop-owner sections)
        to decide complete-management / read-only / invisible outcomes at each till or Admin view. Matches
        the real "Visibility criteria definition" screen (Environment → Visibility → Visibility criteria):
        Code/Description/Visibility category, plus four multi-value groups — Locations/Regions/Shop
        types/Shop owners — each picking from what already exists in tcPOS (creating those themselves is
        out of scope of this page). Click a row in the list below to open it and manage its details.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Visibility Criteria.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new visibility criteria:</p>
          <div className="row">
            <div>
              <label>Code</label>
              <input type="text" maxLength={20} placeholder="FULL-MGMT" value={createForm.Code} onChange={(e) => setCreateForm((f) => ({ ...f, Code: e.target.value }))} />
            </div>
            <div>
              <label>Description</label>
              <input type="text" maxLength={40} placeholder="Full management access" value={createForm.Description} onChange={(e) => setCreateForm((f) => ({ ...f, Description: e.target.value }))} />
            </div>
            <div>
              <label className="opt">Visibility category</label>
              <select value={createForm.VisibilityCategoryId} onChange={(e) => setCreateForm((f) => ({ ...f, VisibilityCategoryId: e.target.value }))}>
                <option value="">None</option>
                {categories.map((c) => <option key={c.Id} value={c.Id}>{labelFor(categories, c.Id)}</option>)}
              </select>
            </div>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create visibility criteria</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — its Code/Description/Category and its Locations/Regions/Shop types/Shop owner groups. Associations can only be attached once the criteria itself has been saved.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadAll}>Refresh list</button>
            <label className="checkbox-line" style={{ marginTop: 0 }}>
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              <span>Show archived</span>
            </label>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : visibleItems.length === 0 ? (
                <p className="desc">No visibility criteria {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Category</th><th>Status</th><th>Actions</th>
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
                            <td>{row.Description}</td>
                            <td>{row.VisibilityCategoryId != null ? labelFor(categories, row.VisibilityCategoryId) : '—'}</td>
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
                <p className="placeholder">Select a criteria from the list to view or edit it.</p>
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
                      <div>
                        <label>Code</label>
                        <input type="text" maxLength={20} value={editForm.Code} onChange={(e) => setEditForm((f) => ({ ...f, Code: e.target.value }))} />
                      </div>
                      <div>
                        <label>Description</label>
                        <input type="text" maxLength={40} value={editForm.Description} onChange={(e) => setEditForm((f) => ({ ...f, Description: e.target.value }))} />
                      </div>
                    </div>
                    <div className="row" style={{ marginTop: 12 }}>
                      <div>
                        <label className="opt">Visibility category</label>
                        <select value={editForm.VisibilityCategoryId} onChange={(e) => setEditForm((f) => ({ ...f, VisibilityCategoryId: e.target.value }))}>
                          <option value="">None</option>
                          {categories.map((c) => <option key={c.Id} value={c.Id}>{labelFor(categories, c.Id)}</option>)}
                        </select>
                      </div>
                    </div>
                    <div className="btn-row">
                      <button className="btn tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                      <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                    </div>

                    <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 0 }}>
                      {GROUPS.map((g) => (
                        <AssociationGroup
                          key={g.key}
                          group={g}
                          row={row}
                          junctionRows={junctions[g.key]}
                          lookupItems={lookups[g.key]}
                          status={assocStatus[`${row.Id}-${g.key}`]}
                          onAdd={handleAddAssociation}
                          onRemove={handleRemoveAssociation}
                        />
                      ))}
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
