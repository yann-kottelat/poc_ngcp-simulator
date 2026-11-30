import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived, ngcpListCountryReference,
  ngcpListCurrencyReference, ngcpListRegionStateRequiredCountries,
  ngcpListLocationHapioLinks,
} from '../api.js';
// Same GST-management-country list RegionTaxesStep.jsx already uses — the only countries where
// tcPOS's manual documents RegionTaxes as functionally live at the till (see that file's own comment,
// and tcpos_region_location_shop_configuration.md §3). Still used below to gate the "Parent region"
// picker: nesting a state/province Region under a country Region for the till-side region-tax feature
// only earns its keep for these three, per the "keep Regions minimal" decision — everywhere else
// stays one flat Region per country. NOT used any more to gate the "State" field itself — see
// stateRequiredCountries below for why that's a different list. TIMEZONES is the same Windows-TZ-ID
// list HierarchyPage.jsx's Region panel already uses for the Region's own Timezone field (added here
// 2026-08-23 — see below). WINDOWS_TZ_TO_IANA (added 2026-08-25) is the Windows-zone-ID -> IANA lookup
// LocationsManagerPage.jsx uses to derive a Location's Hapio time zone from its Region — used here too,
// so THIS page can push a changed Timezone straight through to any attached Hapio Location the moment
// it's saved (see propagateTimezoneToHapio below).
import { GST_COUNTRY_CODES, TIMEZONES, WINDOWS_TZ_TO_IANA, STATE_OPTIONS_BY_COUNTRY } from '../constants.js';
// Factored out 2026-08-26 so components/RegionFieldsEditor.jsx (embedded in LocationsManagerPage.jsx's
// Location detail panel) can share the exact same option lists/currency-override component this page
// uses — see lib/regionFields.js's own header comment. This page's own handleSaveEdit/selectRow below
// are untouched (still build the save body / edit-form shape inline) — only these were switched over.
import {
  ROUNDING_OPTIONS, VAT_FREE_OPTIONS, DATE_FORMAT_OPTIONS, TIME_FORMAT_OPTIONS, DISPLAY_CURRENCY_OPTIONS,
  CURRENCY_OVERRIDE_FIELDS, num, str, currencyOverrideSnapshot,
} from '../lib/regionFields.js';
import RegionCurrencyFields from '../components/RegionCurrencyFields.jsx';
import RegionTaxTab from '../components/RegionTaxTab.jsx';

// Same list-then-select shape as Visibility Criteria/Shop Owners/Shop Types
// (`.split-layout` — compact list on the left, one row's detail panel on
// the right), replacing the old generic-`ReferenceDataManager` inline-edit
// version. Field set is unchanged from that version — a lighter set than
// RegionStep.jsx's full wizard form (Code/Description/Country/rounding
// options only; Currency linking still happens through the wizard/Quick
// Create, which already has one gathered by that point).
//
// New here: Kumo's `Regions` record has a self-referencing `OwnerRegionId`
// FK (kumo_api_reference_full.md — nullable, "FK → Regions") that lets one
// Region nest under another (RegionStep.jsx's own "Belongs to region
// (parent)" field uses the same one). Per instruction, this page surfaces
// that hierarchy two ways: the detail panel lets the selected Region's
// parent be reassigned directly (an editable "Parent region" picker —
// REVISED 2026-08-27, per explicit instruction ("make sure I can set the
// parent region (tcPOS)"): this used to be a read-only line, out of scope
// for editing here, same as Currency; now it's a real `<select>`, gated
// only against creating a cycle — see getDescendantIds/handleSaveEdit), and
// the list itself has a List/Tree toggle — Tree renders every visible
// Region nested under its OwnerRegionId, purely for browsing (no Archive/
// Delete inline on tree nodes; switch to List for those). Clicking a tree
// node opens the exact same detail panel a list row would.
//
// REMOVED (2026-08-23): this page used to also carry a per-Region "Create in
// Medusa" fan-out feature (flag + Medusa Region/TaxRegion creation, tracked
// in an NGCP-only ledger since tcPOS has no field for it). Removed entirely
// per explicit instruction — this page now only manages the tcPOS Region
// itself. The ledger endpoints (ngcpListRegionMedusaLinks etc.) and the
// Medusa fan-out route are left in the backend, unused by any page now.
const REGIONS_PATH = '/api/erp/1.0/Regions';
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
// Only fetched by propagateTimezoneToHapio below, when a Region's own Timezone actually changes on
// Save — this page otherwise has nothing to do with tcPOS Locations at all.
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
// Same entity HierarchyPage.jsx's Region panel already reads for its "Keyboard layout" picker — the
// `Keyboardlayout2Id` FK on Regions points here even though Kumo's own reference doc doesn't annotate
// it as an FK.
const KEYBOARD_LAYOUTS_PATH = '/api/erp/1.0/KeyboardLayouts2';

const FIELDS = [
  { key: 'Code', label: 'Code', placeholder: 'DE', maxLength: 20 },
  { key: 'Description', label: 'Description', placeholder: 'Germany', maxLength: 40 },
];
// ROUNDING_OPTIONS / VAT_FREE_OPTIONS / DATE_FORMAT_OPTIONS / TIME_FORMAT_OPTIONS /
// DISPLAY_CURRENCY_OPTIONS / CURRENCY_OVERRIDE_FIELDS / num / str / currencyOverrideSnapshot now come
// from ../lib/regionFields.js (factored out 2026-08-26 — see that file's header comment and the import
// above); this page's own use of them is unchanged from before the move.

// This page has exactly one Currency field (CurrencyId, the tcPOS Region's own field). Its option
// list is restricted to tcPOS Currencies that have a confirmed Medusa match — not because this page
// fans out to Medusa itself (it no longer does, see the module comment above), but so a Region's
// Currency can never drift out of sync with what the rest of NGCP (tcPOS + Medusa together) actually
// supports. The match comes from CurrencyReferenceManagerPage.jsx's own `ngcp_currency_reference`
// table (#/manage/currency-reference) — its TcposCurrencyId/MedusaCode columns, populated once a
// currency is available in BOTH systems (see currencyReference/matchedByTcposId below).

// `countryReference` is this app's own pre-populated Country reference table
// (#/manage/countries — see CountryReferenceManagerPage.jsx), not the old
// hardcoded COUNTRIES array in constants.js. Keyed by the *unpadded* numeric
// string (Number(...) round-tripped through String) since `row.Country`
// comes back from Kumo as a plain int (e.g. 40, not "040").
function countryLabel(countryReference, code) {
  if (code === null || code === undefined || code === '') return '—';
  const match = countryReference.find((c) => String(Number(c.NumericCode)) === String(code));
  return match ? `${code} — ${match.Name}` : String(code);
}

// Same "look it up by Id, fall back to something sane if not found" shape as regionLabel below.
// `currencies` is this page's own `currencies` state (the full tcPOS Currency list, fetched
// regardless of Medusa-match status — see that state's own comment) — deliberately NOT restricted
// to matchedCurrencyOptions here, since a Region saved before a currency lost its Medusa match (or
// from data outside this app) should still show something recognizable in the list rather than "—".
function currencyLabel(currencies, currencyId) {
  if (currencyId === null || currencyId === undefined || currencyId === '') return 'Default';
  const match = (currencies || []).find((c) => String(c.Id) === String(currencyId));
  return match ? `${match.Code} — ${match.Description}` : `#${currencyId}`;
}

// Added 2026-08-27, per explicit instruction ("make sure I can set the parent region (tcPOS)" in Manage
// Regions): every descendant of `rootId` (children, grandchildren, etc.), computed from the same
// OwnerRegionId edges groupByParent below reads. Used purely to keep the edit panel's new Parent-region
// picker from offering a choice that would create a cycle (a Region can't become its own descendant's
// child) — Kumo's own API has no documented guard against this, so it's enforced client-side here instead.
function getDescendantIds(items, rootId) {
  const byOwner = new Map();
  for (const it of items) {
    if (it.OwnerRegionId == null) continue;
    if (!byOwner.has(it.OwnerRegionId)) byOwner.set(it.OwnerRegionId, []);
    byOwner.get(it.OwnerRegionId).push(it.Id);
  }
  const result = new Set();
  const stack = [rootId];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const childId of byOwner.get(current) || []) {
      if (!result.has(childId)) { result.add(childId); stack.push(childId); }
    }
  }
  return result;
}

// Groups a flat Region list by OwnerRegionId — a Region whose parent isn't
// in the currently visible set (archived-and-hidden, or genuinely absent)
// becomes a root itself rather than silently disappearing.
function groupByParent(items) {
  const ids = new Set(items.map((it) => it.Id));
  const byParent = new Map();
  for (const it of items) {
    const parent = it.OwnerRegionId != null && ids.has(it.OwnerRegionId) ? it.OwnerRegionId : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(it);
  }
  for (const list of byParent.values()) list.sort((a, b) => String(a.Code).localeCompare(String(b.Code)));
  return byParent;
}

// LockableOverrideField and RegionCurrencyFields moved to ../components/RegionCurrencyFields.jsx
// (2026-08-26 — see that file's header comment) so LocationsManagerPage.jsx's embedded
// RegionFieldsEditor can reuse the exact same Currency-overrides UI. Imported above.

// Shared by the create form and the edit panel below — a named-state dropdown (from
// STATE_OPTIONS_BY_COUNTRY, constants.js) for the four countries that list actually covers, paired with
// the original raw-number input rather than replacing it. Both controls write the exact same value
// (`onChange`), so picking a name fills the number and the number stays freely hand-editable too — same
// "offer a guess, never enforce it" lesson TillsManagerPage.jsx's "Till type" field learned the hard way
// (a plain guessed-value dropdown with no escape hatch actively blocked a real value once). If the
// current value doesn't match any option in the list (a custom value, or the guessed numbering turns out
// wrong for this deployment), a synthetic option is added so it still shows up selected rather than
// appearing blank — same defensive pattern ShopOrderAndDeliveryTab.jsx's Default Virtual Till fix used.
function StateField({ country, value, onChange }) {
  const options = STATE_OPTIONS_BY_COUNTRY[country];
  const hasCurrentOption = value === '' || (options || []).some(([v]) => String(v) === value);
  return (
    <>
      {options && (
        <select value={hasCurrentOption ? value : '__unknown__'} onChange={(e) => { if (e.target.value !== '__unknown__') onChange(e.target.value); }}>
          <option value="">— None / not set —</option>
          {options.map(([v, code, name]) => <option key={v} value={v}>{code} — {name}</option>)}
          {!hasCurrentOption && <option value="__unknown__">Current value: {value} (not in the guessed list — see hint below)</option>}
        </select>
      )}
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={options ? 'or type the raw number directly' : 'e.g. California\'s code'}
        style={options ? { marginTop: 6 } : undefined}
      />
    </>
  );
}


export default function RegionsManagerPage({ proxyCall, kumoSignedIn, engineCallCtx, engineConfigured }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  // Loaded independently of Kumo sign-in — this table lives entirely in
  // this app's own backend, never Kumo (see the module comment above).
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

  // Which countries actually need the `State` field — backed by ngcp_region_state_required_countries,
  // seeded from the real TCPOS.net_UserManual_V8.2.1.pdf (p.1221)'s own closed list (France, USA,
  // Canada, Brazil). Deliberately a separate fetch/list from GST_COUNTRY_CODES — see this file's
  // header comment for why those two lists differ (RegionTaxes vs. the State field itself).
  const [stateRequiredCountries, setStateRequiredCountries] = useState([]);
  const stateRequiredCountryCodes = useMemo(
    () => new Set(stateRequiredCountries.map((c) => String(Number(c.NumericCode)))),
    [stateRequiredCountries]
  );
  useEffect(() => {
    ngcpListRegionStateRequiredCountries().then((result) => { if (Array.isArray(result)) setStateRequiredCountries(result); });
  }, []);

  // tcPOS Currencies — needed here for the first time on this page (its
  // simplified form previously left Currency out entirely, assuming the
  // wizard/Quick Create had already set it). This is the tcPOS Region's own
  // `CurrencyId` field, independent of Medusa — always available regardless
  // of whether "Create in Medusa" is ticked at all.
  const [currencies, setCurrencies] = useState([]);

  // The tcPOS-Currency-Id ↔ Medusa-code correlation, sourced from
  // CurrencyReferenceManagerPage.jsx's own `ngcp_currency_reference` table. Only rows genuinely
  // available in BOTH systems have both TcposCurrencyId and MedusaCode set, so filtering on that is
  // exactly "confirmed Medusa match" — this is the only source used to decide which tcPOS Currencies
  // are eligible to appear in this page's Currency field at all.
  const [currencyReference, setCurrencyReference] = useState([]);
  const matchedByTcposId = useMemo(() => {
    const m = new Map();
    for (const c of currencyReference) if (c.TcposCurrencyId != null && c.MedusaCode) m.set(c.TcposCurrencyId, c);
    return m;
  }, [currencyReference]);
  async function reloadCurrencyReference() {
    const result = await ngcpListCurrencyReference();
    if (Array.isArray(result)) setCurrencyReference(result);
  }

  // Only the tcPOS Currencies that have a confirmed Medusa match — this is the ONLY option list for
  // the single Currency field, so a Region's Currency can never drift out of sync with what's
  // actually available across NGCP as a whole (tcPOS AND Medusa both). Everything else (a currency
  // that exists in tcPOS but has no match yet) is simply not offered here at all; it has to be made
  // available in both systems from Currencies — reference list (#/manage/currency-reference) first.
  // Sorted by Code so the list (and, crucially, "the first entry") is deterministic — RegionCurrencyFields
  // below auto-picks this list's first entry as the Currency's default whenever a Region has none set,
  // since "None" is no longer offered as a choice at all (see that component's own comment).
  const matchedCurrencyOptions = useMemo(
    () => currencies
      .filter((c) => matchedByTcposId.has(c.Id))
      .map((c) => {
        const match = matchedByTcposId.get(c.Id);
        return [String(c.Id), `${c.Code} — ${c.Description} (Id ${c.Id}) → Medusa ${match.MedusaCode.toUpperCase()}`];
      })
      .sort((a, b) => a[1].localeCompare(b[1])),
    [currencies, matchedByTcposId]
  );

  // Backs the "Keyboard layout" picker (tucked into Advanced, below) — same tcPOS entity and
  // reasoning as HierarchyPage.jsx's own Region panel (see KEYBOARD_LAYOUTS_PATH above).
  const [keyboardLayouts, setKeyboardLayouts] = useState([]);
  const keyboardLayoutOptions = useMemo(
    () => keyboardLayouts.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((k) => [String(k.Id), k.Description ? `${k.Code} — ${k.Description}` : k.Code]),
    [keyboardLayouts]
  );
  async function loadKeyboardLayouts() {
    if (!kumoSignedIn) { setKeyboardLayouts([]); return; }
    const result = await fetchKumoEntities(proxyCall, KEYBOARD_LAYOUTS_PATH);
    if (result.ok && Array.isArray(result.data)) setKeyboardLayouts(result.data);
  }

  const BLANK_CREATE_FORM = {
    Code: '', Description: '', Country: '', State: '', OwnerRegionId: '', RoundingMethod: '1', PayRoundingMethod: '1', PayDiffArticleVatMode: '1',
    CurrencyId: '', Timezone: '', DateFormat: '', DateSeparator: '.', TimeFormat: '', TimeSeparator: ':', Keyboardlayout2Id: '',
    RoundFactor: '', NumDecimals: '', OptionalDecimals: '', DecimalSeparator: '', ThousandSeparator: '', LocalCurrencySymbol: '',
    DisplayCurrencySymbol: '', CurrencyRatioNumerator: '', CurrencyRatioDenumerator: '',
  };
  const [createForm, setCreateForm] = useState(BLANK_CREATE_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  // Bumped on every successful create so <RegionCurrencyFields>'s `key` below changes, remounting it
  // with a fresh (empty) override-highlight snapshot rather than carrying over the just-created
  // region's Currency/overrides state into the next blank form.
  const [createFormGen, setCreateFormGen] = useState(0);

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadTokenRef = useRef(0);

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.regions || []));
  }

  // Returns the freshly fetched array (or null) so handleCreate can resolve the real Id Kumo
  // assigned without relying on `items` state, which is still stale inside the same async function
  // even after `await loadItems()` resolves — same reasoning as CurrenciesManagerPage.jsx.
  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return null; }
    const myToken = ++loadTokenRef.current;
    setListStatus({ text: 'Loading Regions…', cls: '' });
    const result = await fetchKumoEntities(proxyCall, REGIONS_PATH);
    if (myToken !== loadTokenRef.current) return null;
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
      return result.data;
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Regions — see Activity log.', cls: 'err' });
      return null;
    }
  }

  async function loadCurrencies() {
    if (!kumoSignedIn) { setCurrencies([]); return; }
    const result = await fetchKumoEntities(proxyCall, CURRENCIES_PATH);
    if (result.ok && Array.isArray(result.data)) setCurrencies(result.data);
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    loadCurrencies();
    loadKeyboardLayouts();
    reloadCurrencyReference();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  async function handleCreate() {
    if (!createForm.Code || !createForm.Description) {
      setCreateStatus({ text: 'Code and Description required.', cls: 'err' });
      return;
    }
    const body = {
      Code: createForm.Code,
      Description: createForm.Description,
      RoundingMethod: Number(createForm.RoundingMethod),
      PayRoundingMethod: Number(createForm.PayRoundingMethod),
      PayDiffArticleVatMode: Number(createForm.PayDiffArticleVatMode),
    };
    if (createForm.Country !== '') body.Country = Number(createForm.Country);
    // Sub-national code — per tcpos_region_creation.md, only meaningful for a handful of countries
    // (e.g. US state-level Regions); left unset (tcPOS then treats it as None) everywhere else, same
    // null/-1(Default)/value sentinel convention as Country itself.
    if (createForm.State !== '') body.State = Number(createForm.State);
    if (createForm.CurrencyId !== '') body.CurrencyId = Number(createForm.CurrencyId);
    // Only ever sent for a GST-management country (the picker below is hidden for every other
    // country, and clears itself whenever Country changes) — everywhere else a Region stays top-level,
    // per the "keep Regions minimal" decision.
    if (createForm.OwnerRegionId !== '') body.OwnerRegionId = Number(createForm.OwnerRegionId);
    // The rest of the Region fields the Hierarchy tab's Region panel also exposes — same
    // omit-if-blank-on-create pattern that panel's own createRegion() uses.
    if (createForm.Timezone !== '') body.Timezone = createForm.Timezone;
    { const v = num(createForm.DateFormat); if (v !== undefined) body.DateFormat = v; }
    { const v = str(createForm.DateSeparator); if (v !== undefined) body.DateSeparator = v; }
    { const v = num(createForm.TimeFormat); if (v !== undefined) body.TimeFormat = v; }
    { const v = str(createForm.TimeSeparator); if (v !== undefined) body.TimeSeparator = v; }
    { const v = num(createForm.Keyboardlayout2Id); if (v !== undefined) body.Keyboardlayout2Id = v; }
    { const v = num(createForm.RoundFactor); if (v !== undefined) body.RoundFactor = v; }
    { const v = num(createForm.NumDecimals); if (v !== undefined) body.NumDecimals = v; }
    { const v = num(createForm.OptionalDecimals); if (v !== undefined) body.OptionalDecimals = v; }
    { const v = str(createForm.DecimalSeparator); if (v !== undefined) body.DecimalSeparator = v; }
    { const v = str(createForm.ThousandSeparator); if (v !== undefined) body.ThousandSeparator = v; }
    { const v = str(createForm.LocalCurrencySymbol); if (v !== undefined) body.LocalCurrencySymbol = v; }
    { const v = num(createForm.DisplayCurrencySymbol); if (v !== undefined) body.DisplayCurrencySymbol = v; }
    { const v = num(createForm.CurrencyRatioNumerator); if (v !== undefined) body.CurrencyRatioNumerator = v; }
    { const v = num(createForm.CurrencyRatioDenumerator); if (v !== undefined) body.CurrencyRatioDenumerator = v; }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, REGIONS_PATH, body);
    if (result.ok) {
      // Real incident found in CurrenciesManagerPage.jsx (same shape here): Kumo's own POST response
      // doesn't reliably include the server-assigned `Id`, and the optimistic
      // `setItems([...prev, result.data])` this used to do would insert that possibly-Id-less row
      // straight into the visible list. A real reload (like every other page already does) plus
      // resolving the actual row by Code (the natural key just submitted) from that fresh list is
      // the reliable way to get the real Id.
      const freshItems = await loadItems();
      const createdRow = (result.data && result.data.Id != null)
        ? result.data
        : (freshItems || []).find((it) => it.Code === body.Code) || result.data;

      if (createdRow?.Id == null) {
        setCreateStatus({
          text: `⚠ Created in tcPOS, but couldn't determine its Id from the response or the reloaded list (Code "${body.Code}" not found) — open it manually below once "Refresh list" shows it.`,
          cls: 'err',
        });
      } else {
        setCreateStatus({ text: `✔ Created — Id ${createdRow.Id}. Opened below.`, cls: 'ok' });
        selectRow(createdRow);
      }
      setCreateForm(BLANK_CREATE_FORM);
      setCreateFormGen((g) => g + 1);
    } else {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm({
        Code: row.Code ?? '',
        Description: row.Description ?? '',
        Country: row.Country != null ? String(row.Country) : '',
        State: row.State != null ? String(row.State) : '',
        // Added 2026-08-27, per explicit instruction ("make sure I can set the parent region (tcPOS)") —
        // was omitted from this edit form entirely before, leaving the detail panel's own "Parent region"
        // line read-only. See the picker itself, and handleSaveEdit below, for the write side of this.
        OwnerRegionId: row.OwnerRegionId != null ? String(row.OwnerRegionId) : '',
        RoundingMethod: row.RoundingMethod != null ? String(row.RoundingMethod) : '1',
        PayRoundingMethod: row.PayRoundingMethod != null ? String(row.PayRoundingMethod) : '1',
        PayDiffArticleVatMode: row.PayDiffArticleVatMode != null ? String(row.PayDiffArticleVatMode) : '1',
        CurrencyId: row.CurrencyId != null ? String(row.CurrencyId) : '',
        // The rest of the Region fields the Hierarchy tab's Region panel also exposes.
        Timezone: row.Timezone ?? '',
        DateFormat: row.DateFormat != null ? String(row.DateFormat) : '',
        DateSeparator: row.DateSeparator ?? '.',
        TimeFormat: row.TimeFormat != null ? String(row.TimeFormat) : '',
        TimeSeparator: row.TimeSeparator ?? ':',
        Keyboardlayout2Id: row.Keyboardlayout2Id != null ? String(row.Keyboardlayout2Id) : '',
        RoundFactor: row.RoundFactor != null ? String(row.RoundFactor) : '',
        NumDecimals: row.NumDecimals != null ? String(row.NumDecimals) : '',
        OptionalDecimals: row.OptionalDecimals != null ? String(row.OptionalDecimals) : '',
        DecimalSeparator: row.DecimalSeparator ?? '',
        ThousandSeparator: row.ThousandSeparator ?? '',
        LocalCurrencySymbol: row.LocalCurrencySymbol ?? '',
        DisplayCurrencySymbol: row.DisplayCurrencySymbol != null ? String(row.DisplayCurrencySymbol) : '',
        CurrencyRatioNumerator: row.CurrencyRatioNumerator != null ? String(row.CurrencyRatioNumerator) : '',
        CurrencyRatioDenumerator: row.CurrencyRatioDenumerator != null ? String(row.CurrencyRatioDenumerator) : '',
      });
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  // A Location's Hapio time zone is DERIVED entirely from its own Region's Timezone (never a
  // user-editable value on the Location side — see LocationsManagerPage.jsx's suggestedHapioTimeZone/
  // WINDOWS_TZ_TO_IANA), so the moment a Region's Timezone actually changes, every Hapio Location
  // attached via a tcPOS Location under this Region needs to be told, too — otherwise Hapio would keep
  // computing availability against a now-stale zone. Added 2026-08-25 per explicit instruction
  // ("timezone IANA is also not editable, it flows automatically from the region... Make sure that if
  // the region timezone is changed, it is flowing to hapio if there is an Hapio location attached").
  // Called unconditionally from handleSaveEdit below whenever Timezone actually changed — no separate
  // confirmation step, since "make sure it flows" describes a guarantee, not an opt-in. Returns null
  // when there's nothing to report (Hapio not configured, no child Locations, or none of them linked to
  // a Hapio Location yet) so handleSaveEdit's own "✔ Saved" message stays unchanged in that case.
  async function propagateTimezoneToHapio(regionId, newWindowsTimezone) {
    if (!engineConfigured) return null;

    // Same fallback LocationsManagerPage.jsx's suggestedHapioTimeZone uses for a Region with no
    // recognized Timezone — a Location under this Region still needs SOME IANA zone, so an unset/
    // unrecognized Region Timezone still propagates Europe/Zurich rather than nothing.
    const newIana = (newWindowsTimezone && WINDOWS_TZ_TO_IANA[newWindowsTimezone]) || 'Europe/Zurich';

    const locResult = await fetchKumoEntities(proxyCall, LOCATIONS_PATH);
    if (!locResult.ok || !Array.isArray(locResult.data)) {
      return { text: '⚠ Could not look up Locations under this Region — Hapio time zones were NOT propagated; retry from the Locations page if needed.', cls: 'err' };
    }
    const childLocationIds = new Set(
      locResult.data.filter((l) => String(l.RegionId) === String(regionId)).map((l) => l.Id)
    );
    if (childLocationIds.size === 0) return null;

    const hapioLinks = await ngcpListLocationHapioLinks();
    const linkedLocations = (Array.isArray(hapioLinks) ? hapioLinks : []).filter((l) => childLocationIds.has(l.kumo_location_id));
    if (linkedLocations.length === 0) return null;

    let okCount = 0;
    let failCount = 0;
    for (const link of linkedLocations) {
      const result = await engineCallCtx('PATCH', `/lounges/${link.hapio_location_id}`, { time_zone: newIana });
      if (result.ok) okCount += 1; else failCount += 1;
    }
    if (failCount === 0) {
      return { text: `✔ Propagated the new time zone (${newIana}) to ${okCount} Hapio Location${okCount === 1 ? '' : 's'}.`, cls: 'ok' };
    }
    return { text: `⚠ Propagated the new time zone to ${okCount} Hapio Location(s), but ${failCount} failed — see Activity log.`, cls: 'err' };
  }

  async function handleSaveEdit(row) {
    const body = {
      Code: editForm.Code,
      Description: editForm.Description,
      Country: editForm.Country === '' ? null : Number(editForm.Country),
      State: editForm.State === '' ? null : Number(editForm.State),
      // Added 2026-08-27 — see selectRow's own comment above for why this is here now.
      OwnerRegionId: editForm.OwnerRegionId === '' ? null : Number(editForm.OwnerRegionId),
      RoundingMethod: Number(editForm.RoundingMethod),
      PayRoundingMethod: Number(editForm.PayRoundingMethod),
      PayDiffArticleVatMode: Number(editForm.PayDiffArticleVatMode),
      CurrencyId: editForm.CurrencyId === '' ? null : Number(editForm.CurrencyId),
      // The rest of the Region fields the Hierarchy tab's Region panel also exposes — explicitly sent
      // as `null` when blanked (not omitted), same reasoning as that panel's own saveRegion(): the
      // GET-then-merge-then-PUT this app's updateKumoEntity does would otherwise leave a previously-
      // set value untouched forever once it's in the record.
      Timezone: editForm.Timezone === '' ? null : editForm.Timezone,
      DateFormat: editForm.DateFormat === '' ? null : Number(editForm.DateFormat),
      DateSeparator: editForm.DateSeparator === '' ? null : editForm.DateSeparator,
      TimeFormat: editForm.TimeFormat === '' ? null : Number(editForm.TimeFormat),
      TimeSeparator: editForm.TimeSeparator === '' ? null : editForm.TimeSeparator,
      Keyboardlayout2Id: editForm.Keyboardlayout2Id === '' ? null : Number(editForm.Keyboardlayout2Id),
      RoundFactor: editForm.RoundFactor === '' ? null : Number(editForm.RoundFactor),
      NumDecimals: editForm.NumDecimals === '' ? null : Number(editForm.NumDecimals),
      OptionalDecimals: editForm.OptionalDecimals === '' ? null : Number(editForm.OptionalDecimals),
      DecimalSeparator: editForm.DecimalSeparator === '' ? null : editForm.DecimalSeparator,
      ThousandSeparator: editForm.ThousandSeparator === '' ? null : editForm.ThousandSeparator,
      LocalCurrencySymbol: editForm.LocalCurrencySymbol === '' ? null : editForm.LocalCurrencySymbol,
      DisplayCurrencySymbol: editForm.DisplayCurrencySymbol === '' ? null : Number(editForm.DisplayCurrencySymbol),
      CurrencyRatioNumerator: editForm.CurrencyRatioNumerator === '' ? null : Number(editForm.CurrencyRatioNumerator),
      CurrencyRatioDenumerator: editForm.CurrencyRatioDenumerator === '' ? null : Number(editForm.CurrencyRatioDenumerator),
    };
    const timezoneChanged = (row.Timezone ?? null) !== (body.Timezone ?? null);
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, REGIONS_PATH, row.Id, body);
    if (!result.ok) {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
    let messageText = '✔ Saved';
    let messageCls = 'ok';
    if (timezoneChanged) {
      const propagation = await propagateTimezoneToHapio(row.Id, body.Timezone);
      if (propagation) {
        messageText = `${messageText} ${propagation.text}`;
        if (propagation.cls === 'err') messageCls = 'err';
      }
    }
    setSaveStatus({ text: messageText, cls: messageCls });
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('region', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Region ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, REGIONS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced (a Location, a child Region, or another entity using it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    loadTokenRef.current += 1;
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('region', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
    setRowStatus((prev) => ({
      ...prev,
      [key]: { text: '✔ Deleted in tcPOS.', cls: 'ok' },
    }));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  const byParent = groupByParent(visibleItems);

  // "Keep Regions minimal" guidance (2026-08-23) — surfaced here, not enforced: existing top-level
  // (parentless) Regions already recorded for whatever Country is selected in the create form. Used
  // both for the "this country already has a flat Region" nudge and, restricted further to
  // GST-management countries, as the option list for the new Parent-region picker below (a
  // state/province Region has to nest under ITS OWN country's top-level Region, not any other one).
  const topLevelForSelectedCountry = createForm.Country === ''
    ? []
    : (byParent.get(null) || []).filter((it) => it.Country != null && String(Number(it.Country)) === createForm.Country);

  return (
    <div className="card">
      <h2>Regions — manage</h2>
      <p className="desc">
        Every Region (country or sub-region) in your tcPOS deployment — create, edit, archive (hide from
        this app's own comboboxes only) or delete (a real DELETE against tcPOS; will fail if Locations or
        child Regions still reference it). Click a row in the list (or a node in the Tree view) to open it
        and manage its details.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Regions.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new region:</p>
          <div className="row">
            {FIELDS.map((f) => (
              <div key={f.key}>
                <label>{f.label}</label>
                <input type="text" maxLength={f.maxLength} placeholder={f.placeholder} value={createForm[f.key]} onChange={(e) => setCreateForm((prev) => ({ ...prev, [f.key]: e.target.value }))} />
              </div>
            ))}
            <div>
              <label className="opt">Country</label>
              <select
                value={createForm.Country}
                onChange={(e) => setCreateForm((f) => ({ ...f, Country: e.target.value, OwnerRegionId: '' }))}
              >
                <option value="">None</option>
                {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>

          {createForm.Country !== '' && topLevelForSelectedCountry.length > 0 && (
            <p className="hint" style={{ marginTop: 8 }}>
              ℹ This country already has {topLevelForSelectedCountry.length === 1 ? 'a top-level Region' : `${topLevelForSelectedCountry.length} top-level Regions`}
              {' '}({topLevelForSelectedCountry.map((r) => r.Code).join(', ')}). Per the "keep Regions minimal" decision, most countries should stay a
              single flat Region — only create a second top-level Region here if there's a real, specific reason to.
              {GST_COUNTRY_CODES.includes(createForm.Country) && ' Otherwise use "Parent region" below to add a state/province under the existing one.'}
            </p>
          )}

          {createForm.Country !== '' && (GST_COUNTRY_CODES.includes(createForm.Country) || stateRequiredCountryCodes.has(createForm.Country)) && (
            <div className="row" style={{ marginTop: 8 }}>
              {GST_COUNTRY_CODES.includes(createForm.Country) && (
                <div>
                  <label className="opt">Parent region (state/province)</label>
                  <select
                    value={createForm.OwnerRegionId}
                    onChange={(e) => setCreateForm((f) => ({ ...f, OwnerRegionId: e.target.value }))}
                  >
                    <option value="">None — this is the top-level country Region</option>
                    {topLevelForSelectedCountry.map((r) => (
                      <option key={r.Id} value={r.Id}>{r.Code} — {r.Description} (Id {r.Id})</option>
                    ))}
                  </select>
                  <p className="hint" style={{ marginTop: 2 }}>
                    tcPOS's manual documents region-based tax (RegionTaxes) as functionally live at the till only
                    for GST-management countries — United States, Canada, Singapore. That's the one place a
                    state/province-level parent-child split actually changes what tax gets charged, which is why
                    this picker only appears here. Everywhere else, leave Regions flat (one per country) and rely
                    on the Article's own VAT fields instead (tcpos_region_location_shop_configuration.md §3).
                    <br />
                    ⚠ <strong>Unconfirmed / conflicting sources:</strong> the live tcPOS database's own column
                    comment on the `region_taxes` table reads "Used only in US" — it doesn't mention Canada or
                    Singapore at all, contradicting the manual's three-country claim above. Treat Canada/Singapore
                    support for this feature as unverified until confirmed against a live system or Zucchetti
                    support; United States is confirmed by both sources.
                    {topLevelForSelectedCountry.length === 0 && ' No top-level Region exists yet for this country — create that one first (leave this "None"), then come back to add a state/province beneath it.'}
                  </p>
                </div>
              )}
              {stateRequiredCountryCodes.has(createForm.Country) && (
                <div>
                  <label className="opt">State (sub-national code)</label>
                  <StateField country={createForm.Country} value={createForm.State} onChange={(v) => setCreateForm((f) => ({ ...f, State: v }))} />
                  <p className="hint" style={{ marginTop: 2 }}>
                    This Region's own `State` field — a plain numeric sub-national code, same null/-1(Default)
                    sentinel convention as Country. tcPOS has never published a lookup table mapping a raw
                    integer to a state name, but the User Manual (v8.2.1, p.1221) does publish the actual named
                    list the real Admin combo offers for these four countries — the dropdown above lists those
                    names, with each option's number being a GUESS (its 1-based position in the manual's own
                    order) — not confirmed against a live save. Type the raw number directly instead if you
                    already know the correct one, or if a saved value doesn't match what you picked.
                    <br />
                    ⚠ <strong>Unconfirmed / conflicting sources:</strong> the live tcPOS database's own column
                    comment on `regions.state` reads "Available in US only" — it doesn't mention France, Canada,
                    or Brazil at all, contradicting the manual's four-country claim above. Treat France/Canada/
                    Brazil as unverified until confirmed against a live system or Zucchetti support; United
                    States is confirmed by both sources. Separately, the same DB schema flags the near-identical
                    `country`/`state` columns on `article_vat_overrides` as "Obsolete, replaced by region_id" —
                    the Region hierarchy (OwnerRegionId) looks to be tcPOS's actual current mechanism for this,
                    with raw State values being legacy. Set it on the state/province-level
                    Region itself (e.g. the "US-CA" node sets both OwnerRegionId = the US Region and State =
                    California's code), not on the top-level country Region.
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label>Rounding method</label>
              <select value={createForm.RoundingMethod} onChange={(e) => setCreateForm((f) => ({ ...f, RoundingMethod: e.target.value }))}>
                {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label>Payment rounding</label>
              <select value={createForm.PayRoundingMethod} onChange={(e) => setCreateForm((f) => ({ ...f, PayRoundingMethod: e.target.value }))}>
                {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label>VAT Free Article</label>
              <select value={createForm.PayDiffArticleVatMode} onChange={(e) => setCreateForm((f) => ({ ...f, PayDiffArticleVatMode: e.target.value }))}>
                {VAT_FREE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label className="opt">Date format</label>
              <select value={createForm.DateFormat} onChange={(e) => setCreateForm((f) => ({ ...f, DateFormat: e.target.value }))}>
                <option value="">Default</option>
                {DATE_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div><label className="opt">Date separator</label><input type="text" maxLength={1} value={createForm.DateSeparator} onChange={(e) => setCreateForm((f) => ({ ...f, DateSeparator: e.target.value }))} /></div>
            <div>
              <label className="opt">Time format</label>
              <select value={createForm.TimeFormat} onChange={(e) => setCreateForm((f) => ({ ...f, TimeFormat: e.target.value }))}>
                <option value="">Default</option>
                {TIME_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div><label className="opt">Time separator</label><input type="text" maxLength={1} value={createForm.TimeSeparator} onChange={(e) => setCreateForm((f) => ({ ...f, TimeSeparator: e.target.value }))} /></div>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <div>
              <label className="opt">Time zone</label>
              <select value={createForm.Timezone} onChange={(e) => setCreateForm((f) => ({ ...f, Timezone: e.target.value }))}>
                <option value="">Current operating system time zone</option>
                {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>

          <RegionCurrencyFields
            key={createFormGen}
            form={createForm}
            setForm={setCreateForm}
            currencies={currencies}
            matchedCurrencyOptions={matchedCurrencyOptions}
            initialCurrencyId={null}
          />

          <RegionTaxTab
            proxyCall={proxyCall}
            regionId={null}
            country={createForm.Country}
            countryReference={countryReference}
          />

          <details className="advanced" style={{ marginTop: 12 }}>
            <summary>Advanced (rarely needed): keyboard layout</summary>
            <div className="row">
              <div>
                <label className="opt">Keyboard layout</label>
                <select value={createForm.Keyboardlayout2Id} onChange={(e) => setCreateForm((f) => ({ ...f, Keyboardlayout2Id: e.target.value }))}>
                  <option value="">None</option>
                  {keyboardLayoutOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
            </div>
          </details>

          <div className="btn-row" style={{ marginTop: 14 }}>
            <button className="btn" onClick={handleCreate}>Create region</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row (List view) or a node (Tree view) below to open it — its fields and its resolved parent region.</p>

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
                <p className="desc">No regions {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Country</th><th>State</th><th>Currency</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description}</td>
                            <td>{countryLabel(countryReference, row.Country)}</td>
                            <td>{row.State ?? '—'}</td>
                            <td>{currencyLabel(currencies, row.CurrencyId)}</td>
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
                <p className="placeholder">Select a region from the list or tree to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                // Added 2026-08-27 — the parent-region picker's own option list: every visible Region
                // except this one and any of its own descendants (see getDescendantIds's own comment for
                // why — picking a descendant as your own parent would create a cycle).
                const excludedIds = getDescendantIds(visibleItems, row.Id);
                excludedIds.add(row.Id);
                const parentOptions = visibleItems.filter((it) => !excludedIds.has(it.Id));
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => setSelectedId(null)}>Close</button>
                    </h3>
                    <div className="row">
                      <div>
                        <label>Code</label>
                        <input type="text" maxLength={20} value={editForm.Code} onChange={(e) => setEditForm((f) => ({ ...f, Code: e.target.value }))} />
                      </div>
                      <div>
                        <label>Description</label>
                        <input type="text" maxLength={40} value={editForm.Description} onChange={(e) => setEditForm((f) => ({ ...f, Description: e.target.value }))} />
                      </div>
                      <div>
                        <label className="opt">Country</label>
                        <select value={editForm.Country} onChange={(e) => setEditForm((f) => ({ ...f, Country: e.target.value }))}>
                          <option value="">None</option>
                          {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      {(stateRequiredCountryCodes.has(editForm.Country) || editForm.State !== '') && (
                        <div>
                          <label className="opt">State (sub-national code)</label>
                          <StateField country={editForm.Country} value={editForm.State} onChange={(v) => setEditForm((f) => ({ ...f, State: v }))} />
                          <p className="hint" style={{ marginTop: 2 }}>
                            Per the real TCPOS.net User Manual (v8.2.1, p.1221), only meaningful for France, USA,
                            Canada, and Brazil — same null/-1(Default) convention as Country. The dropdown above
                            lists the manual's own named state list for these four countries; each option's raw
                            number is a GUESS (1-based position in the manual's own order), not a published or
                            confirmed lookup table — type the number directly if you know the real one.
                            <br />
                            ⚠ Unconfirmed: the live tcPOS DB's own `regions.state` column comment says "Available
                            in US only" — France/Canada/Brazil support is unverified (only US is confirmed by
                            both sources). The DB also flags the equivalent legacy `country`/`state` columns on
                            `article_vat_overrides` as obsolete, replaced by `region_id` — the Region hierarchy
                            looks to be the actual current mechanism here, not raw State values.
                          </p>
                        </div>
                      )}
                    </div>
                    <div className="row" style={{ marginTop: 12 }}>
                      <div>
                        <label>Rounding method</label>
                        <select value={editForm.RoundingMethod} onChange={(e) => setEditForm((f) => ({ ...f, RoundingMethod: e.target.value }))}>
                          {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      <div>
                        <label>Payment rounding</label>
                        <select value={editForm.PayRoundingMethod} onChange={(e) => setEditForm((f) => ({ ...f, PayRoundingMethod: e.target.value }))}>
                          {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      <div>
                        <label>VAT Free Article</label>
                        <select value={editForm.PayDiffArticleVatMode} onChange={(e) => setEditForm((f) => ({ ...f, PayDiffArticleVatMode: e.target.value }))}>
                          {VAT_FREE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                    </div>

                    <div className="row" style={{ marginTop: 12 }}>
                      <div>
                        <label className="opt">Date format</label>
                        <select value={editForm.DateFormat} onChange={(e) => setEditForm((f) => ({ ...f, DateFormat: e.target.value }))}>
                          <option value="">Default</option>
                          {DATE_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      <div><label className="opt">Date separator</label><input type="text" maxLength={1} value={editForm.DateSeparator} onChange={(e) => setEditForm((f) => ({ ...f, DateSeparator: e.target.value }))} /></div>
                      <div>
                        <label className="opt">Time format</label>
                        <select value={editForm.TimeFormat} onChange={(e) => setEditForm((f) => ({ ...f, TimeFormat: e.target.value }))}>
                          <option value="">Default</option>
                          {TIME_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      <div><label className="opt">Time separator</label><input type="text" maxLength={1} value={editForm.TimeSeparator} onChange={(e) => setEditForm((f) => ({ ...f, TimeSeparator: e.target.value }))} /></div>
                    </div>
                    <div className="row" style={{ marginTop: 12 }}>
                      <div>
                        <label className="opt">Time zone</label>
                        <select value={editForm.Timezone} onChange={(e) => setEditForm((f) => ({ ...f, Timezone: e.target.value }))}>
                          <option value="">Current operating system time zone</option>
                          {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                    </div>

                    <RegionCurrencyFields
                      key={selectedId}
                      form={editForm}
                      setForm={setEditForm}
                      currencies={currencies}
                      matchedCurrencyOptions={matchedCurrencyOptions}
                      initialCurrencyId={row.CurrencyId ?? null}
                    />

                    <RegionTaxTab
                      key={selectedId}
                      proxyCall={proxyCall}
                      regionId={row.Id}
                      country={editForm.Country}
                      countryReference={countryReference}
                    />

                    <details className="advanced" style={{ marginTop: 12 }}>
                      <summary>Advanced (rarely needed): keyboard layout</summary>
                      <div className="row">
                        <div>
                          <label className="opt">Keyboard layout</label>
                          <select value={editForm.Keyboardlayout2Id} onChange={(e) => setEditForm((f) => ({ ...f, Keyboardlayout2Id: e.target.value }))}>
                            <option value="">None</option>
                            {keyboardLayoutOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </div>
                      </div>
                    </details>

                    <div className="row" style={{ marginTop: 14 }}>
                      <div>
                        <label className="opt">Parent region</label>
                        <select value={editForm.OwnerRegionId} onChange={(e) => setEditForm((f) => ({ ...f, OwnerRegionId: e.target.value }))}>
                          <option value="">None — top level, no parent</option>
                          {parentOptions.map((r) => (
                            <option key={r.Id} value={r.Id}>{r.Code} — {r.Description} (Id {r.Id})</option>
                          ))}
                        </select>
                        <p className="hint" style={{ marginTop: 2 }}>
                          REVISED 2026-08-27, per explicit instruction — was read-only before ("reassign from
                          the wizard's Region step, not this page"); now editable here directly. Kumo's own
                          `OwnerRegionId` FK on Regions (nullable, self-referencing) — the create form above
                          only surfaces this for GST-management countries (United States, Canada, Singapore —
                          see that picker's own hint for why), but it's a general tcPOS field, so it's open
                          here for any Region. This Region's own descendants are excluded from the list above
                          to prevent creating a cycle (a Region can't become its own child's child).
                        </p>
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
