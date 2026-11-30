import { Fragment, useEffect, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity as createKumoEntityRaw, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived, ngcpListLanguages,
} from '../api.js';
import { findLocationByCode, isLocationFkNotYetVisible, isDuplicateKeyViolation, describeError, sleep, hoursOffsetToClock, clockToHoursOffset } from '../lib/loungeActions.js';
import { SHOP_FIXED_DEFAULTS } from '../constants.js';
import { displayLanguageName } from './SystemParametersPage.jsx';
import ShopTypesOwnersTab from '../components/ShopTypesOwnersTab.jsx';
import ShopScheduledConversionsTab from '../components/ShopScheduledConversionsTab.jsx';
import ShopPermanentConversionsTab from '../components/ShopPermanentConversionsTab.jsx';
import ShopDrawerCountsTab from '../components/ShopDrawerCountsTab.jsx';
import ShopParametersTab from '../components/ShopParametersTab.jsx';
import ShopP2pParametersTab from '../components/ShopP2pParametersTab.jsx';
import ShopAdditionalParametersTab from '../components/ShopAdditionalParametersTab.jsx';
import ShopPricelevelFallbackChainTab from '../components/ShopPricelevelFallbackChainTab.jsx';
import ShopAddressTab from '../components/ShopAddressTab.jsx';
import ShopOrderDeliveryDepositTab from '../components/ShopOrderDeliveryDepositTab.jsx';
import ShopOrderAndDeliveryTab from '../components/ShopOrderAndDeliveryTab.jsx';
import ShopOrderDeliveryOrderStatusTab from '../components/ShopOrderDeliveryOrderStatusTab.jsx';
import ShopOndTimeslotManagerTab from '../components/ShopOndTimeslotManagerTab.jsx';
import ShopOrderDeliveryFiltersTab from '../components/ShopOrderDeliveryFiltersTab.jsx';
import ShopPickupPointsTab from '../components/ShopPickupPointsTab.jsx';
import ShopPushNotificationsTab from '../components/ShopPushNotificationsTab.jsx';
import ShopAbcItemOverridesTab from '../components/ShopAbcItemOverridesTab.jsx';
import ShopAdditionalDefinitionsTab from '../components/ShopAdditionalDefinitionsTab.jsx';
import ShopCustomersTab from '../components/ShopCustomersTab.jsx';
import ShopImageTab from '../components/ShopImageTab.jsx';
import ShopLicensedModulesTab from '../components/ShopLicensedModulesTab.jsx';
import ShopDrawerContentCheckTab from '../components/ShopDrawerContentCheckTab.jsx';

// Per explicit instruction, editing here now "starts from the Location": instead of a single flat
// list across every Location (this page's original shape, matching RegionsManagerPage.jsx/
// LocationsManagerPage.jsx's own "flat list across every parent" pattern), the admin first picks a
// Location, then adds/edits the Shop(s) attached to it — the list below is scoped to whichever
// Location is currently selected. The data model already supported more than one Shop per Location
// (Shop.LocationId is a plain FK with no uniqueness constraint); this page just adds the UI for it —
// real deployments are expected to stay 1:1 "until further notice", but nothing here enforces that.
//
// A Shop's Description defaults to its parent Location's Description (a sensible starting point) but
// is a normal editable field — a Shop/Location Description mismatch is allowed, per explicit
// instruction to relax the earlier "always synced, not editable" rule once it got in the way of
// customizing a duplicated Shop's Description for its new Location. Whenever a save (create or edit)
// would leave the Shop's Description different from its Location's, `descriptionMismatchOf` below
// gates it behind one inline "is this intentional?" confirmation (`createMismatch`/`editMismatch`
// state) — confirming re-submits with `skipMismatchCheck: true` and the mismatch is accepted as-is;
// declining just resets the field to the Location's Description without saving. LocationsManagerPage.jsx
// no longer auto-cascades a Location Description edit down to its Shops for the same reason — an
// intentionally-diverged Shop Description shouldn't get silently overwritten by an unrelated edit.
//
// "Copy"/"Paste shop here" (per explicit instruction, to speed up creating a near-duplicate Shop under
// a different Location): `handleCopyShop` snapshots a Shop's Main-definitions fields (via
// `formFromRow`, the same shape `selectRow` already builds) into `copiedShop` state — the ORIGINAL Shop
// is never touched. `handlePasteShop` opens the create form for whichever Location is currently
// selected, pre-filled from that snapshot except Code (blanked — a fresh, required Code must be typed
// before Save will accept it, same validation as any other create) and Description (defaulted to the
// new Location's own Description rather than carried over from the copy's old Location). Every field,
// Description included, is then freely editable before Create — "some little customizations" — exactly
// like a normal create form.
//
// Otherwise unchanged from before: Archive/Unarchive + Delete (with inline confirm), and the same field
// set HierarchyPage.jsx's own ShopPanel already settled on (Code, Description, Location, Open/Closed,
// plus genuinely-optional fiscal/contact fields) rather than the real tcPOS "Shops definition" screen's
// full ~25-tab surface (Abc items overrides, Order & Delivery, Drawer counts, Pricelevel fallback
// chain, and so on) — every one of those tabs' fields is either till/drawer/network operational config
// this app already silently supplies via `SHOP_FIXED_DEFAULTS`, or out of scope the same way it already
// was for the wizard/Hierarchy-page Shop forms. Two exceptions, added per explicit instruction from a
// screenshot of the real Admin screen: "Scheduled conversions" and "Permanent conversions" — both
// nested tabs here, same "save the shop first" gate as the "Shop types" tab, delegated to
// ShopScheduledConversionsTab.jsx/ShopPermanentConversionsTab.jsx.
const SHOPS_PATH = '/api/erp/1.0/Shops';
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
// Fetched purely to gate "Create shop": a Shop must eventually get at least
// one Shop Type and one Shop Owner assigned (in the "Shop types" tab), but
// that tab can only assign an EXISTING one — it can't create the very first
// Shop Type/Owner in the whole system without an already-saved Shop to
// attach it to (see ShopTypesOwnersTab.jsx). So if either global list is
// completely empty, block "Create shop" up front rather than letting the
// user create a Shop that can never be assigned one.
const SHOP_TYPES_PATH = '/api/erp/1.0/ShopTypes';
const SHOP_OWNERS_PATH = '/api/erp/1.0/ShopOwners';

// tcPOS's `shops.code` column has its own DB-level CHECK constraint, same family as
// `locations.code`'s `ck_locations_code` (see LOCATION_CODE_PATTERN's own comment in
// LocationsManagerPage.jsx, confirmed against the live SQL Server schema dump) — added 2026-08-28 after a
// live "Miami Lounge" Code (has a space) 400'd straight through to a raw EF Core DbUpdateException /
// SqlException wall of text: `"970002-DbCheckConstraint"`, `"ck_shops_code"`, column 'code'. The regex
// below mirrors `ck_locations_code`'s exact rule (letters, digits, underscore, slash, hyphen only — no
// spaces) since tcPOS's own naming/shape convention across `*.code` columns and the byte-identical error
// envelope strongly suggest `ck_shops_code` is the same constraint applied to a different table — this
// has NOT been independently confirmed against the live schema dump for `dbo.shops` specifically (unlike
// `ck_locations_code`, which was). If a Code shaped differently than this pattern still 400s with
// `ck_shops_code`, that's the signal this guess needs adjusting.
const SHOP_CODE_PATTERN = /^[A-Za-z0-9_/-]+$/;
const SHOP_CODE_HINT = 'Letters, digits, "_", "/", and "-" only — no spaces (tcPOS\'s own ck_shops_code constraint).';
function shopCodeError(code) {
  if (!code) return 'Code is required.';
  if (!SHOP_CODE_PATTERN.test(code)) return `Invalid Code "${code}" — ${SHOP_CODE_HINT}`;
  return null;
}

function locationLabel(locations, id) {
  const it = (locations || []).find((l) => l.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

// A Shop's Description is allowed to differ from its Location's — this only flags it so the create/edit
// Save flow can ask "is this intentional?" once, rather than silently accepting or silently forcing it.
function descriptionMismatchOf(description, location) {
  if (!location) return null;
  if ((description ?? '').trim() === (location.Description ?? '').trim()) return null;
  return { shopDescription: description, locationDescription: location.Description };
}

// Shared by `selectRow` (opening a Shop for edit) and `handleCopyShop` (snapshotting one to paste
// elsewhere) — the same Main-definitions field shape either way, converting stored formats back to
// form formats (raw numbers to strings, EndOfDayOffset to a clock string, etc.).
function formFromRow(row) {
  return {
    Code: row.Code ?? '',
    Description: row.Description ?? '',
    LocationId: row.LocationId != null ? String(row.LocationId) : '',
    IsOpen: row.IsOpen !== false,
    CompanyName: row.CompanyName ?? '',
    TvaNumber: row.TvaNumber ?? '',
    Address: row.Address ?? '',
    City: row.City ?? '',
    ZipCode: row.ZipCode ?? '',
    Country: row.Country ?? '',
    CountryIsoCode: row.CountryIsoCode ?? '',
    PhoneNumber: row.PhoneNumber ?? '',
    Iban: row.Iban ?? '',
    Notes1: row.Notes1 ?? '',
    Notes2: row.Notes2 ?? '',
    PrimaryClosingType: row.PrimaryClosingType != null ? String(row.PrimaryClosingType) : '0',
    SecondaryClosingType: row.SecondaryClosingType != null ? String(row.SecondaryClosingType) : '0',
    AllowNoNetworkClosings: row.AllowNoNetworkClosings != null ? String(row.AllowNoNetworkClosings) : '0',
    OperatorClosingsPeriod: row.OperatorClosingsPeriod != null ? String(row.OperatorClosingsPeriod) : '0',
    EndOfDayHour: hoursOffsetToClock(row.EndOfDayOffset),
    Lang1hash: row.Lang1hash != null ? String(row.Lang1hash) : '',
    Lang2hash: row.Lang2hash != null ? String(row.Lang2hash) : '',
  };
}

const BLANK_FORM = {
  Code: '', Description: '', LocationId: '', IsOpen: true,
  CompanyName: '', TvaNumber: '', Address: '', City: '', ZipCode: '', Country: '', CountryIsoCode: '', PhoneNumber: '', Iban: '',
  // "Main definitions" fields confirmed 1:1 against a screenshot of the real
  // Admin screen (previously missing from this app entirely) — see the
  // matching `shops` schema columns noted next to each field below.
  Notes1: '', Notes2: '', // notes1/notes2
  PrimaryClosingType: '0', SecondaryClosingType: '0', // primary_closing_type/secondary_closing_type
  AllowNoNetworkClosings: '0', OperatorClosingsPeriod: '0', // allow_no_network_closings/operator_closings_period
  EndOfDayHour: '00:00', // end_of_day_offset, converted to/from HH:MM — see hoursOffsetToClock/clockToHoursOffset
  Lang1hash: '', Lang2hash: '', // lang1hash/lang2hash
  // CORRECTION 2026-08-31: this pair used to be spelled `Lang1Hash`/`Lang2Hash` (capital H) throughout
  // this file — a casing mismatch against Kumo's actual documented field names `Lang1hash`/`Lang2hash`
  // (lowercase h), found via a full field-by-field audit of every "Manage Shop" field against
  // kumo_api_reference_full_v2.md. Renamed everywhere in this file (form state, both payloads, and the
  // read back off the raw Shop record) to the correct casing. This wasn't just a write-side risk: the
  // read at `formFromRow` (`row.Lang1Hash`) was ALSO wrong — plain JS property access is case-sensitive,
  // so if Kumo really returns `Lang1hash`, this field would have shown blank every time an existing
  // shop with one set was reopened for editing, the same "value is set but not shown" symptom as the
  // Default Virtual Till bug, just never reported because this field is rarely used.
};

// The rest of "Main definitions", confirmed field-for-field against a
// screenshot of the real Admin screen — shared between the create form and
// the edit form below (both already duplicate the surrounding Location/
// fiscal fields separately; this one block is factored out only because it's
// entirely new and has no create/edit wording differences to justify a
// second copy).
//
// `PrimaryClosingType`/`SecondaryClosingType`/`AllowNoNetworkClosings`/
// `OperatorClosingsPeriod` are bare `numeric` columns with no FK to a lookup
// table anywhere in the schema — tcPOS hardcodes their dropdown options
// client-side. Only ONE value is confirmed for each (0, decoding to whatever
// this app's own SHOP_FIXED_DEFAULTS already silently sends and the
// screenshot showed: "End of day" / "None" / "Ask" / "Not applicable"
// respectively) — so these are raw-number inputs, same house style as
// SubsidiesManagerPage.jsx's "Check period (raw value)", not fabricated
// dropdowns. The real screen also visibly disables the latter three fields
// whenever Secondary closing type is "None" (0) — replicated here.
// "Visibility criteria (search)" in the same screenshot has no matching
// column on `shops` at all (unlike every other field here) — most likely a
// list-search/filter control for the Shops grid itself, not a per-shop saved
// field, so it's shown disabled for visual parity only, not wired to
// anything.
// Exported so HierarchyPage.jsx's ShopPanel can render the exact same
// "Main definitions" fields instead of a second, divergent copy — both
// panels already have to stay in sync field-for-field per this project's own
// convention (see the file-level comment near this app's other Shop tabs).
export function ShopMainDefinitionsExtraFields({ form, setField, languageOptions }) {
  const secondaryIsNone = String(form.SecondaryClosingType) === '0';
  return (
    <>
      <div style={{ marginTop: 12 }}>
        <label className="opt">Visibility criteria (search)</label>
        <div className="row" style={{ marginTop: 4 }}>
          <div><select disabled><option>— not a per-shop field —</option></select></div>
          <div><select disabled><option>— not a per-shop field —</option></select></div>
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <label className="opt">Notes</label>
        <input type="text" maxLength={40} style={{ marginBottom: 6 }} value={form.Notes1} onChange={(e) => setField('Notes1', e.target.value)} />
        <input type="text" maxLength={40} value={form.Notes2} onChange={(e) => setField('Notes2', e.target.value)} />
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Primary closing type (raw value)</label>
          <input type="number" value={form.PrimaryClosingType} onChange={(e) => setField('PrimaryClosingType', e.target.value)} />
        </div>
        <div>
          <label className="opt">Secondary closing type (raw value)</label>
          <input type="number" value={form.SecondaryClosingType} onChange={(e) => setField('SecondaryClosingType', e.target.value)} />
        </div>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>Only 0 is confirmed for either — "End of day" / "None" from a live screenshot. Other values unconfirmed.</p>
      <div className="row">
        <div>
          <label className="opt">Allow closing without connectivity (raw value)</label>
          <input type="number" disabled={secondaryIsNone} value={form.AllowNoNetworkClosings} onChange={(e) => setField('AllowNoNetworkClosings', e.target.value)} />
        </div>
        <div>
          <label className="opt">Closing period (Expected) (raw value)</label>
          <input type="number" disabled={secondaryIsNone} value={form.OperatorClosingsPeriod} onChange={(e) => setField('OperatorClosingsPeriod', e.target.value)} />
        </div>
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        Disabled while Secondary closing type is "None" (0), matching the real screen. Only 0 is confirmed for
        either — "Ask" / "Not applicable" from the same screenshot.
      </p>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">End of day hour</label>
          <input type="time" value={form.EndOfDayHour} onChange={(e) => setField('EndOfDayHour', e.target.value)} />
        </div>
      </div>
      <div className="row">
        <div>
          <label className="opt">Language 1</label>
          <select value={form.Lang1hash} onChange={(e) => setField('Lang1hash', e.target.value)}>
            <option value="">None</option>
            {languageOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Language 2</label>
          <select value={form.Lang2hash} onChange={(e) => setField('Lang2hash', e.target.value)}>
            <option value="">None</option>
            {languageOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>
    </>
  );
}

export default function ShopsManagerPage({ proxyCall, kumoSignedIn, wondCall, tcposLabCall, tcposLabConfigured }) {
  const [items, setItems] = useState(null);
  const [locations, setLocations] = useState([]);
  const [shopTypes, setShopTypes] = useState([]);
  const [shopOwners, setShopOwners] = useState([]);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  // TcposLabTillApi — added 2026-08-31 (see TcposLabConnectionPanel.jsx/api.js's tcposLabCall()
  // header comments for the full story). `tcposLabDefaults` is a Map of shopId -> the
  // `defaultVirtualTill` object TcposLabTillApi's bulk `/virtual-tills/defaults` endpoint returns
  // for that shop (or `null` when the shop has none configured) — fetched once per mount, not
  // per-row, so opening this page doesn't fire one request per shop. This REPLACES the old
  // `row.OndDefaultVtillId` read for the "Virtual till" list column below: that field is now
  // confirmed (via the diagnostic in ShopOrderAndDeliveryTab.jsx) to never come back from Kumo's
  // own GET /Shops/{id} at all, so the old column was reporting "missing" even for shops that
  // genuinely have one set. When `tcposLabConfigured` is false this stays an empty Map and the
  // column falls back to a "can't tell" state rather than silently showing wrong data.
  const [tcposLabDefaults, setTcposLabDefaults] = useState(new Map());
  const [tcposLabFetchStatus, setTcposLabFetchStatus] = useState({ text: '', cls: '' });

  useEffect(() => {
    if (!tcposLabConfigured) { setTcposLabDefaults(new Map()); setTcposLabFetchStatus({ text: '', cls: '' }); return; }
    let cancelled = false;
    setTcposLabFetchStatus({ text: 'Loading default virtual tills…', cls: '' });
    tcposLabCall('/virtual-tills/defaults').then((result) => {
      if (cancelled) return;
      if (!result.ok || !Array.isArray(result.data)) {
        setTcposLabFetchStatus({ text: `✘ Could not load from TcposLabTillApi (${result.status || 0}): ${result.error || result.statusText || 'unknown error'}`, cls: 'err' });
        return;
      }
      setTcposLabDefaults(new Map(result.data.map((row) => [row.shopId, row.defaultVirtualTill ?? null])));
      setTcposLabFetchStatus({ text: `✔ Loaded from TcposLabTillApi (${result.data.length} shops)`, cls: 'ok' });
    });
    return () => { cancelled = true; };
  }, [tcposLabConfigured, tcposLabCall]);
  // Backs the "Language 1"/"Language 2" dropdowns on "Main definitions" —
  // NGCP-local data (see api.js/SystemParametersPage.jsx: there is no
  // Languages entity in the Kumo API at all), independent of kumoSignedIn.
  const [languages, setLanguages] = useState([]);

  useEffect(() => {
    ngcpListLanguages().then((result) => setLanguages(Array.isArray(result) ? result : []));
  }, []);

  // Only languages with a confirmed `kumoLanguageId` are offered — an
  // enabled-but-unconfirmed row has nothing valid to write into
  // Lang1Hash/Lang2Hash (see SystemParametersPage.jsx's "Kumo LanguageId"
  // column/TODO note).
  const languageOptions = languages
    .filter((l) => l.kumoLanguageId != null)
    .slice()
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    .map((l) => [String(l.kumoLanguageId), displayLanguageName(l.name)]);

  const canCreateShop = shopTypes.length > 0 && shopOwners.length > 0;

  const [createForm, setCreateForm] = useState(BLANK_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  const [createActiveTab, setCreateActiveTab] = useState('main');

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editActiveTab, setEditActiveTab] = useState('main');
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  // "The edition must start from the location" — nothing below is shown until a Location is picked
  // here; the create form and the shop list are both then scoped to just this Location's Shops.
  const [selectedLocationId, setSelectedLocationId] = useState(null);
  const [locationSearch, setLocationSearch] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);

  // "Copy a shop, paste it to a location" — holds a snapshot of one Shop's Main-definitions fields
  // (see `formFromRow`/`handleCopyShop`) until pasted (or cleared); persists across switching the
  // selected Location on purpose, since pasting into a *different* Location is the whole point.
  const [copiedShop, setCopiedShop] = useState(null);

  // "Ask if the mismatch is intentional" — set right before a create/save would leave the Shop's
  // Description different from its Location's; cleared once the admin picks an answer (see
  // `handleCreate`/`handleSaveEdit`).
  const [createMismatch, setCreateMismatch] = useState(null);
  const [editMismatch, setEditMismatch] = useState(null);

  const selectedLocation = locations.find((l) => l.Id === selectedLocationId) || null;

  function handleCopyShop(row) {
    setCopiedShop({ sourceCode: row.Code, sourceLocationLabel: locationLabel(locations, row.LocationId), form: formFromRow(row) });
  }

  function handlePasteShop() {
    if (!copiedShop || selectedLocationId == null) return;
    setCreateForm({
      ...copiedShop.form,
      Code: '',
      Description: selectedLocation?.Description ?? copiedShop.form.Description,
      LocationId: String(selectedLocationId),
    });
    setCreateActiveTab('main');
    setCreateMismatch(null);
    setCreateStatus({ text: '', cls: '' });
    setShowCreateForm(true);
  }

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.shops || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    setListStatus({ text: 'Loading Shops…', cls: '' });
    const [shopResult, locResult, shopTypesResult, shopOwnersResult] = await Promise.all([
      fetchKumoEntities(proxyCall, SHOPS_PATH),
      fetchKumoEntities(proxyCall, LOCATIONS_PATH),
      fetchKumoEntities(proxyCall, SHOP_TYPES_PATH),
      fetchKumoEntities(proxyCall, SHOP_OWNERS_PATH),
    ]);
    if (Array.isArray(locResult?.data)) setLocations(locResult.data);
    if (Array.isArray(shopTypesResult?.data)) setShopTypes(shopTypesResult.data);
    if (Array.isArray(shopOwnersResult?.data)) setShopOwners(shopOwnersResult.data);
    if (shopResult.ok && Array.isArray(shopResult.data)) {
      setItems(shopResult.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Shops — see Activity log.', cls: 'err' });
    }
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  // Same live-confirmed race HierarchyPage.jsx's own createShop (and
  // loungeActions.js's createLounge before it) already fixed: a Location's
  // POST response Id can be provisional, so a Shop create against it can 400
  // on fk_shops_locations even though the Location genuinely exists. If that
  // happens, look the Location up by Code (a plain GET, not a guess) and
  // retry with whatever Id that confirms, with a short backoff as a second
  // safety net — same helper functions, not a second divergent copy.
  async function createShopWithRetry(body) {
    let result = await createKumoEntityRaw(proxyCall, SHOPS_PATH, body);
    let finalLocationId = body.LocationId;
    if (!result.ok && isLocationFkNotYetVisible(result)) {
      const locRecord = locations.find((l) => l.Id === body.LocationId);
      if (locRecord) {
        const { location: confirmed } = await findLocationByCode(proxyCall, locRecord.Code);
        if (confirmed && confirmed.Id !== body.LocationId) {
          finalLocationId = confirmed.Id;
          result = await createKumoEntityRaw(proxyCall, SHOPS_PATH, { ...body, LocationId: confirmed.Id });
        }
      }
      const retryDelaysMs = [300, 700, 1500];
      for (let attempt = 0; !result.ok && isLocationFkNotYetVisible(result) && attempt < retryDelaysMs.length; attempt++) {
        await sleep(retryDelaysMs[attempt]);
        result = await createKumoEntityRaw(proxyCall, SHOPS_PATH, { ...body, LocationId: finalLocationId });
      }
    }
    return { result, finalLocationId };
  }

  async function handleCreate(opts = {}) {
    const { skipMismatchCheck = false } = opts;
    const locationIdNum = Number(selectedLocationId);
    if (!Number.isFinite(locationIdNum)) {
      setCreateStatus({ text: 'A Location must be selected above.', cls: 'err' });
      return;
    }
    const codeError = shopCodeError(createForm.Code);
    if (codeError) { setCreateStatus({ text: codeError, cls: 'err' }); return; }
    if (!canCreateShop) {
      setCreateStatus({ text: 'At least one Shop Type and one Shop Owner must exist before a Shop can be created — see "Manage Shop Types" / "Manage Shop Owners".', cls: 'err' });
      return;
    }
    if (!skipMismatchCheck) {
      const mismatch = descriptionMismatchOf(createForm.Description, selectedLocation);
      if (mismatch) { setCreateMismatch(mismatch); return; }
    }
    setCreateMismatch(null);
    const body = {
      ...SHOP_FIXED_DEFAULTS,
      Code: createForm.Code,
      Description: createForm.Description,
      LocationId: locationIdNum,
      IsOpen: !!createForm.IsOpen,
      CompanyName: createForm.CompanyName || undefined,
      TvaNumber: createForm.TvaNumber || undefined,
      Address: createForm.Address || undefined,
      City: createForm.City || undefined,
      ZipCode: createForm.ZipCode || undefined,
      Country: createForm.Country || undefined,
      CountryIsoCode: (createForm.CountryIsoCode || '').toUpperCase() || undefined,
      PhoneNumber: createForm.PhoneNumber || undefined,
      Iban: createForm.Iban || undefined,
      // Overrides SHOP_FIXED_DEFAULTS' own 0s for these same fields with
      // whatever the "Main definitions" fields above were actually set to.
      Notes1: createForm.Notes1 || undefined,
      Notes2: createForm.Notes2 || undefined,
      PrimaryClosingType: Number(createForm.PrimaryClosingType) || 0,
      SecondaryClosingType: Number(createForm.SecondaryClosingType) || 0,
      AllowNoNetworkClosings: Number(createForm.AllowNoNetworkClosings) || 0,
      OperatorClosingsPeriod: Number(createForm.OperatorClosingsPeriod) || 0,
      EndOfDayOffset: clockToHoursOffset(createForm.EndOfDayHour),
      Lang1hash: createForm.Lang1hash === '' ? undefined : Number(createForm.Lang1hash),
      Lang2hash: createForm.Lang2hash === '' ? undefined : Number(createForm.Lang2hash),
    };
    setCreateStatus({ text: 'Creating…', cls: '' });
    const { result, finalLocationId } = await createShopWithRetry(body);
    if (result.ok) {
      setItems((prev) => [...(prev || []), { ...result.data, ...body, LocationId: finalLocationId }]);
      setCreateForm(BLANK_FORM);
      setCreateActiveTab('main');
      setShowCreateForm(false);
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below.`, cls: 'ok' });
      // The Location FK-not-yet-visible retry (see createShopWithRetry above) can occasionally confirm
      // a different Id than the one this page had selected — if that happens, follow it, otherwise the
      // Shop we just created would silently vanish from this Location-scoped list/detail view even
      // though it was created successfully.
      if (finalLocationId !== selectedLocationId) setSelectedLocationId(finalLocationId);
      selectRow({ ...result.data, ...body, LocationId: finalLocationId });
    } else {
      setCreateStatus({ text: isDuplicateKeyViolation(result) ? `✘ A Shop with Code "${createForm.Code}" already exists.` : `✘ ${result.status}: ${describeError(result.data)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm(formFromRow(row));
      setSaveStatus({ text: '', cls: '' });
      setEditMismatch(null);
      setEditActiveTab('main');
      return row.Id;
    });
  }

  async function handleSaveEdit(row, opts = {}) {
    const { skipMismatchCheck = false } = opts;
    // Location is fixed once a Shop is created — editing here never moves a Shop to a different
    // Location (see the file header comment). Description is a normal editable field; if it no longer
    // matches the Location's own Description, ask once before saving (see descriptionMismatchOf).
    const locationIdNum = row.LocationId;
    const currentLocation = locations.find((l) => l.Id === locationIdNum);
    const codeError = shopCodeError(editForm.Code);
    if (codeError) { setSaveStatus({ text: codeError, cls: 'err' }); return; }
    if (!skipMismatchCheck) {
      const mismatch = descriptionMismatchOf(editForm.Description, currentLocation);
      if (mismatch) { setEditMismatch(mismatch); return; }
    }
    setEditMismatch(null);
    const body = {
      Code: editForm.Code,
      Description: editForm.Description,
      LocationId: locationIdNum,
      IsOpen: !!editForm.IsOpen,
      CompanyName: editForm.CompanyName || null,
      TvaNumber: editForm.TvaNumber || null,
      Address: editForm.Address || null,
      City: editForm.City || null,
      ZipCode: editForm.ZipCode || null,
      Country: editForm.Country || null,
      CountryIsoCode: editForm.CountryIsoCode || null,
      PhoneNumber: editForm.PhoneNumber || null,
      Iban: editForm.Iban || null,
      Notes1: editForm.Notes1 || null,
      Notes2: editForm.Notes2 || null,
      PrimaryClosingType: Number(editForm.PrimaryClosingType) || 0,
      SecondaryClosingType: Number(editForm.SecondaryClosingType) || 0,
      AllowNoNetworkClosings: Number(editForm.AllowNoNetworkClosings) || 0,
      OperatorClosingsPeriod: Number(editForm.OperatorClosingsPeriod) || 0,
      EndOfDayOffset: clockToHoursOffset(editForm.EndOfDayHour),
      Lang1hash: editForm.Lang1hash === '' ? null : Number(editForm.Lang1hash),
      Lang2hash: editForm.Lang2hash === '' ? null : Number(editForm.Lang2hash),
    };
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, row.Id, body);
    if (result.ok) {
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${describeError(result.data)}`, cls: 'err' });
    }
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('shop', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Shop ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, SHOPS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}): ${describeError(result.data)}`, cls: 'err' },
      }));
      return;
    }
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('shop', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));
  const locationShops = selectedLocationId == null ? [] : visibleItems.filter((it) => it.LocationId === selectedLocationId);
  const filteredLocations = locations
    .filter((l) => {
      const q = locationSearch.trim().toLowerCase();
      if (!q) return true;
      return String(l.Code ?? '').toLowerCase().includes(q) || String(l.Description ?? '').toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? '')));

  return (
    <div className="card">
      <h2>Shops — manage</h2>
      <p className="desc">
        Select a Location below, then add or edit the Shop(s) attached to it — create, edit, archive (hide
        from this app's own comboboxes only) or delete (a real DELETE against tcPOS). A Shop's Description
        defaults to its Location's Description but can be changed — if it ends up different, Save will ask
        whether that's intentional before accepting it. Copy a Shop from one Location and paste it into
        another to speed up creating a similar one. See "View Hierarchy" for the Region ▸ Location ▸ Shop
        tree view.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Shops.</p>
      ) : (
        <>
          {copiedShop && (
            <div className="card" style={{ background: '#eef6ff', marginBottom: 18 }}>
              <p className="desc" style={{ margin: 0 }}>
                Copied <strong>{copiedShop.sourceCode}</strong> (from {copiedShop.sourceLocationLabel}) — select
                a Location below and click "Paste shop here" to create a copy under it. The original Shop is
                untouched.
              </p>
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn muted tiny" onClick={() => setCopiedShop(null)}>Clear copied shop</button>
              </div>
            </div>
          )}

          <p className="desc" style={{ marginTop: 4 }}>Select a Location:</p>
          <input
            type="text"
            placeholder="Search by Code or Description…"
            value={locationSearch}
            onChange={(e) => setLocationSearch(e.target.value)}
            style={{ marginBottom: 10, maxWidth: 360 }}
          />
          <table className="summary-table" style={{ marginBottom: 18 }}>
            <thead><tr><th>Code</th><th>Description</th><th>Shops</th><th></th></tr></thead>
            <tbody>
              {filteredLocations.length === 0 ? (
                <tr><td colSpan={4}><p className="desc">No locations match "{locationSearch}".</p></td></tr>
              ) : filteredLocations.map((l) => {
                const count = visibleItems.filter((it) => it.LocationId === l.Id).length;
                const isSelected = selectedLocationId === l.Id;
                return (
                  <tr
                    key={l.Id}
                    className={`clickable${isSelected ? ' selected' : ''}`}
                    onClick={() => { setSelectedLocationId(l.Id); setSelectedId(null); setShowCreateForm(false); setCreateMismatch(null); setEditMismatch(null); }}
                  >
                    <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{l.Code}</td>
                    <td>{l.Description}</td>
                    <td>{count}</td>
                    <td>{isSelected && <span className="pill">selected</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {selectedLocationId == null ? (
            <p className="placeholder">Select a Location above to manage its Shop(s).</p>
          ) : (
          <>
          <h3 style={{ marginBottom: 4 }}>Shops at {selectedLocation?.Code} — {selectedLocation?.Description}</h3>
          {!canCreateShop && (
            <p className="desc" style={{ color: '#b00020' }}>
              At least one <strong>Shop Type</strong> and one <strong>Shop Owner</strong> must exist before a
              Shop can be created — see <a href="#/manage/shop-types">Manage Shop Types</a> /{' '}
              <a href="#/manage/shop-owners">Manage Shop Owners</a> to add one, then come back here.
            </p>
          )}
          {!showCreateForm ? (
            <div className="btn-row" style={{ marginTop: 4 }}>
              <button
                className="btn"
                onClick={() => { setCreateForm({ ...BLANK_FORM, Description: selectedLocation?.Description ?? '' }); setCreateMismatch(null); setShowCreateForm(true); }}
                disabled={!canCreateShop}
              >
                + Add shop
              </button>
              {copiedShop && (
                <button className="btn secondary" onClick={handlePasteShop} disabled={!canCreateShop}>Paste shop here (from {copiedShop.sourceCode})</button>
              )}
              {locationShops.length > 0 && (
                <span className="hint">
                  {locationShops.length} shop{locationShops.length === 1 ? '' : 's'} already attached to this
                  Location — more than one is supported, though a 1-1 relation is the expected shape for now.
                </span>
              )}
            </div>
          ) : (
          <>
          <p className="desc" style={{ marginTop: 4 }}>New shop at {selectedLocation?.Code}:</p>
          <div className="tab-strip pill">
            <button type="button" className={createActiveTab === 'main' ? 'active' : ''} onClick={() => setCreateActiveTab('main')}>Main definitions</button>
            <button type="button" className={createActiveTab === 'shoptypes' ? 'active' : ''} onClick={() => setCreateActiveTab('shoptypes')}>Shop types</button>
            <button type="button" className={createActiveTab === 'scheduled' ? 'active' : ''} onClick={() => setCreateActiveTab('scheduled')}>Scheduled conversions</button>
            <button type="button" className={createActiveTab === 'permanent' ? 'active' : ''} onClick={() => setCreateActiveTab('permanent')}>Permanent conversions</button>
            <button type="button" className={createActiveTab === 'drawercounts' ? 'active' : ''} onClick={() => setCreateActiveTab('drawercounts')}>Drawer counts and services</button>
            <button type="button" className={createActiveTab === 'parameters' ? 'active' : ''} onClick={() => setCreateActiveTab('parameters')}>Parameters</button>
            <button type="button" className={createActiveTab === 'p2pparameters' ? 'active' : ''} onClick={() => setCreateActiveTab('p2pparameters')}>P2P Parameters</button>
            <button type="button" className={createActiveTab === 'additionalparameters' ? 'active' : ''} onClick={() => setCreateActiveTab('additionalparameters')}>Additional parameters</button>
            <button type="button" className={createActiveTab === 'pricelevelfallback' ? 'active' : ''} onClick={() => setCreateActiveTab('pricelevelfallback')}>Pricelevel fallback chain</button>
            <button type="button" className={createActiveTab === 'address' ? 'active' : ''} onClick={() => setCreateActiveTab('address')}>Address</button>
            <button type="button" className={createActiveTab === 'orderdeliverydeposit' ? 'active' : ''} onClick={() => setCreateActiveTab('orderdeliverydeposit')}>Order Delivery Deposit</button>
            <button type="button" className={createActiveTab === 'orderanddelivery' ? 'active' : ''} onClick={() => setCreateActiveTab('orderanddelivery')}>Order and delivery</button>
            <button type="button" className={createActiveTab === 'orderdeliveryorderstatus' ? 'active' : ''} onClick={() => setCreateActiveTab('orderdeliveryorderstatus')}>Order and Delivery Order Status</button>
            <button type="button" className={createActiveTab === 'ondtimeslotmanager' ? 'active' : ''} onClick={() => setCreateActiveTab('ondtimeslotmanager')}>OND Order Statuses Timeslot Manager</button>
            <button type="button" className={createActiveTab === 'orderdeliveryfilters' ? 'active' : ''} onClick={() => setCreateActiveTab('orderdeliveryfilters')}>Order And Delivery Filters</button>
            <button type="button" className={createActiveTab === 'pickuppoints' ? 'active' : ''} onClick={() => setCreateActiveTab('pickuppoints')}>Pickup Points</button>
            <button type="button" className={createActiveTab === 'pushnotifications' ? 'active' : ''} onClick={() => setCreateActiveTab('pushnotifications')}>Push Notifications</button>
            <button type="button" className={createActiveTab === 'abcitemoverrides' ? 'active' : ''} onClick={() => setCreateActiveTab('abcitemoverrides')}>Abc items overrides</button>
            <button type="button" className={createActiveTab === 'additionaldefinitions' ? 'active' : ''} onClick={() => setCreateActiveTab('additionaldefinitions')}>Additional definitions</button>
            <button type="button" className={createActiveTab === 'customers' ? 'active' : ''} onClick={() => setCreateActiveTab('customers')}>Customers</button>
            <button type="button" className={createActiveTab === 'image' ? 'active' : ''} onClick={() => setCreateActiveTab('image')}>Image</button>
            <button type="button" className={createActiveTab === 'licensedmodules' ? 'active' : ''} onClick={() => setCreateActiveTab('licensedmodules')}>Licensed modules</button>
            <button type="button" className={createActiveTab === 'drawercontentcheck' ? 'active' : ''} onClick={() => setCreateActiveTab('drawercontentcheck')}>Drawer content check</button>
          </div>
          {createActiveTab === 'main' ? (
            <>
              <div className="row">
                <div>
                  <label>Code</label>
                  <input type="text" maxLength={20} placeholder="ZH-01" title={SHOP_CODE_HINT} value={createForm.Code} onChange={(e) => setCreateForm((f) => ({ ...f, Code: e.target.value }))} />
                </div>
                <div>
                  <label>Description</label>
                  <input type="text" maxLength={40} placeholder={selectedLocation?.Description || 'Zurich Lounge'} value={createForm.Description} onChange={(e) => { setCreateForm((f) => ({ ...f, Description: e.target.value })); setCreateMismatch(null); }} />
                </div>
                <div>
                  <label>Location</label>
                  <input type="text" value={selectedLocation ? `${selectedLocation.Code} — ${selectedLocation.Description}` : ''} disabled title="Fixed to the Location selected above." />
                </div>
              </div>
              <p className="hint" style={{ marginTop: 0 }}>
                {SHOP_CODE_HINT} Description defaults to the Location's own Description ("{selectedLocation?.Description}") — change it if this Shop genuinely needs a different one.
              </p>
              <label className="checkbox-line">
                <input type="checkbox" checked={createForm.IsOpen} onChange={(e) => setCreateForm((f) => ({ ...f, IsOpen: e.target.checked }))} />
                <span>Open (unticked = closed — every till reports this Shop as shut)</span>
              </label>
              <ShopMainDefinitionsExtraFields
                form={createForm}
                setField={(key, value) => setCreateForm((f) => ({ ...f, [key]: value }))}
                languageOptions={languageOptions}
              />
              <p className="desc" style={{ marginTop: 12 }}>
                Optional fiscal/contact identity — none of this is required by tcPOS itself; every other
                required-but-uninteresting Shop field (till/drawer/network operational config) is silently
                supplied from the same fixed defaults every other Shop-creation path in this app already uses.
              </p>
              <div className="row">
                <div><label className="opt">Company name</label><input type="text" maxLength={100} value={createForm.CompanyName} onChange={(e) => setCreateForm((f) => ({ ...f, CompanyName: e.target.value }))} /></div>
                <div><label className="opt">VAT / fiscal number</label><input type="text" maxLength={20} value={createForm.TvaNumber} onChange={(e) => setCreateForm((f) => ({ ...f, TvaNumber: e.target.value }))} /></div>
                <div><label className="opt">IBAN</label><input type="text" maxLength={34} value={createForm.Iban} onChange={(e) => setCreateForm((f) => ({ ...f, Iban: e.target.value }))} /></div>
              </div>
              <div className="row">
                <div><label className="opt">Address</label><input type="text" maxLength={100} value={createForm.Address} onChange={(e) => setCreateForm((f) => ({ ...f, Address: e.target.value }))} /></div>
                <div><label className="opt">City</label><input type="text" maxLength={40} value={createForm.City} onChange={(e) => setCreateForm((f) => ({ ...f, City: e.target.value }))} /></div>
                <div><label className="opt">Zip code</label><input type="text" maxLength={10} value={createForm.ZipCode} onChange={(e) => setCreateForm((f) => ({ ...f, ZipCode: e.target.value }))} /></div>
              </div>
              <div className="row">
                <div><label className="opt">Country (free text)</label><input type="text" maxLength={40} value={createForm.Country} onChange={(e) => setCreateForm((f) => ({ ...f, Country: e.target.value }))} /></div>
                <div><label className="opt">Country ISO code</label><input type="text" maxLength={2} value={createForm.CountryIsoCode} onChange={(e) => setCreateForm((f) => ({ ...f, CountryIsoCode: e.target.value.toUpperCase() }))} /></div>
                <div><label className="opt">Phone</label><input type="text" maxLength={32} value={createForm.PhoneNumber} onChange={(e) => setCreateForm((f) => ({ ...f, PhoneNumber: e.target.value }))} /></div>
              </div>
            </>
          ) : createActiveTab === 'shoptypes' ? (
            <ShopTypesOwnersTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'scheduled' ? (
            <ShopScheduledConversionsTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'permanent' ? (
            <ShopPermanentConversionsTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'drawercounts' ? (
            <ShopDrawerCountsTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'parameters' ? (
            <ShopParametersTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'p2pparameters' ? (
            <ShopP2pParametersTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'additionalparameters' ? (
            <ShopAdditionalParametersTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'pricelevelfallback' ? (
            <ShopPricelevelFallbackChainTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'address' ? (
            <ShopAddressTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'orderdeliverydeposit' ? (
            <ShopOrderDeliveryDepositTab shopId={null} wondCall={wondCall} />
          ) : createActiveTab === 'orderanddelivery' ? (
            <ShopOrderAndDeliveryTab proxyCall={proxyCall} shopId={null} wondCall={wondCall} tcposLabCall={tcposLabCall} tcposLabConfigured={tcposLabConfigured} />
          ) : createActiveTab === 'orderdeliveryorderstatus' ? (
            <ShopOrderDeliveryOrderStatusTab shopId={null} />
          ) : createActiveTab === 'ondtimeslotmanager' ? (
            <ShopOndTimeslotManagerTab shopId={null} />
          ) : createActiveTab === 'orderdeliveryfilters' ? (
            <ShopOrderDeliveryFiltersTab shopId={null} />
          ) : createActiveTab === 'pickuppoints' ? (
            <ShopPickupPointsTab shopId={null} />
          ) : createActiveTab === 'pushnotifications' ? (
            <ShopPushNotificationsTab shopId={null} />
          ) : createActiveTab === 'abcitemoverrides' ? (
            <ShopAbcItemOverridesTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'additionaldefinitions' ? (
            <ShopAdditionalDefinitionsTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'customers' ? (
            <ShopCustomersTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'image' ? (
            <ShopImageTab proxyCall={proxyCall} shopId={null} />
          ) : createActiveTab === 'licensedmodules' ? (
            <ShopLicensedModulesTab proxyCall={proxyCall} shopId={null} />
          ) : (
            <ShopDrawerContentCheckTab proxyCall={proxyCall} shopId={null} />
          )}
          {createMismatch && (
            <div className="card" style={{ background: '#fff8e1' }}>
              <p className="desc" style={{ margin: 0 }}>
                This Shop's Description ("{createMismatch.shopDescription}") differs from its Location's
                Description ("{createMismatch.locationDescription}"). Is this intentional?
              </p>
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn tiny" onClick={() => handleCreate({ skipMismatchCheck: true })}>Yes, keep it</button>
                <button className="btn secondary tiny" onClick={() => { setCreateForm((f) => ({ ...f, Description: createMismatch.locationDescription })); setCreateMismatch(null); }}>No, use Location's</button>
              </div>
            </div>
          )}
          <div className="btn-row">
            <button className="btn" onClick={() => handleCreate()} disabled={!canCreateShop}>Create shop</button>
            <button className="btn muted" onClick={() => { setShowCreateForm(false); setCreateForm(BLANK_FORM); setCreateActiveTab('main'); setCreateMismatch(null); }}>Cancel</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          </>
          )}
          <p className="hint">Click a row below to open it — its fields.</p>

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
              {items === null ? null : locationShops.length === 0 ? (
                <p className="desc">No shops at this Location yet {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <>
                <p className="hint" style={{ marginTop: 0 }}>
                  <strong>Virtual till</strong> shows whether this Shop has a Default Virtual Till set (see
                  "Order and delivery" tab) — "missing" is very likely why a live WOND order for that Shop
                  fails with errorCode 600 ("shop-context switch error"). {tcposLabConfigured ? (
                    <>Sourced from TcposLabTillApi (reading <code>shops.ond_default_vtill_id</code> directly
                    from tcPOS's own database) — confirmed accurate, unlike Kumo's own <code>GET /Shops</code>,
                    which never returns this field at all. {tcposLabFetchStatus.text}</>
                  ) : (
                    <>TcposLabTillApi isn't configured (see "Connection settings" above) — Kumo's own API is
                    confirmed to never return this field on <code>GET /Shops</code>, so this column can't show
                    a reliable answer without it and reads "can't tell" for every row below.</>
                  )}
                </p>
                <table className="summary-table" style={{ marginTop: 0 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Open</th><th>Virtual till</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {locationShops.map((row) => {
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
                            <td>{row.IsOpen === false ? <span className="pill archived">closed</span> : <span className="pill">open</span>}</td>
                            <td>
                              {!tcposLabConfigured ? (
                                <span className="pill archived">can't tell</span>
                              ) : tcposLabDefaults.has(row.Id) ? (
                                tcposLabDefaults.get(row.Id) != null
                                  ? <span className="pill" title={tcposLabDefaults.get(row.Id).code}>set</span>
                                  : <span className="pill archived">missing</span>
                              ) : (
                                <span className="pill archived">…</span>
                              )}
                            </td>
                            <td>{isArchived ? <span className="pill archived">archived</span> : <span className="pill">active</span>}</td>
                            <td>
                              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                                <button className="btn secondary tiny" onClick={() => handleCopyShop(row)}>Copy</button>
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
                              <td colSpan={7}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
                </>
              )}
            </div>

            <div className="split-detail">
              {selectedId == null ? (
                <p className="placeholder">Select a shop from the list to view or edit it.</p>
              ) : (() => {
                const row = locationShops.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => { setSelectedId(null); setEditMismatch(null); }}>Close</button>
                    </h3>
                    <div className="tab-strip pill">
                      <button type="button" className={editActiveTab === 'main' ? 'active' : ''} onClick={() => setEditActiveTab('main')}>Main definitions</button>
                      <button type="button" className={editActiveTab === 'shoptypes' ? 'active' : ''} onClick={() => setEditActiveTab('shoptypes')}>Shop types</button>
                      <button type="button" className={editActiveTab === 'scheduled' ? 'active' : ''} onClick={() => setEditActiveTab('scheduled')}>Scheduled conversions</button>
                      <button type="button" className={editActiveTab === 'permanent' ? 'active' : ''} onClick={() => setEditActiveTab('permanent')}>Permanent conversions</button>
                      <button type="button" className={editActiveTab === 'drawercounts' ? 'active' : ''} onClick={() => setEditActiveTab('drawercounts')}>Drawer counts and services</button>
                      <button type="button" className={editActiveTab === 'parameters' ? 'active' : ''} onClick={() => setEditActiveTab('parameters')}>Parameters</button>
                      <button type="button" className={editActiveTab === 'p2pparameters' ? 'active' : ''} onClick={() => setEditActiveTab('p2pparameters')}>P2P Parameters</button>
                      <button type="button" className={editActiveTab === 'additionalparameters' ? 'active' : ''} onClick={() => setEditActiveTab('additionalparameters')}>Additional parameters</button>
                      <button type="button" className={editActiveTab === 'pricelevelfallback' ? 'active' : ''} onClick={() => setEditActiveTab('pricelevelfallback')}>Pricelevel fallback chain</button>
                      <button type="button" className={editActiveTab === 'address' ? 'active' : ''} onClick={() => setEditActiveTab('address')}>Address</button>
                      <button type="button" className={editActiveTab === 'orderdeliverydeposit' ? 'active' : ''} onClick={() => setEditActiveTab('orderdeliverydeposit')}>Order Delivery Deposit</button>
                      <button type="button" className={editActiveTab === 'orderanddelivery' ? 'active' : ''} onClick={() => setEditActiveTab('orderanddelivery')}>Order and delivery</button>
                      <button type="button" className={editActiveTab === 'orderdeliveryorderstatus' ? 'active' : ''} onClick={() => setEditActiveTab('orderdeliveryorderstatus')}>Order and Delivery Order Status</button>
                      <button type="button" className={editActiveTab === 'ondtimeslotmanager' ? 'active' : ''} onClick={() => setEditActiveTab('ondtimeslotmanager')}>OND Order Statuses Timeslot Manager</button>
                      <button type="button" className={editActiveTab === 'orderdeliveryfilters' ? 'active' : ''} onClick={() => setEditActiveTab('orderdeliveryfilters')}>Order And Delivery Filters</button>
                      <button type="button" className={editActiveTab === 'pickuppoints' ? 'active' : ''} onClick={() => setEditActiveTab('pickuppoints')}>Pickup Points</button>
                      <button type="button" className={editActiveTab === 'pushnotifications' ? 'active' : ''} onClick={() => setEditActiveTab('pushnotifications')}>Push Notifications</button>
                      <button type="button" className={editActiveTab === 'abcitemoverrides' ? 'active' : ''} onClick={() => setEditActiveTab('abcitemoverrides')}>Abc items overrides</button>
                      <button type="button" className={editActiveTab === 'additionaldefinitions' ? 'active' : ''} onClick={() => setEditActiveTab('additionaldefinitions')}>Additional definitions</button>
                      <button type="button" className={editActiveTab === 'customers' ? 'active' : ''} onClick={() => setEditActiveTab('customers')}>Customers</button>
                      <button type="button" className={editActiveTab === 'image' ? 'active' : ''} onClick={() => setEditActiveTab('image')}>Image</button>
                      <button type="button" className={editActiveTab === 'licensedmodules' ? 'active' : ''} onClick={() => setEditActiveTab('licensedmodules')}>Licensed modules</button>
                      <button type="button" className={editActiveTab === 'drawercontentcheck' ? 'active' : ''} onClick={() => setEditActiveTab('drawercontentcheck')}>Drawer content check</button>
                    </div>
                    {editActiveTab === 'main' ? (
                      <>
                        <div className="row">
                          <div>
                            <label>Code</label>
                            <input type="text" maxLength={20} title={SHOP_CODE_HINT} value={editForm.Code} onChange={(e) => setEditForm((f) => ({ ...f, Code: e.target.value }))} />
                          </div>
                          <div>
                            <label>Description</label>
                            <input type="text" maxLength={40} value={editForm.Description} onChange={(e) => { setEditForm((f) => ({ ...f, Description: e.target.value })); setEditMismatch(null); }} />
                          </div>
                          <div>
                            <label>Location</label>
                            <input type="text" value={locationLabel(locations, row.LocationId)} disabled title="Fixed once a Shop is created." />
                          </div>
                        </div>
                        <label className="checkbox-line">
                          <input type="checkbox" checked={editForm.IsOpen} onChange={(e) => setEditForm((f) => ({ ...f, IsOpen: e.target.checked }))} />
                          <span>Open (unticked = closed — every till reports this Shop as shut)</span>
                        </label>
                        <ShopMainDefinitionsExtraFields
                          form={editForm}
                          setField={(key, value) => setEditForm((f) => ({ ...f, [key]: value }))}
                          languageOptions={languageOptions}
                        />
                        <div className="row" style={{ marginTop: 12 }}>
                          <div><label className="opt">Company name</label><input type="text" maxLength={100} value={editForm.CompanyName} onChange={(e) => setEditForm((f) => ({ ...f, CompanyName: e.target.value }))} /></div>
                          <div><label className="opt">VAT / fiscal number</label><input type="text" maxLength={20} value={editForm.TvaNumber} onChange={(e) => setEditForm((f) => ({ ...f, TvaNumber: e.target.value }))} /></div>
                          <div><label className="opt">IBAN</label><input type="text" maxLength={34} value={editForm.Iban} onChange={(e) => setEditForm((f) => ({ ...f, Iban: e.target.value }))} /></div>
                        </div>
                        <div className="row">
                          <div><label className="opt">Address</label><input type="text" maxLength={100} value={editForm.Address} onChange={(e) => setEditForm((f) => ({ ...f, Address: e.target.value }))} /></div>
                          <div><label className="opt">City</label><input type="text" maxLength={40} value={editForm.City} onChange={(e) => setEditForm((f) => ({ ...f, City: e.target.value }))} /></div>
                          <div><label className="opt">Zip code</label><input type="text" maxLength={10} value={editForm.ZipCode} onChange={(e) => setEditForm((f) => ({ ...f, ZipCode: e.target.value }))} /></div>
                        </div>
                        <div className="row">
                          <div><label className="opt">Country (free text)</label><input type="text" maxLength={40} value={editForm.Country} onChange={(e) => setEditForm((f) => ({ ...f, Country: e.target.value }))} /></div>
                          <div><label className="opt">Country ISO code</label><input type="text" maxLength={2} value={editForm.CountryIsoCode} onChange={(e) => setEditForm((f) => ({ ...f, CountryIsoCode: e.target.value.toUpperCase() }))} /></div>
                          <div><label className="opt">Phone</label><input type="text" maxLength={32} value={editForm.PhoneNumber} onChange={(e) => setEditForm((f) => ({ ...f, PhoneNumber: e.target.value }))} /></div>
                        </div>
                      </>
                    ) : editActiveTab === 'shoptypes' ? (
                      <ShopTypesOwnersTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'scheduled' ? (
                      <ShopScheduledConversionsTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'permanent' ? (
                      <ShopPermanentConversionsTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'drawercounts' ? (
                      <ShopDrawerCountsTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'parameters' ? (
                      <ShopParametersTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'p2pparameters' ? (
                      <ShopP2pParametersTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'additionalparameters' ? (
                      <ShopAdditionalParametersTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'pricelevelfallback' ? (
                      <ShopPricelevelFallbackChainTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'address' ? (
                      <ShopAddressTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'orderdeliverydeposit' ? (
                      <ShopOrderDeliveryDepositTab shopId={row.Id} shopCode={row.Code} wondCall={wondCall} />
                    ) : editActiveTab === 'orderanddelivery' ? (
                      <ShopOrderAndDeliveryTab
                        proxyCall={proxyCall} shopId={row.Id} shopCode={row.Code} wondCall={wondCall}
                        tcposLabCall={tcposLabCall} tcposLabConfigured={tcposLabConfigured}
                        tcposLabDefaultVirtualTill={tcposLabDefaults.has(row.Id) ? tcposLabDefaults.get(row.Id) : undefined}
                      />
                    ) : editActiveTab === 'orderdeliveryorderstatus' ? (
                      <ShopOrderDeliveryOrderStatusTab shopId={row.Id} />
                    ) : editActiveTab === 'ondtimeslotmanager' ? (
                      <ShopOndTimeslotManagerTab shopId={row.Id} />
                    ) : editActiveTab === 'orderdeliveryfilters' ? (
                      <ShopOrderDeliveryFiltersTab shopId={row.Id} />
                    ) : editActiveTab === 'pickuppoints' ? (
                      <ShopPickupPointsTab shopId={row.Id} />
                    ) : editActiveTab === 'pushnotifications' ? (
                      <ShopPushNotificationsTab shopId={row.Id} />
                    ) : editActiveTab === 'abcitemoverrides' ? (
                      <ShopAbcItemOverridesTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'additionaldefinitions' ? (
                      <ShopAdditionalDefinitionsTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'customers' ? (
                      <ShopCustomersTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'image' ? (
                      <ShopImageTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : editActiveTab === 'licensedmodules' ? (
                      <ShopLicensedModulesTab proxyCall={proxyCall} shopId={row.Id} />
                    ) : (
                      <ShopDrawerContentCheckTab proxyCall={proxyCall} shopId={row.Id} />
                    )}

                    {editMismatch && (
                      <div className="card" style={{ background: '#fff8e1' }}>
                        <p className="desc" style={{ margin: 0 }}>
                          This Shop's Description ("{editMismatch.shopDescription}") differs from its Location's
                          Description ("{editMismatch.locationDescription}"). Is this intentional?
                        </p>
                        <div className="btn-row" style={{ marginTop: 8 }}>
                          <button className="btn tiny" onClick={() => handleSaveEdit(row, { skipMismatchCheck: true })}>Yes, keep it</button>
                          <button className="btn secondary tiny" onClick={() => { setEditForm((f) => ({ ...f, Description: editMismatch.locationDescription })); setEditMismatch(null); }}>No, use Location's</button>
                        </div>
                      </div>
                    )}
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
        </>
      )}
    </div>
  );
}
