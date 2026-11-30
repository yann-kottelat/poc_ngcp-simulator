import { Fragment, useEffect, useState } from 'react';

// Hapio's THIRD entity alongside Location (LocationsManagerPage.jsx) and Service (not yet built) —
// see hapio_api_reference.md §5.2/§6.1. Unlike Location, a Resource carries no location_id/shop_id
// field in Hapio's own schema at all: it's a flat, project-scoped list (one simulator rig or
// instructor per Resource), tied to a venue only indirectly, through the recurring schedules that get
// attached to it later (hapio_api_reference.md §5.2 — "a Resource has a schedule AT a Location", not
// "a Resource belongs to a Location"). Per explicit instruction (2026-08-25, "Create a new tab to
// manage the resources in Hapio", with placement confirmed as "New top-level 'Manage Hapio Resources'
// page") this is its own top-level flat manager page — mirroring LocationsManagerPage.jsx's own
// list-then-select layout, not nested under Shops or Locations, since Hapio itself doesn't nest
// Resources under either.
//
// No SQLite link table here (unlike ngcp_location_link's hapio_location_id column) — a Resource has no tcPOS/Medusa
// counterpart to pair against; Hapio itself is the sole source of truth, so this page just lists
// straight from `GET /resources` rather than caching a local id.
//
// Fields kept to what hapio_api_reference.md §6.1 documents: name (required), max_simultaneous_bookings
// (optional int — null/blank means unlimited concurrent bookings on this resource), enabled (optional
// bool, Hapio's own live on/off switch — toggled here via PATCH straight to Hapio, not a local NGCP-side
// archive flag the way Shop Types' "Archive" is, since Hapio already has a real native field for this).
// metadata/protected_metadata are left alone for now — free-form JSON editing wasn't asked for and
// nothing else in this app reads them back yet.
const RESOURCES_PATH = '/resources';

function unwrapList(result) {
  if (!result.ok) return null;
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return null;
}

function unwrapOne(result) {
  if (!result.ok) return null;
  return result.data?.data || result.data || null;
}

const EMPTY_CREATE_FORM = { Name: '', MaxSimultaneousBookings: '', Enabled: true };

export default function HapioResourcesManagerPage({ hapioCallCtx, hapioConfigured }) {
  const [items, setItems] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(EMPTY_CREATE_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  async function loadAll() {
    if (!hapioConfigured) { setItems(null); return; }
    setListStatus({ text: 'Loading Hapio Resources…', cls: '' });
    const result = await hapioCallCtx('GET', `${RESOURCES_PATH}?per_page=100`);
    const list = unwrapList(result);
    if (list) {
      setItems(list);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: `Could not load Hapio Resources (${result.status}) — see Activity log.`, cls: 'err' });
    }
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hapioConfigured]);

  function parseMaxSimultaneous(value) {
    const trimmed = String(value ?? '').trim();
    if (trimmed === '') return null; // unlimited, per hapio_api_reference.md §6.1
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined; // undefined = invalid input
  }

  async function handleCreate() {
    const name = createForm.Name.trim();
    if (!name) { setCreateStatus({ text: 'Name is required.', cls: 'err' }); return; }
    const maxSimul = parseMaxSimultaneous(createForm.MaxSimultaneousBookings);
    if (maxSimul === undefined) { setCreateStatus({ text: 'Max simultaneous bookings must be a non-negative number, or left blank for unlimited.', cls: 'err' }); return; }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const body = { name, enabled: createForm.Enabled };
    if (maxSimul !== null) body.max_simultaneous_bookings = maxSimul;
    const result = await hapioCallCtx('POST', RESOURCES_PATH, body);
    const created = unwrapOne(result);
    if (result.ok && created) {
      setItems((prev) => [...(prev || []), created]);
      setCreateForm(EMPTY_CREATE_FORM);
      setCreateStatus({ text: `✔ Created — id ${created.id}. Opened below.`, cls: 'ok' });
      selectRow(created);
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.id) return null;
      setEditForm({
        Name: row.name ?? '',
        MaxSimultaneousBookings: row.max_simultaneous_bookings != null ? String(row.max_simultaneous_bookings) : '',
        Enabled: row.enabled !== false,
      });
      setSaveStatus({ text: '', cls: '' });
      return row.id;
    });
  }

  async function handleSaveEdit(row) {
    const name = (editForm.Name || '').trim();
    if (!name) { setSaveStatus({ text: 'Name is required.', cls: 'err' }); return; }
    const maxSimul = parseMaxSimultaneous(editForm.MaxSimultaneousBookings);
    if (maxSimul === undefined) { setSaveStatus({ text: 'Max simultaneous bookings must be a non-negative number, or left blank for unlimited.', cls: 'err' }); return; }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const body = { name, max_simultaneous_bookings: maxSimul, enabled: editForm.Enabled };
    const result = await hapioCallCtx('PATCH', `${RESOURCES_PATH}/${row.id}`, body);
    if (result.ok) {
      setItems((prev) => prev.map((it) => (it.id === row.id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved.', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleEnabled(row, enabled) {
    const key = `row-${row.id}`;
    setRowStatus((prev) => ({ ...prev, [key]: { text: enabled ? 'Enabling…' : 'Disabling…', cls: '' } }));
    const result = await hapioCallCtx('PATCH', `${RESOURCES_PATH}/${row.id}`, { enabled });
    if (result.ok) {
      setItems((prev) => prev.map((it) => (it.id === row.id ? { ...it, enabled } : it)));
      setRowStatus((prev) => ({ ...prev, [key]: { text: '', cls: '' } }));
      if (selectedId === row.id) setEditForm((f) => ({ ...f, Enabled: enabled }));
    } else {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 150)}`, cls: 'err' } }));
    }
  }

  async function handleDelete(row) {
    const key = `row-${row.id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: 'Deleting in Hapio…', cls: '' } }));
    const result = await hapioCallCtx('DELETE', `${RESOURCES_PATH}/${row.id}`);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still associated with a Service, or referenced by an existing Booking. ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    setItems((prev) => prev.filter((it) => it.id !== row.id));
    setSelectedId((prev) => (prev === row.id ? null : prev));
  }

  return (
    <div className="card">
      <h2>Hapio Resources — manage</h2>
      <p className="desc">
        A Hapio <strong>Resource</strong> is one bookable simulator rig (or instructor) — the physical
        thing a customer's booking actually occupies. Resources have no venue or shop of their own in
        Hapio's data model (hapio_api_reference.md §6.1); a rig's location only comes in indirectly,
        through the recurring schedule you'll eventually attach to it. This page lists and edits them
        straight from Hapio itself — there's no local NGCP copy to keep in sync, unlike the tcPOS/Medusa/
        Hapio Location pairing on the Locations page.
      </p>

      {!hapioConfigured ? (
        <p className="desc">Configure the Hapio connection (see "Connection settings" at the top of the page) to manage Resources.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new resource:</p>
          <div className="row">
            <div>
              <label>Name</label>
              <input type="text" maxLength={100} placeholder="Simulator #1" value={createForm.Name} onChange={(e) => setCreateForm((f) => ({ ...f, Name: e.target.value }))} />
            </div>
            <div>
              <label className="opt">Max simultaneous bookings</label>
              <input type="number" min={0} placeholder="Unlimited" value={createForm.MaxSimultaneousBookings} onChange={(e) => setCreateForm((f) => ({ ...f, MaxSimultaneousBookings: e.target.value }))} />
            </div>
            <div>
              <label className="checkbox-line" style={{ marginTop: 22 }}>
                <input type="checkbox" checked={createForm.Enabled} onChange={(e) => setCreateForm((f) => ({ ...f, Enabled: e.target.checked }))} />
                <span>Enabled</span>
              </label>
            </div>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create resource</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it and edit its name, capacity, or enabled state.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadAll}>Refresh list</button>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : items.length === 0 ? (
                <p className="desc">No Hapio Resources yet.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Name</th><th>Max simultaneous</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row) => {
                      const key = `row-${row.id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.id;
                      return (
                        <Fragment key={row.id}>
                          <tr
                            className={`clickable${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.name}</td>
                            <td>{row.max_simultaneous_bookings ?? 'Unlimited'}</td>
                            <td>{row.enabled === false ? <span className="pill archived">disabled</span> : <span className="pill">enabled</span>}</td>
                            <td>
                              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                                {row.enabled === false ? (
                                  <button className="btn secondary tiny" onClick={() => handleToggleEnabled(row, true)}>Enable</button>
                                ) : (
                                  <button className="btn muted tiny" onClick={() => handleToggleEnabled(row, false)}>Disable</button>
                                )}
                                {confirmDeleteId === row.id ? (
                                  <>
                                    <button className="btn danger tiny" onClick={() => handleDelete(row)}>Confirm delete</button>
                                    <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                                  </>
                                ) : (
                                  <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.id)}>Delete</button>
                                )}
                              </span>
                            </td>
                          </tr>
                          {status && status.text && (
                            <tr key={`${key}-status`}>
                              <td colSpan={4}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
                <p className="placeholder">Select a resource from the list to view or edit it.</p>
              ) : (() => {
                const row = (items || []).find((it) => it.id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.name}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    <div className="row">
                      <div>
                        <label>Name</label>
                        <input type="text" maxLength={100} value={editForm.Name} onChange={(e) => setEditForm((f) => ({ ...f, Name: e.target.value }))} />
                      </div>
                      <div>
                        <label className="opt">Max simultaneous bookings</label>
                        <input type="number" min={0} placeholder="Unlimited" value={editForm.MaxSimultaneousBookings} onChange={(e) => setEditForm((f) => ({ ...f, MaxSimultaneousBookings: e.target.value }))} />
                      </div>
                      <div>
                        <label className="checkbox-line" style={{ marginTop: 22 }}>
                          <input type="checkbox" checked={editForm.Enabled} onChange={(e) => setEditForm((f) => ({ ...f, Enabled: e.target.checked }))} />
                          <span>Enabled</span>
                        </label>
                      </div>
                    </div>
                    <p className="hint" style={{ marginTop: 4 }}>Id: {row.id}</p>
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
