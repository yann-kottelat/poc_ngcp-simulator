import { Fragment, useEffect, useState } from 'react';

// BookingEngine's Resource - one simulator rig - alongside Lounge and Product. Ported from the
// HapioEngine version of this page on 2026-09-17, when the Hapio connector was removed.
//
// A Resource carries a venue explicitly, which Hapio's did not - it was a flat project-scoped list
// tied to a venue only indirectly, through the schedules attached to it later.
//
// TWO FIELDS, NOT ONE, and the difference is the thing to get right. The engine's 2026-09-22 revision
// split the single `lounge_id` into:
//
//   home_lounge_id  WHOSE RECORD THIS IS. Ownership. NGCP filters edit access on it.
//   lounge_ids      WHERE IT MAY BE BOOKED. Bookability, one row per Lounge in `resource_lounge`.
//
// For a rig the two are always the same one Lounge, and that is exactly why confusing them is
// dangerous: for a Resource that works at one venue both questions have the same answer, so the
// mistake is invisible here and only surfaces on a travelling instructor, whose calendar silently
// empties at every venue but one.
//
// KIND decides how many memberships are allowed. A `fixture` - a rig, bolted to a floor - may
// belong to exactly ONE Lounge (R5), and Racing Unleashed runs twenty of them per venue, each its own
// Resource of capacity 1. A `staff` Resource may travel, and has capacity exactly 1 for a different
// reason: one person cannot be in two places (R1a), which the engine now enforces rather than warns
// about - including against an omitted capacity, since NULL there means UNLIMITED and would make a
// coach bookable into any number of simultaneous lessons.
//
// Everything else is the same call with a different noun: GET/POST/PATCH/DELETE on /resources.
// metadata/protected_metadata are still left alone - free-form JSON editing was never asked for.
//
// No local link table here: a Resource has no tcPOS or Medusa counterpart to pair against, so this
// page lists straight from the engine rather than caching an id.
const RESOURCES_PATH = '/resources';
const LOUNGES_PATH   = '/lounges';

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

// Kind defaults to `fixture`: at Racing Unleashed the overwhelming majority of Resources are
// simulator rigs, twenty per venue, each its own Resource of capacity 1.
const EMPTY_CREATE_FORM = { Name: '', LoungeId: '', Kind: 'fixture', MaxSimultaneousBookings: '', Enabled: true };

export default function BookingEngineResourcesManagerPage({ engineCallCtx, engineConfigured }) {
  const [items, setItems] = useState(null);
  const [lounges, setLounges] = useState([]);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(EMPTY_CREATE_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  async function loadAll() {
    if (!engineConfigured) { setItems(null); return; }
    setListStatus({ text: 'Loading Resources…', cls: '' });
    // Lounges are fetched alongside, not lazily: the create form cannot be used without one, and
    // the list shows which Lounge each rig belongs to.
    const loungeResult = await engineCallCtx('GET', `${LOUNGES_PATH}?per_page=100`);
    setLounges(unwrapList(loungeResult) || []);
    const result = await engineCallCtx('GET', `${RESOURCES_PATH}?per_page=100`);
    const list = unwrapList(result);
    if (list) {
      setItems(list);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: `Could not load Resources (${result.status}) — see Activity log.`, cls: 'err' });
    }
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

  function loungeName(id) {
    if (!id) return '—';
    return lounges.find((l) => l.id === id)?.name || `Id ${String(id).slice(0, 8)}…`;
  }

  function parseMaxSimultaneous(value) {
    const trimmed = String(value ?? '').trim();
    if (trimmed === '') return null; // unlimited, per hapio_api_reference.md §6.1
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined; // undefined = invalid input
  }

  async function handleCreate() {
    const name = createForm.Name.trim();
    if (!name) { setCreateStatus({ text: 'Name is required.', cls: 'err' }); return; }
    // Required by the engine, so it is required here - a 400 from the API is a worse way to learn it.
    if (!createForm.LoungeId) { setCreateStatus({ text: 'Lounge is required — it is both the home Lounge and, for a fixture, the only Lounge it can be booked at.', cls: 'err' }); return; }
    const maxSimul = parseMaxSimultaneous(createForm.MaxSimultaneousBookings);
    if (maxSimul === undefined) { setCreateStatus({ text: 'Max simultaneous bookings must be a non-negative number, or left blank for unlimited.', cls: 'err' }); return; }

    const kind = createForm.Kind || 'fixture';
    // R1a, refused here rather than by the engine so the field is named on the screen that has it.
    // Blank is not "unset" downstream - it is UNLIMITED - which is why a blank is filled in as 1 for
    // staff rather than sent as null.
    if (kind === 'staff' && maxSimul !== null && maxSimul !== 1) {
      setCreateStatus({ text: 'A staff Resource has capacity 1: one person cannot be in two places. Leave it blank or set 1.', cls: 'err' });
      return;
    }

    setCreateStatus({ text: 'Creating…', cls: '' });
    // home_lounge_id AND lounge_ids. Sending only the home Lounge would leave the Resource owned by a
    // venue it cannot be booked at - an empty calendar everywhere, with no error, because the rule
    // that protects this fires on the membership row and there would be none.
    const body = {
      name,
      kind,
      home_lounge_id: createForm.LoungeId,
      lounge_ids: [createForm.LoungeId],
      enabled: createForm.Enabled,
    };
    if (kind === 'staff') body.max_simultaneous_bookings = 1;
    else if (maxSimul !== null) body.max_simultaneous_bookings = maxSimul;
    const result = await engineCallCtx('POST', RESOURCES_PATH, body);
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
        Kind: row.kind || 'fixture',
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
    if ((editForm.Kind || row.kind) === 'staff' && maxSimul !== null && maxSimul !== 1) {
      setSaveStatus({ text: 'A staff Resource has capacity 1: one person cannot be in two places.', cls: 'err' });
      return;
    }
    // PATCH deliberately does NOT carry lounge_ids: the membership set is edited one Lounge at a time
    // through /resources/{id}/lounges, so a full-object save that forgot the field cannot unbook a
    // travelling instructor everywhere at once.
    const body = {
      name,
      max_simultaneous_bookings: (editForm.Kind || row.kind) === 'staff' ? 1 : maxSimul,
      enabled: editForm.Enabled,
    };
    const result = await engineCallCtx('PATCH', `${RESOURCES_PATH}/${row.id}`, body);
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
    const result = await engineCallCtx('PATCH', `${RESOURCES_PATH}/${row.id}`, { enabled });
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
    const result = await engineCallCtx('DELETE', `${RESOURCES_PATH}/${row.id}`);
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
        A BookingEngine <strong>Resource</strong> is one bookable simulator rig (or instructor) — the physical
        thing a customer's booking actually occupies. Resources have no venue or shop of their own in
        Hapio's data model (hapio_api_reference.md §6.1); a rig's location only comes in indirectly,
        through the recurring schedule you'll eventually attach to it. This page lists and edits them
        straight from Hapio itself — there's no local NGCP copy to keep in sync, unlike the tcPOS/Medusa/
        Hapio Location pairing on the Locations page.
      </p>

      {!engineConfigured ? (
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
              <label>Home Lounge</label>
              <select value={createForm.LoungeId} onChange={(e) => setCreateForm((f) => ({ ...f, LoungeId: e.target.value }))}>
                <option value="">— pick a Lounge —</option>
                {lounges.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <p className="hint" style={{ marginTop: 4 }}>
                Owns the record, and is also the first membership — a new Resource is bookable here.
              </p>
            </div>
            <div>
              <label>Kind</label>
              <select value={createForm.Kind} onChange={(e) => setCreateForm((f) => ({ ...f, Kind: e.target.value }))}>
                <option value="fixture">fixture — a rig, one Lounge only</option>
                <option value="staff">staff — a person, may work at several</option>
              </select>
            </div>
            <div className="col">
              <label className="opt">Max simultaneous bookings</label>
              <input
                type="number" min={1}
                placeholder={createForm.Kind === 'staff' ? '1' : 'Unlimited'}
                disabled={createForm.Kind === 'staff'}
                value={createForm.Kind === 'staff' ? '1' : createForm.MaxSimultaneousBookings}
                onChange={(e) => setCreateForm((f) => ({ ...f, MaxSimultaneousBookings: e.target.value }))}
              />
              <p className="hint" style={{ marginTop: 4 }}>
                {createForm.Kind === 'staff'
                  ? 'Fixed at 1 — one person cannot be in two places.'
                  : 'One rig is one Resource of capacity 1. Blank means UNLIMITED, which is almost never what a rig wants.'}
              </p>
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
          <p className="hint">Click a row below to open it and edit its name, capacity, or enabled state. The Lounge is fixed at creation and cannot be changed afterwards.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadAll}>Refresh list</button>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : items.length === 0 ? (
                <p className="desc">No Resources yet.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Name</th><th>Lounge</th><th>Max simultaneous</th><th>Status</th><th>Actions</th>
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
                            <td>{loungeName(row.home_lounge_id)}{
                              Array.isArray(row.lounge_ids) && row.lounge_ids.length > 1
                                ? ` +${row.lounge_ids.length - 1} more` : ''
                            }</td>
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
                    <p className="hint" style={{ marginTop: 4 }}>
                      Id: {row.id} &nbsp;·&nbsp; Kind: {row.kind || 'fixture'} &nbsp;·&nbsp;
                      Home Lounge: {loungeName(row.home_lounge_id)} <em>(who owns the record)</em>
                      &nbsp;·&nbsp; Bookable at: {
                        (Array.isArray(row.lounge_ids) && row.lounge_ids.length
                          ? row.lounge_ids : [row.home_lounge_id]).map(loungeName).join(', ')
                      }
                    </p>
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
