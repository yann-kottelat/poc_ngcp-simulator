import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ngcpListCurrencyReference,
  ngcpSetCurrencyReferenceAvailableInMedusa,
  ngcpSetCurrencyReferenceAvailableInTcpos,
  fetchKumoEntities,
  createKumoEntity,
  updateKumoEntity,
  deleteKumoEntity,
} from '../api.js';

// The Currency equivalent of CountryReferenceManagerPage — same idea (an ISO-standard reference
// table with independent "available in ..." flags, kept in sync with each live system by hand or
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
// SCOPE, per explicit correction: this page's main section (list + Sync + Create missing + detail
// panel) manages CURRENCIES only — whether a currency exists in tcPOS (AvailableInTcpos) and whether it
// exists in Medusa's currency catalog (AvailableInMedusa). It deliberately does NOT manage attaching a
// currency to any other entity there — in particular, that section never tracks, filters by, sets on
// create, or touches on remove whether a currency is assigned to the Medusa Store's
// supported_currencies. An earlier round DID fold that into the main section as a second
// "MedusaAssignedToStore" stage (with its own "Sync"/"assign"/"unassign" actions woven through every
// action above) — that was walked back per explicit correction, precisely because mixing "does this
// currency exist" with "is this currency attached to the Store" in the same flow was confusing.
// "Available in Medusa" in the main section means only "exists in Medusa's permanent currency catalog"
// — per admin/ngcp/currencies/route.ts's own header comment that catalog is upsert-only (no delete
// endpoint), so this is expected to only ever go true and stay true from that section's perspective.
//
// Store attachment DOES have a home on this page — a second, separate "Assign currencies to the Medusa
// Store" section at the very bottom (added per explicit follow-up instruction), operating only on
// currencies already available in both tcPOS and Medusa (the same set the main list above shows). That
// section is intentionally self-contained: its own live fetch of the Store's supported_currencies, its
// own per-row Assign/Remove/Set-as-default/tax-inclusive actions plus a bulk "Assign all", and it never
// reads or writes AvailableInMedusa/AvailableInTcpos or anything else the main section owns. See "Assign
// currencies to the Medusa Store" further down for the implementation.
//
// HISTORY (2026-08-23): CurrenciesManagerPage.jsx ("Manage Currencies", #/manage/currencies) — the older
// page that used to own ALL tcPOS Currency management plus its own Currency↔Medusa mapping/Store-default
// workflow (via a separate `ngcp_currency_medusa_link` ledger) — was removed once this page reached full
// feature parity with it: full tcPOS field coverage (SHARED_FIELDS + TCPOS_ONLY_FIELDS match its FIELDS
// array exactly), full create/edit/delete, and now Store default/tax-inclusive too (see the Store section
// below). Two things were deliberately NOT ported, per explicit instruction when this removal was made:
// archiving (hiding a currency from this app's own pickers — nothing currently depends on it), and full
// edit/delete for tcPOS currencies with no ISO 4217 match (the "tcPOS currencies with no ISO 4217 match"
// table below stays read-only, as it already was). Other pages that referenced the old page's
// `ngcp_currency_medusa_link` ledger (RegionsManagerPage.jsx's "Create in Medusa" Currency picker) were
// switched to read the same correlation from THIS page's own `ngcp_currency_reference` table instead
// (TcposCurrencyId + MedusaCode) — see RegionsManagerPage.jsx's own comment on that. The old ledger
// table/endpoints were left in the backend, unused, rather than removed — see Program.cs's own NOTE.
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
const MEDUSA_CURRENCY_CATALOG_QUERY = '/admin/currencies?limit=300';
// Used only by the "Assign currencies to the Medusa Store" section at the bottom of this page — same
// "ask for the relation explicitly" caution as CurrenciesManagerPage.jsx's own STORES_QUERY: a plain
// GET /admin/stores does NOT include supported_currencies unless asked for via fields=+supported_currencies,
// and every read-merge-write below trusts this response to be complete.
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

// Builds a field-group's form state (string values, same shape parseFieldValue/FieldInput expect) from
// a live record — tcPOS's own Currency GET response, or a Medusa currency object — falling back to the
// field's own `default` when the record doesn't have that key (e.g. Medusa currencies have no till/
// keypad settings at all, so TCPOS_ONLY_FIELDS always falls back to defaults there) or when there's no
// record to read at all (source is null/undefined — not signed in, or the live GET failed). Used both
// by the "Create missing currency" effect (source always null — nothing exists yet), and by the detail
// panel's edit-form load effect (source is the live GET result, so the edit form starts at whatever's
// actually there right now instead of a fresh default).
function buildFieldForm(fields, source) {
  const state = {};
  for (const f of fields) {
    const raw = source ? source[f.key] : undefined;
    state[f.key] = raw !== undefined && raw !== null ? String(raw) : (f.default !== undefined ? String(f.default) : '');
  }
  return state;
}

// Compares an ISO-sourced shared field's default against whichever live value(s) already exist on
// tcPOS/Medusa — only ever called for Name/Decimals (see SHARED_FIELDS's own comment; Symbol has no
// ISO source to compare against). Dedupes by value: if tcPOS and Medusa agree with each other but
// differ from the ISO default, that's a single "current" option, not two identical ones — a genuine
// 3-way choice only appears when tcPOS and Medusa disagree with EACH OTHER too (e.g. the ISO 4217 name,
// an independently-edited tcPOS Description, and an independently-edited Medusa name, all three
// different) — per explicit instruction: "if there is a 3 version [...] the question must ask between
// the 3". Used by the "Create missing currency" picker's own conflict check (see its effect below) to
// warn before creating/assigning a side whose sibling side's current value doesn't match the ISO
// default it's about to be created/assigned alongside.
function computeFieldVersions(isoValue, tcposValue, tcposAvailable, medusaValue, medusaAvailable) {
  const raw = [{ source: 'ISO 4217', value: isoValue }];
  if (tcposAvailable) raw.push({ source: 'tcPOS', value: tcposValue });
  if (medusaAvailable) raw.push({ source: 'Medusa', value: medusaValue });
  const byValue = new Map();
  for (const v of raw) {
    const k = String(v.value);
    if (!byValue.has(k)) byValue.set(k, { value: v.value, sources: [v.source] });
    else byValue.get(k).sources.push(v.source);
  }
  const options = [...byValue.values()];
  return { options, hasConflict: options.length > 1 };
}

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
// list's detail-panel edit form so the unlock → relock → revert-prompt flow only lives in one place.
// Deliberately uses explicit, always-visible buttons rather than a single checkbox that toggles
// between meanings (an earlier version tried that and the "uncheck to relock" affordance was too easy
// to miss/lose track of — per explicit feedback, editing a field made the way back to the ISO default
// hard to find again). So instead: locked shows a disabled input plus an "Unlock to edit" button;
// unlocked shows an enabled input plus a "Revert to ISO default" button that's visible the whole time
// the field is being edited, not hidden behind un-toggling anything; clicking it raises the inline
// yes/no confirm (per explicit instruction: "Locking it again will then ask to revert to default").
// "No, keep editing" just dismisses the prompt (field stays unlocked, value untouched); "Yes, revert"
// is left to the caller (onConfirmRevert) since reverting means different things in the two call sites
// (resetting form state vs. also calling the backend).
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
          <FieldInput field={field} value={value} onChange={onChange} disabled={locked} />
          <div style={{ marginTop: 3 }}>
            {locked ? (
              <button type="button" className="btn muted tiny" onClick={onUnlock}>Unlock to edit (from ISO)</button>
            ) : (
              <button
                type="button"
                className="btn muted tiny"
                style={{ background: '#fff9c4', borderColor: '#e6d264', color: '#5c4d00' }}
                onClick={onRequestRelock}
              >
                ↺ Revert to ISO default
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// --- Helpers for the "Assign currencies to the Medusa Store" section (bottom of the page) -----------
// A prior round had `assignToMedusaStore`/`unassignFromMedusaStore` helpers here doing exactly this,
// then removed them entirely when Store attachment was ruled out of scope for the whole page. Per this
// round's explicit follow-up instruction, Store attachment is back — but now confined to its own
// section (see the top-of-file SCOPE comment) rather than woven into the main currency-existence flow.

// Single fresh read of the Store + its supported_currencies, shared by every action below so each one
// re-reads immediately before writing rather than trusting any cached copy (same caution
// CurrenciesManagerPage.jsx's own handleEnableInMedusa/handleDelete already use).
async function readMedusaStore(medusaCallCtx) {
  const result = await medusaCallCtx('GET', STORES_QUERY);
  if (!result.ok) return { ok: false, message: `could not read the Medusa Store (${result.status}).` };
  const store = (result.data?.stores || [])[0];
  if (!store) return { ok: false, message: 'no Medusa Store found.' };
  if (!Array.isArray(store.supported_currencies)) {
    return { ok: false, message: "Medusa did not return the Store's current supported currencies — aborting rather than risk overwriting them." };
  }
  return { ok: true, store };
}

// Adds one or more currency codes (lowercase) to the Store's supported_currencies in a SINGLE
// read-merge-write — used both by the per-row "Assign" button (one code) and the "Assign all" bulk
// button (every currently-unassigned code at once), so bulk-assigning N currencies is one write, not N.
async function addCurrenciesToMedusaStore(medusaCallCtx, codes) {
  const read = await readMedusaStore(medusaCallCtx);
  if (!read.ok) return read;
  const { store } = read;
  const existing = new Set(store.supported_currencies.map((sc) => sc.currency_code));
  const toAdd = codes.filter((c) => !existing.has(c));
  if (toAdd.length === 0) return { ok: true, added: 0 };
  const merged = store.supported_currencies
    .map((sc) => ({ currency_code: sc.currency_code, is_default: !!sc.is_default, is_tax_inclusive: !!sc.is_tax_inclusive }));
  for (const c of toAdd) merged.push({ currency_code: c, is_default: false, is_tax_inclusive: false });
  const result = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: merged });
  if (!result.ok) return { ok: false, message: `${result.status}: ${JSON.stringify(result.data).slice(0, 200)}` };
  return { ok: true, added: toAdd.length };
}

// Removes a single currency code from the Store's supported_currencies. Blocked, same as
// CurrenciesManagerPage.jsx's own handleDelete, if the code is the Store's current default — Medusa
// always needs exactly one default, so that has to be reassigned elsewhere first.
async function removeCurrencyFromMedusaStore(medusaCallCtx, code) {
  const read = await readMedusaStore(medusaCallCtx);
  if (!read.ok) return read;
  const { store } = read;
  const currentEntry = store.supported_currencies.find((sc) => sc.currency_code === code);
  if (!currentEntry) return { ok: true }; // already not assigned — nothing to do
  if (currentEntry.is_default) {
    return { ok: false, message: `"${code.toUpperCase()}" is the Store's current default currency — use "Set as default" on a different currency in the table below first, then remove this one.` };
  }
  const remaining = store.supported_currencies
    .filter((sc) => sc.currency_code !== code)
    .map((sc) => ({ currency_code: sc.currency_code, is_default: !!sc.is_default, is_tax_inclusive: !!sc.is_tax_inclusive }));
  const result = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: remaining });
  if (!result.ok) return { ok: false, message: `${result.status}: ${JSON.stringify(result.data).slice(0, 200)}` };
  return { ok: true };
}

// Updates an already-assigned currency's is_default and/or is_tax_inclusive flags in place. Setting
// is_default: true automatically un-defaults every other entry (Medusa always needs exactly one Store
// default), same enforcement the old per-currency "Set as Store default" checkbox used to apply.
async function setMedusaStoreCurrencyFlags(medusaCallCtx, code, patch) {
  const read = await readMedusaStore(medusaCallCtx);
  if (!read.ok) return read;
  const { store } = read;
  if (!store.supported_currencies.some((sc) => sc.currency_code === code)) {
    return { ok: false, message: `"${code.toUpperCase()}" isn't currently assigned to the Store.` };
  }
  const merged = store.supported_currencies.map((sc) => {
    const isTarget = sc.currency_code === code;
    let isDefault = !!sc.is_default;
    if (patch.is_default === true) isDefault = isTarget;
    else if (patch.is_default === false && isTarget) isDefault = false;
    let isTaxInclusive = !!sc.is_tax_inclusive;
    if (isTarget && patch.is_tax_inclusive !== undefined) isTaxInclusive = patch.is_tax_inclusive;
    return { currency_code: sc.currency_code, is_default: isDefault, is_tax_inclusive: isTaxInclusive };
  });
  const result = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: merged });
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

  // Whether tcPOS's/Medusa's own already-existing values (whichever side is already available) differ
  // from the ISO 4217 default for Name/Decimals — per explicit instruction, this must be surfaced as an
  // explicit decision before creating/assigning, never silently resolved either way. A field key present
  // in `createConflictPending` still needs a choice made; `createFieldVersions` holds each conflicted
  // field's available options (see computeFieldVersions above) for the conflict box to render. Both are
  // (re)computed by the `[createPick]` effect further down whenever the picked currency changes.
  const [createConflictPending, setCreateConflictPending] = useState(() => new Set());
  const [createFieldVersions, setCreateFieldVersions] = useState({}); // { [fieldKey]: { options, hasConflict } }
  const [createConflictStatus, setCreateConflictStatus] = useState({ text: '', cls: '' });

  // Applies the version the admin picked to the shared field, and locks it only if that CHOSEN value
  // happens to equal the ISO default — otherwise it's left unlocked, same "show it as changed" logic
  // used by the edit form's own load effect, since a value resolved to tcPOS's or Medusa's existing
  // current data genuinely isn't the ISO default (even though it's now what "Create missing currency"
  // will use).
  function resolveCreateConflict(key, value) {
    if (!createPickRow) return;
    setSharedCreateForm((prev) => ({ ...prev, [key]: String(value) }));
    const isoValue = key === 'Decimals' ? String(createPickRow.Decimals) : createPickRow[key];
    setLockedSharedFields((prev) => {
      const next = new Set(prev);
      if (String(value) === String(isoValue)) next.add(key); else next.delete(key);
      return next;
    });
    setCreateConflictPending((prev) => { const next = new Set(prev); next.delete(key); return next; });
  }

  // --- Edit from the list (detail panel below) --------------------------------------------------------
  // Per explicit correction: this must push the SAME fields "Create missing currency" can set to the
  // LIVE tcPOS Currency and Medusa currency this row resolved to — NOT to ngcp_currency_reference's own
  // name/decimals, which stay exactly what the ISO 4217 standard says (they're the fixed "default"
  // LockableIsoField below offers to revert back to; that anchor would drift if this same action also
  // rewrote it). Every row that reaches this detail panel is, by construction of `filtered` below,
  // available in BOTH systems — so TcposCurrencyId and MedusaCode are always set here, and Save always
  // attempts both, independently (same pattern as handleCreateMissing/handleDeleteCurrency above — a
  // failure on one side doesn't block or roll back the other).
  //
  // Per explicit follow-up instruction ("permit the edition of the fields from the list — all fields
  // that can be edited during creation"), this covers the full field set the create picker does, split
  // the same three ways: SHARED_FIELDS (Name/Decimals/Symbol — `editForm`, Code excluded, permanently
  // immutable), TCPOS_ONLY_FIELDS (`editTcposForm` — till/keypad/rounding settings) and
  // MEDUSA_ONLY_FIELDS (`editMedusaForm` — just `rounding`). Unlike the create picker, both extra-field
  // groups are ALWAYS shown here (never conditionally hidden on "already available") since every row
  // reaching this panel already exists on both sides — there's always something live to edit.
  //
  // All three are populated by a LIVE read the moment a row is selected (see the effect further down,
  // keyed on selectedCode only — never on `items`, so an unrelated reload while a row is open doesn't
  // clobber it): tcPOS and Medusa are read concurrently; the shared fields prefer tcPOS's own current
  // Description/Decimals/CurrencySymbol when readable (tcPOS holds the fuller record), falling back to
  // Medusa's current name/decimal_digits/symbol if tcPOS couldn't be read (not signed in, or the GET
  // failed); TCPOS_ONLY_FIELDS/MEDUSA_ONLY_FIELDS are each populated straight from their own system's
  // read via `buildFieldForm` (falling back to that field's own default if its read didn't succeed).
  // Name/Decimals keep the same lock/revert behavior as everywhere else on this page — "revert" means
  // back to the ISO 4217 default (the reference row's own Name/Decimals), not back to whatever tcPOS/
  // Medusa happened to load. Symbol and the two extra-field groups have no ISO source (same as the
  // create picker) so they're always plain editable fields, no lock.
  const [editForm, setEditForm] = useState({ Name: '', Decimals: '', Symbol: '' });
  const [lockedEditFields, setLockedEditFields] = useState(() => new Set(['Name', 'Decimals']));
  const [revertPromptEditField, setRevertPromptEditField] = useState(null);
  const [editTcposForm, setEditTcposForm] = useState({});
  const [editMedusaForm, setEditMedusaForm] = useState({});
  const [editLoadStatus, setEditLoadStatus] = useState({ text: '', cls: '' });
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

  // Reverts to the ISO 4217 default from the reference table (`row`, i.e. the SQLite-backed row — NOT
  // whatever tcPOS/Medusa currently hold), same meaning as the create-picker's own revert.
  function confirmRevertEditField(key, row) {
    const isoValue = key === 'Decimals' ? String(row.Decimals) : row[key];
    setEditForm((prev) => ({ ...prev, [key]: isoValue }));
    setLockedEditFields((prev) => { const next = new Set(prev); next.add(key); return next; });
    setRevertPromptEditField(null);
  }

  // Pushes the full field set — Name/Decimals/Symbol plus each side's own TCPOS_ONLY_FIELDS/
  // MEDUSA_ONLY_FIELDS, same as "Create missing currency" — to whichever live system(s) this row
  // resolved to. tcPOS via updateKumoEntity's own get-merge-PUT (so anything this form doesn't cover is
  // still preserved from whatever's already on the Currency); Medusa via the same idempotent
  // upsert-by-code route "Create missing currency" uses (POST /admin/ngcp/currencies — calling it again
  // on a code that already exists updates that entry in place, per that route's own header comment).
  // Deliberately does NOT touch ngcp_currency_reference's own name/decimals at all — see this section's
  // own comment above.
  async function handleSaveReferenceEdit(row) {
    const decimalsNum = Number(editForm.Decimals);
    if (!editForm.Name.trim() || !editForm.Symbol.trim() || !Number.isFinite(decimalsNum) || decimalsNum < 0) {
      setEditStatus({ text: '✘ Name and Symbol are required, and Decimals must be a non-negative number.', cls: 'err' });
      return;
    }
    setEditStatus({ text: 'Saving…', cls: '' });
    const name = editForm.Name.trim();
    const symbol = editForm.Symbol.trim();
    const messages = [];
    let anyError = false;

    if (row.TcposCurrencyId != null) {
      if (!kumoSignedIn) {
        messages.push('✘ Not signed in to tcPOS — skipped saving there.');
        anyError = true;
      } else {
        const body = { Description: name, Decimals: decimalsNum, CurrencySymbol: symbol };
        for (const f of TCPOS_ONLY_FIELDS) {
          const parsed = parseFieldValue(f, editTcposForm[f.key]);
          if (parsed !== undefined) body[f.key] = parsed;
        }
        const result = await updateKumoEntity(proxyCall, CURRENCIES_PATH, row.TcposCurrencyId, body);
        if (result.ok) {
          messages.push('✔ Updated in tcPOS.');
        } else {
          messages.push(`✘ tcPOS: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`);
          anyError = true;
        }
      }
    }

    if (row.MedusaCode) {
      if (!medusaSignedIn) {
        messages.push('✘ Not signed in to Medusa — skipped saving there.');
        anyError = true;
      } else {
        const body = { code: row.MedusaCode, name, symbol, decimal_digits: decimalsNum };
        for (const f of MEDUSA_ONLY_FIELDS) {
          const parsed = parseFieldValue(f, editMedusaForm[f.key]);
          if (parsed !== undefined) body[f.key] = parsed;
        }
        const result = await medusaCallCtx('POST', '/admin/ngcp/currencies', body);
        if (result.ok) {
          messages.push('✔ Updated in Medusa.');
        } else {
          messages.push(`✘ Medusa: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`);
          anyError = true;
        }
      }
    }

    // Per explicit instruction: refresh the reference list after a save, in case anything shown in the
    // main table changed — same "reload after any write" convention every other action on this page
    // already follows (handleCreateMissing/handleDeleteCurrency/the two sync flows all do this too).
    await loadItems();
    setEditStatus({ text: messages.join(' '), cls: anyError ? 'err' : 'ok' });
  }

  // --- Remove (row-level action in the main table below) -----------------------------------------------
  const [removeConfirmCode, setRemoveConfirmCode] = useState(null);
  const [removeStatusByCode, setRemoveStatusByCode] = useState({});

  async function loadItems() {
    setListStatus({ text: 'Loading currency reference table…', cls: '' });
    const result = await ngcpListCurrencyReference();
    if (!Array.isArray(result)) {
      setItems([]);
      setListStatus({
        text: '✘ Could not load the currency reference table — most likely a different (older) '
          + 'backend process is still running and answering this browser tab, one from before the '
          + 'AvailableInMedusa/AvailableInTcpos columns existed. Rebuild and restart the backend '
          + '(see the README\'s "still looks stale" note), then click "Refresh list".',
        cls: 'err',
      });
      return;
    }

    // This table's own `name` column is deliberately never rewritten by an edit (it stays fixed as the
    // ISO 4217 "revert to default" anchor — see handleSaveReferenceEdit/LockableIsoField above), so per
    // explicit instruction the summary table below must show what's actually live in tcPOS/Medusa when
    // that's diverged from the untouched ISO default, not the ISO default itself. Reuses the same "list
    // everything in one call" bulk endpoints the tcPOS/Medusa sync actions already fetch (rather than one
    // GET per row), so this stays a single extra round-trip per system no matter how many currencies exist.
    // tcPOS takes precedence when both are configured, matching the same precedence the edit detail panel
    // itself uses (see the [selectedCode] effect's sharedSource below).
    const [tcposList, medusaCatalog] = await Promise.all([
      kumoSignedIn ? fetchKumoEntities(proxyCall, CURRENCIES_PATH) : Promise.resolve(null),
      medusaSignedIn ? medusaCallCtx('GET', MEDUSA_CURRENCY_CATALOG_QUERY) : Promise.resolve(null),
    ]);
    const tcposByCode = new Map(
      (tcposList && tcposList.ok && Array.isArray(tcposList.data) ? tcposList.data : [])
        .map((c) => [String(c.Code || '').toUpperCase(), c])
    );
    const medusaByCode = new Map(
      (medusaCatalog && medusaCatalog.ok ? (medusaCatalog.data?.currencies || []) : [])
        .map((c) => [String(c.code || '').toUpperCase(), c])
    );
    const merged = result.map((it) => {
      const tcposRecord = it.AvailableInTcpos ? tcposByCode.get(it.Code) : null;
      const medusaRecord = it.AvailableInMedusa ? medusaByCode.get(it.Code) : null;
      const displayName = (tcposRecord && tcposRecord.Description) || (medusaRecord && medusaRecord.name) || it.Name;
      return { ...it, DisplayName: displayName };
    });
    setItems(merged);
    setListStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadItems();
  }, []);

  function selectRow(row) {
    setSelectedCode((prev) => (prev === row.Code ? null : row.Code));
  }

  // (Re)loads the detail panel's edit forms whenever the SELECTION changes — deliberately keyed on
  // `selectedCode` only, never on `items`, so a background reload (e.g. from "Sync with tcPOS") while a
  // row is open doesn't clobber an edit already in progress. Every row reachable here is available in
  // both systems (see `filtered` below), so this always fetches tcPOS and Medusa concurrently: the
  // shared Name/Decimals/Symbol prefer tcPOS's own current Description/Decimals/CurrencySymbol (the
  // fuller record) and fall back to Medusa's current name/decimal_digits/symbol if that read didn't
  // work; TCPOS_ONLY_FIELDS/MEDUSA_ONLY_FIELDS are each populated straight from their own system's read
  // via buildFieldForm (falling back to that field's own default if its side's read didn't succeed). If
  // NEITHER read succeeds (not signed in to either), the ISO 4217 reference values are shown instead
  // purely as a starting point — Save will just report "not signed in" for whichever side(s) couldn't
  // be reached.
  useEffect(() => {
    setRevertPromptEditField(null);
    setEditStatus({ text: '', cls: '' });
    if (selectedCode == null) {
      setEditForm({ Name: '', Decimals: '', Symbol: '' });
      setLockedEditFields(new Set(['Name', 'Decimals']));
      setEditTcposForm({});
      setEditMedusaForm({});
      setEditLoadStatus({ text: '', cls: '' });
      return;
    }
    const row = (items || []).find((it) => it.Code === selectedCode);
    if (!row) return;
    let cancelled = false;
    setLockedEditFields(new Set(['Name', 'Decimals']));
    setEditForm({ Name: row.Name, Decimals: String(row.Decimals), Symbol: row.Code });
    setEditTcposForm(buildFieldForm(TCPOS_ONLY_FIELDS, null));
    setEditMedusaForm(buildFieldForm(MEDUSA_ONLY_FIELDS, null));
    setEditLoadStatus({ text: 'Loading current tcPOS/Medusa values…', cls: '' });
    (async () => {
      const [tcposResult, medusaResult] = await Promise.all([
        (kumoSignedIn && row.TcposCurrencyId != null)
          ? proxyCall('GET', `${CURRENCIES_PATH}/${row.TcposCurrencyId}`)
          : Promise.resolve(null),
        (medusaSignedIn && row.MedusaCode)
          ? medusaCallCtx('GET', `/admin/currencies/${row.MedusaCode}`)
          : Promise.resolve(null),
      ]);
      if (cancelled) return;
      const tcposRecord = tcposResult && tcposResult.ok ? tcposResult.data : null;
      const medusaCurrency = medusaResult && medusaResult.ok ? (medusaResult.data?.currency || medusaResult.data) : null;

      const sharedSource = tcposRecord
        ? { Name: tcposRecord.Description, Decimals: tcposRecord.Decimals, Symbol: tcposRecord.CurrencySymbol }
        : medusaCurrency
          ? { Name: medusaCurrency.name, Decimals: medusaCurrency.decimal_digits, Symbol: medusaCurrency.symbol }
          : null;
      if (sharedSource) {
        const loadedName = sharedSource.Name ?? row.Name;
        const loadedDecimals = String(sharedSource.Decimals ?? row.Decimals);
        setEditForm({
          Name: loadedName,
          Decimals: loadedDecimals,
          Symbol: sharedSource.Symbol ?? row.Code,
        });
        // Per explicit instruction: a field whose LIVE value already differs from the ISO 4217 default
        // must show as changed/unlocked immediately, not as "from ISO" (locked) just because nothing's
        // been typed into it THIS session — the earlier version always locked both fields here
        // regardless of whether the loaded value actually matched the ISO default, which was wrong.
        setLockedEditFields(() => {
          const next = new Set();
          if (loadedName === row.Name) next.add('Name');
          if (loadedDecimals === String(row.Decimals)) next.add('Decimals');
          return next;
        });
      }
      if (tcposRecord) setEditTcposForm(buildFieldForm(TCPOS_ONLY_FIELDS, tcposRecord));
      if (medusaCurrency) setEditMedusaForm(buildFieldForm(MEDUSA_ONLY_FIELDS, medusaCurrency));

      if (tcposRecord || medusaCurrency) {
        const sources = [tcposRecord && 'tcPOS', medusaCurrency && 'Medusa'].filter(Boolean);
        setEditLoadStatus({ text: `Showing current values from ${sources.join(' and ')}.`, cls: '' });
      } else {
        setEditLoadStatus({
          text: (kumoSignedIn || medusaSignedIn)
            ? "✘ Couldn't read current values from tcPOS or Medusa — showing the ISO 4217 defaults "
              + 'instead. Sign in to at least one and reopen this row to load its real current values.'
            : 'Sign in to tcPOS and/or Medusa (top of the app) to load and edit this currency\'s current values.',
          cls: 'warn',
        });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCode]);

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
  // Fetches Medusa's own built-in currency catalog and sets AvailableInMedusa to match by Code — same
  // shape as "Sync with tcPOS" above. Per explicit correction, this page no longer also fetches/syncs
  // the Store's supported_currencies (that used to happen in the same pass, setting a second
  // "MedusaAssignedToStore" stage) — Store attachment is out of scope here now; see the top-of-file
  // SCOPE comment.
  //
  // BUGFIX (2026-08-23): handleConfirmMedusaSync used to pass `it.Code.toLowerCase()` as the MedusaCode
  // to record — a GUESS, not the currency's actual live `code` field from the catalog response. That
  // happens to match in the normal case (Medusa's own codes are ISO alpha codes lowercased), but it's
  // not the real value, and it's exactly this action an admin would run to repair a row whose
  // AvailableInMedusa/MedusaCode were incorrectly cleared by the "Remove" bug fixed earlier the same day
  // (see handleDeleteCurrency's own BUGFIX comment) — "re-sync to fix it" only genuinely fixes it if the
  // code recorded is the real one Medusa reports, not an assumption. Now uses `byCode.get(it.Code)?.code`
  // — the matched catalog entry's own code — same pattern "Sync with tcPOS" already used for its Id
  // (`byCode.get(it.Code)?.Id`, see handleConfirmTcposSync above).
  async function handlePrepareMedusaSync() {
    if (!items) return;
    if (!medusaSignedIn) {
      setMedusaSyncStatus({ text: 'Sign in to Medusa (top of the app) first.', cls: 'err' });
      return;
    }
    setMedusaSyncStatus({ text: 'Fetching Medusa’s currency catalog…', cls: '' });
    const catalogResult = await medusaCallCtx('GET', MEDUSA_CURRENCY_CATALOG_QUERY);
    if (!catalogResult.ok) {
      setMedusaSyncStatus({ text: `✘ ${catalogResult.status}: ${JSON.stringify(catalogResult.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    const catalog = catalogResult.data?.currencies || [];
    const byCode = new Map(catalog.map((c) => [(c.code || '').toUpperCase(), c]));
    const toEnable = items.filter((it) => byCode.has(it.Code) && !it.AvailableInMedusa);
    const toDisable = items.filter((it) => !byCode.has(it.Code) && it.AvailableInMedusa);
    const alreadyOk = items.length - toEnable.length - toDisable.length;
    setMedusaSyncPreview({ toEnable, toDisable, byCode });
    setMedusaSyncStatus({
      text: `Medusa's currency catalog has ${byCode.size} entries. This would tick "Available in `
        + `Medusa" on ${toEnable.length} (exist in Medusa but not yet ticked) and untick it on `
        + `${toDisable.length} (currently ticked but no longer in Medusa) — ${alreadyOk} already `
        + `match. Confirm to apply, or Cancel to leave it as-is.`,
      cls: 'warn',
    });
  }

  async function handleConfirmMedusaSync() {
    if (!medusaSyncPreview) return;
    setMedusaSyncBusy(true);
    const { toEnable, toDisable, byCode } = medusaSyncPreview;
    setMedusaSyncStatus({ text: `Applying — ticking ${toEnable.length}, unticking ${toDisable.length}…`, cls: '' });
    await Promise.all([
      ...toEnable.map((it) => ngcpSetCurrencyReferenceAvailableInMedusa(it.Code, true, byCode.get(it.Code)?.code)),
      ...toDisable.map((it) => ngcpSetCurrencyReferenceAvailableInMedusa(it.Code, false)),
    ]);
    await loadItems();
    setMedusaSyncStatus({
      text: `✔ Synced — ticked ${toEnable.length}, unticked ${toDisable.length}. "Available in Medusa" `
        + `now matches Medusa's own currency catalog.`,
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
            messages.push('⚠ Created in tcPOS, but couldn’t resolve its Id — click "Refresh list"/"Check against tcPOS\'s Currencies" above to pick it up once it appears.');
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
      // Per explicit correction, this page only cares that the currency EXISTS in Medusa's catalog —
      // it no longer also assigns it to the Store afterward (that used to happen here; see the
      // top-of-file SCOPE comment for why it was removed). Whatever page manages Store attachment can
      // pick this currency up once it exists here.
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
        } else {
          messages.push(`✘ Medusa: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`);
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
  // pattern CurrenciesManagerPage.jsx used to use for its own row deletes) rather than the detail panel.
  // tcPOS gets a real delete (the Currency entity itself is removed from Kumo — it can be recreated
  // later via "Create missing currency" if needed, same as any other tcPOS Currency deletion). Medusa's
  // currency catalog has no delete concept at all (admin/ngcp/currencies/route.ts is upsert-only, GET+
  // POST only, no DELETE handler) — per explicit instruction, "Remove" must ONLY ever delete the tcPOS
  // side; nothing here calls Medusa at all, live or otherwise.
  //
  // BUGFIX (2026-08-23): an earlier version of this function, on the Medusa branch, still called
  // ngcpSetCurrencyReferenceAvailableInMedusa(row.Code, false) — which doesn't touch Medusa itself, but
  // DOES clear this row's own AvailableInMedusa flag and MedusaCode in ngcp_currency_reference (see that
  // endpoint's own comment in Program.cs: turning the flag off without passing a new id clears the
  // stored id too). Since the currency was never actually removed from Medusa, that left this table
  // lying about its own state — "Create missing currency" (createOptions below) would then wrongly list
  // the code as "missing: Medusa" and re-offer to create it there, even though it was never gone. Fixed
  // by leaving AvailableInMedusa/MedusaCode completely untouched on Remove — this page's own tracking of
  // "does this exist in Medusa" must only ever change via an actual Medusa read (Sync with Medusa /
  // Create missing currency), never as a side effect of removing something else. Any Store attachment
  // the code may have is likewise left alone, since that's the separate section's concern, not this one's.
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
      // Deliberately NOT calling ngcpSetCurrencyReferenceAvailableInMedusa here — see the BUGFIX note
      // above. Medusa's own catalog entry is untouched AND this row keeps tracking it as available
      // there, since both are still true.
      messages.push(
        `ℹ Left untouched in Medusa — ${row.MedusaCode.toUpperCase()} still exists in Medusa's catalog `
        + `(it's permanent and can't be deleted from this page) and is still tracked here as available `
        + `in Medusa. Any Store attachment it has isn't managed from this section either.`
      );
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
      .filter((it) => !(it.AvailableInTcpos && it.AvailableInMedusa))
      .sort((a, b) => a.Name.localeCompare(b.Name))
      .map((it) => {
        const missing = [];
        if (!it.AvailableInTcpos) missing.push('tcPOS');
        if (!it.AvailableInMedusa) missing.push('Medusa');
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
    setCreateConflictPending(new Set());
    setCreateFieldVersions({});
    setCreateConflictStatus({ text: '', cls: '' });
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

    // Per explicit instruction: when either side already exists (a mixed case — e.g. this row is
    // missing only from tcPOS, with a Medusa catalog entry already there), check that side's own
    // current Name/Decimals against the ISO default BEFORE letting Create/assign proceed — a genuine
    // mismatch has to be an explicit decision (see
    // createConflictPending's own comment above), not silently defaulted to the ISO value or to
    // whatever's already there. Nothing to check when neither side exists yet — there's no "current"
    // value at all in that case, only the ISO default, so nothing can conflict with it.
    let cancelled = false;
    const needsTcpos = createPickRow.AvailableInTcpos && kumoSignedIn && createPickRow.TcposCurrencyId != null;
    const needsMedusa = createPickRow.AvailableInMedusa && medusaSignedIn && !!createPickRow.MedusaCode;
    if (needsTcpos || needsMedusa) {
      setCreateConflictStatus({ text: 'Checking existing tcPOS/Medusa values against the ISO default…', cls: '' });
      (async () => {
        const [tcposResult, medusaResult] = await Promise.all([
          needsTcpos ? proxyCall('GET', `${CURRENCIES_PATH}/${createPickRow.TcposCurrencyId}`) : Promise.resolve(null),
          needsMedusa ? medusaCallCtx('GET', `/admin/currencies/${createPickRow.MedusaCode}`) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        const tcposRecord = tcposResult && tcposResult.ok ? tcposResult.data : null;
        const medusaCurrency = medusaResult && medusaResult.ok ? (medusaResult.data?.currency || medusaResult.data) : null;

        const nameVersions = computeFieldVersions(
          createPickRow.Name,
          tcposRecord ? tcposRecord.Description : undefined, !!tcposRecord,
          medusaCurrency ? medusaCurrency.name : undefined, !!medusaCurrency,
        );
        const decimalsVersions = computeFieldVersions(
          String(createPickRow.Decimals),
          tcposRecord ? String(tcposRecord.Decimals) : undefined, !!tcposRecord,
          medusaCurrency ? String(medusaCurrency.decimal_digits) : undefined, !!medusaCurrency,
        );
        setCreateFieldVersions({ Name: nameVersions, Decimals: decimalsVersions });
        const pending = new Set();
        if (nameVersions.hasConflict) pending.add('Name');
        if (decimalsVersions.hasConflict) pending.add('Decimals');
        setCreateConflictPending(pending);
        setCreateConflictStatus(
          pending.size
            ? { text: `⚠ ${[...pending].join(' and ')} differ across systems — pick which version to use below before creating.`, cls: 'warn' }
            : { text: '', cls: '' }
        );
      })();
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createPick]);

  // Main list: ONLY currencies genuinely available in both systems, per explicit instruction —
  // "available in Medusa" here means only that it exists in Medusa's currency catalog (AvailableInMedusa);
  // whether it's also attached to a Store is a separate concern this page doesn't track (see the
  // top-of-file SCOPE comment). Everything else lives solely in the picker above until it's created on
  // whichever side(s) it's missing.
  // Shared by the main list below AND the "Assign currencies to the Medusa Store" section further down
  // — both operate on exactly this set (currencies genuinely available in both systems), but the Store
  // section deliberately does NOT also filter by the main list's own search box, since it's a distinct
  // small table meant to be checked in full, not searched.
  const bothAvailable = useMemo(
    () => (items || []).filter((it) => it.AvailableInTcpos && it.AvailableInMedusa),
    [items]
  );
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return bothAvailable
      .filter((it) => !term || (it.DisplayName || it.Name).toLowerCase().includes(term) || it.Code.toLowerCase().includes(term))
      .sort((a, b) => (a.DisplayName || a.Name).localeCompare(b.DisplayName || b.Name));
  }, [bothAvailable, search]);

  const totalCount = items ? items.length : 0;
  const bothCount = bothAvailable.length;

  // --- Assign currencies to the Medusa Store (separate section, see the top-of-file SCOPE comment) ----
  // Deliberately independent of `items`/`loadItems` above — this reads the Store's own live
  // supported_currencies (not anything in ngcp_currency_reference), since "is this currency attached to
  // the Store" isn't state this page tracks locally at all, unlike AvailableInTcpos/AvailableInMedusa.
  const [storeAssignment, setStoreAssignment] = useState(null); // { storeId, entriesByCode: Map<string, {isDefault, isTaxInclusive}> } | null
  const [storeLoadStatus, setStoreLoadStatus] = useState({ text: '', cls: '' });
  const [storeBulkStatus, setStoreBulkStatus] = useState({ text: '', cls: '' });
  const [storeBulkBusy, setStoreBulkBusy] = useState(false);
  const [storeRowBusyCode, setStoreRowBusyCode] = useState(null);
  const [storeRowStatusByCode, setStoreRowStatusByCode] = useState({});

  const storeSectionCurrencies = useMemo(
    () => [...bothAvailable].sort((a, b) => (a.DisplayName || a.Name).localeCompare(b.DisplayName || b.Name)),
    [bothAvailable]
  );

  async function loadStoreAssignment() {
    if (!medusaSignedIn) {
      setStoreAssignment(null);
      setStoreLoadStatus({ text: '', cls: '' });
      return;
    }
    setStoreLoadStatus({ text: "Fetching the Medusa Store's current supported currencies…", cls: '' });
    const read = await readMedusaStore(medusaCallCtx);
    if (!read.ok) {
      setStoreAssignment(null);
      setStoreLoadStatus({ text: `✘ ${read.message}`, cls: 'err' });
      return;
    }
    const entriesByCode = new Map(
      read.store.supported_currencies.map((sc) => [sc.currency_code, { isDefault: !!sc.is_default, isTaxInclusive: !!sc.is_tax_inclusive }])
    );
    setStoreAssignment({ storeId: read.store.id, entriesByCode });
    setStoreLoadStatus({ text: '', cls: '' });
  }

  // Load once Medusa is signed in (and clear if signed out), same "auto-load on availability" pattern
  // as this page's own [selectedCode]/[createPick] effects elsewhere.
  useEffect(() => {
    loadStoreAssignment();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  async function handleAssignOneToStore(row) {
    const code = row.MedusaCode || row.Code.toLowerCase();
    setStoreRowBusyCode(row.Code);
    setStoreRowStatusByCode((prev) => ({ ...prev, [row.Code]: { text: 'Assigning…', cls: '' } }));
    const result = await addCurrenciesToMedusaStore(medusaCallCtx, [code]);
    setStoreRowStatusByCode((prev) => ({
      ...prev,
      [row.Code]: result.ok
        ? { text: '✔ Assigned to the Store.', cls: 'ok' }
        : { text: `✘ ${result.message}`, cls: 'err' },
    }));
    await loadStoreAssignment();
    setStoreRowBusyCode(null);
  }

  async function handleRemoveOneFromStore(row) {
    const code = row.MedusaCode || row.Code.toLowerCase();
    setStoreRowBusyCode(row.Code);
    setStoreRowStatusByCode((prev) => ({ ...prev, [row.Code]: { text: 'Removing…', cls: '' } }));
    const result = await removeCurrencyFromMedusaStore(medusaCallCtx, code);
    setStoreRowStatusByCode((prev) => ({
      ...prev,
      [row.Code]: result.ok
        ? { text: '✔ Removed from the Store.', cls: 'ok' }
        : { text: `✘ ${result.message}`, cls: 'err' },
    }));
    await loadStoreAssignment();
    setStoreRowBusyCode(null);
  }

  // "Set as Store default" — the only place left in the app to do this once Manage Currencies was
  // removed (see the top-of-file SCOPE comment's history note). Medusa always needs exactly one
  // default, so setMedusaStoreCurrencyFlags un-defaults every other entry in the same write.
  async function handleSetStoreDefault(row) {
    const code = row.MedusaCode || row.Code.toLowerCase();
    setStoreRowBusyCode(row.Code);
    setStoreRowStatusByCode((prev) => ({ ...prev, [row.Code]: { text: 'Setting as Store default…', cls: '' } }));
    const result = await setMedusaStoreCurrencyFlags(medusaCallCtx, code, { is_default: true });
    setStoreRowStatusByCode((prev) => ({
      ...prev,
      [row.Code]: result.ok
        ? { text: '✔ Set as the Store default.', cls: 'ok' }
        : { text: `✘ ${result.message}`, cls: 'err' },
    }));
    await loadStoreAssignment();
    setStoreRowBusyCode(null);
  }

  async function handleToggleTaxInclusive(row, nextValue) {
    const code = row.MedusaCode || row.Code.toLowerCase();
    setStoreRowBusyCode(row.Code);
    setStoreRowStatusByCode((prev) => ({ ...prev, [row.Code]: { text: 'Updating…', cls: '' } }));
    const result = await setMedusaStoreCurrencyFlags(medusaCallCtx, code, { is_tax_inclusive: nextValue });
    setStoreRowStatusByCode((prev) => ({
      ...prev,
      [row.Code]: result.ok
        ? { text: `✔ Tax-inclusive pricing ${nextValue ? 'enabled' : 'disabled'}.`, cls: 'ok' }
        : { text: `✘ ${result.message}`, cls: 'err' },
    }));
    await loadStoreAssignment();
    setStoreRowBusyCode(null);
  }

  async function handleAssignAllToStore() {
    if (bothAvailable.length === 0) return;
    setStoreBulkBusy(true);
    const codes = bothAvailable.map((row) => row.MedusaCode || row.Code.toLowerCase());
    setStoreBulkStatus({ text: `Assigning ${codes.length} currenc${codes.length === 1 ? 'y' : 'ies'} to the Store…`, cls: '' });
    const result = await addCurrenciesToMedusaStore(medusaCallCtx, codes);
    setStoreBulkStatus(
      result.ok
        ? {
            text: result.added > 0
              ? `✔ Assigned ${result.added} new currenc${result.added === 1 ? 'y' : 'ies'} to the Store (the rest were already assigned).`
              : 'Every currency in the list below was already assigned to the Store.',
            cls: 'ok',
          }
        : { text: `✘ ${result.message}`, cls: 'err' }
    );
    await loadStoreAssignment();
    setStoreBulkBusy(false);
  }

  return (
    <div className="card">
      <h2>Currencies — reference list</h2>
      <p className="desc">
        NGCP's own pre-populated ISO 4217 currency list ({totalCount || '…'} entries) — the same
        table CurrenciesManagerPage's "Start from ISO currency" picker already draws from, now also
        tracking <strong>Available in tcPOS</strong> and <strong>Available in Medusa</strong> (exists in
        Medusa's permanent currency catalog — never deleted, only ever created). This page manages
        currencies only — whether a currency exists in tcPOS and/or in Medusa's catalog. It does not
        manage attaching a currency to any other entity (for example, whether it's assigned to a Medusa
        Store's supported currencies) — that's a separate concern handled elsewhere. Each flag carries
        the internal id it resolved to on that side (Medusa's own currency code; tcPOS's Kumo-assigned
        Currency Id). "Sync with tcPOS"/"Sync with Medusa" set these in bulk from each system's own live
        data, matching by Code; "Create missing currency" below creates a currency on whichever side(s)
        it's missing from. The list further down only ever shows currencies genuinely available in{' '}
        <strong>both</strong> systems — there's no archiving here yet (a column exists for later, per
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
            above since there's no ISO row for them to attach to, and this page doesn't offer an edit
            action for them (view-only, by design). If one of these should really be the ISO currency it
            resembles, its Code has to be renamed directly against tcPOS itself (e.g. via the Kumo API or
            admin tooling — not from within this app), then re-run "Check against tcPOS's Currencies"
            above to pick it up.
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
          Fetches Medusa's own built-in currency catalog (<code>GET /admin/currencies</code>) and sets
          "Available in Medusa" to match by Code — ticked (with the Medusa code recorded, always just
          this row's Code lowercased) for every match, unticked for everything else. Whether a currency
          is also attached to a Store isn't tracked here — see this page's own description above.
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
          created, each with its own extra fields on top of the shared ones: tcPOS's own till/rounding/
          keypad settings, or Medusa's own rounding increment (everything else Medusa's{' '}
          <code>POST /admin/ngcp/currencies</code> route accepts — see medusa-custom-routes here — is
          covered by the shared fields above).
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
            {createConflictStatus.text && (
              <p className={`status-line ${createConflictStatus.cls}`} style={{ display: 'block', margin: '0 0 8px' }}>{createConflictStatus.text}</p>
            )}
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
                  // A conflict (this side's existing tcPOS/Medusa value doesn't match the ISO default —
                  // see the [createPick] effect's own check above) blocks the normal lock/unlock UI
                  // until resolved: show every distinct version instead and require an explicit pick,
                  // per instruction ("ask for a decision... if there is a 3 version [...] ask between
                  // the 3"). Resolving it (resolveCreateConflict) sets the field and its lock state, and
                  // clears the pending flag, which switches this back to the normal LockableIsoField.
                  if (createConflictPending.has(f.key)) {
                    const versions = createFieldVersions[f.key];
                    return (
                      <div key={f.key}>
                        <label>{f.label}</label>
                        <div style={{ fontSize: '0.85em', background: '#fff6e6', border: '1px solid #f1c98a', borderRadius: 6, padding: 6 }}>
                          <p style={{ margin: '0 0 6px' }}>Differs across systems — pick which version to use:</p>
                          <div className="btn-row" style={{ marginTop: 0, flexWrap: 'wrap' }}>
                            {(versions?.options || []).map((opt) => (
                              <button
                                key={opt.sources.join('-')}
                                type="button"
                                className="btn tiny"
                                onClick={() => resolveCreateConflict(f.key, opt.value)}
                              >
                                {opt.sources.join(' & ')}: "{opt.value}"
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  }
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
              disabled={createBusy || !itemsByCode.has(createPick) || createConflictPending.size > 0}
            >
              {createPickRow.Code}: {[
                !createPickRow.AvailableInTcpos && 'create in tcPOS',
                !createPickRow.AvailableInMedusa && 'create in Medusa',
              ].filter(Boolean).join(' + ')}
            </button>
            <span className={`status-line ${createStatusByCode[createPickRow.Code]?.cls || ''}`}>
              {createConflictPending.size > 0
                ? 'Resolve the conflict(s) above first.'
                : (createStatusByCode[createPickRow.Code]?.text || '')}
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
                        <td>{row.DisplayName || row.Name}</td>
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
                  <span>{row.Code} — {row.DisplayName || row.Name}</span>
                  <button className="btn muted tiny" onClick={() => setSelectedCode(null)}>Close</button>
                </h3>
                <p className="desc" style={{ marginTop: 0 }}>
                  Code is permanently fixed — it's the ISO 4217 identifier this whole row (and both
                  systems' record of it) is keyed on, so it's never editable here or anywhere else on
                  this page. Every other field below — the same ones "Create missing currency" above
                  asks for — is loaded from tcPOS's (or, failing that, Medusa's) own CURRENT values, and
                  saving pushes your changes to the live tcPOS Currency and Medusa currency this row
                  resolved to; it never touches this reference table's own ISO 4217 Name/Decimals, which
                  stay fixed as the "revert to default" anchor. Use "Sync with tcPOS"/"Sync with Medusa"
                  above to change availability instead.
                </p>
                {editLoadStatus.text && (
                  <p className={`status-line ${editLoadStatus.cls}`} style={{ display: 'block', marginTop: 0 }}>{editLoadStatus.text}</p>
                )}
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
                  <div>
                    <label>Symbol</label>
                    <FieldInput
                      field={{ key: 'Symbol', type: 'text', maxLength: 10 }}
                      value={editForm.Symbol}
                      onChange={(v) => setEditForm((prev) => ({ ...prev, Symbol: v }))}
                    />
                  </div>
                </div>

                <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 10 }}>
                  <p style={{ margin: '0 0 8px', fontWeight: 600 }}>tcPOS fields</p>
                  <div className="row">
                    {TCPOS_ONLY_FIELDS.map((f) => (
                      <div key={f.key}>
                        <label className={f.required ? '' : 'opt'}>{f.label}</label>
                        <FieldInput
                          field={f}
                          value={editTcposForm[f.key] ?? ''}
                          onChange={(v) => setEditTcposForm((prev) => ({ ...prev, [f.key]: v }))}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 10 }}>
                  <p style={{ margin: '0 0 8px', fontWeight: 600 }}>Medusa fields</p>
                  <div className="row">
                    {MEDUSA_ONLY_FIELDS.map((f) => (
                      <div key={f.key}>
                        <label className={f.required ? '' : 'opt'}>{f.label}</label>
                        <FieldInput
                          field={f}
                          value={editMedusaForm[f.key] ?? ''}
                          onChange={(v) => setEditMedusaForm((prev) => ({ ...prev, [f.key]: v }))}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="btn-row" style={{ marginTop: 10 }}>
                  <button className="btn" onClick={() => handleSaveReferenceEdit(row)}>Save (updates tcPOS + Medusa)</button>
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

      <div className="location-group" style={{ marginTop: 20 }}>
        <div className="location-group-header">Assign currencies to the Medusa Store</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          A separate concern from the rest of this page (see the note near the top): this section
          manages whether a currency already available in both tcPOS and Medusa — the {bothCount} shown
          in the list above — is currently attached to the Medusa Store's supported currencies (i.e.
          actually usable for checkout), which one is the Store's default currency, and whether each is
          priced tax-inclusive. It never creates or deletes a currency in either system, and never
          changes "Available in tcPOS"/"Available in Medusa" above.
        </p>
        {!medusaSignedIn ? (
          <p className="status-line warn" style={{ display: 'block' }}>Sign in to Medusa (top of the app) to use this.</p>
        ) : (
          <>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button className="btn secondary" onClick={loadStoreAssignment} disabled={storeBulkBusy || storeRowBusyCode != null}>
                Refresh Store assignment
              </button>
              <button
                className="btn"
                onClick={handleAssignAllToStore}
                disabled={storeBulkBusy || storeRowBusyCode != null || !storeAssignment || bothAvailable.length === 0}
              >
                Assign all {bothAvailable.length || ''} to the Store
              </button>
              <span className={`status-line ${storeBulkStatus.cls}`}>{storeBulkStatus.text}</span>
            </div>
            {storeLoadStatus.text && (
              <p className={`status-line ${storeLoadStatus.cls}`} style={{ display: 'block', margin: '6px 0 0' }}>{storeLoadStatus.text}</p>
            )}

            {storeAssignment && bothAvailable.length === 0 && (
              <p className="desc" style={{ marginTop: 10 }}>
                No currencies are available in both tcPOS and Medusa yet — nothing to assign. Use "Create
                missing currency" above first.
              </p>
            )}

            {storeAssignment && bothAvailable.length > 0 && (
              <table className="summary-table" style={{ marginTop: 10 }}>
                <thead>
                  <tr>
                    <th>Code</th><th>Name</th><th>Assigned to Store</th><th>Tax-inclusive</th><th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {storeSectionCurrencies.map((row) => {
                    const code = row.MedusaCode || row.Code.toLowerCase();
                    const entry = storeAssignment.entriesByCode.get(code);
                    const isAssigned = !!entry;
                    const isDefault = !!entry?.isDefault;
                    const isTaxInclusive = !!entry?.isTaxInclusive;
                    const rowStatus = storeRowStatusByCode[row.Code];
                    const busy = storeRowBusyCode === row.Code;
                    return (
                      <Fragment key={row.Code}>
                        <tr>
                          <td>{row.Code}</td>
                          <td>{row.DisplayName || row.Name}</td>
                          <td>{isAssigned ? (isDefault ? '✔ Assigned (Store default)' : '✔ Assigned') : '—'}</td>
                          <td>
                            {isAssigned ? (
                              <label className="checkbox-line" style={{ marginTop: 0 }}>
                                <input
                                  type="checkbox"
                                  checked={isTaxInclusive}
                                  disabled={busy || storeBulkBusy}
                                  onChange={(e) => handleToggleTaxInclusive(row, e.target.checked)}
                                />
                              </label>
                            ) : '—'}
                          </td>
                          <td>
                            <span className="row-actions">
                              {isAssigned ? (
                                <>
                                  {!isDefault && (
                                    <button className="btn secondary tiny" onClick={() => handleSetStoreDefault(row)} disabled={busy || storeBulkBusy}>
                                      Set as default
                                    </button>
                                  )}
                                  <button
                                    className="btn danger tiny"
                                    onClick={() => handleRemoveOneFromStore(row)}
                                    disabled={busy || storeBulkBusy || isDefault}
                                    title={isDefault ? "Can't remove the Store's current default currency — set a different one as default first." : undefined}
                                  >
                                    Remove from Store
                                  </button>
                                </>
                              ) : (
                                <button className="btn tiny" onClick={() => handleAssignOneToStore(row)} disabled={busy || storeBulkBusy}>
                                  Assign to Store
                                </button>
                              )}
                            </span>
                          </td>
                        </tr>
                        {rowStatus?.text && (
                          <tr>
                            <td colSpan={5}>
                              <span className={`status-line ${rowStatus.cls}`} style={{ display: 'block' }}>{rowStatus.text}</span>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </div>
  );
}
