import { Fragment, useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
} from '../api.js';
import TranslationsPopup from '../components/TranslationsPopup.jsx';
import { DAY_OF_WEEK_OPTIONS, DEFAULT_DAY_OF_WEEK } from '../constants.js';

// Admin › Environment › Subsidies — same generic FIELDS-driven list+detail
// shape as PricelevelsManagerPage.jsx, but with an extra wrinkle: the real
// screen has TWO tabs ("Main definitions" / "Groups and lunch values"), and
// "Main definitions" itself ends in a repeating day/time-boxed grid
// (SubsidyValidities), while "Groups and lunch values" holds two more
// repeating grids (SubsidyGroups, SubsidyLunchvalOverrides) plus 3 more
// scalar fields. Built from two screenshots of the real Admin screen
// (Main definitions + Groups and lunch values, both in blank/new-record
// state — the left-hand record list shows 6 existing subsidies in this
// installation, literally named Meal/Value/Value with Discount/Guest/
// Scalar/Seasonal with Codes 1-6).
//
// UPDATE: the 5 real per-record screenshots (one per SubsidyType) later
// confirmed the actual SubsidyType option list is Meal/Value/Guest/Scaled
// value/Seasonal (5, not 6) and confirmed which fields show/hide per type —
// see the comment above SUBSIDY_TYPE_OPTIONS and above FIELDS_MAIN for the
// full story; this paragraph is kept as-is as the original build record.
//
// Field set/paths are NOT from a swagger reference (none was available while
// building this) — instead derived directly from a full SQL Server schema
// dump of this installation's own database (`subsidies`,
// `subsidy_validities`, `subsidy_groups`, `subsidy_lunchval_overrides`
// tables), using the exact same snake_case-column → PascalCase-property
// transform already confirmed correct everywhere else in this app (e.g.
// `visibility_criteria_id` → `VisibilityCriteriaId`, `is_valid` → `IsValid`).
// `SUBSIDIES_PATH` itself (`/api/erp/1.0/Subsidies`) was already a confirmed,
// live-used real Kumo path before this page existed — read-only, in
// ShopScheduledConversionsTab.jsx's Subsidies conversion grid. The 3 child
// entities (SubsidyValidities/SubsidyGroups/SubsidyLunchvalOverrides) are
// NOT independently confirmed the same way — their exact Kumo entity names
// are inferred from their table names via that same transform, same
// "flag it and move on" treatment as everything else unconfirmed in this
// app. If any of the three 400s with a "not found"-style error, that's the
// signal the real entity name differs from this guess.
const SUBSIDIES_PATH = '/api/erp/1.0/Subsidies';
const LAN_SUBSIDIES_PATH = '/api/erp/1.0/LanSubsidies';
const SUBSIDY_VALIDITIES_PATH = '/api/erp/1.0/SubsidyValidities'; // unconfirmed entity name — inferred from `subsidy_validities`
const SUBSIDY_GROUPS_PATH = '/api/erp/1.0/SubsidyGroups'; // unconfirmed entity name — inferred from `subsidy_groups`
const SUBSIDY_LUNCHVAL_OVERRIDES_PATH = '/api/erp/1.0/SubsidyLunchvalOverrides'; // unconfirmed entity name — inferred from `subsidy_lunchval_overrides`
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const PAYMENTS_PATH = '/api/erp/1.0/Payments';
const DISCOUNTS_PATH = '/api/erp/1.0/Discounts';
const ARTICLES_PATH = '/api/erp/1.0/Articles';
const POPUP_LAYERS_PATH = '/api/erp/1.0/PopupLayers';
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
const VATS_PATH = '/api/erp/1.0/Vats';
const GROUPS_PATH = '/api/erp/1.0/Groups';
const MENUS_PATH = '/api/erp/1.0/Menus';

// `SubsidyType` (`subsidy_type numeric(1,0) NOT NULL`) — CONFIRMED live from
// 5 real Admin screenshots (one per existing example record, each with its
// "Subsidy type" dropdown actually showing a picked value), plus a 6th
// screenshot of the dropdown itself opened with every option visible in one
// shot. The real list is exactly 5 values, in this order: Meal, Value,
// Guest, Scaled value, Seasonal. This SUPERSEDES the earlier guess (which
// wrongly invented a 6th "Value with Discount" option and mis-typed "Scaled
// value" as "Scalar" — that guess had been reconstructed only from the 6
// example records' own Codes/Descriptions against a blank/unopened dropdown,
// and wrongly assumed a record's own free-text Description IS the type enum
// label; e.g. the record named "Value with Discount" (Code 3) actually has
// Subsidy type = Value, and the record named "Scalar" (Code 5) actually has
// Subsidy type = Scaled value — a record's Description is just a name the
// admin chose, unrelated to which of the 5 real SubsidyType options it uses).
// The option TEXT is now solid (read straight off the live dropdown). The
// underlying numeric value behind each option is still an assumption — the
// dropdown's on-screen order is used as a stand-in for the enum's numeric
// order (1-5), but no screenshot exposes the raw stored number directly, so
// treat '3' for Guest / '4' for Scaled value / '5' for Seasonal as
// reasonable-but-unconfirmed. If a save against the live Kumo instance ever
// round-trips a different number back for one of these, fix the codes here
// (only the label list itself, and the show/hide rules on FIELDS_MAIN below,
// are solid — both confirmed from the same 5 screenshots).
const SUBSIDY_TYPE_OPTIONS = [
  ['', '— select —'],
  ['1', 'Meal'],
  ['2', 'Value'],
  ['3', 'Guest'],
  ['4', 'Scaled value'],
  ['5', 'Seasonal'],
];

// Named codes for the show/hide rules on FIELDS_MAIN below — keep these in
// sync with SUBSIDY_TYPE_OPTIONS above if those raw code strings ever change.
const SUBSIDY_TYPE_MEAL = '1';
const SUBSIDY_TYPE_VALUE = '2';
const SUBSIDY_TYPE_GUEST = '3';
const SUBSIDY_TYPE_SCALED_VALUE = '4';
const SUBSIDY_TYPE_SEASONAL = '5';

// Field set/order for the "Main definitions" tab confirmed 1:1 against the
// original screenshot, PLUS now real per-SubsidyType show/hide behavior
// confirmed against 5 later screenshots (one real record per type). A field
// entry can carry `showForSubsidyTypes: [codes]` — when present, that field
// (or that whole `group`, if every member of the group carries the same
// list) is hidden unless the form's current `SubsidyType` is one of those
// codes, or no type has been picked yet (blank create form: show everything,
// so nothing looks mysteriously missing before a type is even chosen). See
// `isFieldVisible`/`renderFieldGroup` below for the actual gating logic, and
// the SUBSIDY_TYPE_* constants above for what each code means.
//
// Confirmed from the 5 screenshots, per type:
//   Meal          → shows Balance article AND Meal article (+ its popup layer)
//   Value         → shows Balance article only (no Meal article)
//   Guest         → shows neither Balance article nor Meal article
//   Scaled value  → shows the "period" selector next to Subsidy type itself
//                   (ScalingPeriod), plus the boxed Check amount / Check
//                   period / Check amount value group (VariableAmount is the
//                   "Check amount" checkbox that enables the other two)
//   Seasonal      → same extra fields as Scaled value
// `SeasonStartDay`/`SeasonEndDay` were NOT visible in any of the 5
// screenshots (only "Main definitions" was screenshotted, and neither field
// appeared there for any type, including Seasonal) — gated to Seasonal only
// as a logical inference from the field name, but flagged as still
// UNCONFIRMED placement; if a screenshot ever shows them, fix this gate.
const FIELDS_MAIN = [
  { key: 'Code', label: 'Code', type: 'number', required: true },
  // Moved to the top on purpose (right after Code) — this field drives which
  // other fields below are shown/hidden (see the block comment above this
  // array and the `showForSubsidyTypes` entries below). Pick it first so the
  // rest of the form doesn't look like it's missing fields at random.
  {
    key: 'SubsidyType',
    label: 'Subsidy type',
    type: 'select',
    required: true,
    optionalHint: 'Changes which fields below are shown: Balance article + Meal article for Meal, Balance article only for Value, neither for Guest, and a Check amount / Check period / Check amount value group (plus the period picker just to the right of this dropdown) for Scaled value and Seasonal. Confirmed from 5 live Admin screenshots — see the comment above SUBSIDY_TYPE_OPTIONS.',
  },
  {
    key: 'ScalingPeriod',
    label: 'Subsidy type — period',
    type: 'number',
    showForSubsidyTypes: [SUBSIDY_TYPE_SCALED_VALUE, SUBSIDY_TYPE_SEASONAL],
    optionalHint: 'Rendered as a dropdown right next to "Subsidy type" in the real Admin (seen showing "Day" for Scaled value, "Month" for Seasonal) — the full option list and which raw number maps to which label are still unconfirmed, so this stays a raw number input rather than a guessed picklist.',
  },
  { key: 'Description', label: 'Description', required: true, maxLength: 40, translatable: true },
  { key: 'Notes1', label: 'Notes', maxLength: 40, group: 'notes' },
  { key: 'Notes2', label: '', maxLength: 40, group: 'notes' },
  { key: 'VisibilityCriteriaId', label: 'Visibility criteria', type: 'select', default: 0, required: true },
  { key: 'PaymentId', label: 'Payment', type: 'select' },
  { key: 'SettleDiscountId', label: 'Settle discount', type: 'select' },
  { key: 'BalanceArticleId', label: 'Balance article', type: 'select', showForSubsidyTypes: [SUBSIDY_TYPE_MEAL, SUBSIDY_TYPE_VALUE] },
  { key: 'FixedShareAmount', label: 'Fixed share — amount', type: 'number', step: '0.001' },
  { key: 'FixedShareArticleId', label: 'Fixed share — article', type: 'select' },
  { key: 'FixedSharePopupLayerId', label: 'Fixed share — popup layer', type: 'select' },
  { key: 'MealArticleId', label: 'Meal article', type: 'select', showForSubsidyTypes: [SUBSIDY_TYPE_MEAL] },
  {
    key: 'MealArticlePopupLayerId',
    label: 'Meal article — popup layer',
    type: 'select',
    showForSubsidyTypes: [SUBSIDY_TYPE_MEAL],
    optionalHint: 'Gated to Meal alongside Meal article by inference — the real Meal screenshot also showed two unlabeled "None" dropdowns on the right side (below Prompt amount) that this app does NOT yet map to a field; this may be one of them, or they may be something else entirely (e.g. "Extra pricelevel"/"Extra discount" for Meal\'s "Extra" products, per the user manual). Worth confirming the real field labels before trusting this placement.',
  },
  { key: 'DiscountId', label: 'Discount', type: 'select' },
  { key: 'PricelevelId', label: 'Pricelevel', type: 'select' },
  { key: 'IsValid', label: 'Valid', type: 'checkbox', default: true },
  { key: 'IsWondValid', label: 'Available on WOND', type: 'checkbox', default: false },
  { key: 'NoWarningMessages', label: 'Disable warning messages', type: 'checkbox', default: false },
  { key: 'PrepaymentCards', label: 'Prepayment', type: 'checkbox', default: true, group: 'cards' },
  { key: 'CreditCards', label: 'Credit', type: 'checkbox', default: true, group: 'cards' },
  { key: 'IdentificationCards', label: 'Identification', type: 'checkbox', default: true, group: 'cards' },
  { key: 'PromptAmount', label: 'Prompt amount', type: 'checkbox', default: false },
  // --- boxed "Check amount" group — Scaled value / Seasonal only, confirmed
  // from the same 5 screenshots. `VariableAmount` is the "Check amount"
  // checkbox itself (real Admin label), which enables/disables CheckPeriod +
  // CheckAmount next to it — this app doesn't wire that enable/disable yet,
  // just the type-based show/hide.
  {
    key: 'VariableAmount',
    label: 'Check amount',
    type: 'checkbox',
    default: false,
    group: 'checkAmount',
    showForSubsidyTypes: [SUBSIDY_TYPE_SCALED_VALUE, SUBSIDY_TYPE_SEASONAL],
    optionalHint: 'Relabeled from "Variable amount" (the schema\'s `variable_amount` column name) to "Check amount" to match the real Admin\'s own on-screen checkbox label, confirmed from the Scaled value / Seasonal screenshots.',
  },
  {
    key: 'CheckPeriod',
    label: 'Check period (raw value)',
    type: 'number',
    group: 'checkAmount',
    showForSubsidyTypes: [SUBSIDY_TYPE_SCALED_VALUE, SUBSIDY_TYPE_SEASONAL],
    optionalHint: 'Shown as a dropdown in the real Admin (seen as "Day" in both confirming screenshots) — full option list / raw-number mapping still undocumented, so kept as a raw number input.',
  },
  {
    key: 'CheckAmount',
    label: 'Check amount — value',
    type: 'number',
    step: '0.001',
    group: 'checkAmount',
    showForSubsidyTypes: [SUBSIDY_TYPE_SCALED_VALUE, SUBSIDY_TYPE_SEASONAL],
  },
  {
    key: 'SeasonStartDay',
    label: 'Season start day',
    type: 'number',
    showForSubsidyTypes: [SUBSIDY_TYPE_SEASONAL],
    optionalHint: 'In schema, gated to Seasonal by inference from the field name — NOT visible in any of the 5 confirming screenshots (only "Main definitions" was screenshotted), so this placement is still unconfirmed.',
  },
  {
    key: 'SeasonEndDay',
    label: 'Season end day',
    type: 'number',
    showForSubsidyTypes: [SUBSIDY_TYPE_SEASONAL],
    optionalHint: 'Same as Season start day — unconfirmed placement.',
  },
  { key: 'AllowManualDiscounts', label: 'Allow manual discounts', type: 'checkbox', default: false },
];

// "Groups and lunch values" tab's own 3 scalar fields (the tab's two grids —
// Subsidized groups, Lunch value overrides — are handled separately below as
// SubsidyGroupsGrid/SubsidyLunchValOverridesGrid, same "child grid, not a
// FIELDS entry" treatment ShopScheduledConversionsTab.jsx gives its own
// three conversion grids).
const FIELDS_GROUPS = [
  { key: 'LunchValueFrom', label: 'Lunch value from', type: 'number', step: '0.01' },
  { key: 'LunchValueTo', label: 'Lunch value to', type: 'number', step: '0.01' },
  { key: 'InvoiceVatId', label: 'Invoice VAT', type: 'select' },
];

const ALL_FIELDS = [...FIELDS_MAIN, ...FIELDS_GROUPS];

// A FIELDS entry can carry a `group` key to be visually clustered with its
// neighbors sharing the same value (see `renderFieldGroup`/`renderSingleField`
// below) — `notes` stacks Notes1/Notes2 vertically on top of each other
// (matching the real screen's plain two-line notes block, no border), while
// `cards` wraps the three card-type checkboxes in their own bordered
// "Card types" box (matching the real screen's boxed "Cards types
// (Prepayment/Credit/Identification)" section). Add more entries here if
// another cluster of fields needs the same treatment later.
const GROUP_CONFIG = {
  notes: { boxed: false },
  cards: { boxed: true, label: 'Card types' },
  checkAmount: { boxed: true, label: 'Check amount (Scaled value / Seasonal only)' },
};

// Type-dependent visibility for a FIELDS_MAIN entry — see the comment above
// FIELDS_MAIN and SUBSIDY_TYPE_OPTIONS for what's actually confirmed here.
// No type picked yet (blank create form) shows everything, so the create
// form doesn't look like fields are randomly missing before a choice is made.
function isFieldVisible(f, form) {
  if (!f.showForSubsidyTypes) return true;
  const subsidyType = form.SubsidyType;
  if (subsidyType === '' || subsidyType === undefined || subsidyType === null) return true;
  return f.showForSubsidyTypes.includes(subsidyType);
}

function labelFor(item) {
  if (!item) return '—';
  const parts = [item.Code, item.Description].filter((v) => v !== null && v !== undefined && v !== '');
  return parts.length ? parts.join(' — ') : `#${item.Id}`;
}

function lookupLabel(items, id) {
  if (id === null || id === undefined || id === '') return '—';
  const it = (items || []).find((x) => x.Id === Number(id));
  return it ? labelFor(it) : `#${id}`;
}

function minutesToTimeInput(minutes) {
  if (minutes === null || minutes === undefined) return '00:00';
  const h = Math.floor(minutes / 60).toString().padStart(2, '0');
  const m = (minutes % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
}

function timeInputToMinutes(value, fallback) {
  if (!value) return fallback;
  const [h, m] = value.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return fallback;
  return h * 60 + m;
}

function parseFieldValue(field, raw) {
  if (field.type === 'checkbox') return !!raw;
  if (field.type === 'number' || field.type === 'select') return raw === '' || raw === undefined ? undefined : Number(raw);
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState() {
  const state = {};
  for (const f of ALL_FIELDS) {
    if (f.type === 'checkbox') { state[f.key] = f.default ?? false; continue; }
    state[f.key] = f.default !== undefined ? String(f.default) : '';
  }
  return state;
}

function formStateFromRow(row) {
  const state = {};
  for (const f of ALL_FIELDS) {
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

// Bottom grid on "Main definitions" — SubsidyValidities: day/time-boxed
// amount + max-passages rows, confirmed shape from the screenshot (Day of
// week / From time / To time / Subsidy amount / Max passages) matching
// `subsidy_validities` 1:1 (day_of_week, start_time, end_time,
// subsidy_amount, max_passages_num).
function SubsidyValiditiesGrid({ subsidyId, rows, proxyCall, onRefresh }) {
  const [day, setDay] = useState(DEFAULT_DAY_OF_WEEK);
  const [fromTime, setFromTime] = useState('00:00');
  const [toTime, setToTime] = useState('23:59');
  const [amount, setAmount] = useState('');
  const [maxPassages, setMaxPassages] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  // Edit-in-place state for an existing row (separate from the "Add" form's
  // own state above) — same pattern repeated in the other two child grids
  // below (SubsidyGroupsGrid/SubsidyLunchValOverridesGrid).
  const [editingId, setEditingId] = useState(null);
  const [editDay, setEditDay] = useState(DEFAULT_DAY_OF_WEEK);
  const [editFromTime, setEditFromTime] = useState('00:00');
  const [editToTime, setEditToTime] = useState('23:59');
  const [editAmount, setEditAmount] = useState('');
  const [editMaxPassages, setEditMaxPassages] = useState('');

  const mine = (rows || []).filter((r) => r.SubsidyId === subsidyId);

  async function handleAdd() {
    const body = {
      SubsidyId: subsidyId,
      DayOfWeek: Number(day),
      StartTime: timeInputToMinutes(fromTime, 0),
      EndTime: timeInputToMinutes(toTime, 1439),
    };
    if (amount !== '') body.SubsidyAmount = Number(amount);
    if (maxPassages !== '') body.MaxPassagesNum = Number(maxPassages);
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, SUBSIDY_VALIDITIES_PATH, body);
    if (result.ok) {
      await onRefresh();
      setAmount('');
      setMaxPassages('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SUBSIDY_VALIDITIES_PATH, row.Id);
    if (result.ok) { await onRefresh(); setStatus({ text: '✔ Removed', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditDay(String(row.DayOfWeek));
    setEditFromTime(minutesToTimeInput(row.StartTime));
    setEditToTime(minutesToTimeInput(row.EndTime));
    setEditAmount(row.SubsidyAmount ?? '');
    setEditMaxPassages(row.MaxPassagesNum ?? '');
    setStatus({ text: '', cls: '' });
  }

  function cancelEdit() { setEditingId(null); }

  async function handleSaveEdit(row) {
    const body = {
      DayOfWeek: Number(editDay),
      StartTime: timeInputToMinutes(editFromTime, 0),
      EndTime: timeInputToMinutes(editToTime, 1439),
      SubsidyAmount: editAmount === '' ? null : Number(editAmount),
      MaxPassagesNum: editMaxPassages === '' ? null : Number(editMaxPassages),
    };
    setStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SUBSIDY_VALIDITIES_PATH, row.Id, body);
    if (result.ok) { await onRefresh(); setEditingId(null); setStatus({ text: '✔ Saved', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  return (
    <div className="location-group" style={{ marginTop: 14 }}>
      <div className="location-group-header">Validity / amount by day &amp; time</div>
      {mine.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No validity rows yet.</p>
      ) : (
        <table className="summary-table" style={{ marginTop: 6 }}>
          <thead><tr><th>Day of week</th><th>From time</th><th>To time</th><th>Subsidy amount</th><th>Max passages</th><th /></tr></thead>
          <tbody>
            {mine.map((row) => {
              const isEditing = editingId === row.Id;
              return (
                <tr key={row.Id}>
                  {isEditing ? (
                    <>
                      <td>
                        <select value={editDay} onChange={(e) => setEditDay(e.target.value)}>
                          {DAY_OF_WEEK_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </td>
                      <td><input type="time" value={editFromTime} onChange={(e) => setEditFromTime(e.target.value)} /></td>
                      <td><input type="time" value={editToTime} onChange={(e) => setEditToTime(e.target.value)} /></td>
                      <td><input type="number" step="0.001" style={{ width: 90 }} value={editAmount} onChange={(e) => setEditAmount(e.target.value)} /></td>
                      <td><input type="number" style={{ width: 80 }} value={editMaxPassages} onChange={(e) => setEditMaxPassages(e.target.value)} /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>{' '}
                        <button className="btn secondary tiny" onClick={cancelEdit}>Cancel</button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{(DAY_OF_WEEK_OPTIONS.find(([v]) => v === String(row.DayOfWeek)) || [])[1] ?? `#${row.DayOfWeek}`}</td>
                      <td>{minutesToTimeInput(row.StartTime)}</td>
                      <td>{minutesToTimeInput(row.EndTime)}</td>
                      <td>{row.SubsidyAmount ?? '—'}</td>
                      <td>{row.MaxPassagesNum ?? '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="edit-pencil" title="Edit this row" onClick={() => startEdit(row)}>✎</button>
                        <button className="remove-x" title="Remove this row" onClick={() => handleRemove(row)}>×</button>
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff', flexWrap: 'wrap' }}>
        <select value={day} onChange={(e) => setDay(e.target.value)}>
          {DAY_OF_WEEK_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input type="time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} />
        <span>–</span>
        <input type="time" value={toTime} onChange={(e) => setToTime(e.target.value)} />
        <input type="number" step="0.001" placeholder="Subsidy amount" style={{ width: 130 }} value={amount} onChange={(e) => setAmount(e.target.value)} />
        <input type="number" placeholder="Max passages" style={{ width: 110 }} value={maxPassages} onChange={(e) => setMaxPassages(e.target.value)} />
        <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// "Groups and lunch values" tab, first grid — SubsidyGroups: which
// Groups(s) this subsidy applies to, and at what percent. `GroupId` is
// nullable on the real table — the screenshot shows a row with "All" in the
// Subsidized groups column and a blank Subsidized percent, which this
// renders as GroupId left unset (matches `group_id NULL` in the schema).
function SubsidyGroupsGrid({ subsidyId, rows, groups, proxyCall, onRefresh }) {
  const [groupId, setGroupId] = useState('');
  const [percent, setPercent] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [editingId, setEditingId] = useState(null);
  const [editGroupId, setEditGroupId] = useState('');
  const [editPercent, setEditPercent] = useState('');

  const mine = (rows || []).filter((r) => r.SubsidyId === subsidyId);

  async function handleAdd() {
    const body = { SubsidyId: subsidyId, SubsidizedPercent: percent === '' ? 0 : Number(percent) };
    if (groupId !== '') body.GroupId = Number(groupId);
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, SUBSIDY_GROUPS_PATH, body);
    if (result.ok) { await onRefresh(); setGroupId(''); setPercent(''); setStatus({ text: '✔ Added', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SUBSIDY_GROUPS_PATH, row.Id);
    if (result.ok) { await onRefresh(); setStatus({ text: '✔ Removed', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditGroupId(row.GroupId == null ? '' : String(row.GroupId));
    setEditPercent(row.SubsidizedPercent ?? '');
    setStatus({ text: '', cls: '' });
  }

  function cancelEdit() { setEditingId(null); }

  async function handleSaveEdit(row) {
    const body = {
      GroupId: editGroupId === '' ? null : Number(editGroupId),
      SubsidizedPercent: editPercent === '' ? 0 : Number(editPercent),
    };
    setStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SUBSIDY_GROUPS_PATH, row.Id, body);
    if (result.ok) { await onRefresh(); setEditingId(null); setStatus({ text: '✔ Saved', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  return (
    <div className="location-group">
      <div className="location-group-header">Subsidized groups</div>
      {mine.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No group rows yet.</p>
      ) : (
        <table className="summary-table" style={{ marginTop: 6 }}>
          <thead><tr><th>Subsidized group</th><th>Subsidized percent</th><th /></tr></thead>
          <tbody>
            {mine.map((row) => {
              const isEditing = editingId === row.Id;
              return (
                <tr key={row.Id}>
                  {isEditing ? (
                    <>
                      <td>
                        <select className="grow" value={editGroupId} onChange={(e) => setEditGroupId(e.target.value)}>
                          <option value="">All (every group)</option>
                          {(groups || []).map((g) => <option key={g.Id} value={g.Id}>{labelFor(g)}</option>)}
                        </select>
                      </td>
                      <td><input type="number" step="0.001" style={{ width: 100 }} value={editPercent} onChange={(e) => setEditPercent(e.target.value)} /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>{' '}
                        <button className="btn secondary tiny" onClick={cancelEdit}>Cancel</button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{row.GroupId == null ? 'All' : lookupLabel(groups, row.GroupId)}</td>
                      <td>{row.SubsidizedPercent ?? '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="edit-pencil" title="Edit this row" onClick={() => startEdit(row)}>✎</button>
                        <button className="remove-x" title="Remove this row" onClick={() => handleRemove(row)}>×</button>
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff', flexWrap: 'wrap' }}>
        <select className="grow" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">All (every group)</option>
          {(groups || []).map((g) => <option key={g.Id} value={g.Id}>{labelFor(g)}</option>)}
        </select>
        <input type="number" step="0.001" placeholder="Subsidized %" style={{ width: 120 }} value={percent} onChange={(e) => setPercent(e.target.value)} />
        <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// "Groups and lunch values" tab, second grid — SubsidyLunchvalOverrides: a
// per-Article-or-Menu override of the lunch value otherwise governed by
// Lunch value from/to. Matches the screenshot's Article/Menu/Lunch value
// columns 1:1.
function SubsidyLunchValOverridesGrid({ subsidyId, rows, articles, menus, proxyCall, onRefresh }) {
  const [articleId, setArticleId] = useState('');
  const [menuId, setMenuId] = useState('');
  const [lunchValue, setLunchValue] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [editingId, setEditingId] = useState(null);
  const [editArticleId, setEditArticleId] = useState('');
  const [editMenuId, setEditMenuId] = useState('');
  const [editLunchValue, setEditLunchValue] = useState('');

  const mine = (rows || []).filter((r) => r.SubsidyId === subsidyId);

  async function handleAdd() {
    if (!articleId && !menuId) {
      setStatus({ text: 'Pick an Article or a Menu.', cls: 'err' });
      return;
    }
    if (lunchValue === '') {
      setStatus({ text: 'Lunch value required.', cls: 'err' });
      return;
    }
    const body = { SubsidyId: subsidyId, LunchValue: Number(lunchValue) };
    if (articleId) body.ArticleId = Number(articleId);
    if (menuId) body.MenuId = Number(menuId);
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, SUBSIDY_LUNCHVAL_OVERRIDES_PATH, body);
    if (result.ok) { await onRefresh(); setArticleId(''); setMenuId(''); setLunchValue(''); setStatus({ text: '✔ Added', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SUBSIDY_LUNCHVAL_OVERRIDES_PATH, row.Id);
    if (result.ok) { await onRefresh(); setStatus({ text: '✔ Removed', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditArticleId(row.ArticleId == null ? '' : String(row.ArticleId));
    setEditMenuId(row.MenuId == null ? '' : String(row.MenuId));
    setEditLunchValue(row.LunchValue ?? '');
    setStatus({ text: '', cls: '' });
  }

  function cancelEdit() { setEditingId(null); }

  async function handleSaveEdit(row) {
    if (!editArticleId && !editMenuId) {
      setStatus({ text: 'Pick an Article or a Menu.', cls: 'err' });
      return;
    }
    if (editLunchValue === '') {
      setStatus({ text: 'Lunch value required.', cls: 'err' });
      return;
    }
    const body = {
      LunchValue: Number(editLunchValue),
      ArticleId: editArticleId === '' ? null : Number(editArticleId),
      MenuId: editMenuId === '' ? null : Number(editMenuId),
    };
    setStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SUBSIDY_LUNCHVAL_OVERRIDES_PATH, row.Id, body);
    if (result.ok) { await onRefresh(); setEditingId(null); setStatus({ text: '✔ Saved', cls: 'ok' }); }
    else setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
  }

  return (
    <div className="location-group" style={{ marginTop: 14 }}>
      <div className="location-group-header">Lunch value overrides</div>
      {mine.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No override rows yet.</p>
      ) : (
        <table className="summary-table" style={{ marginTop: 6 }}>
          <thead><tr><th>Article</th><th>Menu</th><th>Lunch value</th><th /></tr></thead>
          <tbody>
            {mine.map((row) => {
              const isEditing = editingId === row.Id;
              return (
                <tr key={row.Id}>
                  {isEditing ? (
                    <>
                      <td>
                        <select className="grow" value={editArticleId} onChange={(e) => setEditArticleId(e.target.value)}>
                          <option value="">Article…</option>
                          {(articles || []).map((a) => <option key={a.Id} value={a.Id}>{labelFor(a)}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className="grow" value={editMenuId} onChange={(e) => setEditMenuId(e.target.value)}>
                          <option value="">Menu…</option>
                          {(menus || []).map((m) => <option key={m.Id} value={m.Id}>{labelFor(m)}</option>)}
                        </select>
                      </td>
                      <td><input type="number" step="0.01" style={{ width: 100 }} value={editLunchValue} onChange={(e) => setEditLunchValue(e.target.value)} /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>{' '}
                        <button className="btn secondary tiny" onClick={cancelEdit}>Cancel</button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{lookupLabel(articles, row.ArticleId)}</td>
                      <td>{lookupLabel(menus, row.MenuId)}</td>
                      <td>{row.LunchValue}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="edit-pencil" title="Edit this row" onClick={() => startEdit(row)}>✎</button>
                        <button className="remove-x" title="Remove this row" onClick={() => handleRemove(row)}>×</button>
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff', flexWrap: 'wrap' }}>
        <select className="grow" value={articleId} onChange={(e) => setArticleId(e.target.value)}>
          <option value="">Article…</option>
          {(articles || []).map((a) => <option key={a.Id} value={a.Id}>{labelFor(a)}</option>)}
        </select>
        <select className="grow" value={menuId} onChange={(e) => setMenuId(e.target.value)}>
          <option value="">Menu…</option>
          {(menus || []).map((m) => <option key={m.Id} value={m.Id}>{labelFor(m)}</option>)}
        </select>
        <input type="number" step="0.01" placeholder="Lunch value" style={{ width: 110 }} value={lunchValue} onChange={(e) => setLunchValue(e.target.value)} />
        <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

export default function SubsidiesManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(() => defaultFormState());
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  const [createTab, setCreateTab] = useState('main');

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editTab, setEditTab] = useState('main');
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [translateOpenField, setTranslateOpenField] = useState(null);

  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [payments, setPayments] = useState([]);
  const [discounts, setDiscounts] = useState([]);
  const [articles, setArticles] = useState([]);
  const [popupLayers, setPopupLayers] = useState([]);
  const [pricelevels, setPricelevels] = useState([]);
  const [vats, setVats] = useState([]);
  const [groups, setGroups] = useState([]);
  const [menus, setMenus] = useState([]);

  const [subsidyValidities, setSubsidyValidities] = useState([]);
  const [subsidyGroups, setSubsidyGroups] = useState([]);
  const [subsidyLunchvalOverrides, setSubsidyLunchvalOverrides] = useState([]);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.subsidies || []));
  }

  async function loadValidities() {
    const result = await fetchKumoEntities(proxyCall, SUBSIDY_VALIDITIES_PATH);
    setSubsidyValidities(result.ok && Array.isArray(result.data) ? result.data : []);
  }
  async function loadSubsidyGroups() {
    const result = await fetchKumoEntities(proxyCall, SUBSIDY_GROUPS_PATH);
    setSubsidyGroups(result.ok && Array.isArray(result.data) ? result.data : []);
  }
  async function loadLunchvalOverrides() {
    const result = await fetchKumoEntities(proxyCall, SUBSIDY_LUNCHVAL_OVERRIDES_PATH);
    setSubsidyLunchvalOverrides(result.ok && Array.isArray(result.data) ? result.data : []);
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Subsidies…', cls: '' });
    const [result, vcRes, payRes, discRes, artRes, popRes, plRes, vatRes, grpRes, menuRes] = await Promise.all([
      fetchKumoEntities(proxyCall, SUBSIDIES_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, PAYMENTS_PATH),
      fetchKumoEntities(proxyCall, DISCOUNTS_PATH),
      fetchKumoEntities(proxyCall, ARTICLES_PATH),
      fetchKumoEntities(proxyCall, POPUP_LAYERS_PATH),
      fetchKumoEntities(proxyCall, PRICELEVELS_PATH),
      fetchKumoEntities(proxyCall, VATS_PATH),
      fetchKumoEntities(proxyCall, GROUPS_PATH),
      fetchKumoEntities(proxyCall, MENUS_PATH),
    ]);
    if (myToken !== loadTokenRef.current) return;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Subsidies — see Activity log.', cls: 'err' });
    }
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
    setPayments(payRes.ok && Array.isArray(payRes.data) ? payRes.data : []);
    setDiscounts(discRes.ok && Array.isArray(discRes.data) ? discRes.data : []);
    setArticles(artRes.ok && Array.isArray(artRes.data) ? artRes.data : []);
    setPopupLayers(popRes.ok && Array.isArray(popRes.data) ? popRes.data : []);
    setPricelevels(plRes.ok && Array.isArray(plRes.data) ? plRes.data : []);
    setVats(vatRes.ok && Array.isArray(vatRes.data) ? vatRes.data : []);
    setGroups(grpRes.ok && Array.isArray(grpRes.data) ? grpRes.data : []);
    setMenus(menuRes.ok && Array.isArray(menuRes.data) ? menuRes.data : []);
    await Promise.all([loadValidities(), loadSubsidyGroups(), loadLunchvalOverrides()]);
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    const body = {};
    for (const f of ALL_FIELDS) {
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = ALL_FIELDS.filter((f) => f.required && f.type !== 'checkbox' && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, SUBSIDIES_PATH, body);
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
    setEditTab('main');
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm(formStateFromRow(row));
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = {};
    for (const f of ALL_FIELDS) {
      const parsed = parseFieldValue(f, editForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SUBSIDIES_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('subsidies', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Subsidy ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, SUBSIDIES_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere (e.g. a SubsidyConversions/Customers record using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('subsidies', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  const visibilityCriteriaOptions = [
    ...(visibilityCriteria.some((vc) => vc.Id === 0) ? [] : [['0', '0 — Default (no specific criteria)']]),
    ...visibilityCriteria.slice().sort((a, b) => a.Id - b.Id).map((vc) => [String(vc.Id), labelFor(vc)]),
  ];
  const noneThenList = (list) => [['', 'None'], ...list.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((it) => [String(it.Id), labelFor(it)])];
  const fieldOptions = {
    VisibilityCriteriaId: visibilityCriteriaOptions,
    SubsidyType: SUBSIDY_TYPE_OPTIONS,
    PaymentId: noneThenList(payments),
    SettleDiscountId: noneThenList(discounts),
    BalanceArticleId: noneThenList(articles),
    FixedShareArticleId: noneThenList(articles),
    FixedSharePopupLayerId: noneThenList(popupLayers),
    MealArticleId: noneThenList(articles),
    MealArticlePopupLayerId: noneThenList(popupLayers),
    DiscountId: noneThenList(discounts),
    PricelevelId: noneThenList(pricelevels),
    InvoiceVatId: noneThenList(vats),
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
              title={entityId == null ? 'Save the Subsidy first to add translations' : `Translations for ${f.label}`}
              disabled={entityId == null}
              onClick={() => setTranslateOpenField((prev) => (prev === f.key ? null : f.key))}
            >
              文A
            </button>
            {entityId != null && translateOpenField === f.key && (
              <TranslationsPopup
                proxyCall={proxyCall}
                lanPath={LAN_SUBSIDIES_PATH}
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
        {f.optionalHint && <p className="hint" style={{ margin: '2px 0 0', maxWidth: 260 }}>{f.optionalHint}</p>}
      </div>
    );
  }

  // Consecutive fields sharing the same `group` key are clustered together —
  // either stacked vertically in a plain column (`notes`, no border, so
  // Notes1/Notes2 always render on top of each other regardless of how the
  // surrounding fields wrap) or wrapped in a bordered "location-group" box
  // with its own header (`cards`, `checkAmount`). See `GROUP_CONFIG` above.
  // Fields are filtered by `isFieldVisible` (SubsidyType-based show/hide)
  // BEFORE grouping runs, so a group whose every member is hidden for the
  // current SubsidyType just disappears entirely — no empty boxed section.
  function renderFieldGroup(rawFields, form, onChange, entityId) {
    const fields = rawFields.filter((f) => isFieldVisible(f, form));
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
          cfg.boxed ? (
            <div key={`group-${groupKey}`} className="location-group" style={{ width: '100%', marginTop: 6, marginBottom: 6 }}>
              <div className="location-group-header">{cfg.label || groupKey}</div>
              <div className="row" style={{ flexWrap: 'wrap' }}>{inner}</div>
            </div>
          ) : (
            <div key={`group-${groupKey}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{inner}</div>
          ),
        );
      } else {
        nodes.push(renderSingleField(f, form, onChange, entityId));
        i += 1;
      }
    }
    return <div className="row" style={{ flexWrap: 'wrap' }}>{nodes}</div>;
  }

  // `entityId` null means the create form (child grids need a saved Id, same
  // "save first" gate every other per-record sub-feature in this app uses).
  function renderTabs(tab, setTab, form, onChange, entityId) {
    return (
      <>
        <div className="tab-strip" style={{ marginTop: 8 }}>
          <button type="button" className={tab === 'main' ? 'active' : ''} onClick={() => setTab('main')}>Main definitions</button>
          <button type="button" className={tab === 'groups' ? 'active' : ''} onClick={() => setTab('groups')}>Groups and lunch values</button>
        </div>
        {tab === 'main' ? (
          <>
            {renderFieldGroup(FIELDS_MAIN, form, onChange, entityId)}
            {entityId == null ? (
              <p className="desc" style={{ marginTop: 10 }}>Save this Subsidy first to add validity/amount rows.</p>
            ) : (
              <SubsidyValiditiesGrid subsidyId={entityId} rows={subsidyValidities} proxyCall={proxyCall} onRefresh={loadValidities} />
            )}
          </>
        ) : (
          <>
            {renderFieldGroup(FIELDS_GROUPS.filter((f) => f.key !== 'InvoiceVatId'), form, onChange, entityId)}
            {entityId == null ? (
              <p className="desc" style={{ marginTop: 10 }}>Save this Subsidy first to configure groups/lunch value overrides.</p>
            ) : (
              <>
                <SubsidyGroupsGrid subsidyId={entityId} rows={subsidyGroups} groups={groups} proxyCall={proxyCall} onRefresh={loadSubsidyGroups} />
                <SubsidyLunchValOverridesGrid subsidyId={entityId} rows={subsidyLunchvalOverrides} articles={articles} menus={menus} proxyCall={proxyCall} onRefresh={loadLunchvalOverrides} />
              </>
            )}
            <div style={{ marginTop: 14 }}>
              {renderFieldGroup(FIELDS_GROUPS.filter((f) => f.key === 'InvoiceVatId'), form, onChange, entityId)}
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <div className="card">
      <h2>Subsidies — manage</h2>
      <p className="desc">
        Every Subsidy in your tcPOS deployment (Admin › Environment › Subsidies) — create, edit, archive
        (hide from this app's own comboboxes only) or delete (a real DELETE against tcPOS). Two tabs match
        the real screen: "Main definitions" (incl. a validity/amount-by-day-and-time grid) and "Groups and
        lunch values" (subsidized groups, lunch value range + per-article/menu overrides, invoice VAT).
      </p>
      <p className="hint" style={{ margin: '0 0 10px' }}>
        Field set derived from a direct SQL Server schema dump of this installation's own database, not a
        swagger reference. "Subsidy type"'s 5 options (Meal / Value / Guest / Scaled value / Seasonal) are
        now confirmed live from real Admin screenshots, and the fields shown below change based on that
        selection — Balance article + Meal article for Meal, Balance article only for Value, a Check
        amount / Check period / Check amount value group (+ a period picker beside "Subsidy type" itself)
        for Scaled value and Seasonal. Season start/end day are still placement-unconfirmed (gated to
        Seasonal only by inference, not by a screenshot) — see the comments above FIELDS_MAIN in the code.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Subsidies.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new Subsidy:</p>
          {renderTabs(createTab, setCreateTab, createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)}
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create Subsidy</button>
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
                <p className="desc">No Subsidies {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr><th>Id</th><th>Code</th><th>Description</th><th>Subsidy type</th><th>Status</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      const typeLabel = (SUBSIDY_TYPE_OPTIONS.find(([v]) => v === String(row.SubsidyType)) || [])[1] ?? '—';
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description ?? '—'}</td>
                            <td>{typeLabel}</td>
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
                <p className="placeholder">Select a Subsidy from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    {renderTabs(editTab, setEditTab, editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)}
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
