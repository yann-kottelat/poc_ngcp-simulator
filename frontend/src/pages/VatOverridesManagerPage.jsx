import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpListCountryReference,
} from '../api.js';

const VAT_OVERRIDES_PATH = '/api/erp/1.0/VatOverrides';
const VATS_PATH = '/api/erp/1.0/Vats';
const REGIONS_PATH = '/api/erp/1.0/Regions';

// `VatOverrides` — the per-region VAT rate override/substitution grid tcPOS
// shows directly on Admin › VAT › Definition, right under a VAT's own
// Code/Description/VAT%/Notes fields: Region / Country / State / "Overwrite
// VAT%" / "Overwrite Description" / "Substitute VAT" — built from a
// screenshot of exactly that screen. `VatId` (which VAT this override
// belongs to) isn't a visible grid column there because Admin already has
// you looking at that VAT's own record; here it's a required dropdown on
// this page's create/edit form since this page lists overrides across every
// VAT, not nested under one.
//
// tcPOS also has a *separate*, similarly-shaped `VatModifications` entity
// (same six fields, plus a required `ModificationDate`) behind a
// neighbouring "VAT Modifications" tab in Admin, for time-based rate
// changes — kumo_api_reference_full.md documents both, and
// tcpos_vat_creation.md's own open questions (§10) flag that which of the
// two a given deployment actually drives isn't nailed down. This page only
// covers `VatOverrides` — the one with a 1:1 field match to the screenshot
// (no extra required date) — since that's what was actually shown. If it
// turns out a deployment relies on `VatModifications` instead, confirm with
// Zucchetti/tcPOS support before assuming this page covers it.
//
// No archive here, unlike Currency/VAT/Region/Visibility Criteria: none of
// those combobxes/pickers elsewhere in this app read VatOverrides, so
// there's nothing to hide from a picker — just a real create/edit/delete
// against tcPOS, same list+detail-panel shape as Regions/Visibility
// Criteria/Shop Owners/Shop Types.
function vatLabel(vats, id) {
  if (id === null || id === undefined || id === '') return '—';
  const v = (vats || []).find((x) => x.Id === Number(id));
  return v ? `${v.Code}${v.Description ? ` — ${v.Description}` : ''} (Id ${v.Id})` : `Id ${id}`;
}

function regionLabel(regions, id) {
  if (id === null || id === undefined || id === '') return '—';
  const r = (regions || []).find((x) => x.Id === Number(id));
  return r ? `${r.Code}${r.Description ? ` — ${r.Description}` : ''} (Id ${r.Id})` : `Id ${id}`;
}

// Same Country reference table (#/manage/countries) and unpadded-numeric-
// string key convention used everywhere else in this app (RegionsManagerPage,
// RegionTaxesStep, ...) — Kumo's `Country` field is a plain int (e.g. 40),
// the reference table's `NumericCode` is the zero-padded ISO string ("040").
function countryLabel(countryReference, code) {
  if (code === null || code === undefined || code === '') return '—';
  const match = countryReference.find((c) => String(Number(c.NumericCode)) === String(code));
  return match ? `${code} — ${match.Name}` : String(code);
}

const EMPTY_FORM = {
  VatId: '', RegionId: '', Country: '', State: '', VatPercent: '', Description: '', NewVatId: '',
};

export default function VatOverridesManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [vats, setVats] = useState([]);
  const [regions, setRegions] = useState([]);

  // Loaded independently of Kumo sign-in — this table lives entirely in
  // this app's own backend, never Kumo.
  const [countryReference, setCountryReference] = useState([]);
  const countryOptions = useMemo(
    () => countryReference
      .filter((c) => !c.Archived)
      .map((c) => [String(Number(c.NumericCode)), `${Number(c.NumericCode)} — ${c.Name}`])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [countryReference]
  );
  useEffect(() => {
    ngcpListCountryReference().then((result) => { if (Array.isArray(result)) setCountryReference(result); });
  }, []);

  const [createForm, setCreateForm] = useState(EMPTY_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadTokenRef = useRef(0);

  async function loadLookups() {
    if (!kumoSignedIn) { setVats([]); setRegions([]); return; }
    const [vResult, rResult] = await Promise.all([
      fetchKumoEntities(proxyCall, VATS_PATH),
      fetchKumoEntities(proxyCall, REGIONS_PATH),
    ]);
    if (vResult.ok && Array.isArray(vResult.data)) setVats(vResult.data);
    if (rResult.ok && Array.isArray(rResult.data)) setRegions(rResult.data);
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading VAT rate overrides…', cls: '' });
    const result = await fetchKumoEntities(proxyCall, VAT_OVERRIDES_PATH);
    if (myToken !== loadTokenRef.current) return;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load VAT rate overrides — see Activity log.', cls: 'err' });
    }
  }

  useEffect(() => {
    loadLookups();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  function buildBody(form) {
    const body = { VatId: Number(form.VatId) };
    if (form.RegionId !== '') body.RegionId = Number(form.RegionId);
    if (form.Country !== '') body.Country = Number(form.Country);
    if (form.State !== '') body.State = Number(form.State);
    if (form.VatPercent !== '') body.VatPercent = Number(form.VatPercent);
    if (form.Description !== '') body.Description = form.Description;
    if (form.NewVatId !== '') body.NewVatId = Number(form.NewVatId);
    return body;
  }

  async function handleCreate() {
    if (createForm.VatId === '') {
      setCreateStatus({ text: 'VAT required — pick which VAT this override belongs to.', cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, VAT_OVERRIDES_PATH, buildBody(createForm));
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => [...(prev || []), result.data]);
      setCreateForm(EMPTY_FORM);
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
        VatId: row.VatId != null ? String(row.VatId) : '',
        RegionId: row.RegionId != null ? String(row.RegionId) : '',
        Country: row.Country != null ? String(row.Country) : '',
        State: row.State != null ? String(row.State) : '',
        VatPercent: row.VatPercent != null ? String(row.VatPercent) : '',
        Description: row.Description ?? '',
        NewVatId: row.NewVatId != null ? String(row.NewVatId) : '',
      });
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    if (editForm.VatId === '') {
      setSaveStatus({ text: 'VAT required.', cls: 'err' });
      return;
    }
    const body = buildBody(editForm);
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, VAT_OVERRIDES_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting override ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, VAT_OVERRIDES_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  return (
    <div className="card">
      <h2>VAT rate overrides — manage</h2>
      <p className="desc">
        Per-region VAT rate overrides/substitutions — the grid tcPOS shows directly on the VAT Definition
        screen (Admin › VAT › Definition), under a VAT's own Code/Description/VAT%/Notes fields: pick a
        Region and/or Country/State combination where a different rate should apply instead of the VAT's
        own percentage, or substitute an entirely different VAT. Backed by tcPOS's own real{' '}
        <code>VatOverrides</code> entity (create/edit/delete are genuine tcPOS API calls, same as
        Currency/VAT/Region).
      </p>
      <p className="desc" style={{ marginTop: 4 }}>
        No archive here (unlike Currency/VAT/Region/Visibility Criteria) — nothing else in this app reads
        these to populate a dropdown, so there's nothing to hide from a picker; only create, edit, and a
        real delete.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage VAT rate overrides.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new override:</p>
          <div className="row">
            <div>
              <label>VAT</label>
              <select value={createForm.VatId} onChange={(e) => setCreateForm((f) => ({ ...f, VatId: e.target.value }))}>
                <option value="">Select a VAT…</option>
                {vats.map((v) => <option key={v.Id} value={v.Id}>{v.Code}{v.Description ? ` — ${v.Description}` : ''} (Id {v.Id})</option>)}
              </select>
            </div>
            <div>
              <label className="opt">Region</label>
              <select value={createForm.RegionId} onChange={(e) => setCreateForm((f) => ({ ...f, RegionId: e.target.value }))}>
                <option value="">None</option>
                {regions.map((r) => <option key={r.Id} value={r.Id}>{r.Code}{r.Description ? ` — ${r.Description}` : ''} (Id {r.Id})</option>)}
              </select>
            </div>
            <div>
              <label className="opt">Country</label>
              <select value={createForm.Country} onChange={(e) => setCreateForm((f) => ({ ...f, Country: e.target.value }))}>
                <option value="">None</option>
                {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label className="opt">State</label>
              <input type="number" value={createForm.State} onChange={(e) => setCreateForm((f) => ({ ...f, State: e.target.value }))} placeholder="e.g. a US state code" />
            </div>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label className="opt">Overwrite VAT%</label>
              <input type="number" step="0.001" value={createForm.VatPercent} onChange={(e) => setCreateForm((f) => ({ ...f, VatPercent: e.target.value }))} placeholder="e.g. 7" />
            </div>
            <div>
              <label className="opt">Overwrite Description</label>
              <input type="text" maxLength={40} value={createForm.Description} onChange={(e) => setCreateForm((f) => ({ ...f, Description: e.target.value }))} />
            </div>
            <div>
              <label className="opt">Substitute VAT</label>
              <select value={createForm.NewVatId} onChange={(e) => setCreateForm((f) => ({ ...f, NewVatId: e.target.value }))}>
                <option value="">None</option>
                {vats.map((v) => <option key={v.Id} value={v.Id}>{v.Code}{v.Description ? ` — ${v.Description}` : ''} (Id {v.Id})</option>)}
              </select>
            </div>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create override</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — its fields, with Save/Delete.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadItems}>Refresh list</button>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : items.length === 0 ? (
                <p className="desc">No VAT rate overrides yet.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>VAT</th><th>Region</th><th>Country</th><th>State</th>
                      <th>Overwrite VAT%</th><th>Overwrite Description</th><th>Substitute VAT</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row) => {
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      return (
                        <Fragment key={row.Id}>
                          <tr className={`clickable${isSelected ? ' selected' : ''}`} onClick={() => selectRow(row)}>
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{vatLabel(vats, row.VatId)}</td>
                            <td>{regionLabel(regions, row.RegionId)}</td>
                            <td>{countryLabel(countryReference, row.Country)}</td>
                            <td>{row.State ?? '—'}</td>
                            <td>{row.VatPercent ?? '—'}</td>
                            <td>{row.Description ?? '—'}</td>
                            <td>{vatLabel(vats, row.NewVatId)}</td>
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
                          {status && (
                            <tr key={`${key}-status`}>
                              <td colSpan={9}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
                <p className="placeholder">Select an override from the list to view or edit it.</p>
              ) : (() => {
                const row = (items || []).find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing override — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    <div className="row">
                      <div>
                        <label>VAT</label>
                        <select value={editForm.VatId} onChange={(e) => setEditForm((f) => ({ ...f, VatId: e.target.value }))}>
                          <option value="">Select a VAT…</option>
                          {vats.map((v) => <option key={v.Id} value={v.Id}>{v.Code}{v.Description ? ` — ${v.Description}` : ''} (Id {v.Id})</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="opt">Region</label>
                        <select value={editForm.RegionId} onChange={(e) => setEditForm((f) => ({ ...f, RegionId: e.target.value }))}>
                          <option value="">None</option>
                          {regions.map((r) => <option key={r.Id} value={r.Id}>{r.Code}{r.Description ? ` — ${r.Description}` : ''} (Id {r.Id})</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="opt">Country</label>
                        <select value={editForm.Country} onChange={(e) => setEditForm((f) => ({ ...f, Country: e.target.value }))}>
                          <option value="">None</option>
                          {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="opt">State</label>
                        <input type="number" value={editForm.State} onChange={(e) => setEditForm((f) => ({ ...f, State: e.target.value }))} />
                      </div>
                    </div>
                    <div className="row" style={{ marginTop: 12 }}>
                      <div>
                        <label className="opt">Overwrite VAT%</label>
                        <input type="number" step="0.001" value={editForm.VatPercent} onChange={(e) => setEditForm((f) => ({ ...f, VatPercent: e.target.value }))} />
                      </div>
                      <div>
                        <label className="opt">Overwrite Description</label>
                        <input type="text" maxLength={40} value={editForm.Description} onChange={(e) => setEditForm((f) => ({ ...f, Description: e.target.value }))} />
                      </div>
                      <div>
                        <label className="opt">Substitute VAT</label>
                        <select value={editForm.NewVatId} onChange={(e) => setEditForm((f) => ({ ...f, NewVatId: e.target.value }))}>
                          <option value="">None</option>
                          {vats.map((v) => <option key={v.Id} value={v.Id}>{v.Code}{v.Description ? ` — ${v.Description}` : ''} (Id {v.Id})</option>)}
                        </select>
                      </div>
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
