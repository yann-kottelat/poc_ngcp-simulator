import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';
import TranslationsPopup from '../components/TranslationsPopup.jsx';

// Admin › Sale items › Vouchers — same generic FIELDS-driven list+detail shape as
// PricelevelsManagerPage.jsx/SubsidiesManagerPage.jsx (`.split-layout`: compact list on the left, one
// row's detail panel on the right). Added 2026-08-26 per explicit request ("please create a voucher
// management tab (tcPOS)"). Vouchers were not previously read or managed anywhere in this app at all —
// this is the first place they're touched.
//
// Field set/labels are NOT from a screenshot (none was available while building this) — instead derived
// from TWO sources cross-checked against each other:
//   1. kumo_api_reference_full_v2.md's own `Vouchers` schema (18 fields; 8 required: Code, Description,
//      VisibilityCriteriaId, IsValid, PaymentId, RefundGiven, VoucherMode, UseInPrepayment,
//      PayNonFoodArticles — that's actually 9, all boolean/enum/string fields with no nullable flag).
//   2. The live SQL Server schema dump of this installation's own database (`vouchers` table) — its
//      column-level `MS_Description` extended properties give an exact, first-party sentence for every
//      single field (quoted verbatim in the per-field comments below), which the Kumo API reference
//      doesn't provide at all. The SQL dump ALSO revealed two real foreign keys the Kumo reference
//      leaves blank: `PrepayRevaluationId`/`RevaluationId` both actually point at `Discounts`
//      (`fk_voucherreval_discounts`/`fk_voucherreval`), same table `DiscountId` itself points at — this
//      is called out explicitly below since it's the one place this page's field set goes beyond what
//      the Kumo reference alone would have supported.
// Same "flag it and move on" treatment as everywhere else in this app when something is inferred rather
// than screenshot-confirmed: `VoucherMode`'s two option labels ("Fixed value"/"Percentage") are this
// app's own wording for the schema comment's bare "0 for value, 1 for percent" — the real Admin
// dropdown's exact on-screen text is unconfirmed.
const VOUCHERS_PATH = '/api/erp/1.0/Vouchers';
const LAN_VOUCHERS_PATH = '/api/erp/1.0/LanVouchers';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const PAYMENTS_PATH = '/api/erp/1.0/Payments';
const COMPANIES_PATH = '/api/erp/1.0/Companies';
const DISCOUNTS_PATH = '/api/erp/1.0/Discounts';
const GROUPS_PATH = '/api/erp/1.0/Groups';

// `voucher_mode numeric(1,0) NOT NULL` — schema comment: "Voucher mode, 0 for value, 1 for percent".
const VOUCHER_MODE_VALUE = '0';
const VOUCHER_MODE_PERCENT = '1';
const VOUCHER_MODE_OPTIONS = [
  [VOUCHER_MODE_VALUE, '0 — Fixed value'],
  [VOUCHER_MODE_PERCENT, '1 — Percentage'],
];

// Field set/order: Code/Description first (every other manager page in this app puts them first),
// then the fields that actually define what the voucher IS (Visibility, Payment, Mode, Value/Percent),
// then the boolean behavior flags, then the optional FK "extras" at the end — same overall shape
// PricelevelsManagerPage.jsx uses. `showForVoucherMode` on VoucherValue/VoucherPercent mirrors
// SubsidiesManagerPage.jsx's own `showForSubsidyTypes` gating mechanism (see isFieldVisible below).
const FIELDS = [
  { key: 'Code', label: 'Code', required: true, placeholder: 'WELCOME10', maxLength: 20 },
  // Per the schema itself, Description on Vouchers is max 20 — shorter than the max:40 most other
  // entities' Description field allows (confirmed from both the Kumo reference's own `Vouchers` table
  // and the live SQL column's `varchar(20)` type — not a typo).
  { key: 'Description', label: 'Description', required: true, placeholder: '10 CHF welcome voucher', maxLength: 20, translatable: true },
  { key: 'VisibilityCriteriaId', label: 'Visibility criteria', type: 'select', default: 0, required: true },
  {
    key: 'PaymentId', label: 'Payment', type: 'select', required: true,
    optionalHint: 'Schema: "The payment used with the voucher" — which Payment method redeeming this voucher is recorded as.',
  },
  {
    key: 'VoucherMode', label: 'Voucher mode', type: 'select', required: true, default: VOUCHER_MODE_VALUE,
    optionalHint: 'Schema: "Voucher mode, 0 for value, 1 for percent" — determines whether Value or Percent below applies.',
  },
  {
    key: 'VoucherValue', label: 'Value', type: 'number', step: '0.001',
    showForVoucherMode: [VOUCHER_MODE_VALUE],
    optionalHint: 'Schema: "Voucher value. When decimal.MinValue, the value has to be requested to the user." — leave blank to have tcPOS prompt the cashier for the amount at the till instead of a fixed value.',
  },
  {
    key: 'VoucherPercent', label: 'Percent', type: 'number', step: '0.001',
    showForVoucherMode: [VOUCHER_MODE_PERCENT],
    optionalHint: 'Schema: "Voucher percent." (0–100).',
  },
  { key: 'IsValid', label: 'Valid (can be used)', type: 'checkbox', default: true, group: 'flags' },
  { key: 'RefundGiven', label: 'Cash refund if not fully spent', type: 'checkbox', default: false, group: 'flags' },
  { key: 'UseInPrepayment', label: 'Use in prepayment', type: 'checkbox', default: false, group: 'flags' },
  { key: 'PayNonFoodArticles', label: 'Can pay non-food articles', type: 'checkbox', default: false, group: 'flags' },
  {
    key: 'InvoiceCompanyId', label: 'Issuing company', type: 'select',
    optionalHint: 'Schema: "The id of the issuing company used in re-invoicing phase for the collection of their counter value."',
  },
  { key: 'DiscountId', label: 'Discount', type: 'select', optionalHint: 'Schema: "The discount id."' },
  {
    key: 'PrepayRevaluationId', label: 'Prepay revaluation', type: 'select',
    optionalHint: 'Schema: "The specific prepay revaluation ID. If present overwrite the shop voucher revaluation." Points at Discounts — confirmed via the live SQL schema\'s own FK (fk_voucherreval_discounts), not documented as an FK in the Kumo API reference.',
  },
  {
    key: 'RevaluationId', label: 'Revaluation', type: 'select',
    optionalHint: 'Schema: "The specific revaluation ID. If present add a revaluation discount to the transaction." Points at Discounts — confirmed via the live SQL schema\'s own FK (fk_voucherreval), not documented as an FK in the Kumo API reference.',
  },
  { key: 'AbcGroupId', label: 'ABC group', type: 'select', optionalHint: 'Schema: "The abc group that is assigned to the voucher." Shown unfiltered, same as every other ABC-group combo in this app.' },
];

const GROUP_CONFIG = {
  flags: { boxed: true, label: 'Behavior' },
};

// Mirrors SubsidiesManagerPage.jsx's own isFieldVisible — a field with no showForVoucherMode gate is
// always visible; one that has it is hidden unless the form's current VoucherMode matches (or no mode
// has been picked yet, in which case everything shows so the create form doesn't look mysteriously
// incomplete before a choice is made).
function isFieldVisible(f, form) {
  if (!f.showForVoucherMode) return true;
  const mode = form.VoucherMode;
  if (mode === '' || mode === undefined || mode === null) return true;
  return f.showForVoucherMode.includes(mode);
}

function labelFor(item) {
  if (!item) return '—';
  const parts = [item.Code, item.Description].filter((v) => v !== null && v !== undefined && v !== '');
  return parts.length ? parts.join(' — ') : `#${item.Id}`;
}

function parseFieldValue(field, raw) {
  if (field.type === 'checkbox') return !!raw;
  if (field.type === 'number' || field.type === 'select') return raw === '' || raw === undefined ? undefined : Number(raw);
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState() {
  const state = {};
  for (const f of FIELDS) {
    if (f.type === 'checkbox') { state[f.key] = f.default ?? false; continue; }
    state[f.key] = f.default !== undefined ? String(f.default) : '';
  }
  return state;
}

function formStateFromRow(row) {
  const state = {};
  for (const f of FIELDS) {
    if (f.type === 'checkbox') { state[f.key] = !!row[f.key]; continue; }
    state[f.key] = row[f.key] !== undefined && row[f.key] !== null ? String(row[f.key]) : '';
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

export default function VouchersManagerPage({ proxyCall, kumoSignedIn }) {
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
  const [translateOpenField, setTranslateOpenField] = useState(null);

  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [payments, setPayments] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [discounts, setDiscounts] = useState([]);
  const [groups, setGroups] = useState([]);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.vouchers || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Vouchers…', cls: '' });
    const [result, vcRes, payRes, compRes, discRes, grpRes] = await Promise.all([
      fetchKumoEntities(proxyCall, VOUCHERS_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, PAYMENTS_PATH),
      fetchKumoEntities(proxyCall, COMPANIES_PATH),
      fetchKumoEntities(proxyCall, DISCOUNTS_PATH),
      fetchKumoEntities(proxyCall, GROUPS_PATH),
    ]);
    if (myToken !== loadTokenRef.current) return;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Vouchers — see Activity log.', cls: 'err' });
    }
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
    setPayments(payRes.ok && Array.isArray(payRes.data) ? payRes.data : []);
    setCompanies(compRes.ok && Array.isArray(compRes.data) ? compRes.data : []);
    setDiscounts(discRes.ok && Array.isArray(discRes.data) ? discRes.data : []);
    setGroups(grpRes.ok && Array.isArray(grpRes.data) ? grpRes.data : []);
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    const body = {};
    for (const f of FIELDS) {
      if (!isFieldVisible(f, createForm)) continue; // e.g. don't send VoucherPercent while mode=value
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = FIELDS.filter((f) => f.required && f.type !== 'checkbox' && isFieldVisible(f, createForm) && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, VOUCHERS_PATH, body);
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
    setTranslateOpenField(null);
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
      if (!isFieldVisible(f, editForm)) continue;
      const parsed = parseFieldValue(f, editForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, VOUCHERS_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('voucher', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Voucher ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, VOUCHERS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere (e.g. a DrawerCheckItems/DrawerCountItems/WithdrawalItems/TransPayments record using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('voucher', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  // Same "0 always stays selectable" sentinel every other manager page in this app uses.
  const visibilityCriteriaOptions = [
    ...(visibilityCriteria.some((vc) => vc.Id === 0) ? [] : [['0', '0 — Default (no specific criteria)']]),
    ...visibilityCriteria.slice().sort((a, b) => a.Id - b.Id).map((vc) => [String(vc.Id), labelFor(vc)]),
  ];
  const noneThenList = (list) => [['', 'None'], ...list.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((it) => [String(it.Id), labelFor(it)])];
  const fieldOptions = {
    VisibilityCriteriaId: visibilityCriteriaOptions,
    VoucherMode: VOUCHER_MODE_OPTIONS,
    PaymentId: [['', '— select —'], ...payments.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((p) => [String(p.Id), labelFor(p)])],
    InvoiceCompanyId: noneThenList(companies),
    DiscountId: noneThenList(discounts),
    PrepayRevaluationId: noneThenList(discounts),
    RevaluationId: noneThenList(discounts),
    AbcGroupId: noneThenList(groups),
  };

  function renderSingleField(f, form, onChange, entityId) {
    return (
      <div key={f.key} style={f.translatable ? { position: 'relative' } : undefined}>
        {f.label && <label className={f.required ? '' : 'opt'}>{f.label}</label>}
        {f.translatable ? (
          <div className="translate-field-row">
            <div>
              <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
            </div>
            <button
              type="button"
              className="translate-btn"
              title={entityId == null ? 'Save the Voucher first to add translations' : `Translations for ${f.label}`}
              disabled={entityId == null}
              onClick={() => setTranslateOpenField((prev) => (prev === f.key ? null : f.key))}
            >
              文A
            </button>
            {entityId != null && translateOpenField === f.key && (
              <TranslationsPopup
                proxyCall={proxyCall}
                lanPath={LAN_VOUCHERS_PATH}
                parentId={entityId}
                fieldName={f.key}
                baseValue={form[f.key]}
                title={`${f.label} translations`}
                onClose={() => setTranslateOpenField(null)}
              />
            )}
          </div>
        ) : (
          <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
        )}
        {f.optionalHint && <p className="hint" style={{ margin: '2px 0 0', maxWidth: 320 }}>{f.optionalHint}</p>}
      </div>
    );
  }

  // Same grouping/gating shape as SubsidiesManagerPage.jsx's own renderFieldGroup — fields are filtered
  // by isFieldVisible (VoucherMode-based show/hide) BEFORE grouping runs, then consecutive fields
  // sharing a `group` key are clustered (here just the boxed "Behavior" checkbox cluster).
  function renderFields(form, onChange, entityId) {
    const fields = FIELDS.filter((f) => isFieldVisible(f, form));
    const nodes = [];
    let i = 0;
    while (i < fields.length) {
      const f = fields[i];
      if (f.group) {
        const groupKey = f.group;
        const groupFields = [];
        while (i < fields.length && fields[i].group === groupKey) {
          groupFields.push(fields[i]);
          i += 1;
        }
        const cfg = GROUP_CONFIG[groupKey] || {};
        const inner = groupFields.map((gf) => renderSingleField(gf, form, onChange, entityId));
        nodes.push(
          <div key={`group-${groupKey}`} className="location-group" style={{ width: '100%', marginTop: 6, marginBottom: 6 }}>
            <div className="location-group-header">{cfg.label || groupKey}</div>
            <div className="row" style={{ flexWrap: 'wrap' }}>{inner}</div>
          </div>,
        );
      } else {
        nodes.push(renderSingleField(f, form, onChange, entityId));
        i += 1;
      }
    }
    return <div className="row" style={{ flexWrap: 'wrap' }}>{nodes}</div>;
  }

  return (
    <div className="card">
      <h2>Vouchers — manage</h2>
      <p className="desc">
        Every Voucher in your tcPOS deployment (Admin › Sale items › Vouchers) — create, edit, archive
        (hide from this app's own comboboxes only) or delete (a real DELETE against tcPOS). Not previously
        read or managed anywhere in this app — this is the first place Vouchers are touched.
      </p>
      <p className="hint" style={{ margin: '0 0 10px' }}>
        Field set and every field's own description come straight from this installation's live SQL Server
        schema (the `vouchers` table's column-level descriptions), cross-checked against the Kumo API
        reference's own Vouchers entity — not a screenshot of the real Admin screen, so exact on-screen
        labels/option wording may differ slightly. "Value" vs "Percent" below shows/hides automatically
        based on the picked Voucher mode.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Vouchers.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new Voucher:</p>
          {renderFields(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)}
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create Voucher</button>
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
                <p className="desc">No Vouchers {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Mode</th><th>Value / %</th><th>Valid</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      const modeLabel = (VOUCHER_MODE_OPTIONS.find(([v]) => v === String(row.VoucherMode)) || [])[1] ?? '—';
                      const amount = String(row.VoucherMode) === VOUCHER_MODE_PERCENT
                        ? (row.VoucherPercent != null ? `${row.VoucherPercent}%` : '—')
                        : (row.VoucherValue != null ? row.VoucherValue : '(ask at till)');
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description ?? '—'}</td>
                            <td>{modeLabel}</td>
                            <td>{amount}</td>
                            <td>{row.IsValid ? '✓' : '—'}</td>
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
                              <td colSpan={8}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
                <p className="placeholder">Select a Voucher from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    {renderFields(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)}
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
