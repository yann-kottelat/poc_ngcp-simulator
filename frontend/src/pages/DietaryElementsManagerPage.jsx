import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
} from '../api.js';

// New 2026-08-25, per explicit instruction: "is the list of the attributes or so editable with
// KUMO. Please create a tab for the dietary elements edition". Addendum 24's ArticleDietaryPanel (on
// ArticlesManagerPage.jsx's own "Dietary" tab) only reads/writes each attribute's per-Article *value*
// (CustomAttrData) — it never let you touch the *definitions* themselves: what categories exist, what
// attributes each one has. This page is that missing piece: full CRUD on `CustomAttrCategories` and
// `CustomAttributes`, the same two real Kumo entities the Dietary tab is itself built on (see that
// tab's own header comment for how "Dietary" was confirmed to be tcPOS's generic Custom Attributes
// framework, pre-seeded with four categories — Properties/Other Information/Nutritional Values/
// Allergens — rather than a bespoke entity).
//
// Yes — both entities are ordinary Kumo entities like every other one this app manages, so they take
// the same generic POST/PUT/DELETE this app's fetchKumoEntities/createKumoEntity/updateKumoEntity/
// deleteKumoEntity helpers already use everywhere else. The reference doc's "in: X · out: Y" notation
// under each entity's heading (initially easy to misread as a read/write permission marker) is
// actually just FK-relationship graph degree — see the doc's own legend ("Rank | Entity | Degree | In
// | Out | Fields | Domain", "...ranked by total degree (in + out connections)") — it says nothing
// about which HTTP verbs an entity accepts.
//
// One internal 2-tab strip (Categories / Attributes) rather than two separate top-level routes, since
// they're really one small screen: you can't usefully pick a Category for a new Attribute without
// having Categories in view already. Each tab is its own near-copy of VatsManagerPage.jsx's
// list+detail `.split-layout` shape (Vats was the direct template — same Create-form-above-list,
// click-a-row-to-open-its-detail-panel design), just with checkbox-field support added (borrowed from
// ArticlesManagerPage.jsx's own more complete FieldInput/parseFieldValue, which Vats never needed since
// none of its own fields are booleans).
//
// No archive here, unlike Currency/VAT/Region/Visibility Criteria — same reasoning
// VatOverridesManagerPage.jsx already documents for itself: nothing else in this app reads Custom
// Attribute Categories/Custom Attributes through the archive ledger (the Dietary tab's own
// ArticleDietaryPanel reads them live, not filtered through `ngcpGetArchived`), so there's nothing to
// hide from a picker — just a real create/edit/delete against tcPOS. This also sidesteps needing a
// backend change: the archive ledger's `/api/ngcp/archived` endpoint is a hardcoded switch over a fixed
// list of entity-type strings in Program.cs, and extending it isn't something this sandbox can
// compile-verify.
const CUSTOM_ATTR_CATEGORIES_PATH = '/api/erp/1.0/CustomAttrCategories';
const CUSTOM_ATTRIBUTES_PATH = '/api/erp/1.0/CustomAttributes';

const CATEGORY_FIELDS = [
  { key: 'Code', label: 'Code', required: true, placeholder: 'ALLERGENS', maxLength: 20 },
  { key: 'Description', label: 'Description', required: true, placeholder: 'Allergens', maxLength: 40 },
  { key: 'IsPrintable', label: 'Printable', type: 'checkbox' },
  { key: 'IsSystem', label: 'System category', type: 'checkbox', default: false },
];

// AttributeType is a confirmed 0-7 enum, but the tcPOS manual only names 7 labels for those 8 values
// and never states the numeric mapping (see ArticlesManagerPage.jsx's own Dietary-tab comment on this
// exact gap) — so rather than guess, it's left as a raw number here, flagged as such, same "flag it,
// don't guess" convention this app already follows for AttributeType's own kin (Discount/Supplement
// behaviour, Printing behaviour) before those were separately confirmed against real screenshots.
const ATTRIBUTE_FIELDS = [
  { key: 'AttributeName', label: 'Attribute name', required: true, placeholder: 'Gluten-free', maxLength: 40 },
  { key: 'CategoryId', label: 'Category', type: 'select', required: true },
  { key: 'AttributeType', label: 'Attribute type (raw 0-7 — tcPOS manual names 7 labels for 8 values, mapping unconfirmed)', type: 'number', default: 0, required: true },
  { key: 'Code', label: 'Code', placeholder: 'GLUTEN_FREE', maxLength: 20 },
  { key: 'ShortAttributeName', label: 'Short name', placeholder: 'Gluten-free', maxLength: 20 },
];

function categoryLabel(categories, id) {
  if (id === null || id === undefined || id === '') return '—';
  const c = (categories || []).find((x) => x.Id === Number(id));
  return c ? `${c.Code}${c.Description ? ` — ${c.Description}` : ''} (Id ${c.Id})` : `Id ${id}`;
}

function parseFieldValue(field, raw) {
  if (field.type === 'checkbox') return !!raw;
  if (field.type === 'number' || field.type === 'select') return raw === '' || raw === undefined ? undefined : Number(raw);
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState(fields) {
  const state = {};
  for (const f of fields) {
    if (f.type === 'checkbox') state[f.key] = f.default !== undefined ? !!f.default : false;
    else state[f.key] = f.default !== undefined ? String(f.default) : '';
  }
  return state;
}

function formStateFromRow(fields, row) {
  const state = {};
  for (const f of fields) {
    if (f.type === 'checkbox') state[f.key] = !!row[f.key];
    else state[f.key] = row[f.key] !== undefined && row[f.key] !== null ? String(row[f.key]) : '';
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
        <option value="">— select —</option>
        {(options || []).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    );
  }
  return (
    <input
      type={field.type === 'number' ? 'number' : 'text'}
      maxLength={field.maxLength}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder}
    />
  );
}

// One generic list+detail block, parameterized per entity — Categories and Attributes are structurally
// identical (same create-form/list/detail-panel/delete shape as VatsManagerPage.jsx), they just differ
// in FIELDS, path, and (for Attributes) needing the live Categories list for its CategoryId picker.
function EntityCrudBlock({
  proxyCall, kumoSignedIn, path, fields, fieldOptions, entityLabel, columns, loadExtra,
}) {
  const [items, setItems] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(() => defaultFormState(fields));
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadTokenRef = useRef(0);

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: `Loading ${entityLabel}…`, cls: '' });
    const result = await fetchKumoEntities(proxyCall, path);
    if (loadExtra) await loadExtra();
    if (myToken !== loadTokenRef.current) return;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: `Could not load ${entityLabel} — see Activity log.`, cls: 'err' });
    }
  }

  useEffect(() => {
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    const body = {};
    for (const f of fields) {
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = fields.filter((f) => f.required && (body[f.key] === undefined || body[f.key] === ''));
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, path, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => [...(prev || []), result.data]);
      setCreateForm(defaultFormState(fields));
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below.`, cls: 'ok' });
      selectRow(result.data);
      // Keep the Attributes tab's CategoryId picker/label in sync the moment a Category is created
      // here, without requiring a manual "Refresh list" click or a round-trip through the Categories
      // tab (loadExtra is only wired for the Categories block — see EntityCrudBlock usage below).
      if (loadExtra) await loadExtra();
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm(formStateFromRow(fields, row));
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = {};
    for (const f of fields) {
      const parsed = parseFieldValue(f, editForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, path, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
      // Same reasoning as handleCreate above — a renamed Category's Code/Description should be
      // reflected in the Attributes tab's picker/label immediately, not only after a manual refresh.
      if (loadExtra) await loadExtra();
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, path, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere. ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    setSelectedId((prev) => (prev === row.Id ? null : prev));
    // Same reasoning as handleCreate/handleSaveEdit above — a deleted Category must disappear from
    // the Attributes tab's picker immediately, so a just-deleted category can't be (re-)assigned to an
    // Attribute from stale dropdown state.
    if (loadExtra) await loadExtra();
  }

  if (!kumoSignedIn) {
    return <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage {entityLabel}.</p>;
  }

  return (
    <>
      <p className="desc" style={{ marginTop: 4 }}>Create a new {entityLabel.replace(/s$/, '')}:</p>
      <div className="row">
        {fields.map((f) => (
          <div key={f.key}>
            <label className={f.required ? '' : 'opt'}>{f.label}</label>
            <FieldInput field={f} value={createForm[f.key]} onChange={(v) => setCreateForm((prev) => ({ ...prev, [f.key]: v }))} options={fieldOptions ? fieldOptions[f.key] : undefined} />
          </div>
        ))}
      </div>
      <div className="btn-row">
        <button className="btn" onClick={handleCreate}>Create</button>
        <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
      </div>
      <p className="hint">Click a row below to open it — every field is editable from its detail panel.</p>

      <div className="btn-row" style={{ marginTop: 18 }}>
        <button className="btn secondary" onClick={loadItems}>Refresh list</button>
        <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
      </div>

      <div className="split-layout">
        <div className="split-list">
          {items === null ? null : items.length === 0 ? (
            <p className="desc">No {entityLabel} yet.</p>
          ) : (
            <table className="summary-table" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>Id</th>
                  {columns.map((c) => <th key={c.key}>{c.label}</th>)}
                  <th>Actions</th>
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
                        {columns.map((c) => <td key={c.key}>{c.render ? c.render(row) : (row[c.key] ?? '—')}</td>)}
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
                          <td colSpan={columns.length + 2}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
            <p className="placeholder">Select a row from the list to view or edit it.</p>
          ) : (() => {
            const row = items.find((it) => it.Id === selectedId);
            if (!row) return null;
            return (
              <div className="detail-panel">
                <h3>
                  <span>Editing Id {row.Id}</span>
                  <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                </h3>
                <div className="row">
                  {fields.map((f) => (
                    <div key={f.key}>
                      <label className={f.required ? '' : 'opt'}>{f.label}</label>
                      <FieldInput field={f} value={editForm[f.key] ?? (f.type === 'checkbox' ? false : '')} onChange={(v) => setEditForm((prev) => ({ ...prev, [f.key]: v }))} options={fieldOptions ? fieldOptions[f.key] : undefined} />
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
  );
}

const TABS = [
  { key: 'categories', label: 'Categories' },
  { key: 'attributes', label: 'Attributes' },
];

export default function DietaryElementsManagerPage({ proxyCall, kumoSignedIn }) {
  const [activeTab, setActiveTab] = useState('categories');
  const [categories, setCategories] = useState([]);

  async function loadCategoriesForPicker() {
    if (!kumoSignedIn) { setCategories([]); return; }
    const result = await fetchKumoEntities(proxyCall, CUSTOM_ATTR_CATEGORIES_PATH);
    setCategories(result.ok && Array.isArray(result.data) ? result.data : []);
  }

  useEffect(() => {
    loadCategoriesForPicker();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  const categoryOptions = categories.slice().sort((a, b) => a.Id - b.Id).map((c) => [String(c.Id), categoryLabel(categories, c.Id)]);

  return (
    <div className="card">
      <h2>Dietary elements — manage</h2>
      <p className="desc">
        Edit the underlying Custom Attribute Categories and Attributes that drive the Articles page's
        own "Dietary" tab (Properties / Other Information / Nutritional Values / Allergens and whatever
        specific attributes each one has) — create, edit or delete a category or attribute here, then go
        set its per-Article value on an Article's Dietary tab. Real create/edit/delete against tcPOS, no
        archive step (nothing else in this app hides these behind one).
      </p>

      <div className="tab-strip pill">
        {TABS.map((t) => (
          <button key={t.key} type="button" className={activeTab === t.key ? 'active' : ''} onClick={() => setActiveTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'categories' && (
        <EntityCrudBlock
          proxyCall={proxyCall}
          kumoSignedIn={kumoSignedIn}
          path={CUSTOM_ATTR_CATEGORIES_PATH}
          fields={CATEGORY_FIELDS}
          entityLabel="Categories"
          loadExtra={loadCategoriesForPicker}
          columns={[
            { key: 'Code', label: 'Code' },
            { key: 'Description', label: 'Description' },
            { key: 'IsPrintable', label: 'Printable', render: (row) => (row.IsPrintable ? 'Yes' : 'No') },
            { key: 'IsSystem', label: 'System', render: (row) => (row.IsSystem ? 'Yes' : 'No') },
          ]}
        />
      )}

      {activeTab === 'attributes' && (
        <EntityCrudBlock
          proxyCall={proxyCall}
          kumoSignedIn={kumoSignedIn}
          path={CUSTOM_ATTRIBUTES_PATH}
          fields={ATTRIBUTE_FIELDS}
          fieldOptions={{ CategoryId: categoryOptions }}
          entityLabel="Attributes"
          columns={[
            { key: 'AttributeName', label: 'Attribute name' },
            { key: 'CategoryId', label: 'Category', render: (row) => categoryLabel(categories, row.CategoryId) },
            { key: 'AttributeType', label: 'Type (raw)' },
            { key: 'Code', label: 'Code' },
            { key: 'ShortAttributeName', label: 'Short name' },
          ]}
        />
      )}
    </div>
  );
}
