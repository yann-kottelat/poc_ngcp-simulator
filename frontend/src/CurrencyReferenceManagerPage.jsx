import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ngcpListCurrencyReference,
  ngcpSetCurrencyReferenceAvailableInMedusa,
  ngcpSetCurrencyReferenceAvailableInTcpos,
  ngcpSetCurrencyReferenceMedusaStoreAssignment,
  ngcpEditCurrencyReference,
  fetchKumoEntities,
  createKumoEntity,
  deleteKumoEntity,
} from '../api.js';

// The Currency equivalent of CountryReferenceManagerPage — same idea (an ISO-standard reference
// table with two independent "available in ..." flags, kept in sync with each live system by hand or
// in bulk), built on top of the ngcp_currency_reference table that already existed for
// CurrenciesManagerPage's "Start from ISO currency" picker (Code/Name/Decimals from the ISO 4217
// standard, seeded from CurrencyReferenceSeedData.All). AvailableInMedusa/AvailableInTcpos/MedusaCode/
// TcposCurrencyId are new columns added alongside it (Program.cs's EnsureSqliteSchemaAsync).
//
// One real difference from Country reference: Currency actually IS a standalone tcPOS entity (Kumo's
// own `/api/erp/1.0/Currencies`), so "Sync with tcPOS" here is a genuine LIVE call against Kumo (via
// the same fetchKumoEntities CurrenciesManagerPage already uses), not a manually-curated backend list
// the way tcPOS "known countries" has to be (tcPOS has no live "list of countries" endpoint at all,
// but it does have a live Currencies list). "Sync with Medusa" matches Country reference's shape
// closely — Medusa's built-in currency catalog (GET /admin/currencies) is the live source.
//
// Per explicit instruction: no archiving functionality for currencies yet (the `archived` column
// exists on ngcp_currency_reference and is returned by the API, but this page has no Archive/
// Unarchive action and never sets it — that's future work, mirroring how ngcp_tcpos_known_countries
// also has columns with no management UI yet). The main list below only ever shows currencies
// available in BOTH systems — anything not yet fully available lives only in the "Create missing
// currency" picker until it is.
//
// Matching is by Code only, case-insensitively (tcPOS Codes uppercased on read, Medusa codes
// uppercased on read, compared against this table's own Code which is stored uppercase per the ISO
// 4217 seed) — a tcPOS Currency whose Code isn't a real ISO code at all (e.g. a legacy duplicate like
// "2-EUR", or a non-standard one like "BASE") will never match anything here; see the "tcPOS
// currencies with no ISO 4217 match" table below "Sync with tcPOS", added per explicit instruction so
// those are visible rather than silently invisible.
//
// "Available in Medusa" is genuinely two independent stages (added 2026-08-21, per explicit
// instruction): AvailableInMedusa means the currency exists in Medusa's Currency Module catalog at all
// — per admin/ngcp/currencies/route.ts's own header comment, that catalog is permanent (upsert-only,
// no delete endpoint), so this is expected to only ever go true and stay true. MedusaAssignedToStore
// is the second, genuinely reversible stage — whether that code is CURRENTLY in the Store's
// supported_currencies, i.e. actually usable for checkout right now. The main list below requires
// BOTH AvailableInTcpos and (AvailableInMedusa && MedusaAssignedToStore) — a currency sitting in
// Medusa's catalog but not assigned to the Store isn't really "available" for use yet, so it still
// shows up in the "Create missing currency" picker (as "missing: Store assignment") rather than the
// main list. Removing a currency (the main table's own "Remove" action) reflects the same two-stage
// split: tcPOS gets a real delete (the Currency entity itself is removed), Medusa only loses its Store
// assignment — the catalog entry, and AvailableInMedusa/MedusaCode, are left alone.
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
const MEDUSA_CURRENCY_CATALOG_QUERY = '/admin/currencies?limit=300';
// Same "ask for the relation explicitly" caution as CurrenciesManagerPage.jsx's own STORES_QUERY — a
// plain GET /admin/stores does NOT include supported_currencies unless asked for via
// fields=+supported_currencies, and every read-merge-write below trusts this response to be complete.
const STORES_QUERY = '/admin/stores?fields=+supported_currencies';

// 1 -> "1", 0.1 -> "0.1", 0.01 -> "0.01" — avoids float noise like "0.010000000000000002" when
// deriving a Round factor as 10^-decimals. Same helper CurrenciesManagerPage.jsx keeps for its own
// "Start from ISO currency" picker — duplicated here (rather than imported from a sibling page module)
// since it's a two-line pure function, not shared state.
function formatRoundFactor(decimals) {
  const n = Math.pow(10, -decimals);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Number(n.toPrecision(10));
}

// tcPOS and Medusa both need a Code, a display Name, a Decimals count and a Symbol — same underlying
// value, different field names on each side (Code/Description/Decimals/CurrencySymbol in tcPOS,
// code/name/decimal_digits/symbol in Medusa). Per explicit instruction these are asked ONCE below (not
// once per system) and mapped onto each system's own field name when the request bodies are built in
// handleCreateMissing. Name/Decimals are ISO-sourced (locked/read-only by default, with a "check to
// edit" override, and — per explicit instruction — re-checking the box to lock it back up prompts to
// revert to the ISO default rather than silently keeping whatever was typed; see LockableIsoField
// below). Code is NOT ISO-sourced in the lockable sense: per explicit instruction it is always fully
// read-only here with no unlock affordance at all, since it's the identifier the whole row (and both
// systems' record of it) is keyed on. Symbol has no ISO source (ISO 4217 doesn't publish currency
// symbols) and is always a plain editable field, defaulting to the alpha code (e.g. "CHF"). Symbol is
// marked required here because Medusa's route requires it even though tcPOS itself doesn't — since
// it's always pre-filled with a default, this only matters if it's deliberately cleared.
const SHARED_FIELDS = [
  { key: 'Code', label: 'Code', type: 'text', required: true, maxLength: 10 },
  { key: 'Name', label: 'Name', type: 'text', required: true, maxLength: 40, isoSourced: true },
  { key: 'Decimals', label: 'Decimals', type: 'number', default: 2, isoSourced: true },
  { key: 'Symbol', label: 'Symbol', type: 'text', required: true, maxLength: 10 },
];

// Everything else tcPOS's own create form asks for (CurrenciesManagerPage.jsx's FIELDS array) that has
// no Medusa equivalent at all — till/keypad/rounding-mechanics settings Medusa's currency model simply
// doesn't have. Only shown/used when the tcPOS side is actually being created.
const TCPOS_ONLY_FIELDS = [
  { key: 'OptionalDecimals', label: 'Optional decimals', type: 'number', default: 0 },
  { key: 'DecimalSeparator', label: 'Decimal separator', type: 'text', default: ',', maxLength: 1 },
  { key: 'ThousandSeparator', label: 'Digit grouping', type: 'text', default: '.', maxLength: 1 },
  { key: 'RoundFactor', label: 'Round factor', type: 'number', step: '0.01', default: 0.01 },
  // numeric: true — these two map to real Kumo-side C# enums; see CurrenciesManagerPage.jsx's own
  // FIELDS comment for why the <select> value still has to be coerced to a number for the request.
  { key: 'RoundingMethod', label: 'Rounding method', type: 'select', numeric: true, default: 2, options: [['1', '1 — Mathematical'], ['2', '2 — Round Up'], ['3', '3 — Round Down']] },
  { key: 'DisplayCurrencySymbol', label: 'Display symbol', type: 'select', numeric: true, default: 2, options: [['1', '1 — Leading'], ['2', '2 — Trailing']] },
  { key: 'PrintOnBill', label: 'Print on bill', type: 'number', default: 0 },
  { key: 'ChangeGiven', label: 'Change given', type: 'checkbox', default: true },
  { key: 'UseSecondDrawer', label: 'Use second drawer', type: 'checkbox', default: false },
  { key: 'AmountValue1', label: 'Amount preset 1', type: 'number', default: 100 },
  { key: 'AmountValue2', label: 'Amount preset 2', type: 'number', default: 50 },
  { key: 'AmountValue3', label: 'Amount preset 3', type: 'number', default: 20 },
  { key: 'AmountValue4', label: 'Amount preset 4', type: 'number', default: 10 },
  { key: 'PrepayValue1', label: 'Prepay preset 1', type: 'number', default: 10 },
  { key: 'PrepayValue2', label: 'Prepay preset 2', type: 'number', default: 20 },
  { key: 'PrepayValue3', label: 'Prepay preset 3', type: 'number', default: 50 },
  { key: 'PrepayValue4', label: 'Prepay preset 4', type: 'number', default: 100 },
];

// Medusa's own remaining field, with no tcPOS equivalent and no ISO source — `rounding` (a cash-
// rounding increment, distinct from tcPOS's RoundFactor/RoundingMethod pair, which is its own separate
// mechanism kept in TCPOS_ONLY_FIELDS rather than merged in, since the two aren't guaranteed to mean
// the same number for a given currency). Per explicit instruction, `symbol_native` has been dropped
// entirely — admin/ngcp/currencies/route.ts already defaults it to `symbol` when omitted, so simply
// never sending it is a safe no-op.
const MEDUSA_ONLY_FIELDS = [
  { key: 'rounding', label: 'Rounding', type: 'number', default: 0 },
];

// Same shape as CurrenciesManagerPage.jsx's own parseFieldValue/FieldInput — duplicated for the same
// reason as everything else above (sibling page, not worth a shared module for this little).
function parseFieldValue(field, raw) {
  if (field.type === 'number' || field.numeric) return raw === '' || raw === undefined ? undefined : Number(raw);
  if (field.type === 'checkbox') return raw === 'true';
  return raw === '' || raw === undefined ? undefined : raw;
}

function FieldInput({ field, value, onChange, disabled }) {
  if (field.type === 'select') {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {field.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    );
  }
  if (field.type === 'checkbox') {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="true">true</option>
        <option value="false">false</option>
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
      disabled={disabled}
    />
  );
}

// A single ISO-sourced field (Name or Decimals — see SHARED_FIELDS above) with lock/unlock/revert
// wired up. Shared between the "Create missing currency" picker's Shared Fields panel and the main
// list's detail-panel edit form so the checkbox → unlock → relock → revert-prompt flow only lives in
// one place. Locked: a disabled FieldInput plus a "from ISO — check to edit" checkbox. Unlocked, no
// revert prompt pending: an enabled FieldInput plus a "editing — uncheck to lock back to ISO default"
// checkbox — unchecking it does NOT relock immediately, it raises the revert prompt below instead
// (per explicit instruction: "Locking it again will then ask to revert to default"). Revert prompt
// pending: the checkbox/input are replaced by an inline yes/no prompt; "No, keep editing" just
// dismisses the prompt (field stays unlocked, value untouched), "Yes, revert" is left to the caller
// (onConfirmRevert) since reverting means different things in the two call sites (resetting form state
// vs. also calling the backend).
function LockableIsoField({ field, value, defaultValue, locked, revertPending, onChange, onUnlock, onRequestRelock, onConfirmRevert, onCancelRevert }) {
  return (
    <div>
      <label className={field.required ? '' : 'opt'}>{field.label}</label>
      {revertPending ? (
        <div style={{ fontSize: '0.85em', background: '#fff6e6', border: '1px solid #f1c98a', borderRadius: 6, padding: 6 }}>
          <p style={{ margin: '0 0 6px' }}>Revert to ISO default ("{defaultValue}")?</p>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button type="button" className="btn tiny" onClick={onConfirmRevert}>Yes, revert</button>
            <button type="button" className="btn muted tiny" onClick={onCancelRevert}>No, keep editing</button>
          </div>
        </div>
      ) : (
        <>
          <label className="checkbox-line" style={{ display: 'flex', marginBottom: 2 }}>
            <input type="checkbox" checked={!locked} onChange={() => (locked ? onUnlock() : onRequestRelock())} />
            <span style={{ fontSize: '0.85em', color: '#8a6d1f' }}>
              {locked ? 'from ISO — check to edit' : 'editing — uncheck to lock back to ISO default'}
            </span>
          </label>
          <FieldInput field={field} value={value} onChange={onChange} disabled={locked} />
        </>
      )}
    </div>
  );
}

// Read-merge-write against the Store's supported_currencies — same full-array-replace caution as
// CurrenciesManagerPage.jsx's own handleEnableInMedusa/handleDelete (a plain array PUT-equivalent, so
// the read has to be fresh and complete or the write silently drops every other currency the Store had
// enabled). Re-reads the Store immediately before writing rather than trusting any cached copy.
async function assignToMedusaStore(medusaCallCtx, medusaCode) {
  const storesResult = await medusaCallCtx('GET', STORES_QUERY);
  if (!storesResult.ok) return { ok: false, message: `could not read the Medusa Store (${storesResult.status}).` };
  const store = (storesResult.data?.stores || [])[0];
  if (!store) return { ok: false, message: 'no Medusa Store found.' };
  if (!Array.isArray(store.supported_currencies)) {
    return { ok: false, message: "Medusa did not return the Store's current supported currencies — aborting rather than risk overwriting them." };
  }
  if (store.supported_currencies.some((sc) => sc.currency_code === medusaCode)) return { ok: true };
  const merged = store.supported_currencies
    .map((sc) => ({ currency_code: sc.currency_code, is_default: !!sc.is_default, is_tax_inclusive: !!sc.is_tax_inclusive }));
  merged.push({ currency_code: medusaCode, is_default: false, is_tax_inclusive: false });
  const result = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: merged });
  if (!result.ok) return { ok: false, message: `${result.status}: ${JSON.stringify(result.data).slice(0, 200)}` };
  return { ok: true };
}

// The delete-time counterpart — removes a code from the Store's supported_currencies without touching
// Medusa's currency catalog at all (per explicit instruction: "the currency itself will remain").
// Blocked, same as CurrenciesManagerPage.jsx's own handleDelete, if the code is the Store's current
// default — Medusa always needs exactly one default, so that has to be reassigned elsewhere first.
async function unassignFromMedusaStore(medusaCallCtx, medusaCode) {
  const storesResult = await medusaCallCtx('GET', STORES_QUERY);
  if (!storesResult.ok) return { ok: false, message: `could not read the Medusa Store (${storesResult.status}).` };
  const store = (storesResult.data?.stores || [])[0];
  if (!store) return { ok: true }; // nothing to unassign from
  if (!Array.isArray(store.supported_currencies)) {
    return { ok: false, message: "Medusa did not return the Store's current supported currencies — aborting rather than risk overwriting them." };
  }
  const currentEntry = store.supported_currencies.find((sc) => sc.currency_code === medusaCode);
  if (!currentEntry) return { ok: true };
  if (currentEntry.is_default) {
    return { ok: false, message: `"${medusaCode.toUpperCase()}" is the Store's current default currency — set a different currency as default in Manage Currencies first, then delete this one.` };
  }
  const remaining = store.supported_currencies
    .filter((sc) => sc.currency_code !== medusaCode)
    .map((sc) => ({ currency_code: sc.currency_code, is_default: !!sc.is_default, is_tax_inclusive: !!sc.is_tax_inclusive }));
  const result = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: remaining });
  if (!result.ok) return { ok: false, message: `${result.status}: ${JSON.stringify(result.data).slice(0, 200)}` };
  return { ok: true };
}

export default function CurrencyReferenceManagerPage({ proxyCall, kumoSignedIn, medusaCallCtx, medusaSignedIn }) {
  const [items, setItems] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  const [search, setSearch] = useState('');
  const [selectedCode, setSelectedCode] = useState(null);

  // --- Sync with tcPOS (live Kumo Currencies list, unlike Country's manually-curated list) ---------
  const [tcposSyncPreview, setTcposSyncPreview] = useState(null); // { toEnable, toDisable, byCode } | null
  const [tcposSyncStatus, setTcposSyncStatus] = useState({ text: '', cls: '' });
  const [tcposSyncBusy, setTcposSyncBusy] = useState(false);
  // tcPOS Currencies fetched during the last check whose Code didn't match any ISO row at all — see
  // the top-of-file comment. null = never checked yet; [] = checked, everything matched.
  const [tcposUnmatched, setTcposUnmatched] = useState(null);

  // --- Sync with Medusa (Medusa's own built-in currency catalog) -----------------------------------
  const [medusaSyncPreview, setMedusaSyncPreview] = useState(null); // { toEnable, toDisable, byCode } | null
  const [medusaSyncStatus, setMedusaSyncStatus] = useState({ text: '', cls: '' });
  const [medusaSyncBusy, setMedusaSyncBusy] = useState(false);

  // --- Create missing currency (picker over the ISO 4217 reference list) ---------------------------
  const [createPick, setCreatePick] = useState('');
  const [createStatusByCode, setCreateStatusByCode] = useState({});
  const [createBusy, setCreateBusy] = useState(false);
  // Shared fields (Code/Name/Decimals/Symbol — see SHARED_FIELDS above) are asked once regardless of
  // which side(s) are missing; the two "only" forms hold whatever extra fields that specific side
  // needs on top of the shared ones, and are only populated when that side is actually missing (see the
  // effect below, keyed off createPick).
  const [sharedCreateForm, setSharedCreateForm] = useState({});
  const [lockedSharedFields, setLockedSharedFields] = useState(() => new Set());
  // Which ISO-sourced shared field (if any) currently has a "revert to default?" prompt showing —
  // see LockableIsoField above. Only one at a time in practice (a single click raises it), but keyed by
  // field key rather than a bare boolean so it can't accidentally apply to the wrong field.
  const [revertPromptSharedField, setRevertPromptSharedField] = useState(null);
  const [tcposExtraForm, setTcposExtraForm] = useState({});
  const [medusaExtraForm, setMedusaExtraForm] = useState({});

  function unlockSharedField(key) {
    setLockedSharedFields((prev) => { const next = new Set(prev); next.delete(key); return next; });
  }

  function requestRelockSharedField(key) {
    setRevertPromptSharedField(key);
  }

  function cancelRevertSharedField() {
    setRevertPromptSharedField(null);
  }

  // "Yes, revert" — resets the field back to createPickRow's own ISO value and re-locks it. Only meant
  // to be called while createPickRow is set (the field only renders inside that block).
  function confirmRevertSharedField(key) {
    if (!createPickRow) return;
    const isoValue = key === 'Decimals' ? String(createPickRow.Decimals) : createPickRow[key];
    setSharedCreateForm((prev) => ({ ...prev, [key]: isoValue }));
    setLockedSharedFields((prev) => { const next = new Set(prev); next.add(key); return next; });
    setRevertPromptSharedField(null);
  }

  // --- Edit from the list (detail panel below) --------------------------------------------------------
  // Name/Decimals only — Code is permanently immutable (see SHARED_FIELDS's top-of-file comment).
  // Saving here calls ngcpEditCurrencyReference, which only ever touches the reference table's own
  // name/decimals columns — it deliberately does NOT propagate to any tcPOS Currency or Medusa currency
  // already created from this row (see that endpoint's own comment in Program.cs). Initialized inside
  // selectRow below (not a useEffect keyed on selectedCode) so an unrelated items reload mid-edit
  // doesn't clobber in-progress changes.
  const [editForm, setEditForm] = useState({ Name: '', Decimals: '' });
  const [lockedEditFields, setLockedEditFields] = useState(() => new Set(['Name', 'Decimals']));
  const [revertPromptEditField, setRevertPromptEditField] = useState(null);
  const [editStatus, setEditStatus] = useState({ text: '', cls: '' });

  function unlockEditField(key) {
    setLockedEditFields((prev) => { const next = new Set(prev); next.delete(key); return next; });
  }

  function requestRelockEditField(key) {
    setRevertPromptEditField(key);
  }

  function cancelRevertEditField() {
    setRevertPromptEditField(null);
  }

  function confirmRevertEditField(key, row) {
    const isoValue = key === 'Decimals' ? String(row.Decimals) : row[key];
    setEditForm((prev) => ({ ...prev, [key]: isoValue }));
    setLockedEditFields((prev) => { const next = new Set(prev); next.add(key); return next; });
    setRevertPromptEditField(null);
  }

  async function handleSaveReferenceEdit(row) {
    setEditStatus({ text: 'Saving…', cls: '' });
    const decimalsNum = Number(editForm.Decimals);
    if (!editForm.Name.trim() || !Number.isFinite(decimalsNum) || decimalsNum < 0) {
      setEditStatus({ text: '✘ Name is required and Decimals must be a non-negative number.', cls: 'err' });
      return;
    }
    const result = await ngcpEditCurrencyReference(row.Code, editForm.Name.trim(), decimalsNum);
    if (result?.error || result?.Code == null) {
      setEditStatus({ text: `✘ ${result?.error || 'Could not save.'}`, cls: 'err' });
      return;
    }
    await loadItems();
    setEditStatus({
      text: '✔ Saved to the reference table. Any tcPOS Currency or Medusa currency already created '
        + 'from this row keeps its own existing values — this does not update them.',
      cls: 'ok',
    });
  }

  // --- Remove (row-level action in the main table below) -----------------------------------------------
  const [removeConfirmCode, setRemoveConfirmCode] = useState(null);
  const [removeStatusByCode, setRemoveStatusByCode] = useState({});

  async function loadItems() {
    setListStatus({ text: 'Loading currency reference table…', cls: '' });
    const result = await ngcpListCurrencyReference();
    if (Array.isArray(result)) {
      setItems(result);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({
        text: '✘ Could not load the currency reference table — most likely a different (older) '
          + 'backend process is still running and answering this browser tab, one from before the '
          + 'AvailableInMedusa/AvailableInTcpos columns existed. Rebuild and restart the backend '
          + '(see the README\'s "still looks stale" note), then click "Refresh list".',
        cls: 'err',
      });
    }
  }

  useEffect(() => {
    loadItems();
  }, []);

  // Also (re)initializes the detail panel's own edit-form state for Name/Decimals, same idea as
  // CurrenciesManagerPage.jsx's own pattern of seeding edit-form state right where selection changes —
  // done here rather than in a useEffect keyed on selectedCode so a later `items` reload (e.g. after
  // "Sync with tcPOS") doesn't reset an edit already in progress on the still-open row.
  function selectRow(row) {
    setSelectedCode((prev) => {
      if (prev === row.Code) return null;
      setEditForm({ Name: row.Name, Decimals: String(row.Decimals) });
      setLockedEditFields(new Set(['Name', 'Decimals']));
      setRevertPromptEditField(null);
      setEditStatus({ text: '', cls: '' });
      return row.Code;
    });
  }

  // --- Sync with tcPOS ------------------------------------------------------------------------------
  async function handlePrepareTcposSync() {
    if (!items) return;
    if (!kumoSignedIn) {
      setTcposSyncStatus({ text: 'Sign in to tcPOS (top of the app) first.', cls: 'err' });
      return;
    }
    setTcposSyncStatus({ text: 'Fetching tcPOS’s Currencies…', cls: '' });
    const result = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
    if (!result.ok || !Array.isArray(result.data)) {
      setTcposSyncStatus({ text: `✘ Could not fetch tcPOS Currencies (${result.status}).`, cls: 'err' });
      return;
    }
    const byCode = new Map(result.data.map((c) => [String(c.Code || '').toUpperCase(), c]));
    const toEnable = items.filter((it) => byCode.has(it.Code) && !it.AvailableInTcpos);
    const toDisable = items.filter((it) => !byCode.has(it.Code) && it.AvailableInTcpos);
    const alreadyOk = items.length - toEnable.length - toDisable.length;
    setTcposSyncPreview({ toEnable, toDisable, byCode });
    setTcposSyncStatus({
      text: `tcPOS currently has ${byCode.size} Currencies. This would tick "Available in tcPOS" on `
        + `${toEnable.length} (exist in tcPOS but not yet ticked) and untick it on ${toDisable.length} `
        + `(currently ticked but no longer in tcPOS) — ${alreadyOk} already match. Confirm to apply, `
        + `or Cancel to leave it as-is.`,
      cls: 'warn',
    });
    // tcPOS entities whose Code isn't any ISO row's Code at all — these will never appear in toEnable/
    // toDisable above (both are driven off `items`, the ISO list) so they'd otherwise be invisible.
    const unmatched = result.data.filter((c) => !itemsByCode.has(String(c.Code || '').toUpperCase()));
    setTcposUnmatched(unmatched);
  }

  async function handleConfirmTcposSync() {
    if (!tcposSyncPreview) return;
    setTcposSyncBusy(true);
    const { toEnable, toDisable, byCode } = tcposSyncPreview;
    setTcposSyncStatus({ text: `Applying — ticking ${toEnable.length}, unticking ${toDisable.length}…`, cls: '' });
    await Promise.all([
      ...toEnable.map((it) => ngcpSetCurrencyReferenceAvailableInTcpos(it.Code, true, byCode.get(it.Code)?.Id)),
      ...toDisable.map((it) => ngcpSetCurrencyReferenceAvailableInTcpos(it.Code, false)),
    ]);
    await loadItems();
    setTcposSyncStatus({
      text: `✔ Synced — ticked ${toEnable.length}, unticked ${toDisable.length}. "Available in tcPOS" `
        + `now matches tcPOS's own Currencies list.`,
      cls: 'ok',
    });
    setTcposSyncPreview(null);
    setTcposSyncBusy(false);
  }

  function handleCancelTcposSync() {
    setTcposSyncPreview(null);
    setTcposSyncStatus({ text: '', cls: '' });
  }

  // --- Sync with Medusa ------------------------------------------------------------------------------
  // Fetches both Medusa "stages" in one pass: the currency catalog (AvailableInMedusa) and the Store's
  // current supported_currencies (MedusaAssignedToStore) — a single "Sync with Medusa" action, since
  // both come from the same system and an admin checking one almost always wants the other refreshed
  // too. Store assignment is checked against `it.Code.toLowerCase()` (the Medusa code this row would
  // resolve to) rather than the possibly-not-yet-set MedusaCode column, so a currency newly discovered
  // in the catalog this same pass still gets its Store-assignment status checked correctly.
  async function handlePrepareMedusaSync() {
    if (!items) return;
    if (!medusaSignedIn) {
      setMedusaSyncStatus({ text: 'Sign in to Medusa (top of the app) first.', cls: 'err' });
      return;
    }
    setMedusaSyncStatus({ text: 'Fetching Medusa’s currency catalog and Store configuration…', cls: '' });
    const [catalogResult, storesResult] = await Promise.all([
      medusaCallCtx('GET', MEDUSA_CURRENCY_CATALOG_QUERY),
      medusaCallCtx('GET', STORES_QUERY),
    ]);
    if (!catalogResult.ok) {
      setMedusaSyncStatus({ text: `✘ ${catalogResult.status}: ${JSON.stringify(catalogResult.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    const catalog = catalogResult.data?.currencies || [];
    const byCode = new Map(catalog.map((c) => [(c.code || '').toUpperCase(), c]));
    const toEnable = items.filter((it) => byCode.has(it.Code) && !it.AvailableInMedusa);
    const toDisable = items.filter((it) => !byCode.has(it.Code) && it.AvailableInMedusa);

    const store = storesResult.ok ? (storesResult.data?.stores || [])[0] : null;
    const storeSupportedCodes = Array.isArray(store?.supported_currencies)
      ? new Set(store.supported_currencies.map((sc) => sc.currency_code))
      : new Set();
    const toAssign = items.filter((it) => byCode.has(it.Code) && storeSupportedCodes.has(it.Code.toLowerCase()) && !it.MedusaAssignedToStore);
    const toUnassign = items.filter((it) => it.MedusaAssignedToStore && !storeSupportedCodes.has(it.Code.toLowerCase()));

    const alreadyOk = items.length - toEnable.length - toDisable.length;
    setMedusaSyncPreview({ toEnable, toDisable, toAssign, toUnassign, byCode });
    setMedusaSyncStatus({
      text: `Medusa's currency catalog has ${byCode.size} entries${storesResult.ok ? ` and the Store currently supports ${storeSupportedCodes.size}` : " (Store configuration couldn't be read — Store assignment won't be updated)"}. `
        + `This would tick "Available in Medusa" on ${toEnable.length} and untick it on ${toDisable.length}; `
        + `tick "Assigned to Store" on ${toAssign.length} and untick it on ${toUnassign.length} — ${alreadyOk} `
        + `already match on availability. Confirm to apply, or Cancel to leave it as-is.`,
      cls: 'warn',
    });
  }

  async function handleConfirmMedusaSync() {
    if (!medusaSyncPreview) return;
    setMedusaSyncBusy(true);
    const { toEnable, toDisable, toAssign, toUnassign } = medusaSyncPreview;
    setMedusaSyncStatus({ text: `Applying — ${toEnable.length + toDisable.length + toAssign.length + toUnassign.length} change(s)…`, cls: '' });
    await Promise.all([
      ...toEnable.map((it) => ngcpSetCurrencyReferenceAvailableInMedusa(it.Code, true, it.Code.toLowerCase())),
      ...toDisable.map((it) => ngcpSetCurrencyReferenceAvailableInMedusa(it.Code, false)),
      ...toAssign.map((it) => ngcpSetCurrencyReferenceMedusaStoreAssignment(it.Code, true)),
      ...toUnassign.map((it) => ngcpSetCurrencyReferenceMedusaStoreAssignment(it.Code, false)),
    ]);
    await loadItems();
    setMedusaSyncStatus({
      text: `✔ Synced — "Available in Medusa" and "Assigned to Store" now match Medusa's own catalog `
        + `and Store configuration.`,
      cls: 'ok',
    });
    setMedusaSyncPreview(null);
    setMedusaSyncBusy(false);
  }

  function handleCancelMedusaSync() {
    setMedusaSyncPreview(null);
    setMedusaSyncStatus({ text: '', cls: '' });
  }

  // --- Create missing currency -----------------------------------------------------------------------
  // The picker only ever lists ISO rows NOT already available in both systems (createOptions below) —
  // once picked, this figures out which side(s) are actually missing on that specific row and creates
  // only those, exactly per the "if available in one of the 2, create the missing one only; if in
  // neither, create in both" instruction. tcPOS and Medusa are independent systems with no dependency
  // between them, so both attempts always run (sequentially, for clear one-at-a-time status text)
  // regardless of whether the other succeeds or fails. The shared fields (Code/Name/Decimals/Symbol)
  // are validated once, up front — if those are wrong there's nothing sound to create on either side —
  // then mapped onto each system's own field name (Code->Code/code, Name->Description/name,
  // Decimals->Decimals/decimal_digits, Symbol->CurrencySymbol/symbol) when each body is built.
  // ISO-sourced fields stay whatever the row's ISO data was unless the admin explicitly unlocked and
  // edited them.
  async function handleCreateMissing(row) {
    const code = row.Code;
    setCreateBusy(true);
    setCreateStatusByCode((prev) => ({ ...prev, [code]: { text: 'Working…', cls: '' } }));

    const sharedMissing = SHARED_FIELDS.filter((f) => f.required && !String(sharedCreateForm[f.key] ?? '').trim());
    if (sharedMissing.length) {
      setCreateStatusByCode((prev) => ({
        ...prev,
        [code]: { text: `✘ ${sharedMissing.map((f) => f.label).join(', ')} required.`, cls: 'err' },
      }));
      setCreateBusy(false);
      return;
    }
    const sharedCode = sharedCreateForm.Code;
    const sharedName = sharedCreateForm.Name;
    const sharedDecimals = Number(sharedCreateForm.Decimals);
    const sharedSymbol = sharedCreateForm.Symbol;

    const messages = [];
    let anyError = false;

    if (!row.AvailableInTcpos) {
      if (!kumoSignedIn) {
        messages.push('✘ Not signed in to tcPOS — skipped creating there.');
        anyError = true;
      } else {
        const body = { Code: sharedCode, Description: sharedName, CurrencySymbol: sharedSymbol, Decimals: sharedDecimals };
        for (const f of TCPOS_ONLY_FIELDS) {
          const parsed = parseFieldValue(f, tcposExtraForm[f.key]);
          if (parsed !== undefined) body[f.key] = parsed;
        }
        const result = await createKumoEntity(proxyCall, CURRENCIES_PATH, body);
        if (result.ok) {
          // Real incident (see CurrenciesManagerPage.jsx): Kumo's own POST /Currencies response does
          // NOT reliably include the server-assigned Id — fall back to looking the fresh row up by
          // Code in a re-fetched list when that happens.
          let createdId = result.data && result.data.Id != null ? result.data.Id : null;
          if (createdId == null) {
            const listResult = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
            const found = (listResult.ok && Array.isArray(listResult.data) ? listResult.data : [])
              .find((it) => it.Code === body.Code);
            createdId = found?.Id ?? null;
          }
          if (createdId == null) {
            messages.push('⚠ Created in tcPOS, but couldn’t resolve its Id — open Manage Currencies to find it and tick "Available in tcPOS" there.');
            anyError = true;
          } else {
            await ngcpSetCurrencyReferenceAvailableInTcpos(code, true, createdId);
            messages.push(`✔ Created in tcPOS (Id ${createdId}).`);
          }
        } else {
          messages.push(`✘ tcPOS: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`);
          anyError = true;
        }
      }
    }

    if (!row.AvailableInMedusa) {
      // Neither Medusa stage exists yet — create the catalog entry, then immediately assign it to the
      // Store too (a currency that exists in the catalog but isn't assigned isn't actually usable, and
      // this flow is "make it available", not just "create the database row").
      if (!medusaSignedIn) {
        messages.push('✘ Not signed in to Medusa — skipped creating there.');
        anyError = true;
      } else {
        const body = { code: sharedCode.toLowerCase(), name: sharedName, symbol: sharedSymbol, decimal_digits: sharedDecimals };
        for (const f of MEDUSA_ONLY_FIELDS) {
          const parsed = parseFieldValue(f, medusaExtraForm[f.key]);
          if (parsed !== undefined) body[f.key] = parsed;
        }
        const result = await medusaCallCtx('POST', '/admin/ngcp/currencies', body);
        if (result.ok) {
          const createdCode = result.data?.currency?.code || body.code;
          await ngcpSetCurrencyReferenceAvailableInMedusa(code, true, createdCode);
          messages.push(`✔ Created in Medusa (${createdCode.toUpperCase()}).`);
          const assignResult = await assignToMedusaStore(medusaCallCtx, createdCode);
          if (assignResult.ok) {
            await ngcpSetCurrencyReferenceMedusaStoreAssignment(code, true);
            messages.push('✔ Assigned to the Store.');
          } else {
            messages.push(`⚠ Created in Medusa, but could not assign it to the Store: ${assignResult.message}`);
            anyError = true;
          }
        } else {
          messages.push(`✘ Medusa: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`);
          anyError = true;
        }
      }
    } else if (!row.MedusaAssignedToStore) {
      // The catalog entry already exists — nothing to create, just assign the existing currency to
      // the Store.
      if (!medusaSignedIn) {
        messages.push('✘ Not signed in to Medusa — skipped assigning to the Store.');
        anyError = true;
      } else {
        const medusaCode = row.MedusaCode || sharedCode.toLowerCase();
        const assignResult = await assignToMedusaStore(medusaCallCtx, medusaCode);
        if (assignResult.ok) {
          await ngcpSetCurrencyReferenceMedusaStoreAssignment(code, true);
          messages.push(`✔ Assigned ${medusaCode.toUpperCase()} to the Store.`);
        } else {
          messages.push(`✘ Could not assign to the Store: ${assignResult.message}`);
          anyError = true;
        }
      }
    }

    await loadItems();
    setCreateStatusByCode((prev) => ({ ...prev, [code]: { text: messages.join(' '), cls: anyError ? 'err' : 'ok' } }));
    setCreateBusy(false);
    if (!anyError) setCreatePick('');
  }

  // --- Remove ---------------------------------------------------------------------------------------
  // Triggered from the main table's own row-level "Remove" action (two-step inline confirm, same
  // pattern CurrenciesManagerPage.jsx uses for its own row deletes) rather than the detail panel — per
  // explicit instruction, removing here means two DIFFERENT things on the two systems. tcPOS gets a
  // real delete (the Currency entity itself is removed from Kumo — it can be recreated later via
  // "Create missing currency" if needed, same as any other tcPOS Currency deletion). Medusa only loses
  // its Store assignment — the catalog entry (AvailableInMedusa/MedusaCode) is deliberately left alone,
  // since Medusa's currency catalog has no delete concept at all (admin/ngcp/currencies/route.ts is
  // upsert-only). Both attempts run independently, same as handleCreateMissing above — a failure on one
  // side doesn't block the other.
  async function handleDeleteCurrency(row) {
    setRemoveConfirmCode(null);
    setRemoveStatusByCode((prev) => ({ ...prev, [row.Code]: { text: 'Removing…', cls: '' } }));
    const messages = [];
    let anyError = false;

    if (row.TcposCurrencyId != null) {
      if (!kumoSignedIn) {
        messages.push('✘ Not signed in to tcPOS — skipped deleting there.');
        anyError = true;
      } else {
        const result = await deleteKumoEntity(proxyCall, CURRENCIES_PATH, row.TcposCurrencyId);
        if (result.ok) {
          await ngcpSetCurrencyReferenceAvailableInTcpos(row.Code, false);
          messages.push('✔ Deleted in tcPOS.');
        } else {
          messages.push(`✘ tcPOS: ${result.status} ${JSON.stringify(result.data).slice(0, 150)} — likely still referenced elsewhere (e.g. a Region using it).`);
          anyError = true;
        }
      }
    }

    if (row.MedusaCode) {
      if (!medusaSignedIn) {
        messages.push('✘ Not signed in to Medusa — skipped removing the Store assignment.');
        anyError = true;
      } else {
        const result = await unassignFromMedusaStore(medusaCallCtx, row.MedusaCode);
        if (result.ok) {
          await ngcpSetCurrencyReferenceMedusaStoreAssignment(row.Code, false);
          messages.push(`✔ Removed ${row.MedusaCode.toUpperCase()} from the Store (still exists in Medusa's currency catalog).`);
        } else {
          messages.push(`✘ Medusa: ${result.message}`);
          anyError = true;
        }
      }
    }

    await loadItems();
    setSelectedCode((prev) => (prev === row.Code ? null : prev));
    setRemoveStatusByCode((prev) => ({ ...prev, [row.Code]: { text: messages.join(' '), cls: anyError ? 'err' : 'ok' } }));
  }

  // Every currency, keyed by code, for the picker's own exclusion + lookup below.
  const itemsByCode = useMemo(() => new Map((items || []).map((it) => [it.Code, it])), [items]);

  // Picker options: every ISO row NOT already available in both systems (that's the whole point — no
  // need to "create" one that's already fully there), sorted by name. Not filtered by Archived — this
  // page has no archiving UI yet (see the top-of-file comment), so nothing sets that flag from here.
  const createOptions = useMemo(
    () => (items || [])
      .filter((it) => !(it.AvailableInTcpos && it.AvailableInMedusa && it.MedusaAssignedToStore))
      .sort((a, b) => a.Name.localeCompare(b.Name))
      .map((it) => {
        const missing = [];
        if (!it.AvailableInTcpos) missing.push('tcPOS');
        if (!it.AvailableInMedusa) missing.push('Medusa');
        else if (!it.MedusaAssignedToStore) missing.push('Store assignment');
        return [it.Code, `${it.Code} — ${it.Name} (missing: ${missing.join(' + ')})`];
      }),
    [items]
  );
  const createPickRow = createPick ? itemsByCode.get(createPick) : null;

  // Whenever the pick changes, (re)build the shared field form (Code/Name/Decimals/Symbol — needed by
  // whichever side(s) this row is missing from, asked once) plus each side's own extra fields, only for
  // the side(s) actually missing. ISO-sourced shared fields start locked; everything else is a plain
  // editable default. A side that's already available gets no extra form at all (nothing to create
  // there).
  useEffect(() => {
    setRevertPromptSharedField(null);
    if (!createPickRow) {
      setSharedCreateForm({});
      setLockedSharedFields(new Set());
      setTcposExtraForm({});
      setMedusaExtraForm({});
      return;
    }
    setSharedCreateForm({
      Code: createPickRow.Code,
      Name: createPickRow.Name,
      Decimals: String(createPickRow.Decimals),
      Symbol: createPickRow.Code,
    });
    setLockedSharedFields(new Set(['Name', 'Decimals']));
    if (!createPickRow.AvailableInTcpos) {
      const state = {};
      for (const f of TCPOS_ONLY_FIELDS) state[f.key] = f.default !== undefined ? String(f.default) : '';
      state.RoundFactor = String(formatRoundFactor(createPickRow.Decimals));
      setTcposExtraForm(state);
    } else {
      setTcposExtraForm({});
    }
    if (!createPickRow.AvailableInMedusa) {
      const state = {};
      for (const f of MEDUSA_ONLY_FIELDS) state[f.key] = f.default !== undefined ? String(f.default) : '';
      setMedusaExtraForm(state);
    } else {
      setMedusaExtraForm({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createPick]);

  // Main list: ONLY currencies genuinely available in both systems, per explicit instruction —
  // "available in Medusa" here means both Medusa stages (AvailableInMedusa AND MedusaAssignedToStore),
  // since a currency sitting in the catalog but not assigned to the Store can't actually be used for
  // checkout yet. Everything else lives solely in the picker above until it's created/assigned on
  // whichever side(s) it's missing.
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (items || [])
      .filter((it) => it.AvailableInTcpos && it.AvailableInMedusa && it.MedusaAssignedToStore)
      .filter((it) => !term || it.Name.toLowerCase().includes(term) || it.Code.toLowerCase().includes(term))
      .sort((a, b) => a.Name.localeCompare(b.Name));
  }, [items, search]);

  const totalCount = items ? items.length : 0;
  const bothCount = items ? items.filter((it) => it.AvailableInTcpos && it.AvailableInMedusa && it.MedusaAssignedToStore).length : 0;

  return (
    <div className="card">
      <h2>Currencies — reference list</h2>
      <p className="desc">
        NGCP's own pre-populated ISO 4217 currency list ({totalCount || '…'} entries) — the same
        table CurrenciesManagerPage's "Start from ISO currency" picker already draws from, now also
        tracking <strong>Available in tcPOS</strong> and two independent Medusa stages:{' '}
        <strong>Available in Medusa</strong> (exists in Medusa's permanent currency catalog — never
        deleted, only ever created) and <strong>Assigned to Store</strong> (currently in the Store's
        supported currencies — actually usable for checkout, and the one that can be removed). Each
        flag carries the internal id it resolved to on that side (Medusa's own currency code; tcPOS's
        Kumo-assigned Currency Id). "Sync with tcPOS"/"Sync with Medusa" set these in bulk from each
        system's own live data, matching by Code; "Create missing currency" below creates or assigns a
        currency on whichever side(s)/stage(s) it's missing. The list further down only ever shows
        currencies genuinely available in <strong>both</strong> systems (tcPOS, and Medusa
        catalog + Store assignment) — there's no archiving here yet (a column exists for later, per
        explicit instruction, but nothing sets it).
      </p>

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Sync with tcPOS</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          Fetches tcPOS's own live Currencies list (<code>GET /api/erp/1.0/Currencies</code>, the same
          call CurrenciesManagerPage's list uses) and sets "Available in tcPOS" to match by Code —
          ticked (with that Currency's Id recorded) for every match, unticked for everything else.
        </p>
        {!kumoSignedIn ? (
          <p className="status-line warn" style={{ display: 'block' }}>Sign in to tcPOS (top of the app) to use this.</p>
        ) : !tcposSyncPreview ? (
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn secondary" onClick={handlePrepareTcposSync} disabled={tcposSyncBusy || !items}>
              Check against tcPOS's Currencies →
            </button>
            <span className={`status-line ${tcposSyncStatus.cls}`}>{tcposSyncStatus.text}</span>
          </div>
        ) : (
          <>
            <p className={`status-line ${tcposSyncStatus.cls}`} style={{ display: 'block', margin: '0 0 10px' }}>{tcposSyncStatus.text}</p>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button className="btn" onClick={handleConfirmTcposSync} disabled={tcposSyncBusy}>Confirm sync</button>
              <button className="btn muted" onClick={handleCancelTcposSync} disabled={tcposSyncBusy}>Cancel</button>
            </div>
          </>
        )}
      </div>

      {tcposUnmatched !== null && (
        <div className="location-group" style={{ marginTop: 14 }}>
          <div className="location-group-header">tcPOS currencies with no ISO 4217 match</div>
          <p className="desc" style={{ margin: '4px 0 10px' }}>
            Found in tcPOS during the last check above, but their Code doesn't match any entry in the
            ISO 4217 reference list at all — often a legacy or duplicate code (a numbered variant like
            "2-EUR", or a non-standard one like "BASE"). They can never appear in the picker or sync
            above since there's no ISO row for them to attach to. If one of these should really be the
            ISO currency it resembles, rename its Code in Manage Currencies to the ISO code, then
            re-run "Check against tcPOS's Currencies" above to pick it up.
          </p>
          {tcposUnmatched.length === 0 ? (
            <p className="desc">None — every tcPOS Currency's Code matches an ISO 4217 entry.</p>
          ) : (
            <table className="summary-table">
              <thead>
                <tr><th>Id</th><th>Code</th><th>Description</th><th>Symbol</th><th>Decimals</th></tr>
              </thead>
              <tbody>
                {tcposUnmatched.map((c) => (
                  <tr key={c.Id}>
                    <td>{c.Id}</td>
                    <td>{c.Code}</td>
                    <td>{c.Description}</td>
                    <td>{c.CurrencySymbol ?? '—'}</td>
                    <td>{c.Decimals ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Sync with Medusa</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          Fetches Medusa's own built-in currency catalog (<code>GET /admin/currencies</code>) and the
          Store's current supported currencies in one pass, and sets both stages to match: "Available
          in Medusa" (in the catalog — ticked with the Medusa code recorded, always just this row's
          Code lowercased) and "Assigned to Store" (currently enabled for checkout).
        </p>
        {!medusaSignedIn ? (
          <p className="status-line warn" style={{ display: 'block' }}>Sign in to Medusa (top of the app) to use this.</p>
        ) : !medusaSyncPreview ? (
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn secondary" onClick={handlePrepareMedusaSync} disabled={medusaSyncBusy || !items}>
              Check against Medusa's currency catalog →
            </button>
            <span className={`status-line ${medusaSyncStatus.cls}`}>{medusaSyncStatus.text}</span>
          </div>
        ) : (
          <>
            <p className={`status-line ${medusaSyncStatus.cls}`} style={{ display: 'block', margin: '0 0 10px' }}>{medusaSyncStatus.text}</p>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button className="btn" onClick={handleConfirmMedusaSync} disabled={medusaSyncBusy}>Confirm sync</button>
              <button className="btn muted" onClick={handleCancelMedusaSync} disabled={medusaSyncBusy}>Cancel</button>
            </div>
          </>
        )}
      </div>

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Create missing currency</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          Pick any ISO 4217 currency not yet available in both systems — the list already excludes ones
          that are. Code / Name / Decimals / Symbol below are shared by both systems and asked once —
          Code/Name/Decimals come straight from the ISO 4217 standard and are read-only (tick the box
          next to a field to override it manually if genuinely needed); Symbol has no ISO source and is
          a plain editable default. Only whichever side(s) this currency is actually missing from get
          created, each with its own extra fields on top of the shared ones: tcPOS's till/rounding/
          keypad settings (identical to Manage Currencies' own create form), or Medusa's own rounding
          increment (everything else Medusa's <code>POST /admin/ngcp/currencies</code> route accepts —
          see medusa-custom-routes here — is covered by the shared fields above).
        </p>
        <div className="row">
          <div>
            <label className="opt">Currency</label>
            <select value={createPick} onChange={(e) => setCreatePick(e.target.value)}>
              <option value="">— pick a currency to create —</option>
              {createOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>

        {createPickRow && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 10 }}>
            <p style={{ margin: '0 0 8px', fontWeight: 600 }}>Shared fields (used by whichever side(s) below need creating)</p>
            <div className="row">
              {SHARED_FIELDS.map((f) => {
                if (f.key === 'Code') {
                  // Always fully read-only, no unlock affordance at all — see SHARED_FIELDS's comment.
                  return (
                    <div key={f.key}>
                      <label>{f.label}</label>
                      <input type="text" value={sharedCreateForm.Code ?? ''} readOnly />
                    </div>
                  );
                }
                if (f.isoSourced) {
                  return (
                    <LockableIsoField
                      key={f.key}
                      field={f}
                      value={sharedCreateForm[f.key] ?? ''}
                      defaultValue={f.key === 'Decimals' ? createPickRow.Decimals : createPickRow[f.key]}
                      locked={lockedSharedFields.has(f.key)}
                      revertPending={revertPromptSharedField === f.key}
                      onChange={(v) => setSharedCreateForm((prev) => ({ ...prev, [f.key]: v }))}
                      onUnlock={() => unlockSharedField(f.key)}
                      onRequestRelock={() => requestRelockSharedField(f.key)}
                      onConfirmRevert={() => confirmRevertSharedField(f.key)}
                      onCancelRevert={cancelRevertSharedField}
                    />
                  );
                }
                return (
                  <div key={f.key}>
                    <label className={f.required ? '' : 'opt'}>{f.label}</label>
                    <FieldInput
                      field={f}
                      value={sharedCreateForm[f.key] ?? ''}
                      onChange={(v) => setSharedCreateForm((prev) => ({ ...prev, [f.key]: v }))}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {createPickRow && !createPickRow.AvailableInTcpos && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 10 }}>
            <p style={{ margin: '0 0 8px', fontWeight: 600 }}>tcPOS-only fields</p>
            <div className="row">
              {TCPOS_ONLY_FIELDS.map((f) => (
                <div key={f.key}>
                  <label className={f.required ? '' : 'opt'}>{f.label}</label>
                  <FieldInput
                    field={f}
                    value={tcposExtraForm[f.key] ?? ''}
                    onChange={(v) => setTcposExtraForm((prev) => ({ ...prev, [f.key]: v }))}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {createPickRow && !createPickRow.AvailableInMedusa && (
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 10 }}>
            <p style={{ margin: '0 0 8px', fontWeight: 600 }}>Medusa-only fields</p>
            <div className="row">
              {MEDUSA_ONLY_FIELDS.map((f) => (
                <div key={f.key}>
                  <label className={f.required ? '' : 'opt'}>{f.label}</label>
                  <FieldInput
                    field={f}
                    value={medusaExtraForm[f.key] ?? ''}
                    onChange={(v) => setMedusaExtraForm((prev) => ({ ...prev, [f.key]: v }))}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {createPickRow && (
          <div className="btn-row" style={{ marginTop: 8 }}>
            <button
              className="btn"
              onClick={() => handleCreateMissing(createPickRow)}
              disabled={createBusy || !itemsByCode.has(createPick)}
            >
              {createPickRow.Code}: {[
                !createPickRow.AvailableInTcpos && 'create in tcPOS',
                !createPickRow.AvailableInMedusa
                  ? 'create in Medusa'
                  : (!createPickRow.MedusaAssignedToStore && 'assign to Medusa Store'),
              ].filter(Boolean).join(' + ')}
            </button>
            <span className={`status-line ${createStatusByCode[createPickRow.Code]?.cls || ''}`}>
              {createStatusByCode[createPickRow.Code]?.text || ''}
            </span>
          </div>
        )}
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <div>
          <label className="opt">Search</label>
          <input
            type="text"
            placeholder="Name or code…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn secondary" onClick={loadItems}>Refresh list</button>
        <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
      </div>
      <p className="hint">
        Showing only currencies available in both systems — {bothCount} of {totalCount || '…'} total.
        Click a row below to open it. {filtered.length} shown.
      </p>

      <div className="split-layout">
        <div className="split-list">
          {items === null ? null : filtered.length === 0 ? (
            <p className="desc">
              No currencies are available in both systems yet{search ? ` matching "${search}"` : ''} —
              use "Sync with tcPOS"/"Sync with Medusa" above if either side's flags need refreshing, or
              "Create missing currency" to add one.
            </p>
          ) : (
            <table className="summary-table" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>Code</th><th>Name</th><th>Decimals</th><th>Medusa code</th><th>tcPOS Id</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const isSelected = selectedCode === row.Code;
                  const removeStatus = removeStatusByCode[row.Code];
                  return (
                    <Fragment key={row.Code}>
                      <tr
                        className={`clickable${isSelected ? ' selected' : ''}`}
                        onClick={() => selectRow(row)}
                      >
                        <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Code}</td>
                        <td>{row.Name}</td>
                        <td>{row.Decimals}</td>
                        <td>{row.MedusaCode ? row.MedusaCode.toUpperCase() : '—'}</td>
                        <td>{row.TcposCurrencyId ?? '—'}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          {removeConfirmCode === row.Code ? (
                            <div className="btn-row" style={{ marginTop: 0 }}>
                              <button className="btn danger tiny" onClick={() => handleDeleteCurrency(row)}>Confirm remove</button>
                              <button className="btn muted tiny" onClick={() => setRemoveConfirmCode(null)}>Cancel</button>
                            </div>
                          ) : (
                            <button className="btn danger tiny" onClick={() => setRemoveConfirmCode(row.Code)}>Remove</button>
                          )}
                        </td>
                      </tr>
                      {removeStatus?.text && (
                        <tr>
                          <td colSpan={6}>
                            <span className={`status-line ${removeStatus.cls}`} style={{ display: 'block' }}>{removeStatus.text}</span>
                          </td>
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
          {selectedCode == null ? (
            <p className="placeholder">Select a currency from the list to view it.</p>
          ) : (() => {
            const row = filtered.find((it) => it.Code === selectedCode);
            if (!row) return null;
            return (
              <div className="detail-panel">
                <h3>
                  <span>{row.Code} — {row.Name}</span>
                  <button className="btn muted tiny" onClick={() => setSelectedCode(null)}>Close</button>
                </h3>
                <p className="desc" style={{ marginTop: 0 }}>
                  Code is permanently fixed — it's the ISO 4217 identifier this whole row (and both
                  systems' record of it) is keyed on, so it's never editable here or anywhere else on
                  this page. Name/Decimals default to the ISO 4217 standard's own values but can be
                  overridden (tick the box to edit, tick it again to revert); saving only updates this
                  reference table — it does not touch any tcPOS Currency or Medusa currency already
                  created from this row. Use "Sync with tcPOS"/"Sync with Medusa" above, or
                  CurrenciesManagerPage's own per-currency Medusa mapping, to change availability.
                </p>
                <div className="row">
                  <div>
                    <label>ISO 4217 code</label>
                    <input type="text" value={row.Code} readOnly />
                  </div>
                  <LockableIsoField
                    field={{ key: 'Name', label: 'Name', type: 'text', required: true, maxLength: 40 }}
                    value={editForm.Name}
                    defaultValue={row.Name}
                    locked={lockedEditFields.has('Name')}
                    revertPending={revertPromptEditField === 'Name'}
                    onChange={(v) => setEditForm((prev) => ({ ...prev, Name: v }))}
                    onUnlock={() => unlockEditField('Name')}
                    onRequestRelock={() => requestRelockEditField('Name')}
                    onConfirmRevert={() => confirmRevertEditField('Name', row)}
                    onCancelRevert={cancelRevertEditField}
                  />
                  <LockableIsoField
                    field={{ key: 'Decimals', label: 'Decimals', type: 'number', default: 2 }}
                    value={editForm.Decimals}
                    defaultValue={row.Decimals}
                    locked={lockedEditFields.has('Decimals')}
                    revertPending={revertPromptEditField === 'Decimals'}
                    onChange={(v) => setEditForm((prev) => ({ ...prev, Decimals: v }))}
                    onUnlock={() => unlockEditField('Decimals')}
                    onRequestRelock={() => requestRelockEditField('Decimals')}
                    onConfirmRevert={() => confirmRevertEditField('Decimals', row)}
                    onCancelRevert={cancelRevertEditField}
                  />
                </div>
                <div className="btn-row" style={{ marginTop: 0 }}>
                  <button className="btn" onClick={() => handleSaveReferenceEdit(row)}>Save</button>
                  <span className={`status-line ${editStatus.cls}`}>{editStatus.text}</span>
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <div>
                    <label>Medusa code</label>
                    <input type="text" value={row.MedusaCode ? row.MedusaCode.toUpperCase() : ''} readOnly />
                  </div>
                  <div>
                    <label>tcPOS Currency Id</label>
                    <input type="text" value={row.TcposCurrencyId ?? ''} readOnly />
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
