import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
  ngcpListCurrencyMedusaLinks, ngcpUpsertCurrencyMedusaLink, ngcpDeleteCurrencyMedusaLink,
  ngcpListCurrencyReference,
} from '../api.js';

// Same list-then-select shape as Region/Visibility Criteria/Shop Owner/Shop
// Type (`.split-layout` — compact list on the left, one row's detail panel
// on the right), replacing the old generic-`ReferenceDataManager` in-place-
// per-row version. Field set is unchanged — mirrors CurrencyStep.jsx's
// DEFAULT_FORM/handleCreate exactly, same required fields and sensible
// defaults for the till/keypad settings this app's users never actually
// vary per currency. Currency has no join tables or hierarchy of its own
// (unlike the other four), so the detail panel is just this same field set,
// laid out over a few rows instead of one row's worth of table cells.
//
// NEW: every tcPOS Currency is expected to have a matching Medusa currency —
// per explicit instruction, this page now surfaces and enforces that. Medusa
// currencies are a fixed, read-only ISO 4217 catalog (no create/update/
// delete at all — medusa_currency_creation.md §1) referenced everywhere by a
// bare `code` string, never a numeric id (§4); the actual "make it usable"
// action is enabling it on the Store's `supported_currencies` (§3). So this
// page's "Create in Medusa" button really performs that enable action, and
// the NGCP-side Currency↔Medusa link (ngcpListCurrencyMedusaLinks/
// ngcpUpsertCurrencyMedusaLink in api.js — a sibling of the Region↔Medusa
// links, same upsert-by-id shape) is the closest thing to "the NGCP Currency
// entity" the instruction asks for, since neither Kumo nor Medusa has
// anywhere to hold the correlation between a Kumo Currency `Id` and a Medusa
// currency `code`.
//
// Per explicit correction: the NGCP ledger record must only be the LINK
// (kumo_currency_id ↔ medusa_currency_code) — is_default/is_tax_inclusive/
// "enabled on Store" are Medusa's own data (they live on the Store's
// `supported_currencies` entries), so they are never written into
// CurrencyMedusaLinks and are always read live from Medusa (via
// `storeSupportedByCode`, refreshed from `GET /admin/stores`) instead of a
// cached copy that could drift out of sync with what Medusa actually has.
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';

// Real incident: Medusa v2's Admin API returns a "sparse fieldset" by default — a plain
// `GET /admin/stores` does NOT include the `supported_currencies` relation in the response unless
// explicitly asked for via `fields=+supported_currencies`. Every read-merge-write in this file (enable,
// forget-mapping, delete) reads the Store, filters/adds one entry, then POSTs the WHOLE array back —
// so if that GET silently came back with `supported_currencies: undefined`, `store.supported_currencies
// || []` quietly became `[]` and the very next POST replaced Medusa's real, populated list with just
// the one currency being touched, wiping out every other currency the Store had enabled. This constant
// is the fix: always ask for the relation explicitly so the read is never missing it.
const STORES_QUERY = '/admin/stores?fields=+supported_currencies';

const FIELDS = [
  { key: 'Code', label: 'Code', type: 'text', required: true, placeholder: 'EUR', maxLength: 10 },
  { key: 'Description', label: 'Description', type: 'text', required: true, placeholder: 'Euro', maxLength: 40 },
  { key: 'CurrencySymbol', label: 'Symbol', type: 'text', placeholder: 'EUR', maxLength: 10 },
  { key: 'Decimals', label: 'Decimals', type: 'number', default: 2 },
  { key: 'OptionalDecimals', label: 'Optional decimals', type: 'number', default: 0 },
  { key: 'DecimalSeparator', label: 'Decimal separator', type: 'text', default: ',', maxLength: 1 },
  { key: 'ThousandSeparator', label: 'Digit grouping', type: 'text', default: '.', maxLength: 1 },
  { key: 'RoundFactor', label: 'Round factor', type: 'number', step: '0.01', default: 0.01 },
  // numeric: true (on top of type: 'select') — these two map to a real Kumo-side C# enum
  // (TCPOS.Domain.Entities.EF.Enums.CurrenciesRoundingMethodEnum and its Display-symbol sibling).
  // Kumo's JSON deserializer only accepts an enum as a raw number (e.g. 2), not a quoted string
  // ("2") — sending the latter throws a 500 JsonException ("could not be converted to
  // CurrenciesRoundingMethodEnum"), confirmed against a real Kumo deployment. The <select> UI still
  // needs string option values (HTML <select> values are always strings), so this flag tells
  // parseFieldValue below to coerce to a number for the actual request body, the same way it
  // already does for type: 'number' fields, without changing how the field renders.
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

const BLANK_MEDUSA_MAPPING = { MedusaCurrencyCode: '', MedusaIsDefault: false, MedusaIsTaxInclusive: false };

// 1 -> "1", 0.1 -> "0.1", 0.01 -> "0.01" — avoids float noise like "0.010000000000000002" when
// deriving a Round factor as 10^-decimals.
function formatRoundFactor(n) {
  if (!Number.isFinite(n) || n <= 0) return '0.01';
  return String(Number(n.toPrecision(10)));
}

function parseFieldValue(field, raw) {
  if (field.type === 'number' || field.numeric) return raw === '' || raw === undefined ? undefined : Number(raw);
  if (field.type === 'checkbox') return raw === 'true';
  return raw === '' || raw === undefined ? undefined : raw;
}

function defaultFormState() {
  const state = {};
  for (const f of FIELDS) state[f.key] = f.default !== undefined ? String(f.default) : '';
  return { ...state, ...BLANK_MEDUSA_MAPPING };
}

function formStateFromRow(row) {
  const state = {};
  for (const f of FIELDS) state[f.key] = row[f.key] !== undefined && row[f.key] !== null ? String(row[f.key]) : '';
  return state;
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
      placeholder={field.placeholder}
      disabled={disabled}
    />
  );
}

// One tcPOS Currency's match status against Medusa — the core rule this page
// now enforces ("any currency in tcPOS should have a match in Medusa"):
//   'linked-enabled'     — NGCP has a recorded mapping AND it's live on the Store
//   'linked-not-enabled' — NGCP has a recorded mapping but it isn't enabled on the Store yet
//   'match-not-linked'   — Medusa's catalog has a same-code entry, but NGCP hasn't recorded it
//   'no-match'           — Medusa's built-in ISO catalog has no entry with this code at all
function matchStatusFor(row, linksById, medusaCatalogByCode, storeSupportedByCode) {
  const link = linksById.get(row.Id);
  const codeLower = String(row.Code || '').toLowerCase();
  if (link?.medusa_currency_code) {
    const enabled = storeSupportedByCode.has(link.medusa_currency_code);
    return { kind: enabled ? 'linked-enabled' : 'linked-not-enabled', link };
  }
  if (medusaCatalogByCode.has(codeLower)) {
    return { kind: 'match-not-linked', link: null, catalogMatch: medusaCatalogByCode.get(codeLower) };
  }
  return { kind: 'no-match', link: null, catalogMatch: null };
}

// Per explicit instruction: Medusa's currency catalog can't be corrected through its API at all
// (no create/update/delete — medusa_currency_creation.md §1/§5), so if a Medusa code is a known
// clash against the user's ISO reference file, this only ever WARNS — it never blocks matching or
// enabling it, since there's nothing to "fix" on Medusa's side anyway and the admin may still have
// a good reason to use it (e.g. it's what a legacy Region was already created with).
//
// isoByCode is the backend-fetched currency reference table (GET /api/ngcp/currency-reference,
// keyed by Code — see the currencyReference state/useEffect below), not a static import, so this
// is always checked against whatever CurrencyReferenceSeedData.All the backend was last started
// with, per explicit instruction that the list be "matched everytime the backend is started."
function medusaClashWarningFor(medusaCode, medusaCatalogByCode, isoByCode) {
  if (!medusaCode) return null;
  // If the reference table hasn't loaded yet (GET /api/ngcp/currency-reference still in flight,
  // failed, or returned nothing — e.g. because the backend hasn't been rebuilt/restarted since
  // this table was added) isoByCode is empty, and every single code would otherwise look "unknown
  // to ISO" — a false positive, not a real clash (RUB is a very real, very active currency; seeing
  // this warning on it is a sign the reference table is empty, not that RUB is wrong). Stay silent
  // rather than emit a warning we can't actually back up.
  if (isoByCode.size === 0) return null;
  const isoEntry = isoByCode.get(medusaCode.toUpperCase());
  if (!isoEntry) {
    return `"${medusaCode.toUpperCase()}" isn't in the current ISO 4217 active list (per your reference file) — likely retired or superseded by another currency (e.g. a country that has since adopted a shared currency).`;
  }
  const medusaEntry = medusaCatalogByCode.get(medusaCode);
  if (medusaEntry && medusaEntry.decimal_digits !== isoEntry.Decimals) {
    return `Medusa's own catalog lists ${medusaEntry.decimal_digits} decimal${medusaEntry.decimal_digits === 1 ? '' : 's'} for ${medusaCode.toUpperCase()}, but ISO says ${isoEntry.Decimals} — Medusa will still use its own value internally regardless of what's set here.`;
  }
  return null;
}

function MatchPill({ status }) {
  if (status.kind === 'linked-enabled') return <span className="pill">Medusa ✓</span>;
  if (status.kind === 'linked-not-enabled') return <span className="pill archived">Linked, not enabled</span>;
  if (status.kind === 'match-not-linked') return <span className="pill archived">Matches — not linked</span>;
  return <span className="pill muted" style={{ color: '#b23b3b', background: '#fdeceb' }}>⚠ No match</span>;
}

export default function CurrenciesManagerPage({ proxyCall, kumoSignedIn, medusaCallCtx, medusaSignedIn }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(() => defaultFormState());
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  const [createMedusaStatus, setCreateMedusaStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [medusaStatus, setMedusaStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadTokenRef = useRef(0);

  // --- Medusa's own currency catalog + Store supported_currencies ----------
  // Same reasoning as RegionsManagerPage.jsx's Medusa-currency fetch: the
  // built-in catalog gives display names, the Store's supported_currencies
  // is the actual "enabled and usable" subset (medusa_region_creation.md
  // §5 — a Region's currency_code should be one the Store already supports).
  const [medusaCurrencyCatalog, setMedusaCurrencyCatalog] = useState([]);
  const [medusaStoreId, setMedusaStoreId] = useState(null);
  const [storeSupportedCurrencies, setStoreSupportedCurrencies] = useState([]);
  const medusaCatalogByCode = useMemo(() => new Map(medusaCurrencyCatalog.map((c) => [c.code, c])), [medusaCurrencyCatalog]);
  const storeSupportedByCode = useMemo(() => new Map(storeSupportedCurrencies.map((sc) => [sc.currency_code, sc])), [storeSupportedCurrencies]);
  const medusaCurrencyOptions = useMemo(
    () => medusaCurrencyCatalog.map((c) => [c.code, `${c.code.toUpperCase()} — ${c.name}${storeSupportedByCode.has(c.code) ? ' (enabled on Store)' : ''}`]),
    [medusaCurrencyCatalog, storeSupportedByCode]
  );

  async function reloadMedusaStoreData() {
    if (!medusaSignedIn) { setMedusaCurrencyCatalog([]); setStoreSupportedCurrencies([]); setMedusaStoreId(null); return; }
    const [catalogResult, storesResult] = await Promise.all([
      medusaCallCtx('GET', '/admin/currencies?limit=300'),
      medusaCallCtx('GET', STORES_QUERY),
    ]);
    if (catalogResult.ok) setMedusaCurrencyCatalog(catalogResult.data?.currencies || []);
    if (storesResult.ok) {
      const store = (storesResult.data?.stores || [])[0];
      setMedusaStoreId(store?.id ?? null);
      setStoreSupportedCurrencies(store?.supported_currencies || []);
    }
  }
  useEffect(() => {
    reloadMedusaStoreData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  // --- NGCP Currency entity (Currency↔Medusa links) -------------------------
  const [currencyLinks, setCurrencyLinks] = useState([]);
  const linksById = useMemo(() => {
    const m = new Map();
    for (const l of currencyLinks) if (l.kumo_currency_id != null) m.set(l.kumo_currency_id, l);
    return m;
  }, [currencyLinks]);
  async function reloadCurrencyLinks() {
    const result = await ngcpListCurrencyMedusaLinks();
    if (Array.isArray(result)) setCurrencyLinks(result);
  }
  useEffect(() => { reloadCurrencyLinks(); }, []);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.currencies || []));
  }

  // Returns the freshly fetched array (or null if the fetch didn't happen/failed) so callers that
  // need the authoritative just-reloaded data — e.g. handleCreate resolving the real Id Kumo assigned
  // — don't have to rely on `items` state, which is still the stale pre-reload value inside the same
  // async function even after `await loadItems()` resolves (state updates aren't visible through the
  // closure that scheduled them).
  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return null; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Currencies…', cls: '' });
    const result = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
    if (myToken !== loadTokenRef.current) return null;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
      return result.data;
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Currencies — see Activity log.', cls: 'err' });
      return null;
    }
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  // One-time convenience suggestion, never a silent ongoing derivation —
  // used only when the Medusa mapping fields are first shown for a row.
  function suggestMedusaCode(tcposCode) {
    const code = String(tcposCode || '').toLowerCase();
    return medusaCatalogByCode.has(code) ? code : '';
  }

  // --- "Start from ISO currency" — create-form convenience only ------------
  // Per explicit instruction: list every currency from the user's own ISO 4217 reference file in
  // one combobox, and auto-fill what ISO actually gives us (Code/Description/Decimals) when one is
  // picked — never Medusa's catalog for those three fields, since Medusa's own decimal_digits
  // disagrees with ISO on 21 codes (confirmed by direct comparison). Existing tcPOS Codes are
  // excluded so this never offers a duplicate.
  //
  // Per a later explicit instruction, this list is no longer a static frontend file — it's fetched
  // from the backend's own CurrencyReference table (GET /api/ngcp/currency-reference), which the
  // backend re-seeds/reconciles against CurrencyReferenceSeedData.All every time it starts, so this
  // combobox always reflects "the list of available currencies... matched everytime the backend is
  // started" without this page needing to know anything about how that reconciliation happens.
  const [currencyReference, setCurrencyReference] = useState([]);
  useEffect(() => {
    (async () => {
      const result = await ngcpListCurrencyReference();
      if (Array.isArray(result)) setCurrencyReference(result);
    })();
  }, []);
  const isoByCode = useMemo(() => new Map(currencyReference.map((c) => [c.Code, c])), [currencyReference]);
  // Non-blocking "warn but let them proceed" clash check (see medusaClashWarningFor above) for
  // whichever Medusa code is currently picked in each form — recomputed whenever that pick,
  // Medusa's live catalog, or the ISO reference table changes.
  const createMedusaClashWarning = useMemo(
    () => medusaClashWarningFor(createForm.MedusaCurrencyCode, medusaCatalogByCode, isoByCode),
    [createForm.MedusaCurrencyCode, medusaCatalogByCode, isoByCode]
  );
  const editMedusaClashWarning = useMemo(
    () => medusaClashWarningFor(editForm.MedusaCurrencyCode, medusaCatalogByCode, isoByCode),
    [editForm.MedusaCurrencyCode, medusaCatalogByCode, isoByCode]
  );
  const [isoPick, setIsoPick] = useState('');
  const [isoPickNote, setIsoPickNote] = useState('');
  // Which create-form fields currently hold an ISO-driven auto-fill and are therefore shown
  // grayed-out/disabled (per explicit instruction) — each one can still be unlocked individually
  // via its own "auto-filled — check to edit" checkbox in the JSX below, without disturbing the
  // lock on any other field. Cleared field-by-field on manual unlock, and reset to whatever the
  // new pick actually touched every time applyIsoPick runs again (including back to empty on "—
  // pick to auto-fill —").
  const [autoFilledFields, setAutoFilledFields] = useState(() => new Set());
  function unlockAutoFilledField(key) {
    setAutoFilledFields((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }
  const existingTcposCodes = useMemo(
    () => new Set((items || []).map((it) => String(it.Code || '').toUpperCase())),
    [items]
  );
  // Per explicit instruction: mark, right in the picker itself, which ISO currencies have no
  // matching entry in Medusa's built-in catalog (medusaCatalogByCode — same lookup matchStatusFor/
  // applyIsoPick already use) — picking one of these means this currency can't be linked to Medusa
  // at all via the usual code-match, so it's worth seeing before picking, not just after (the
  // isoPickNote warning below still fires on pick, as a second, harder-to-miss confirmation).
  const isoOptions = useMemo(
    () => currencyReference
      .filter((c) => !c.Archived && !existingTcposCodes.has(c.Code))
      .map((c) => {
        const hasMedusaMatch = medusaCatalogByCode.has(c.Code.toLowerCase());
        return [c.Code, `${c.Code} — ${c.Name}${hasMedusaMatch ? '' : '  ⚠ no Medusa match'}`];
      }),
    [currencyReference, existingTcposCodes, medusaCatalogByCode]
  );

  // Convenience fill, same spirit as suggestMedusaCode above. Per explicit instruction, the fields
  // it actually touches are now grayed-out/disabled afterward (see autoFilledFields above) rather
  // than staying plain editable inputs — each one has its own checkbox in the JSX to unlock it
  // individually if the auto-filled value needs a manual override.
  function applyIsoPick(code) {
    setIsoPick(code);
    if (!code) { setIsoPickNote(''); setAutoFilledFields(new Set()); return; }
    const iso = isoByCode.get(code);
    if (!iso) return;
    // Best-effort secondary lookup against Medusa's own live catalog — only for the two fields
    // ISO doesn't publish at all (Symbol, and a proper rounding STEP rather than a flat 10^-n).
    const medusaMatch = medusaCatalogByCode.get(code.toLowerCase());
    const roundFactor = medusaMatch && medusaMatch.rounding > 0
      ? formatRoundFactor(medusaMatch.rounding)
      : formatRoundFactor(Math.pow(10, -iso.Decimals));
    setCreateForm((f) => ({
      ...f,
      Code: iso.Code,
      Description: iso.Name,
      Decimals: String(iso.Decimals),
      RoundFactor: roundFactor,
      CurrencySymbol: medusaMatch?.symbol || f.CurrencySymbol,
      MedusaCurrencyCode: medusaMatch ? code.toLowerCase() : f.MedusaCurrencyCode,
    }));
    // Code/Description/Decimals/RoundFactor always get a fresh value above; CurrencySymbol only
    // when Medusa's catalog actually had one to borrow — so only lock the ones that were genuinely
    // just (re)populated, matching what the admin will actually see change on screen.
    const justFilled = new Set(['Code', 'Description', 'Decimals', 'RoundFactor']);
    if (medusaMatch?.symbol) justFilled.add('CurrencySymbol');
    setAutoFilledFields(justFilled);
    if (!medusaMatch) {
      setIsoPickNote(`⚠ ${code} has no matching currency in Medusa's built-in catalog at all — it cannot be linked to Medusa via the usual code match. Symbol and Round factor are left for you to fill in manually; you can still pick a different existing Medusa currency to map this one to further down, but it won't be an exact code match.`);
    } else if (medusaMatch.decimal_digits !== iso.Decimals) {
      setIsoPickNote(`Symbol and Round factor filled from Medusa's catalog. Note: Medusa lists ${medusaMatch.decimal_digits} decimals for ${code}, but this form used the ISO-standard ${iso.Decimals} for Decimals — Medusa will still calculate using its own value internally.`);
    } else {
      setIsoPickNote(`Symbol and Round factor filled from Medusa's matching catalog entry.`);
    }
  }

  // The actual "Create in Medusa" action for a currency: Medusa has no
  // currency-create endpoint at all (medusa_currency_creation.md §1) — the
  // real pendant action is enabling the chosen code on the Store's
  // `supported_currencies`, a full-array-replace (§3's own warning), so this
  // re-reads the Store immediately beforehand rather than trusting whatever
  // was fetched when the page loaded.
  async function handleEnableInMedusa(row, mapping, setStatus) {
    if (!medusaSignedIn) {
      setStatus({ text: 'Medusa is not connected — see the connection status at the top of the page.', cls: 'err' });
      return;
    }
    if (!mapping.MedusaCurrencyCode) {
      setStatus({ text: 'Pick a Medusa currency first.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Reading current Store configuration…', cls: '' });
    const storesResult = await medusaCallCtx('GET', STORES_QUERY);
    if (!storesResult.ok) {
      setStatus({ text: `✘ Could not read the Medusa Store: ${storesResult.status}`, cls: 'err' });
      return;
    }
    const store = (storesResult.data?.stores || [])[0];
    if (!store) {
      setStatus({ text: '✘ No Medusa Store found.', cls: 'err' });
      return;
    }
    // Guard against the exact incident that caused every other currency to vanish from the Store:
    // `supported_currencies` missing entirely (undefined) means the GET didn't actually return the
    // relation — treating that the same as "genuinely empty" would make the POST below wipe out
    // every currency already enabled. An empty ARRAY (Store really has none enabled yet) is fine and
    // proceeds; only a missing/non-array field aborts.
    if (!Array.isArray(store.supported_currencies)) {
      setStatus({
        text: '✘ Medusa did not return the Store\'s current supported currencies — aborting rather than risk overwriting them. Try again; if this keeps happening, something changed in the Medusa Admin API response shape.',
        cls: 'err',
      });
      return;
    }
    const merged = store.supported_currencies
      .filter((sc) => sc.currency_code !== mapping.MedusaCurrencyCode)
      .map((sc) => ({ currency_code: sc.currency_code, is_default: !!sc.is_default, is_tax_inclusive: !!sc.is_tax_inclusive }));
    merged.push({ currency_code: mapping.MedusaCurrencyCode, is_default: !!mapping.MedusaIsDefault, is_tax_inclusive: !!mapping.MedusaIsTaxInclusive });
    if (mapping.MedusaIsDefault) {
      for (const m of merged) if (m.currency_code !== mapping.MedusaCurrencyCode) m.is_default = false;
    }
    setStatus({ text: 'Enabling in Medusa…', cls: '' });
    const result = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: merged });
    if (!result.ok) {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    if (row?.Id == null) {
      // A genuinely unresolved Id (e.g. a stale row after a list refresh) — nothing to link to yet,
      // so the Store enable above still ran but the NGCP-side link can't be saved.
      setStatus({ text: "✘ Enabled on the Store, but no tcPOS Currency is resolved to link it to — pick a valid tcPOS Currency and try again.", cls: 'err' });
      await reloadMedusaStoreData();
      return;
    }
    // Only the link itself is persisted in NGCP — is_default/is_tax_inclusive/
    // "enabled" are Medusa's own data (just written to the Store above) and
    // are read back live from Medusa everywhere this page needs them, never
    // cached here.
    const dup = currencyLinks.find((l) => l.medusa_currency_code === mapping.MedusaCurrencyCode && l.kumo_currency_id !== row.Id);
    const linkResult = await ngcpUpsertCurrencyMedusaLink({
      kumo_currency_id: row.Id,
      medusa_currency_code: mapping.MedusaCurrencyCode,
    });
    await reloadCurrencyLinks();
    await reloadMedusaStoreData();
    if (!linkResult.ok) {
      setStatus({
        text: `✘ Enabled ${mapping.MedusaCurrencyCode.toUpperCase()} on the Store, but saving the mapping in NGCP failed (${linkResult.status}: ${JSON.stringify(linkResult.data).slice(0, 200)}) — the currency is enabled in Medusa but NGCP doesn't know about the link yet. Try saving the mapping again.`,
        cls: 'err',
      });
      return;
    }
    setStatus({
      text: `✔ Enabled ${mapping.MedusaCurrencyCode.toUpperCase()} on the Store and saved the mapping in NGCP.`
        + (dup ? ` ⚠ Note: Currency Id ${dup.kumo_currency_id} is already mapped to the same Medusa code.` : ''),
      cls: 'ok',
    });
  }

  // Records the mapping in NGCP without touching Medusa — for a currency
  // that's already enabled on the Store some other way, or just to save
  // intent before deciding to enable it. Again, only the link (which tcPOS
  // Currency maps to which Medusa code) is written — nothing that's actually
  // Medusa's own data.
  async function handleSaveMappingOnly(row, mapping, setStatus) {
    if (!mapping.MedusaCurrencyCode) {
      setStatus({ text: 'Pick a Medusa currency first.', cls: 'err' });
      return;
    }
    if (row?.Id == null) {
      setStatus({ text: '✘ No tcPOS Currency is resolved to save this mapping for — pick a valid tcPOS Currency and try again.', cls: 'err' });
      return;
    }
    const dup = currencyLinks.find((l) => l.medusa_currency_code === mapping.MedusaCurrencyCode && l.kumo_currency_id !== row.Id);
    const linkResult = await ngcpUpsertCurrencyMedusaLink({
      kumo_currency_id: row.Id,
      medusa_currency_code: mapping.MedusaCurrencyCode,
    });
    await reloadCurrencyLinks();
    if (!linkResult.ok) {
      setStatus({
        text: `✘ Could not save the mapping in NGCP (${linkResult.status}: ${JSON.stringify(linkResult.data).slice(0, 200)}) — try again.`,
        cls: 'err',
      });
      return;
    }
    setStatus({
      text: '✔ Mapping saved in NGCP (Medusa itself untouched).'
        + (dup ? ` ⚠ Note: Currency Id ${dup.kumo_currency_id} is already mapped to the same Medusa code.` : ''),
      cls: 'ok',
    });
  }

  // Per explicit correction: "Forget mapping" must ONLY forget the NGCP-side link — it must NOT
  // touch Medusa at all. (This used to also remove the currency from the Store's
  // supported_currencies "so a later re-enable starts clean"; the user corrected that — forgetting
  // the mapping in NGCP should never disable something that's actually enabled in Medusa. If the
  // currency is still enabled on the Store afterward, that's expected and fine; re-adding the
  // mapping later just resumes tracking it, it doesn't need to "start clean.")
  async function handleForgetMapping(row, setStatus) {
    const link = linksById.get(row.Id);
    const medusaCode = link?.medusa_currency_code;

    await ngcpDeleteCurrencyMedusaLink(row.Id).catch(() => {});
    await reloadCurrencyLinks();
    setStatus({
      text: `Mapping forgotten in NGCP.${medusaCode ? ` ${medusaCode.toUpperCase()} is untouched in Medusa — still enabled on the Store if it was before.` : ''} Re-adding this mapping will just resume tracking it.`,
      cls: 'ok',
    });
  }

  async function handleCreate() {
    const body = {};
    for (const f of FIELDS) {
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = FIELDS.filter((f) => f.required && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, CURRENCIES_PATH, body);
    if (result.ok) {
      // Was: an optimistic setItems((prev) => [...(prev || []), result.data]) instead of a real
      // reload — that's what "doesn't populate correctly after saving, but a manual Refresh list
      // fixes it" was. Just re-running the exact same loadItems() the "Refresh list" button calls
      // is simpler AND more correct: it re-fetches from Kumo itself rather than trusting the shape
      // of whatever createKumoEntity's response happened to return, so the list is authoritative
      // the same way it already is after every other change on this page.
      const freshItems = await loadItems();

      // Real incident: Kumo's own POST /Currencies response does NOT reliably include the
      // server-assigned `Id` (confirmed live — the status line showed "Created — Id undefined").
      // Trusting `result.data.Id` directly meant every downstream use of it was broken: the "Enable
      // in Medusa" call upserted `{ kumo_currency_id: undefined, ... }`, which JSON.stringify simply
      // DROPS from the request body — so the backend's link endpoint (which requires
      // "kumo_currency_id") rejected it with 400, and nothing surfaced that failure (see the
      // ngcpUpsertCurrencyMedusaLink fix below), so Medusa got enabled but NGCP's link never was.
      // The reliable way to find the real created row is to look it up, by Code (the natural key we
      // just submitted, unique per currency), in the list we just re-fetched from Kumo itself.
      const createdRow = (result.data && result.data.Id != null)
        ? result.data
        : (freshItems || []).find((it) => it.Code === body.Code) || result.data;

      if (createdRow?.Id == null) {
        setCreateStatus({
          text: `⚠ Created in tcPOS, but couldn't determine its Id from the response or the reloaded list (Code "${body.Code}" not found) — open it manually below once "Refresh list" shows it.`,
          cls: 'err',
        });
        setCreateMedusaStatus({ text: '', cls: '' });
      } else {
        setCreateStatus({ text: `✔ Created — Id ${createdRow.Id}. Opened below.`, cls: 'ok' });
        if (createForm.MedusaCurrencyCode) {
          await handleEnableInMedusa(createdRow, createForm, setCreateMedusaStatus);
        } else {
          setCreateMedusaStatus({ text: '', cls: '' });
        }
        selectRow(createdRow);
      }
      setCreateForm(defaultFormState());
      setIsoPick('');
      setIsoPickNote('');
      setAutoFilledFields(new Set());
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      const link = linksById.get(row.Id);
      // is_default/is_tax_inclusive are Medusa's own data — read live from the
      // Store's supported_currencies (via storeSupportedByCode), not from the
      // NGCP link, which only ever stores the code-to-code mapping. A
      // currency that isn't enabled on the Store yet has neither, so both
      // default to false until the "Create in Medusa" action sets them.
      const liveStoreEntry = link?.medusa_currency_code ? storeSupportedByCode.get(link.medusa_currency_code) : null;
      setEditForm({
        ...formStateFromRow(row),
        MedusaCurrencyCode: link?.medusa_currency_code || suggestMedusaCode(row.Code),
        MedusaIsDefault: !!liveStoreEntry?.is_default,
        MedusaIsTaxInclusive: !!liveStoreEntry?.is_tax_inclusive,
      });
      setSaveStatus({ text: '', cls: '' });
      setMedusaStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    const body = {};
    for (const f of FIELDS) {
      const parsed = parseFieldValue(f, editForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, CURRENCIES_PATH, row.Id, body);
    if (result.ok) {
      loadTokenRef.current += 1;
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('currency', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  // Per explicit instruction, deleting a Currency now does two independent removals — tcPOS and
  // Medusa — each one only marked done on the NGCP link once it has actually succeeded, and the
  // link itself is only deleted once BOTH sides are confirmed clear:
  //   1. Delete the Currency in tcPOS. On success, mark the link's tcPOS side done
  //      (kumo_deleted: true) — but do NOT delete the link yet, since the Medusa side hasn't been
  //      touched. On failure, stop immediately: nothing else happens, the link is untouched.
  //   2. Remove it from the Medusa Store's supported_currencies. On success, mark the link's Medusa
  //      side done (medusa_removed: true). On failure, stop: tcPOS is already gone, but the link
  //      stays around (now showing kumo_deleted: true / medusa_removed missing) so that partial
  //      state is visible and recoverable rather than silently lost.
  //   3. Only once both sides are confirmed — this call, or a link that already had the other side
  //      marked from a previous attempt — is the link record itself removed from NGCP.
  // The one precondition checked BEFORE touching anything: a currency that's currently the Store's
  // default can't be removed from the Store at all (Medusa always needs exactly one default), so
  // that's still a hard block up front — the admin has to make a different linked currency the
  // Store default first (this app already enforces "only one default at a time" whenever a new
  // default is saved, in handleEnableInMedusa above).
  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);

    const link = linksById.get(row.Id);
    const medusaCode = link?.medusa_currency_code;
    let store = null;

    if (medusaCode) {
      if (!medusaSignedIn) {
        setRowStatus((prev) => ({
          ...prev,
          [key]: {
            text: `⚠ Medusa is not connected — couldn't check whether ${medusaCode.toUpperCase()} is the Store default, so it can't be safely removed from the Store. Connect to Medusa first, then delete again.`,
            cls: 'err',
          },
        }));
        return;
      }

      setRowStatus((prev) => ({ ...prev, [key]: { text: 'Checking Medusa Store configuration…', cls: '' } }));

      const storesResult = await medusaCallCtx('GET', STORES_QUERY);
      if (!storesResult.ok) {
        setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ Could not read the Medusa Store (${storesResult.status}) — not deleting until this can be checked.`, cls: 'err' } }));
        return;
      }
      store = (storesResult.data?.stores || [])[0];
      const currentEntry = store?.supported_currencies?.find((sc) => sc.currency_code === medusaCode);
      if (currentEntry?.is_default) {
        setRowStatus((prev) => ({
          ...prev,
          [key]: {
            text: `✘ Can't delete — ${medusaCode.toUpperCase()} is the Store's current default currency in Medusa. Open a different linked currency and tick "Set as Store default" first (that automatically un-defaults this one), then delete this one.`,
            cls: 'err',
          },
        }));
        return;
      }
    }

    // 1. Delete the Currency in tcPOS.
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Currency ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, CURRENCIES_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: {
          text: `✘ Could not delete (${result.status}) — likely still referenced elsewhere (e.g. a tcPOS Region using it). ${JSON.stringify(result.data).slice(0, 200)} The NGCP↔Medusa link was left untouched.`,
          cls: 'err',
        },
      }));
      return;
    }

    // From this point on the row disappears from the visible list (it's gone from tcPOS), so its
    // per-row status line can never be seen again — every message from here on goes to the
    // page-level list status instead, so success/failure of the remaining steps is still visible.
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('currency', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
    setRowStatus((prev) => { const next = { ...prev }; delete next[key]; return next; });

    if (link) {
      await ngcpUpsertCurrencyMedusaLink({ kumo_currency_id: row.Id, kumo_deleted: true }).catch(() => {});
    }

    // 2. Remove it from the Medusa Store's supported_currencies — same full-array-replace caution
    // as handleForgetMapping/handleEnableInMedusa (re-read isn't needed here since `store` was just
    // fetched fresh above, right before the default check, and nothing else could have changed it
    // in between). Already confirmed above that this isn't the Store default, so this is safe.
    if (medusaCode && store?.supported_currencies?.some((sc) => sc.currency_code === medusaCode)) {
      setListStatus({ text: `Deleted ${row.Code} in tcPOS. Removing ${medusaCode.toUpperCase()} from the Medusa Store…`, cls: '' });
      const remaining = store.supported_currencies
        .filter((sc) => sc.currency_code !== medusaCode)
        .map((sc) => ({ currency_code: sc.currency_code, is_default: !!sc.is_default, is_tax_inclusive: !!sc.is_tax_inclusive }));
      const storeUpdateResult = await medusaCallCtx('POST', `/admin/stores/${store.id}`, { supported_currencies: remaining });
      if (!storeUpdateResult.ok) {
        setListStatus({
          text: `✔ Deleted ${row.Code} in tcPOS, but ✘ could not remove ${medusaCode.toUpperCase()} from the Medusa Store (${storeUpdateResult.status}). The currency is gone from tcPOS and this row won't reappear here — go remove ${medusaCode.toUpperCase()} from the Store's supported currencies directly in Medusa's admin. The NGCP link is kept (marked "tcPOS side done") so it isn't lost; nothing further will retry automatically.`,
          cls: 'err',
        });
        await reloadCurrencyLinks();
        return;
      }
      await reloadMedusaStoreData();
      await ngcpUpsertCurrencyMedusaLink({ kumo_currency_id: row.Id, medusa_removed: true }).catch(() => {});
    }

    // 3. Both sides confirmed (tcPOS deleted, and either there was never a Medusa side to begin
    // with or it's now removed too) — the link has nothing left to track, so remove it entirely.
    if (link) {
      await ngcpDeleteCurrencyMedusaLink(row.Id).catch(() => {});
      await reloadCurrencyLinks();
    }

    setListStatus({
      text: `✔ Deleted ${row.Code} in tcPOS${medusaCode ? ' and removed from the Medusa Store' : ''}${link ? ', NGCP link cleared' : ''}.`,
      cls: 'ok',
    });
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  const noMatchCount = visibleItems.filter((r) => matchStatusFor(r, linksById, medusaCatalogByCode, storeSupportedByCode).kind === 'no-match').length;
  const unlinkedCount = visibleItems.filter((r) => {
    const k = matchStatusFor(r, linksById, medusaCatalogByCode, storeSupportedByCode).kind;
    return k === 'match-not-linked' || k === 'linked-not-enabled';
  }).length;

  return (
    <div className="card">
      <h2>Currencies — manage</h2>
      <p className="desc">
        Every Currency in your tcPOS deployment — create, edit, archive (hide from this app's own
        comboboxes only) or delete (a real DELETE against tcPOS). Click a row in the list below to open it
        and manage its details, including its required match in Medusa.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Currencies.</p>
      ) : (
        <>
          {(noMatchCount > 0 || unlinkedCount > 0) && (
            <div className="desc" style={{ background: '#fff6e6', border: '1px solid #f1c98a', borderRadius: 8, padding: 10, marginBottom: 12 }}>
              {noMatchCount > 0 && (
                <p style={{ margin: 0 }}>
                  ⚠ {noMatchCount} currenc{noMatchCount === 1 ? 'y has' : 'ies have'} no matching code in Medusa's built-in catalog at all — open one below to see which and pick an alternative mapping.
                </p>
              )}
              {unlinkedCount > 0 && (
                <p style={{ margin: noMatchCount > 0 ? '6px 0 0' : 0 }}>
                  {unlinkedCount} currenc{unlinkedCount === 1 ? 'y matches' : 'ies match'} Medusa's catalog but {unlinkedCount === 1 ? "isn't" : "aren't"} confirmed/enabled yet — open one below to link or enable it.
                </p>
              )}
            </div>
          )}

          <p className="desc" style={{ marginTop: 4 }}>Create a new currency:</p>

          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 12, background: '#f8fafc' }}>
            <label className="opt">Start from ISO currency (optional)</label>
            <select value={isoPick} onChange={(e) => applyIsoPick(e.target.value)}>
              <option value="">— pick to auto-fill Code / Description / Decimals — </option>
              {isoOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <p className="hint" style={{ marginTop: 4 }}>
              From your ISO 4217 reference file ({currencyReference.filter((c) => !c.Archived).length} active currencies as matched by the backend at its last startup, already excluding the {existingTcposCodes.size ? 'ones you already have' : 'none yet'} in tcPOS).
              Fills Code, Description and Decimals from ISO; Round factor derives from Decimals (or from Medusa's own rounding step
              when a matching Medusa currency is found); Symbol and the Medusa mapping below also fill in when Medusa has a match —
              the fields it fills are grayed out afterward, each with its own checkbox to unlock it for manual editing.
            </p>
            {isoPickNote && (
              <p className="hint" style={{ marginTop: 4, color: isoPickNote.startsWith('⚠') ? '#b23b3b' : (isoPickNote.startsWith('Note:') ? '#8a6d1f' : 'inherit') }}>
                {isoPickNote}
              </p>
            )}
            {currencyReference.length === 0 && (
              <p className="hint" style={{ marginTop: 4, color: '#b23b3b' }}>
                ⚠ Couldn't load the ISO currency reference table from the backend (GET /api/ngcp/currency-reference came back empty) —
                the picker above will stay empty and Medusa-code clash warnings are suppressed until this loads. This usually means the
                backend process running right now predates the currency reference table and needs to be rebuilt and restarted.
              </p>
            )}
          </div>

          <div className="row">
            {FIELDS.map((f) => {
              const isLocked = autoFilledFields.has(f.key);
              return (
                <div key={f.key}>
                  <label className={f.required ? '' : 'opt'}>{f.label}</label>
                  {isLocked && (
                    <label className="checkbox-line" style={{ display: 'flex', marginBottom: 2 }}>
                      <input type="checkbox" checked={false} onChange={() => unlockAutoFilledField(f.key)} />
                      <span style={{ fontSize: '0.85em', color: '#8a6d1f' }}>auto-filled from ISO — check to edit manually</span>
                    </label>
                  )}
                  <FieldInput
                    field={f}
                    value={createForm[f.key]}
                    onChange={(v) => setCreateForm((prev) => ({ ...prev, [f.key]: v }))}
                    disabled={isLocked}
                  />
                </div>
              );
            })}
          </div>

          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 14 }}>
            <p className="hint" style={{ marginTop: 0 }}>
              Medusa mapping (optional here — every currency needs one eventually, but you can also add it later from this currency's detail panel).
            </p>
            <div className="row">
              <div>
                <label className="opt">Medusa currency</label>
                <select value={createForm.MedusaCurrencyCode} onChange={(e) => setCreateForm((f) => ({ ...f, MedusaCurrencyCode: e.target.value }))}>
                  <option value="">— none yet —</option>
                  {medusaCurrencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                {createMedusaClashWarning && (
                  <p className="hint" style={{ marginTop: 4, color: '#8a6d1f' }}>⚠ {createMedusaClashWarning}</p>
                )}
              </div>
              <div>
                <label className="checkbox-line" style={{ marginTop: 22 }}>
                  <input type="checkbox" checked={createForm.MedusaIsDefault} onChange={(e) => setCreateForm((f) => ({ ...f, MedusaIsDefault: e.target.checked }))} />
                  <span>Set as Store default</span>
                </label>
              </div>
              <div>
                <label className="checkbox-line" style={{ marginTop: 22 }}>
                  <input type="checkbox" checked={createForm.MedusaIsTaxInclusive} onChange={(e) => setCreateForm((f) => ({ ...f, MedusaIsTaxInclusive: e.target.checked }))} />
                  <span>Tax-inclusive pricing</span>
                </label>
              </div>
            </div>
            {createMedusaStatus.text && <div style={{ marginTop: 6 }}><span className={`status-line ${createMedusaStatus.cls}`}>{createMedusaStatus.text}</span></div>}
          </div>

          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create currency</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — every field is editable from its detail panel, including its Medusa mapping.</p>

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
                <p className="desc">No currencies {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Symbol</th><th>Decimals</th><th>Status</th><th>Medusa</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      const matchStatus = matchStatusFor(row, linksById, medusaCatalogByCode, storeSupportedByCode);
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description}</td>
                            <td>{row.CurrencySymbol ?? '—'}</td>
                            <td>{row.Decimals ?? '—'}</td>
                            <td>{isArchived ? <span className="pill archived">archived</span> : <span className="pill">active</span>}</td>
                            <td><MatchPill status={matchStatus} /></td>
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
                <p className="placeholder">Select a currency from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                const link = linksById.get(row.Id);
                const matchStatus = matchStatusFor(row, linksById, medusaCatalogByCode, storeSupportedByCode);
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    <div className="row">
                      {FIELDS.map((f) => (
                        <div key={f.key}>
                          <label className={f.required ? '' : 'opt'}>{f.label}</label>
                          <FieldInput field={f} value={editForm[f.key] ?? ''} onChange={(v) => setEditForm((prev) => ({ ...prev, [f.key]: v }))} />
                        </div>
                      ))}
                    </div>
                    <div className="btn-row">
                      <button className="btn tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                      <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                    </div>

                    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 14 }}>
                      <p style={{ margin: 0, fontWeight: 600 }}>Medusa match</p>

                      {matchStatus.kind === 'no-match' && (
                        <p className="hint" style={{ color: '#b23b3b', marginTop: 4 }}>
                          ⚠ Medusa's built-in currency catalog has no entry for "{row.Code}" at all — Medusa's Admin API has no
                          way to add a brand-new currency code (medusa_currency_creation.md §5 item 5, no create/update/delete
                          endpoint exists). Pick a different existing Medusa currency below to map this to instead, or this
                          tcPOS currency cannot be represented in Medusa.
                        </p>
                      )}
                      {matchStatus.kind === 'match-not-linked' && (
                        <p className="hint" style={{ marginTop: 4 }}>
                          Matches Medusa's catalog ({matchStatus.catalogMatch?.code?.toUpperCase()} — {matchStatus.catalogMatch?.name}) but
                          NGCP hasn't recorded this mapping yet, and it isn't confirmed enabled on the Store.
                        </p>
                      )}
                      {matchStatus.kind === 'linked-not-enabled' && (
                        <p className="hint" style={{ marginTop: 4 }}>
                          Linked to Medusa currency <strong>{link.medusa_currency_code.toUpperCase()}</strong> in NGCP, but it isn't
                          enabled on the Store yet — checkout in that currency won't work until it is.
                        </p>
                      )}
                      {matchStatus.kind === 'linked-enabled' && (
                        <p className="hint" style={{ marginTop: 4 }}>
                          Linked to Medusa currency <strong>{link.medusa_currency_code.toUpperCase()}</strong>, enabled on the Store.
                        </p>
                      )}

                      <div className="row" style={{ marginTop: 4 }}>
                        <div>
                          <label>Medusa currency (required)</label>
                          <select value={editForm.MedusaCurrencyCode} onChange={(e) => setEditForm((f) => ({ ...f, MedusaCurrencyCode: e.target.value }))}>
                            <option value="">— select —</option>
                            {medusaCurrencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                          {editMedusaClashWarning && (
                            <p className="hint" style={{ marginTop: 4, color: '#8a6d1f' }}>⚠ {editMedusaClashWarning}</p>
                          )}
                        </div>
                        <div>
                          <label className="checkbox-line" style={{ marginTop: 22 }}>
                            <input type="checkbox" checked={editForm.MedusaIsDefault} onChange={(e) => setEditForm((f) => ({ ...f, MedusaIsDefault: e.target.checked }))} />
                            <span>Set as Store default</span>
                          </label>
                        </div>
                        <div>
                          <label className="checkbox-line" style={{ marginTop: 22 }}>
                            <input type="checkbox" checked={editForm.MedusaIsTaxInclusive} onChange={(e) => setEditForm((f) => ({ ...f, MedusaIsTaxInclusive: e.target.checked }))} />
                            <span>Tax-inclusive pricing</span>
                          </label>
                        </div>
                      </div>

                      <div className="btn-row" style={{ marginTop: 8 }}>
                        <button className="btn tiny" onClick={() => handleEnableInMedusa(row, editForm, setMedusaStatus)}>
                          Create in Medusa (enable on Store)
                        </button>
                        <button className="btn secondary tiny" onClick={() => handleSaveMappingOnly(row, editForm, setMedusaStatus)}>
                          Save mapping only
                        </button>
                        {link && (
                          <button className="btn muted tiny" onClick={() => handleForgetMapping(row, setMedusaStatus)}>
                            Forget mapping
                          </button>
                        )}
                      </div>
                      <p className="hint" style={{ marginTop: 4 }}>
                        "Create in Medusa" is really "enable this code on the Store's supported currencies" — Medusa has no
                        actual currency-create action, only a fixed built-in catalog. "Save mapping only" records the match
                        in NGCP without calling Medusa at all (e.g. if it's already enabled some other way). The default/
                        tax-inclusive checkboxes above always reflect what's currently live on the Store (not a value saved
                        in NGCP) — NGCP only ever stores the tcPOS↔Medusa code mapping itself. "Forget mapping" only forgets
                        the NGCP-side link — it never touches Medusa, so the code stays enabled on the Store exactly as it
                        was. A later "Create in Medusa"/"Save mapping only" just resumes tracking it.
                      </p>
                      {medusaStatus.text && <div style={{ marginTop: 6 }}><span className={`status-line ${medusaStatus.cls}`}>{medusaStatus.text}</span></div>}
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
