import { Fragment, useEffect, useMemo, useState } from 'react';
import { ngcpListCountryReference, ngcpListCurrencyReference } from '../api.js';

// Added 2026-08-28, per explicit question/request ("Add a tab to manage Medusa regions (or are the medusa
// regions already set somewhere?"). Answer to the question first: until this page, a Medusa `Region` was
// only ever created via the QuickCreate wizard's step 6 (MedusaStructureStep.jsx, `POST
// /admin/ngcp/countries` — a custom NGCP route that bundles Region + TaxRegion + tax rates together in one
// idempotent-by-country call) or the same route's startup auto-heal in App.jsx. There was no page to
// LIST, EDIT, or DELETE an existing Medusa Region afterward — LocationsManagerPage.jsx/MedusaStoreTab.jsx
// only ever read a lightweight `id,name,currency_code` list to populate OTHER pickers (per-Region price
// rows, the Store's default Region). This page fills that real gap.
//
// Deliberate scope boundary: this page manages the bare Medusa `Region` resource only (name,
// currency_code, countries, automatic_taxes, payment_providers) — it does NOT create or manage a paired
// `TaxRegion`. If you need a Region+TaxRegion pair together (the common case for a brand-new country), the
// QuickCreate wizard's "Create Medusa Region + Tax Region" step is still the right tool — it's documented
// idempotent by country, so running it again for a Region created here (once its country/currency/VAT
// rate are in hand) just attaches a TaxRegion to the existing Region rather than duplicating it. This page
// is for browsing what already exists, correcting a Region's fields, or creating/deleting a bare Region
// outside that wizard flow.
//
// Same list+create+edit-detail-panel shape as RegionsManagerPage.jsx (tcPOS's own "Manage Regions"), minus
// the Archive concept — Medusa's Region has no archive flag, only a real DELETE.
//
// NOT independently confirmed against a real Medusa deployment yet (this app's "fails loud, not silently"
// posture applies): the `fields=id,name,currency_code,*countries,automatic_taxes,*payment_providers` list
// query mirrors the same `*relation` expansion syntax lib/cart.js's msListRegions already uses for the
// Store API (itself flagged unconfirmed there); and whether `POST /admin/regions/:id` accepts a bare
// `countries: [iso2, ...]` array as a full REPLACE (mirroring the create body shape) rather than needing a
// separate add/remove sub-route is an assumption, not a confirmed Medusa v2 Admin API nuance — a save that
// doesn't change countries the way you expect is the signal to revisit this.
const REGIONS_PATH = '/admin/regions';
const REGIONS_LIST_QUERY = `${REGIONS_PATH}?limit=1000&fields=id,name,currency_code,*countries,automatic_taxes,*payment_providers`;

const BLANK_FORM = { name: '', currency_code: '', countries: [], automatic_taxes: true, payment_providers: 'pp_system_default' };

// Only currencies this app already knows are available in Medusa (ngcp_currency_reference.MedusaCode set
// — the same correlation table RegionsManagerPage.jsx/ShopsManagerPage.jsx's own Currency pickers use),
// deduplicated by MedusaCode — a Region's `currency_code` is a bare Medusa concept (no tcPOS FK at all),
// but restricting the picker to this list keeps it from drifting out of sync with what CurrencyReference
// ManagerPage.jsx has actually confirmed exists in Medusa's own currency catalog.
function currencyOptionsFrom(currencyReference) {
  const seen = new Set();
  const options = [];
  for (const c of currencyReference) {
    if (!c.MedusaCode || seen.has(c.MedusaCode)) continue;
    seen.add(c.MedusaCode);
    options.push([c.MedusaCode, `${c.MedusaCode.toUpperCase()} — ${c.DisplayName || c.Name || c.Code}`]);
  }
  return options.sort((a, b) => a[1].localeCompare(b[1]));
}

// Medusa's `countries` field is lowercase ISO2 (per MedusaStructureStep.jsx's own `countries: [iso2]`) —
// this app's own Country reference table already carries `Alpha2` (uppercase) for exactly this purpose
// (see RegionsManagerPage.jsx's countryOptions, tcPOS's own numeric Country field aside).
function countryOptionsFrom(countryReference) {
  return countryReference
    .filter((c) => !c.Archived && c.Alpha2)
    .map((c) => [c.Alpha2.toLowerCase(), `${c.Alpha2.toUpperCase()} — ${c.Name}`])
    .sort((a, b) => a[1].localeCompare(b[1]));
}

function countriesLabel(row) {
  const list = Array.isArray(row.countries) ? row.countries : [];
  if (list.length === 0) return '—';
  return list.map((c) => (c.iso_2 || '').toUpperCase()).join(', ');
}

function paymentProvidersLabel(row) {
  const list = Array.isArray(row.payment_providers) ? row.payment_providers : [];
  return list.length === 0 ? '—' : list.map((p) => p.id).join(', ');
}

export default function MedusaRegionsManagerPage({ medusaCallCtx, medusaSignedIn }) {
  const [items, setItems] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [countryReference, setCountryReference] = useState([]);
  const [currencyReference, setCurrencyReference] = useState([]);
  useEffect(() => {
    ngcpListCountryReference().then((r) => { if (Array.isArray(r)) setCountryReference(r); });
    ngcpListCurrencyReference().then((r) => { if (Array.isArray(r)) setCurrencyReference(r); });
  }, []);
  const countryOptions = useMemo(() => countryOptionsFrom(countryReference), [countryReference]);
  const currencyOptions = useMemo(() => currencyOptionsFrom(currencyReference), [currencyReference]);

  const [createForm, setCreateForm] = useState(BLANK_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  async function loadItems() {
    if (!medusaSignedIn) { setItems(null); return; }
    setListStatus({ text: 'Loading Medusa Regions…', cls: '' });
    const result = await medusaCallCtx('GET', REGIONS_LIST_QUERY);
    if (result.ok && Array.isArray(result.data?.regions)) {
      setItems(result.data.regions);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: `Could not load Medusa Regions (${result.status}) — see Activity log.`, cls: 'err' });
    }
  }
  useEffect(() => { loadItems(); }, [medusaSignedIn]); // eslint-disable-line react-hooks/exhaustive-deps

  function bodyFrom(form) {
    return {
      name: form.name,
      currency_code: form.currency_code,
      countries: form.countries,
      automatic_taxes: !!form.automatic_taxes,
      payment_providers: (form.payment_providers || '').split(',').map((s) => s.trim()).filter(Boolean),
    };
  }

  async function handleCreate() {
    if (!createForm.name || !createForm.currency_code || createForm.countries.length === 0) {
      setCreateStatus({ text: 'Name, Currency, and at least one Country are required.', cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await medusaCallCtx('POST', REGIONS_PATH, bodyFrom(createForm));
    if (result.ok) {
      const newId = result.data?.region?.id;
      setCreateStatus({ text: `✔ Created${newId ? ` — Id ${newId}` : ''}.`, cls: 'ok' });
      setCreateForm(BLANK_FORM);
      await loadItems();
      if (newId) setSelectedId(newId);
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.id) return null;
      setEditForm({
        name: row.name ?? '',
        currency_code: row.currency_code ?? '',
        countries: (Array.isArray(row.countries) ? row.countries : []).map((c) => c.iso_2).filter(Boolean),
        automatic_taxes: !!row.automatic_taxes,
        payment_providers: (Array.isArray(row.payment_providers) ? row.payment_providers : []).map((p) => p.id).join(', '),
      });
      setSaveStatus({ text: '', cls: '' });
      return row.id;
    });
  }

  async function handleSaveEdit(row) {
    if (!editForm.name || !editForm.currency_code || editForm.countries.length === 0) {
      setSaveStatus({ text: 'Name, Currency, and at least one Country are required.', cls: 'err' });
      return;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await medusaCallCtx('POST', `${REGIONS_PATH}/${row.id}`, bodyFrom(editForm));
    if (!result.ok) {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    await loadItems();
    setSaveStatus({ text: '✔ Saved.', cls: 'ok' });
  }

  async function handleDelete(row) {
    const key = `row-${row.id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: 'Deleting…', cls: '' } }));
    const result = await medusaCallCtx('DELETE', `${REGIONS_PATH}/${row.id}`);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced (Customers/Orders/a Store default). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    setItems((prev) => (prev || []).filter((it) => it.id !== row.id));
    setSelectedId((prev) => (prev === row.id ? null : prev));
    setRowStatus((prev) => ({ ...prev, [key]: { text: '✔ Deleted.', cls: 'ok' } }));
  }

  function toggleCountry(form, setForm, iso2) {
    setForm((f) => ({
      ...f,
      countries: f.countries.includes(iso2) ? f.countries.filter((c) => c !== iso2) : [...f.countries, iso2],
    }));
  }

  function CountryChecklist({ form, setForm }) {
    return (
      <div style={{ maxHeight: 160, overflowY: 'auto', border: '1px solid var(--border, #ddd)', borderRadius: 4, padding: 6 }}>
        {countryOptions.map(([v, l]) => (
          <label key={v} className="checkbox-line" style={{ marginTop: 0, display: 'block' }}>
            <input type="checkbox" checked={form.countries.includes(v)} onChange={() => toggleCountry(form, setForm, v)} />
            <span>{l}</span>
          </label>
        ))}
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Medusa Regions — manage</h2>
      <p className="desc">
        Medusa's own `Region` entity (pure customer geography/currency/tax-provider grouping — no
        ownership dimension at all). Create, edit, or delete a Region here directly. To also attach a
        matching TaxRegion, use the QuickCreate wizard's "Create Medusa Region + Tax Region" step instead
        (or afterward — it's idempotent by country, so it reuses a Region created here rather than
        duplicating it).
      </p>

      {!medusaSignedIn ? (
        <p className="desc">Sign in to Medusa (see "Connection settings" at the top of the page) to manage Regions.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new Region:</p>
          <div className="row">
            <div>
              <label>Name</label>
              <input type="text" maxLength={64} placeholder="Switzerland" value={createForm.name} onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div>
              <label className="opt">Currency</label>
              <select value={createForm.currency_code} onChange={(e) => setCreateForm((f) => ({ ...f, currency_code: e.target.value }))}>
                <option value="">— select —</option>
                {currencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              {currencyOptions.length === 0 && (
                <p className="hint" style={{ marginTop: 2 }}>
                  No currencies confirmed available in Medusa yet — set one up at #/manage/currency-reference first.
                </p>
              )}
            </div>
            <div>
              <label className="checkbox-line">
                <input type="checkbox" checked={createForm.automatic_taxes} onChange={(e) => setCreateForm((f) => ({ ...f, automatic_taxes: e.target.checked }))} />
                <span>Automatic taxes at checkout</span>
              </label>
            </div>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <div style={{ flexGrow: 1 }}>
              <label className="opt">Countries</label>
              <CountryChecklist form={createForm} setForm={setCreateForm} />
            </div>
            <div>
              <label className="opt">Payment providers (comma-separated)</label>
              <input type="text" value={createForm.payment_providers} onChange={(e) => setCreateForm((f) => ({ ...f, payment_providers: e.target.value }))} placeholder="pp_system_default" />
            </div>
          </div>
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn" onClick={handleCreate}>Create Region</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — its fields, fully editable.</p>

          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn secondary" onClick={loadItems}>Refresh list</button>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : items.length === 0 ? (
                <p className="desc">No Medusa Regions yet.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr><th>Id</th><th>Name</th><th>Currency</th><th>Countries</th><th>Auto taxes</th><th>Payment providers</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {items.map((row) => {
                      const key = `row-${row.id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.id;
                      return (
                        <Fragment key={row.id}>
                          <tr className={`clickable${isSelected ? ' selected' : ''}`} onClick={() => selectRow(row)}>
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.id}</td>
                            <td>{row.name}</td>
                            <td>{String(row.currency_code || '').toUpperCase()}</td>
                            <td>{countriesLabel(row)}</td>
                            <td>{row.automatic_taxes ? 'yes' : 'no'}</td>
                            <td>{paymentProvidersLabel(row)}</td>
                            <td>
                              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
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
              {selectedId == null || !editForm ? (
                <p className="placeholder">Select a Region from the list to view or edit it.</p>
              ) : (() => {
                const row = (items || []).find((it) => it.id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.name} — Id {row.id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    <div className="row">
                      <div>
                        <label>Name</label>
                        <input type="text" maxLength={64} value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} />
                      </div>
                      <div>
                        <label className="opt">Currency</label>
                        <select value={editForm.currency_code} onChange={(e) => setEditForm((f) => ({ ...f, currency_code: e.target.value }))}>
                          <option value="">— select —</option>
                          {currencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          {editForm.currency_code && !currencyOptions.some(([v]) => v === editForm.currency_code) && (
                            <option value={editForm.currency_code}>{editForm.currency_code.toUpperCase()} (not in the confirmed-available list)</option>
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="checkbox-line">
                          <input type="checkbox" checked={editForm.automatic_taxes} onChange={(e) => setEditForm((f) => ({ ...f, automatic_taxes: e.target.checked }))} />
                          <span>Automatic taxes at checkout</span>
                        </label>
                      </div>
                    </div>
                    <div className="row" style={{ marginTop: 8 }}>
                      <div style={{ flexGrow: 1 }}>
                        <label className="opt">Countries</label>
                        <CountryChecklist form={editForm} setForm={setEditForm} />
                      </div>
                      <div>
                        <label className="opt">Payment providers (comma-separated)</label>
                        <input type="text" value={editForm.payment_providers} onChange={(e) => setEditForm((f) => ({ ...f, payment_providers: e.target.value }))} placeholder="pp_system_default" />
                      </div>
                    </div>
                    <div className="btn-row" style={{ marginTop: 10 }}>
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
