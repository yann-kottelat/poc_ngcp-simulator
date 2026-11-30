import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';

// Matches the real TCPOS.net Admin "Shop owners definition" screen
// (Environment tab). Kumo's `ShopOwners` record itself is documented as just
// `{ Id, ConcurrencyCode, Code, Description }` (kumo_api_reference_full.md) —
// but the real screen's own "Wond Ivoices Parameters" tab shows five more
// fields (Invoice counter/serial/reset date/email/info-address) that aren't
// in that schema dump at all, the same gap the Visibility Criteria page hit
// with its four join tables. Since there's no live deployment to confirm
// exact field names against, this page sends them as WondInvoiceCounter /
// WondInvoiceSerial / WondInvoiceResetDate / WondInvoiceEmail /
// WondInvoiceInfo — a reasonable guess at Kumo's own naming convention, NOT
// a confirmed contract. Flag/verify these against a real deployment before
// trusting them the way Code/Description already are.
//
// "Group Usages" (Shops this owner is assigned to, Visibility Criteria that
// reference it) is read-only here, per explicit instruction — this screen
// only edits the ShopOwner record itself; Shops and Visibility Criteria are
// each managed from their own screens.
const SHOP_OWNERS_PATH = '/api/erp/1.0/ShopOwners';
const SHOPS_PATH = '/api/erp/1.0/Shops';
const SHOPS_SHOP_OWNERS_PATH = '/api/erp/1.0/ShopsShopOwners';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const SHOP_OWNER_CRITERIA_PATH = '/api/erp/1.0/ShopOwnerCriteria';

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

export default function ShopOwnersManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [shops, setShops] = useState([]);
  const [shopsShopOwners, setShopsShopOwners] = useState([]);
  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [shopOwnerCriteria, setShopOwnerCriteria] = useState([]);

  const [createForm, setCreateForm] = useState({ Code: '', Description: '' });
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [activeTab, setActiveTab] = useState('usage'); // 'usage' | 'invoice'
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.shopOwners || []));
  }

  async function loadAll() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Shop Owners…', cls: '' });

    const ownersRes = await fetchKumoEntities(proxyCall, SHOP_OWNERS_PATH);
    if (myToken !== loadTokenRef.current) return;
    if (ownersRes.ok && Array.isArray(ownersRes.data)) {
      setItems(ownersRes.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Shop Owners — see Activity log.', cls: 'err' });
    }

    const [shopsRes, shopsOwnersRes, vcRes, socRes] = await Promise.all([
      fetchKumoEntities(proxyCall, SHOPS_PATH),
      fetchKumoEntities(proxyCall, SHOPS_SHOP_OWNERS_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, SHOP_OWNER_CRITERIA_PATH),
    ]);
    if (myToken !== loadTokenRef.current) return;
    setShops(shopsRes.ok && Array.isArray(shopsRes.data) ? shopsRes.data : []);
    setShopsShopOwners(shopsOwnersRes.ok && Array.isArray(shopsOwnersRes.data) ? shopsOwnersRes.data : []);
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
    setShopOwnerCriteria(socRes.ok && Array.isArray(socRes.data) ? socRes.data : []);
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
    const result = await createKumoEntity(proxyCall, SHOP_OWNERS_PATH, { Code: createForm.Code, Description: createForm.Description });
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
      setEditForm({
        Code: row.Code ?? '',
        Description: row.Description ?? '',
        WondInvoiceCounter: row.WondInvoiceCounter != null ? String(row.WondInvoiceCounter) : '',
        WondInvoiceSerial: row.WondInvoiceSerial ?? '',
        WondInvoiceResetDate: row.WondInvoiceResetDate ?? '',
        WondInvoiceEmail: row.WondInvoiceEmail ?? '',
        WondInvoiceInfo: row.WondInvoiceInfo ?? '',
      });
      setSaveStatus({ text: '', cls: '' });
      setActiveTab('usage');
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = {
      Code: editForm.Code,
      Description: editForm.Description,
      WondInvoiceCounter: editForm.WondInvoiceCounter === '' ? null : Number(editForm.WondInvoiceCounter),
      WondInvoiceSerial: editForm.WondInvoiceSerial === '' ? null : editForm.WondInvoiceSerial,
      WondInvoiceResetDate: editForm.WondInvoiceResetDate === '' ? null : editForm.WondInvoiceResetDate,
      WondInvoiceEmail: editForm.WondInvoiceEmail === '' ? null : editForm.WondInvoiceEmail,
      WondInvoiceInfo: editForm.WondInvoiceInfo === '' ? null : editForm.WondInvoiceInfo,
    };
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SHOP_OWNERS_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('shopOwner', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Shop Owner ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, SHOP_OWNERS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced (a Shop still assigned to it, or a Visibility Criteria still using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('shopOwner', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));

  return (
    <div className="card">
      <h2>Shop Owners — manage</h2>
      <p className="desc">
        Matches the real "Shop owners definition" screen (Environment → Shop owners): Code/Description,
        plus a read-only "Group Usages" view (which Shops it's assigned to, which Visibility Criteria
        reference it — both managed from their own screens, not here) and an editable "Wond Invoices
        Parameters" tab (invoice counter/serial/reset date/email/address block). Click a row in the list
        below to open it and manage its details.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Shop Owners.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new shop owner:</p>
          <div className="row">
            <div>
              <label>Code</label>
              <input type="text" maxLength={20} placeholder="10" value={createForm.Code} onChange={(e) => setCreateForm((f) => ({ ...f, Code: e.target.value }))} />
            </div>
            <div>
              <label>Description</label>
              <input type="text" maxLength={40} placeholder="TCPOS SA" value={createForm.Description} onChange={(e) => setCreateForm((f) => ({ ...f, Description: e.target.value }))} />
            </div>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create shop owner</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — its Code/Description, Group Usages, and Wond Invoices Parameters.</p>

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
                <p className="desc">No shop owners {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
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
                <p className="placeholder">Select a shop owner from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;

                const usageShops = shopsShopOwners
                  .filter((j) => j.ShopOwnerId === row.Id)
                  .map((j) => labelFor(shops, j.ShopId));
                const usageCriteria = shopOwnerCriteria
                  .filter((j) => j.ShopOwnerId === row.Id)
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

                    <div className="mode-toggle" style={{ marginTop: 14 }}>
                      <label className={activeTab === 'usage' ? 'active' : ''}>
                        <input type="radio" name="tab" checked={activeTab === 'usage'} onChange={() => setActiveTab('usage')} />
                        Group Usages
                      </label>
                      <label className={activeTab === 'invoice' ? 'active' : ''}>
                        <input type="radio" name="tab" checked={activeTab === 'invoice'} onChange={() => setActiveTab('invoice')} />
                        Wond Invoices Parameters
                      </label>
                    </div>

                    {activeTab === 'usage' ? (
                      <div style={{ marginTop: 4 }}>
                        <p className="hint" style={{ marginTop: 0 }}>
                          Read-only — reflects which Shops are assigned to this owner and which Visibility
                          Criteria reference it. Create/edit Shops and Visibility Criteria from their own
                          screens.
                        </p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                          <UsageList title="Shops" rows={usageShops} />
                          <UsageList title="Visibility criteria" rows={usageCriteria} />
                        </div>
                      </div>
                    ) : (
                      <div className="row" style={{ marginTop: 4 }}>
                        <div>
                          <label className="opt">Invoice counter</label>
                          <input type="number" value={editForm.WondInvoiceCounter} onChange={(e) => setEditForm((f) => ({ ...f, WondInvoiceCounter: e.target.value }))} />
                        </div>
                        <div>
                          <label className="opt">Invoice serial</label>
                          <input type="text" maxLength={20} value={editForm.WondInvoiceSerial} onChange={(e) => setEditForm((f) => ({ ...f, WondInvoiceSerial: e.target.value }))} />
                        </div>
                        <div>
                          <label className="opt">Invoice reset date</label>
                          <input type="date" value={editForm.WondInvoiceResetDate} onChange={(e) => setEditForm((f) => ({ ...f, WondInvoiceResetDate: e.target.value }))} />
                        </div>
                        <div>
                          <label className="opt">Invoice email</label>
                          <input type="email" maxLength={100} value={editForm.WondInvoiceEmail} onChange={(e) => setEditForm((f) => ({ ...f, WondInvoiceEmail: e.target.value }))} />
                        </div>
                        <div style={{ flexBasis: '100%' }}>
                          <label className="opt">Invoice info (address)</label>
                          <textarea rows={4} value={editForm.WondInvoiceInfo} onChange={(e) => setEditForm((f) => ({ ...f, WondInvoiceInfo: e.target.value }))} />
                        </div>
                      </div>
                    )}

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
