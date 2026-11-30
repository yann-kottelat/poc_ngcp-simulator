import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';

// Matches the real TCPOS.net Admin "Shop types definition" screen
// (Environment tab). Kumo's `ShopTypes` record itself is
// `{ Id, ConcurrencyCode, Code, Description }` (kumo_api_reference_full.md)
// — simpler than Shop Owners' equivalent screen, since the real screen has
// no second "Wond Invoices Parameters"-style tab here, just one always-
// visible "Usages" section below Code/Description: which Shops carry this
// type (`ShopsShopTypes`, a `{ ShopId, ShopTypeId }` join table) and which
// Visibility Criteria reference it (`ShopTypeCriteria`, a
// `{ VisibilityCriteriaId, ShopTypeId }` join table — the same join table
// the Visibility Criteria page's own "Shop types" association group writes
// to, viewed here from the other side). Per the same instruction as Shop
// Owners, Usages is read-only — creating/reassigning Shops and Visibility
// Criteria belongs on their own screens, not here.
const SHOP_TYPES_PATH = '/api/erp/1.0/ShopTypes';
const SHOPS_PATH = '/api/erp/1.0/Shops';
const SHOPS_SHOP_TYPES_PATH = '/api/erp/1.0/ShopsShopTypes';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const SHOP_TYPE_CRITERIA_PATH = '/api/erp/1.0/ShopTypeCriteria';

function labelFor(items, id) {
  const it = (items || []).find((x) => x.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' ') || `#${id}`;
}

function UsageList({ title, rows }) {
  return (
    <div className="location-group">
      <div className="location-group-header">{title}</div>
      {rows.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>Not used anywhere yet.</p>
      ) : (
        rows.map((label, i) => (
          <div className="list-row" key={i}>
            <span className="grow">{label}</span>
          </div>
        ))
      )}
    </div>
  );
}

export default function ShopTypesManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [shops, setShops] = useState([]);
  const [shopsShopTypes, setShopsShopTypes] = useState([]);
  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [shopTypeCriteria, setShopTypeCriteria] = useState([]);

  const [createForm, setCreateForm] = useState({ Code: '', Description: '' });
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.shopTypes || []));
  }

  async function loadAll() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Shop Types…', cls: '' });

    const typesRes = await fetchKumoEntities(proxyCall, SHOP_TYPES_PATH);
    if (myToken !== loadTokenRef.current) return;
    if (typesRes.ok && Array.isArray(typesRes.data)) {
      setItems(typesRes.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Shop Types — see Activity log.', cls: 'err' });
    }

    const [shopsRes, shopsTypesRes, vcRes, stcRes] = await Promise.all([
      fetchKumoEntities(proxyCall, SHOPS_PATH),
      fetchKumoEntities(proxyCall, SHOPS_SHOP_TYPES_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, SHOP_TYPE_CRITERIA_PATH),
    ]);
    if (myToken !== loadTokenRef.current) return;
    setShops(shopsRes.ok && Array.isArray(shopsRes.data) ? shopsRes.data : []);
    setShopsShopTypes(shopsTypesRes.ok && Array.isArray(shopsTypesRes.data) ? shopsTypesRes.data : []);
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
    setShopTypeCriteria(stcRes.ok && Array.isArray(stcRes.data) ? stcRes.data : []);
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
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, SHOP_TYPES_PATH, { Code: createForm.Code, Description: createForm.Description });
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => [...(prev || []), result.data]);
      setCreateForm({ Code: '', Description: '' });
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below.`, cls: 'ok' });
      selectRow(result.data);
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm({ Code: row.Code ?? '', Description: row.Description ?? '' });
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = { Code: editForm.Code, Description: editForm.Description };
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SHOP_TYPES_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('shopType', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Shop Type ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, SHOP_TYPES_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced (a Shop still carrying this type, or a Visibility Criteria still using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('shopType', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));

  return (
    <div className="card">
      <h2>Shop Types — manage</h2>
      <p className="desc">
        Matches the real "Shop types definition" screen (Environment → Shop types): Code/Description, plus
        a read-only "Usages" view (which Shops carry this type, which Visibility Criteria reference it —
        both managed from their own screens, not here). Click a row in the list below to open it and manage
        its details.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Shop Types.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new shop type:</p>
          <div className="row">
            <div>
              <label>Code</label>
              <input type="text" maxLength={20} placeholder="RET" value={createForm.Code} onChange={(e) => setCreateForm((f) => ({ ...f, Code: e.target.value }))} />
            </div>
            <div>
              <label>Description</label>
              <input type="text" maxLength={40} placeholder="Retail" value={createForm.Description} onChange={(e) => setCreateForm((f) => ({ ...f, Description: e.target.value }))} />
            </div>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create shop type</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — its Code/Description and Usages (Shops, Visibility Criteria).</p>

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
                <p className="desc">No shop types {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Status</th><th>Actions</th>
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
                              <td colSpan={5}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
                <p className="placeholder">Select a shop type from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;

                const usageShops = shopsShopTypes
                  .filter((j) => j.ShopTypeId === row.Id)
                  .map((j) => labelFor(shops, j.ShopId));
                const usageCriteria = shopTypeCriteria
                  .filter((j) => j.ShopTypeId === row.Id)
                  .map((j) => labelFor(visibilityCriteria, j.VisibilityCriteriaId));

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
                    <div className="btn-row">
                      <button className="btn tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                      <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                    </div>

                    <p className="hint" style={{ marginTop: 14 }}>Usages — read-only.</p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                      <UsageList title="Shops" rows={usageShops} />
                      <UsageList title="Visibility criteria" rows={usageCriteria} />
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
