import { useEffect, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpListLanguages, ngcpUpsertLanguage, ngcpDeleteLanguage,
  ngcpListTcposKnownCountries,
} from '../api.js';

const SYSTEM_PARAMETERS_PATH = '/api/erp/1.0/SystemParameters';
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
// `SystemParameters.Keyboardlayout2Id` has no FK annotation in the swagger, but `KeyboardLayouts2`
// (`Id`/`Code`/`Description`) is a real Kumo entity whose name matches closely enough (registered
// keyboard layouts) that it's the obvious target — used below to turn that field from a raw id box
// into a proper dropdown of tcPOS's actually-registered layouts.
const KEYBOARD_LAYOUTS_PATH = '/api/erp/1.0/KeyboardLayouts2';
// Used by RoundingTab. `Payments` (21 fields, `Id`/`Code`/`Description`) is small and enumerable —
// realistically a handful of rows (cash, card, voucher, …) — matching the real "Rounding" tab's
// plain (non-search) "Payment" dropdown. `SysparamRoundedPayments` (`Id`/`PaymentId`, no FK back to a
// specific SystemParameters row) backs the "Apply for payment" grid; it doesn't need that FK because
// SystemParameters is a singleton — every row in it implicitly belongs to "the" one record.
const PAYMENTS_PATH = '/api/erp/1.0/Payments';
const SYSPARAM_ROUNDED_PAYMENTS_PATH = '/api/erp/1.0/SysparamRoundedPayments';

// Admin > System > "System parameters definition" is its own top-level
// screen (separate tab-strip from Pricelevels/Operators definitions, per a
// screenshot of the real window) with 7 sub-tabs of its own. Only "Other
// parameters" has been screenshotted/confirmed so far — the rest are left as
// plain placeholders rather than guessed, same treatment ShopsManagerPage
// gives the ~23 real Shop tabs this app doesn't model.
const TABS = [
  { key: 'main', label: 'Main parameters' },
  { key: 'rounding', label: 'Rounding' },
  { key: 'sales', label: 'Sales parameters' },
  { key: 'other', label: 'Other parameters' },
  { key: 'log', label: 'Log / Housekeeping' },
  { key: 'updater', label: 'Updater service' },
  { key: 'tables', label: 'Tables form custom functions' },
];

// `SystemParameters` (90 fields per the Kumo API reference) is a singleton —
// the real Admin screen is one non-repeating form, not a list+detail like
// every other "Manage X" page here. There's no swagger annotation that says
// "there is only ever one row"; this is inferred from the Admin screen
// itself. GET the list, use whichever record comes back first.
//
// Field set below is everything from a screenshot of the real "Other
// parameters" tab that maps 1:1 onto a confirmed `SystemParameters` field —
// `SupplementsToBottom` is documented in the swagger only as a bare
// `enum (0,1)` with no value labels, so "Top of list"/"Bottom of list" here
// is a guess (flagged, same as this project's other undecoded enums). This
// tab's "Decimals Allowed" checkbox originally paired with a guessed
// `RoundFactorScope` dropdown too (also unlabeled `enum (0,1)`, the only
// other candidate at the time) — moved to RoundingTab once a screenshot of
// the real "Rounding" tab confirmed `RoundFactorScope` actually belongs
// there (real values "Transaction total"/similar), so nothing confirmed
// remains to pair with "Decimals Allowed" here. `ArticlesAutoNumber` is shown as a
// single raw text field rather than reproducing the real screen's 4-control
// mini builder (digit count / include group code / min group code length /
// live sample) — that mask's actual string syntax isn't documented anywhere
// available here, so guessing an encoding for it risked writing bytes into
// a real record that don't mean what the UI implies. The real screen's
// "Automatic lock of Admin" section has NO matching field anywhere in
// SystemParameters' 90 fields — almost certainly a local desktop Admin-app
// setting, not part of the Kumo API at all — so it's omitted rather than
// faked.
const CHECKBOX_FIELDS = [
  { key: 'ShowCreditBalance', label: 'Show credit balance' },
  { key: 'ShowPrepayBalance', label: 'Show prepayment balance' },
  { key: 'ShowPrepayCardNum', label: 'Show prepayment card number' },
  { key: 'ShowCreditCardNum', label: 'Show credit card number' },
  { key: 'ShowCustomerName', label: 'Show customer name' },
  { key: 'ShowPrepayBalancesDet', label: 'Show prepayment balance details' },
  { key: 'AgeCheckFromCard', label: 'Age check from card' },
];

// Unlabeled `enum (0,1)` in the swagger — guessed pairing, not live-confirmed.
const LIST_POSITION_OPTIONS = [
  ['0', 'Top of list'],
  ['1', 'Bottom of list'],
];

// --- Main parameters tab — built from a screenshot of the real "Main parameters" tab -----------------
// Every field below maps onto a confirmed `SystemParameters` field EXCEPT where flagged; several of the
// screenshot's fields turned out not to live on SystemParameters at all once cross-checked against the
// swagger, and are handled differently (see MainParametersTab's own comments for the two real
// discrepancies: the "Decimal digits/Optional decimals/Decimal symbol/Digit grouping symbol/System
// currency symbol/Display currency" cluster, and the barcode "Counter" value).
const MAIN_CHECKBOX_FIELDS = [
  { key: 'SaveSerializedTrans', label: 'Save serialized transactions' },
  // GUESS: no SystemParameters field is named anything like "delete and resume functions multishop" —
  // `PartialReversalMultishop` is the closest candidate by elimination (every other boolean on this
  // screenshot already has a confirmed 1:1 match elsewhere), not a confirmed mapping. Flagged, not
  // dropped, since leaving it out entirely would silently lose a real screen field.
  { key: 'PartialReversalMultishop', label: 'Enable delete and resume functions multishop', guessed: true },
  { key: 'DisableP2pTrnSearch', label: 'Disable P2P transaction search' },
  // `PriceChangeByBookdate` is typed `double` (max 9 / min -9) in the swagger, not `boolean`, even though
  // the real screen shows a plain checkbox — same "documented type doesn't match the control it drives"
  // situation as `SupplementsToBottom` on the Other parameters tab. Treated as a 0/1 toggle here; flag
  // if a real deployment ever returns something outside {0,1} for it.
  { key: 'PriceChangeByBookdate', label: 'Use bookkeeping date for price changes', guessed: true },
];

// Unlabeled `enum (1,2,3)` — guessed pairing based on the screenshot showing "ddMMyyyy" selected as
// presumably the first option; not live-confirmed against the other two.
const DATE_FORMAT_OPTIONS = [
  ['1', 'ddMMyyyy'],
  ['2', 'MMddyyyy'],
  ['3', 'yyyyMMdd'],
];

// Real screen shows a "24 hours" dropdown (implying at least a "12 hours" counterpart), but the swagger
// types `TimeFormat` as `double` (max 9 / min -9), not an enum — so unlike DATE_FORMAT_OPTIONS above,
// there's no documented enum to even guess labels for confidently. The two labels themselves are now
// confirmed (explicit instruction: the real dropdown is "24 hours" or "AM/PM", not "12 hours") — only
// which underlying numeric value maps to which label is still an assumption (1/2 in display order),
// since `TimeFormat` isn't a documented enum to check that against.
const TIME_FORMAT_OPTIONS = [
  ['1', '24 hours'],
  ['2', 'AM/PM'],
];

// Unlabeled `enum (1,2)`. Labels confirmed (explicit instruction: the real dropdown is "EAN 8" or
// "EAN 13") — EAN 13 was already confirmed separately as the screenshot's selected value, kept as
// option 1; which of the two values (1/2) EAN 8 actually stores is still an assumption (display
// order), since this is an unlabeled enum in the swagger.
const BARCODE_TYPE_OPTIONS = [
  ['1', 'EAN 13'],
  ['2', 'EAN 8'],
];

// Unlabeled `enum (1,2,3)`. Labels confirmed from a screenshot of the real dropdown, in the order
// shown there ("Any certificate" was already separately confirmed as the screenshot's selected
// value, kept as option 1) — which of the three numeric values each actually stores is still an
// assumption (display order), since this is an unlabeled enum in the swagger.
const SIGNATURE_PLUGIN_OPTIONS = [
  ['1', 'Any certificate'],
  ['2', 'Only TCPOS certificate'],
  ['3', 'All Authorized Issuers'],
];

// Unlabeled `enum (0,1)` — heavily guessed. A screenshot of the real "Rounding" tab confirms
// `RoundFactorScope` is the dropdown right next to "Round factor", showing "Transaction total" as the
// selected value there — but not the other option's label or which numeric value is which. Every
// other 0/1-numbered (not 1/2-numbered) enum elsewhere on `SystemParameters` behaves like a plain
// boolean flag where 1 = "the named behavior is on" (e.g. `BarcodeIsSubstitute`) — assumed here too:
// 1 = "Transaction total" (the confirmed value), 0 = some per-line/per-article alternative, guessed as
// "Line" since that's the natural opposite of rounding the whole transaction. Confirm against a real
// deployment before trusting either label past "Transaction total".
const ROUND_FACTOR_SCOPE_OPTIONS = [
  ['0', 'Line'],
  ['1', 'Transaction total'],
];

// Unlabeled `enum (1,2,3)` — guessed. A screenshot of the real "Rounding" tab's "Payment rounding"
// section confirms "Mathematical round" as the selected value for `PayRoundingMethod`; the other two
// are guessed as the standard round-up/round-down alternatives (matches the same enum(1,2,3) shape
// `Currencies.RoundingMethod` uses elsewhere, unconfirmed there too). Confirm against a real
// deployment before trusting anything past "Mathematical round".
const PAY_ROUNDING_METHOD_OPTIONS = [
  ['1', 'Mathematical round'],
  ['2', 'Round up'],
  ['3', 'Round down'],
];

// Decode-only (read-only display, see MainParametersTab) for the Currency record's own
// `DisplayCurrencySymbol` enum(1,2) — guessed; the screenshot shows "Trailing" selected.
const DISPLAY_CURRENCY_SYMBOL_OPTIONS = [
  ['1', 'Leading'],
  ['2', 'Trailing'],
];

// The four "Dietary Settings" rows — each is a plain `int32` id on SystemParameters (`Dietary<X>Id`).
// The label per row is fixed (matches the screenshot 1:1); the id itself is now a dropdown (was a raw
// number box) built from DIETARY_LIST_OPTIONS below.
const DIETARY_FIELDS = [
  { key: 'DietaryAllergensId', label: 'Allergens' },
  { key: 'DietaryPropertiesId', label: 'Properties' },
  { key: 'DietaryNutrValuesId', label: 'Nutr. Values' },
  { key: 'DietaryOtherInfoId', label: 'Other Information' },
];

// Where this comes from: NOT a Kumo/tcPOS ERP entity — the swagger (kumo_api_reference_full_v2.md)
// has no table named anything like "Dietary"/"Allergen"/"Nutritional" anywhere, and none of the four
// `Dietary<X>Id` fields carry an FK annotation. The real source is almost certainly WOND's
// `getDietarySettings` method ("Allergen / dietary-property definitions" — see wond_api_reference.md),
// which is exactly the kind of catalog these ids would point into. BUT that method's response shape
// is one of the few in the WOND doc with no documented fields at all (contrast `getShops`, which
// documents `shopList[].code`/`.id` and is what wondShop.js's fetchWondShop() already consumes) — so
// wiring a live fetch here would mean guessing JSON field names with nothing to check them against,
// exactly the kind of fabricated-certainty this project avoids elsewhere (see
// Program.cs's TcposKnownCountriesSeedData, behind GET /api/ngcp/tcpos-known-countries, for the same
// "no live source, so hand-curate and flag it" treatment).
//
// What IS confirmed: a screenshot of the real "Allergens" field's picker popup, which lists exactly
// this 4-row grid (Code/Description) plus a blank "None" row. Transcribed here as a fixed, shared
// list reused by all four Dietary*Id dropdowns — same shape the real picker showed for "Allergens"
// specifically, extended to the other three on the reasonable assumption they share one picker. If a
// live capture of a real `getDietarySettings` response (or any other confirmed source) ever turns up,
// swap this out for a fetched list the same way SystemCurrencyId/Keyboardlayout2Id are below.
const DIETARY_LIST_OPTIONS = [
  ['', 'None'],
  ['1', 'Allergens'],
  ['2', 'Properties'],
  ['3', 'Nutritional Values'],
  ['4', 'Other Information'],
];

function toHhMm(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n < 0) return '';
  const h = Math.floor(n / 60).toString().padStart(2, '0');
  const m = Math.floor(n % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
}

export default function SystemParametersPage({ proxyCall, kumoSignedIn }) {
  const [tab, setTab] = useState('main');

  return (
    <div className="card">
      <h2>tcPOS System Management (Vx)</h2>
      <p className="desc">
        Admin › System › System parameters definition — a separate settings screen from the per-record
        "Manage X" pages elsewhere in this app; there is exactly one of these per tcPOS installation.
      </p>
      <div className="tab-strip">
        {TABS.map((t) => (
          <button key={t.key} type="button" className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'main' ? (
        <MainParametersTab proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />
      ) : tab === 'rounding' ? (
        <RoundingTab proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />
      ) : tab === 'other' ? (
        <OtherParametersTab proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />
      ) : (
        <p className="desc" style={{ margin: '10px 0 0' }}>
          "{TABS.find((t) => t.key === tab)?.label}" isn't modeled in this simulator yet — this app only
          builds tabs that have been confirmed against a screenshot of the real Admin screen (the way
          "Other parameters" was). Share one and it can be added the same way.
        </p>
      )}
    </div>
  );
}

// Built from a screenshot of the real "Main parameters" tab. Two real discrepancies surfaced while
// cross-checking every visible field against the `SystemParameters`/`Currencies` swagger schemas —
// worth reading before trusting this tab's field list:
//
// 1. "Decimal digits" / "Optional decimals" / "Decimal symbol" / "Digit grouping symbol" / "System
//    currency symbol" / "Display currency" are all shown **grayed out** on the real screen, right next
//    to the "System currency" picker — and none of them exist anywhere on `SystemParameters`. They're
//    the selected Currency's OWN fields (`Decimals`/`OptionalDecimals`/`DecimalSeparator`/
//    `ThousandSeparator`/`CurrencySymbol`/`DisplayCurrencySymbol` on `Currencies`), just displayed here
//    read-only for convenience once a System currency is picked — exactly why they're grayed out on the
//    real screen (you'd edit them on that Currency's own record, not here). Implemented the same way:
//    read-only, derived from whichever Currency `SystemCurrencyId` points at, never sent back on Save.
// 2. The real screen's Barcode "Counter" box shows a plain number (e.g. "0") that reads like a running
//    sequence value — but `SystemParameters` has no field shaped like that; the only barcode-counter-
//    related field is `BarcodeCounter`, an `enum (7,11)` (a digit-LENGTH setting, not a running value).
//    Rather than silently wire a literal running counter onto a 7/11 length enum — which would corrupt
//    it the moment anyone actually saves "0" — this tab exposes `BarcodeCounter` under its own explicit
//    "Counter digits (7 or 11)" label and leaves the screenshot's literal counter value unmodeled, same
//    "flag it and move on" treatment `ArticlesAutoNumber` already gets on the Other parameters tab.
//
// The real screen's "Drawer management for storno transactions" dropdown has no matching field anywhere
// in SystemParameters' 90 fields either — like "Automatic lock of Admin" on the Other parameters tab,
// it's omitted rather than faked; share a schema/screenshot confirming the real field name and it can be
// added.
function MainParametersTab({ proxyCall, kumoSignedIn }) {
  const [recordId, setRecordId] = useState(null);
  const [form, setForm] = useState(null);
  const [currencies, setCurrencies] = useState([]);
  const [keyboardLayouts, setKeyboardLayouts] = useState([]);
  const [tcposKnownCountries, setTcposKnownCountries] = useState([]);
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const loadTokenRef = useRef(0); // MainParametersTab's own load-race guard, unrelated to the fetch below

  async function loadAll() {
    if (!kumoSignedIn) return;
    const token = ++loadTokenRef.current;
    setLoadStatus({ text: 'Loading…', cls: '' });
    const [spResult, curResult, kbResult] = await Promise.all([
      fetchKumoEntities(proxyCall, SYSTEM_PARAMETERS_PATH),
      fetchKumoEntities(proxyCall, CURRENCIES_PATH),
      fetchKumoEntities(proxyCall, KEYBOARD_LAYOUTS_PATH),
    ]);
    if (token !== loadTokenRef.current) return;
    setCurrencies(curResult.ok && Array.isArray(curResult.data) ? curResult.data : []);
    setKeyboardLayouts(kbResult.ok && Array.isArray(kbResult.data) ? kbResult.data : []);
    if (!spResult.ok || !Array.isArray(spResult.data) || spResult.data.length === 0) {
      setLoadStatus({ text: `Could not load SystemParameters (${spResult.status ?? '?'}).`, cls: 'err' });
      return;
    }
    const record = spResult.data[0];
    setRecordId(record.Id);
    setForm({
      Country: record.Country ?? 0,
      SystemCurrencyId: record.SystemCurrencyId ?? '',
      DateFormat: record.DateFormat != null ? String(record.DateFormat) : '1',
      DateSeparator: record.DateSeparator ?? '',
      TimeFormat: record.TimeFormat != null ? String(record.TimeFormat) : '1',
      TimeSeparator: record.TimeSeparator ?? '',
      Keyboardlayout2Id: record.Keyboardlayout2Id ?? '',
      SaveSerializedTrans: !!record.SaveSerializedTrans,
      PartialReversalMultishop: !!record.PartialReversalMultishop,
      DisableP2pTrnSearch: !!record.DisableP2pTrnSearch,
      PriceChangeByBookdate: Number(record.PriceChangeByBookdate) === 1,
      BarcodeType: record.BarcodeType != null ? String(record.BarcodeType) : '1',
      BarcodePrefix: record.BarcodePrefix ?? '',
      BarcodeCounter: record.BarcodeCounter != null ? String(record.BarcodeCounter) : '7',
      BarcodeIsSubstitute: Number(record.BarcodeIsSubstitute) === 1,
      MultisplitRows: record.MultisplitRows ?? 2,
      MultisplitColumns: record.MultisplitColumns ?? 3,
      DietaryAllergensId: record.DietaryAllergensId ?? '',
      DietaryPropertiesId: record.DietaryPropertiesId ?? '',
      DietaryNutrValuesId: record.DietaryNutrValuesId ?? '',
      DietaryOtherInfoId: record.DietaryOtherInfoId ?? '',
      EnableImagesReminders: !!record.EnableImagesReminders,
      DistrGroupFilePrefix: record.DistrGroupFilePrefix ?? '',
      CheckSignaturePlugin: record.CheckSignaturePlugin != null ? String(record.CheckSignaturePlugin) : '1',
      EmptyDrawerCountIsDummy: !!record.EmptyDrawerCountIsDummy,
      SagpCompatibility45x: !!record.SagpCompatibility45x,
    });
    setLoadStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  // This app's own backend (GET /api/ngcp/tcpos-known-countries — migrated 2026-08-21 from a
  // hardcoded constants.js array; see that endpoint's own comment in Program.cs for the "still
  // manual, open question for tcPOS/Zucchetti support" story), not Kumo, so it's fetched once on
  // mount rather than as part of loadAll() above, and doesn't need kumoSignedIn.
  useEffect(() => {
    ngcpListTcposKnownCountries().then((result) => {
      if (Array.isArray(result)) setTcposKnownCountries(result);
    });
  }, []);

  function setField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSave() {
    if (recordId == null) return;
    setSaveStatus({ text: 'Saving…', cls: '' });
    const payload = {
      Country: Number(form.Country) || 0,
      SystemCurrencyId: form.SystemCurrencyId === '' ? null : Number(form.SystemCurrencyId),
      DateFormat: Number(form.DateFormat),
      DateSeparator: form.DateSeparator,
      TimeFormat: Number(form.TimeFormat),
      TimeSeparator: form.TimeSeparator,
      Keyboardlayout2Id: form.Keyboardlayout2Id === '' ? null : Number(form.Keyboardlayout2Id),
      SaveSerializedTrans: form.SaveSerializedTrans,
      PartialReversalMultishop: form.PartialReversalMultishop,
      DisableP2pTrnSearch: form.DisableP2pTrnSearch,
      PriceChangeByBookdate: form.PriceChangeByBookdate ? 1 : 0,
      BarcodeType: Number(form.BarcodeType),
      BarcodePrefix: form.BarcodePrefix,
      BarcodeCounter: Number(form.BarcodeCounter),
      BarcodeIsSubstitute: form.BarcodeIsSubstitute ? 1 : 0,
      MultisplitRows: Number(form.MultisplitRows) || 0,
      MultisplitColumns: Number(form.MultisplitColumns) || 0,
      DietaryAllergensId: form.DietaryAllergensId === '' ? null : Number(form.DietaryAllergensId),
      DietaryPropertiesId: form.DietaryPropertiesId === '' ? null : Number(form.DietaryPropertiesId),
      DietaryNutrValuesId: form.DietaryNutrValuesId === '' ? null : Number(form.DietaryNutrValuesId),
      DietaryOtherInfoId: form.DietaryOtherInfoId === '' ? null : Number(form.DietaryOtherInfoId),
      EnableImagesReminders: form.EnableImagesReminders,
      DistrGroupFilePrefix: form.DistrGroupFilePrefix,
      CheckSignaturePlugin: Number(form.CheckSignaturePlugin),
      EmptyDrawerCountIsDummy: form.EmptyDrawerCountIsDummy,
      SagpCompatibility45x: form.SagpCompatibility45x,
    };
    const result = await updateKumoEntity(proxyCall, SYSTEM_PARAMETERS_PATH, recordId, payload);
    setSaveStatus(result.ok
      ? { text: '✔ Saved', cls: 'ok' }
      : { text: `✘ ${result.status ?? '?'} — ${typeof result.data === 'string' ? result.data : (result.data?.detail || result.data?.title || JSON.stringify(result.data ?? {}))}`.slice(0, 300), cls: 'err' });
    if (result.ok) loadAll();
  }

  if (!kumoSignedIn) {
    return <p className="desc" style={{ margin: '10px 0 0' }}>Sign in to Kumo (see "Connection settings" above) to load System parameters.</p>;
  }
  if (!form) {
    return <p className="desc" style={{ margin: '10px 0 0' }}>{loadStatus.text || 'Loading…'}</p>;
  }

  const selectedCurrency = currencies.find((c) => c.Id === Number(form.SystemCurrencyId)) || null;
  const currencyOptions = currencies
    .slice()
    .sort((a, b) => String(a.Code).localeCompare(String(b.Code)))
    .map((c) => [String(c.Id), [c.Code, c.Description].filter(Boolean).join(' — ')]);
  // Built from tcposKnownCountries (fetched from this app's own backend — GET
  // /api/ngcp/tcpos-known-countries, migrated 2026-08-21 from a hardcoded constants.js array) rather
  // than the full ~249-entry ISO 3166-1 Country reference table — a screenshot of the real tcPOS
  // Admin "Main parameters" Country dropdown confirmed it only ever exposes this fixed 43-country
  // set (plus "Other - Other"), not every country NGCP's reference table knows about. No confirmed
  // "Other" sentinel row exists in that reference table (it's a plain ISO 3166-1 list with no such
  // entry) — 0 is a guess for whatever numeric value the real screen's "Other - Other" option
  // actually stores, prepended here so the dropdown has *some* option that isn't a specific country.
  // The real screen sorts these by ISO alpha-2 code (AR, AT, AU, BE, …); sorted by name here instead,
  // matching how the Currency dropdown just above is built.
  const countryOptions = [
    ['0', 'Other - Other'],
    ...tcposKnownCountries
      .slice()
      .sort((a, b) => String(a.Name).localeCompare(String(b.Name)))
      .map((c) => [String(Number(c.NumericCode)), `${c.Name} (${Number(c.NumericCode)})`]),
  ];
  const keyboardLayoutOptions = [
    ['', '—'],
    ...keyboardLayouts
      .slice()
      .sort((a, b) => String(a.Code).localeCompare(String(b.Code)))
      .map((k) => [String(k.Id), [k.Code, k.Description].filter(Boolean).join(' — ')]),
  ];

  return (
    <div style={{ marginTop: 10 }}>
      <p className="hint" style={{ margin: '0 0 10px' }}>
        Everything on this tab is tcPOS-specific configuration (Admin › System › System parameters
        definition) — it can be set up entirely within tcPOS today, with no dependency on Medusa being
        in place first.
      </p>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Local settings</h3>
          <label>Country</label>
          <select value={String(form.Country)} onChange={(e) => setField('Country', e.target.value)}>
            {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>

          <label>Date format</label>
          <select value={form.DateFormat} onChange={(e) => setField('DateFormat', e.target.value)}>
            {DATE_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">Guessed enum labels/order — swagger only documents `DateFormat` as an unlabeled enum(1,2,3).</p>

          <label>Date separator</label>
          <input type="text" maxLength={1} value={form.DateSeparator} onChange={(e) => setField('DateSeparator', e.target.value)} />

          <label>Time format</label>
          <select value={form.TimeFormat} onChange={(e) => setField('TimeFormat', e.target.value)}>
            {TIME_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">Labels confirmed (24 hours / AM/PM) — which numeric value stores which is still a guess, since `TimeFormat` is typed `double` in the swagger, not a labeled enum.</p>

          <label>Time separator</label>
          <input type="text" maxLength={1} value={form.TimeSeparator} onChange={(e) => setField('TimeSeparator', e.target.value)} />

          <label>Keyboard layout</label>
          <select value={form.Keyboardlayout2Id} onChange={(e) => setField('Keyboardlayout2Id', e.target.value)}>
            {keyboardLayoutOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">Fetched from `KeyboardLayouts2` (`GET /api/erp/1.0/KeyboardLayouts2`) — the registered keyboard layouts tcPOS actually knows about, not a raw id box. No FK annotation ties `Keyboardlayout2Id` to this entity in the swagger, but the name match is close enough to trust; flag if a real deployment shows otherwise.</p>

          <label className="opt">System currency</label>
          <select value={form.SystemCurrencyId} onChange={(e) => setField('SystemCurrencyId', e.target.value)}>
            <option value="">— none —</option>
            {currencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>

          <div style={{ background: '#f5f6fa', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px', marginTop: 8 }}>
            <p className="hint" style={{ margin: '0 0 6px' }}>
              Read-only — these live on the selected Currency's own record, not on SystemParameters (see
              this tab's top comment). Pick a different currency above to change any of them.
            </p>
            {selectedCurrency ? (
              <div style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                <div>Decimal digits: <strong>{selectedCurrency.Decimals}</strong></div>
                <div>Optional decimals: <strong>{selectedCurrency.OptionalDecimals}</strong></div>
                <div>Decimal symbol: <strong>{selectedCurrency.DecimalSeparator}</strong></div>
                <div>Digit grouping symbol: <strong>{selectedCurrency.ThousandSeparator}</strong></div>
                <div>System currency symbol: <strong>{selectedCurrency.CurrencySymbol || '—'}</strong></div>
                <div>
                  Display currency:{' '}
                  <strong>
                    {DISPLAY_CURRENCY_SYMBOL_OPTIONS.find(([v]) => v === String(selectedCurrency.DisplayCurrencySymbol))?.[1] || selectedCurrency.DisplayCurrencySymbol}
                  </strong>
                </div>
              </div>
            ) : (
              <p className="desc" style={{ margin: 0 }}>— pick a System currency to see its decimal/symbol settings —</p>
            )}
          </div>
        </div>

        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Central DB</h3>
          {MAIN_CHECKBOX_FIELDS.map((f) => (
            <div className="checkbox-line" key={f.key}>
              <input
                type="checkbox"
                id={`sp-main-${f.key}`}
                checked={!!form[f.key]}
                onChange={(e) => setField(f.key, e.target.checked)}
              />
              <label htmlFor={`sp-main-${f.key}`}>{f.label}{f.guessed ? ' *' : ''}</label>
            </div>
          ))}
          <p className="hint">* guessed field mapping — see this tab's top comment.</p>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Barcode settings</h3>
          <label>Type</label>
          <select value={form.BarcodeType} onChange={(e) => setField('BarcodeType', e.target.value)}>
            {BARCODE_TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">Labels confirmed (EAN 13 / EAN 8) — which numeric value stores which is still a guess, since `BarcodeType` is an unlabeled enum(1,2) in the swagger.</p>
          <label>Prefix</label>
          <input type="text" maxLength={7} value={form.BarcodePrefix} onChange={(e) => setField('BarcodePrefix', e.target.value)} />
          <label>Counter digits</label>
          <select value={form.BarcodeCounter} onChange={(e) => setField('BarcodeCounter', e.target.value)}>
            <option value="7">7</option>
            <option value="11">11</option>
          </select>
          <p className="hint">
            This is `BarcodeCounter` (a digit-length setting) — the real screen's plain numeric "Counter"
            value isn't modeled here at all; see this tab's top comment.
          </p>
          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-main-BarcodeIsSubstitute"
              checked={!!form.BarcodeIsSubstitute}
              onChange={(e) => setField('BarcodeIsSubstitute', e.target.checked)}
            />
            <label htmlFor="sp-main-BarcodeIsSubstitute">Substitute existing barcode</label>
          </div>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Multi Split settings</h3>
          <label>Rows</label>
          <input type="number" min="0" max="9" value={form.MultisplitRows} onChange={(e) => setField('MultisplitRows', e.target.value)} />
          <label>Columns</label>
          <input type="number" min="0" max="9" value={form.MultisplitColumns} onChange={(e) => setField('MultisplitColumns', e.target.value)} />
        </div>

        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Dietary Settings</h3>
          {DIETARY_FIELDS.map((f) => (
            <div key={f.key}>
              <label className="opt">{f.label}</label>
              <select value={form[f.key]} onChange={(e) => setField(f.key, e.target.value)} style={{ maxWidth: 220 }}>
                {DIETARY_LIST_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          ))}
          <div className="checkbox-line" style={{ marginTop: 6 }}>
            <input
              type="checkbox"
              id="sp-main-EnableImagesReminders"
              checked={!!form.EnableImagesReminders}
              onChange={(e) => setField('EnableImagesReminders', e.target.checked)}
            />
            <label htmlFor="sp-main-EnableImagesReminders">Enable images reminders</label>
          </div>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Distribution Group</h3>
          <label className="opt">Path prefix</label>
          <input type="text" maxLength={255} value={form.DistrGroupFilePrefix} onChange={(e) => setField('DistrGroupFilePrefix', e.target.value)} />

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Signature</h3>
          <label>Plugin certificate</label>
          <select value={form.CheckSignaturePlugin} onChange={(e) => setField('CheckSignaturePlugin', e.target.value)}>
            {SIGNATURE_PLUGIN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">Labels confirmed from a screenshot of the real dropdown — which numeric value stores which is still a guess (display order), since `CheckSignaturePlugin` is an unlabeled enum(1,2,3) in the swagger.</p>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Drawer management</h3>
          <p className="desc">
            "Drawer management for storno transactions" isn't modeled — no matching field found anywhere
            in SystemParameters' 90 fields.
          </p>
          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-main-EmptyDrawerCountIsDummy"
              checked={!!form.EmptyDrawerCountIsDummy}
              onChange={(e) => setField('EmptyDrawerCountIsDummy', e.target.checked)}
            />
            <label htmlFor="sp-main-EmptyDrawerCountIsDummy">Consider as Dummy the drawer counts amounting to 0</label>
          </div>
          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-main-SagpCompatibility45x"
              checked={!!form.SagpCompatibility45x}
              onChange={(e) => setField('SagpCompatibility45x', e.target.checked)}
            />
            <label htmlFor="sp-main-SagpCompatibility45x">Enable search articles by group compatibility with versions 4.5.X</label>
          </div>
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button type="button" className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
      </div>
    </div>
  );
}

// --- Rounding tab — built from a screenshot of the real "Rounding" tab --------------------------------
// Three panels on the real screen ("Rounding" / "Apply difference" / "Payment rounding"), all backed by
// the same `SystemParameters` singleton plus one child list entity:
//
// - "Rounding": "Round factor" is shown GREYED OUT next to a scope dropdown — same tell as the Main
//   parameters tab's Decimal-digits/symbol cluster (also greyed, also currency-derived): it's read-only
//   here because it's not a `SystemParameters` field at all, it's the selected Currency's own
//   `RoundFactor` (see `Currencies`, which — like `Decimals`/`DecimalSeparator`/etc. — mirrors the same
//   shape). The scope dropdown next to it IS a real `SystemParameters` field, `RoundFactorScope`; see
//   ROUND_FACTOR_SCOPE_OPTIONS above for why this replaces the guess that used to sit on the Other
//   parameters tab's "Decimals Allowed" row. "Allow non rounded amounts" has no matching field anywhere
//   in `SystemParameters`' 90 fields — omitted rather than faked, same treatment as "Automatic lock of
//   Admin" on the Other parameters tab.
// - "Apply difference": every field here is a `PayDifference*`/`PayDiff*` field — Article/VAT Free
//   Article/Discount/Payment describe what absorbs the rounding difference. `PayDifferenceArticleId`/
//   `PayDifferenceDiscountId` are FK → `Articles` (53 fields)/`Discounts` (22 fields) — real catalogs
//   with potentially many rows, matching the real screen's magnifying-glass search-picker widget for
//   both. This simulator has no Articles/Discounts manager or search-picker component, so these stay
//   raw id boxes (flagged) rather than faking that widget. `PayDifferencePaymentId` is different:
//   `Payments` is small and enumerable (`Id`/`Code`/`Description`, ~21 fields total, realistically a
//   handful of rows) and the real screen shows a plain dropdown for it (no search icon) — fetched
//   properly below, same treatment as `SystemCurrencyId`/`Keyboardlayout2Id`.
// - "Payment rounding": `PayRoundingMethod`/`PayRoundFactor` are the "Rounding method"/"Payment round
//   factor" fields. "Apply for payment" is a real child list, `SysparamRoundedPayments` (`Id`/
//   `PaymentId` — no FK back to a specific SystemParameters row, since SystemParameters has only ever
//   one row so nothing else is needed) — implemented as a small add/remove grid against that entity,
//   reusing the same Payments list as the dropdown above.
function RoundingTab({ proxyCall, kumoSignedIn }) {
  const [recordId, setRecordId] = useState(null);
  const [form, setForm] = useState(null);
  const [currencies, setCurrencies] = useState([]);
  const [payments, setPayments] = useState([]);
  const [roundedPayments, setRoundedPayments] = useState([]);
  const [addPaymentId, setAddPaymentId] = useState('');
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [gridStatus, setGridStatus] = useState({ text: '', cls: '' });
  const loadTokenRef = useRef(0);

  async function loadAll() {
    if (!kumoSignedIn) return;
    const token = ++loadTokenRef.current;
    setLoadStatus({ text: 'Loading…', cls: '' });
    const [spResult, curResult, payResult, roundedResult] = await Promise.all([
      fetchKumoEntities(proxyCall, SYSTEM_PARAMETERS_PATH),
      fetchKumoEntities(proxyCall, CURRENCIES_PATH),
      fetchKumoEntities(proxyCall, PAYMENTS_PATH),
      fetchKumoEntities(proxyCall, SYSPARAM_ROUNDED_PAYMENTS_PATH),
    ]);
    if (token !== loadTokenRef.current) return;
    setCurrencies(curResult.ok && Array.isArray(curResult.data) ? curResult.data : []);
    setPayments(payResult.ok && Array.isArray(payResult.data) ? payResult.data : []);
    setRoundedPayments(roundedResult.ok && Array.isArray(roundedResult.data) ? roundedResult.data : []);
    if (!spResult.ok || !Array.isArray(spResult.data) || spResult.data.length === 0) {
      setLoadStatus({ text: `Could not load SystemParameters (${spResult.status ?? '?'}).`, cls: 'err' });
      return;
    }
    const record = spResult.data[0];
    setRecordId(record.Id);
    setForm({
      SystemCurrencyId: record.SystemCurrencyId ?? '',
      RoundFactorScope: record.RoundFactorScope != null ? String(record.RoundFactorScope) : '1',
      PayRoundLimitLow: record.PayRoundLimitLow ?? '',
      PayDiffChangeMode: !!record.PayDiffChangeMode,
      PayDifferenceArticleId: record.PayDifferenceArticleId ?? '',
      PayDiffArticleVatFree: !!record.PayDiffArticleVatFree,
      PayDifferenceDiscountId: record.PayDifferenceDiscountId ?? '',
      PayDifferencePaymentId: record.PayDifferencePaymentId ?? '',
      PayRoundingMethod: record.PayRoundingMethod != null ? String(record.PayRoundingMethod) : '1',
      PayRoundFactor: record.PayRoundFactor ?? '',
    });
    setLoadStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  function setField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSave() {
    if (recordId == null) return;
    setSaveStatus({ text: 'Saving…', cls: '' });
    const payload = {
      RoundFactorScope: Number(form.RoundFactorScope),
      PayRoundLimitLow: form.PayRoundLimitLow === '' ? null : Number(form.PayRoundLimitLow),
      PayDiffChangeMode: form.PayDiffChangeMode,
      PayDifferenceArticleId: form.PayDifferenceArticleId === '' ? null : Number(form.PayDifferenceArticleId),
      PayDiffArticleVatFree: form.PayDiffArticleVatFree,
      PayDifferenceDiscountId: form.PayDifferenceDiscountId === '' ? null : Number(form.PayDifferenceDiscountId),
      PayDifferencePaymentId: form.PayDifferencePaymentId === '' ? null : Number(form.PayDifferencePaymentId),
      PayRoundingMethod: Number(form.PayRoundingMethod),
      PayRoundFactor: form.PayRoundFactor === '' ? null : Number(form.PayRoundFactor),
    };
    const result = await updateKumoEntity(proxyCall, SYSTEM_PARAMETERS_PATH, recordId, payload);
    setSaveStatus(result.ok
      ? { text: '✔ Saved', cls: 'ok' }
      : { text: `✘ ${result.status ?? '?'} — ${typeof result.data === 'string' ? result.data : (result.data?.detail || result.data?.title || JSON.stringify(result.data ?? {}))}`.slice(0, 300), cls: 'err' });
    if (result.ok) loadAll();
  }

  async function handleAddRoundedPayment() {
    if (addPaymentId === '') return;
    setGridStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, SYSPARAM_ROUNDED_PAYMENTS_PATH, { PaymentId: Number(addPaymentId) });
    if (!result.ok) {
      setGridStatus({ text: `✘ ${result.status ?? '?'} — ${typeof result.data === 'string' ? result.data : (result.data?.detail || result.data?.title || JSON.stringify(result.data ?? {}))}`.slice(0, 300), cls: 'err' });
      return;
    }
    setAddPaymentId('');
    const listResult = await fetchKumoEntities(proxyCall, SYSPARAM_ROUNDED_PAYMENTS_PATH);
    setRoundedPayments(listResult.ok && Array.isArray(listResult.data) ? listResult.data : []);
    setGridStatus({ text: '', cls: '' });
  }

  async function handleRemoveRoundedPayment(id) {
    setGridStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SYSPARAM_ROUNDED_PAYMENTS_PATH, id);
    if (!result.ok) {
      setGridStatus({ text: `✘ ${result.status ?? '?'} — ${typeof result.data === 'string' ? result.data : (result.data?.detail || result.data?.title || JSON.stringify(result.data ?? {}))}`.slice(0, 300), cls: 'err' });
      return;
    }
    setRoundedPayments((prev) => prev.filter((r) => r.Id !== id));
    setGridStatus({ text: '', cls: '' });
  }

  if (!kumoSignedIn) {
    return <p className="desc" style={{ margin: '10px 0 0' }}>Sign in to Kumo (see "Connection settings" above) to load System parameters.</p>;
  }
  if (!form) {
    return <p className="desc" style={{ margin: '10px 0 0' }}>{loadStatus.text || 'Loading…'}</p>;
  }

  const selectedCurrency = currencies.find((c) => c.Id === Number(form.SystemCurrencyId)) || null;
  const paymentOptions = [
    ['', '—'],
    ...payments
      .slice()
      .sort((a, b) => String(a.Code).localeCompare(String(b.Code)))
      .map((p) => [String(p.Id), [p.Code, p.Description].filter(Boolean).join(' — ')]),
  ];
  const paymentLabel = (id) => {
    const p = payments.find((x) => x.Id === id);
    return p ? [p.Code, p.Description].filter(Boolean).join(' — ') : `#${id}`;
  };
  // Payments already applied to (kept out of the "Apply for payment" add-dropdown so the same payment
  // can't be added twice — the real grid doesn't show duplicate-prevention UI, but silently allowing a
  // second identical row would just be confusing, not a feature).
  const appliedPaymentIds = new Set(roundedPayments.map((r) => r.PaymentId));
  const addablePaymentOptions = paymentOptions.filter(([v]) => v === '' || !appliedPaymentIds.has(Number(v)));

  return (
    <div style={{ marginTop: 10 }}>
      <p className="hint" style={{ margin: '0 0 10px' }}>
        Everything on this tab is tcPOS-specific configuration — it can be set up entirely within
        tcPOS today, with no dependency on Medusa being in place first.
      </p>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Rounding</h3>
          <label>Round factor</label>
          <div style={{ background: '#f5f6fa', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px' }}>
            {selectedCurrency ? (
              <div style={{ fontSize: 12.5 }}><strong>{selectedCurrency.RoundFactor}</strong></div>
            ) : (
              <p className="desc" style={{ margin: 0 }}>— pick a System currency on the Main parameters tab to see this —</p>
            )}
          </div>
          <p className="hint">Read-only — this is the selected Currency's own `RoundFactor`, not a `SystemParameters` field; same pattern as the Main parameters tab's decimal/symbol cluster.</p>

          <label>Scope</label>
          <select value={form.RoundFactorScope} onChange={(e) => setField('RoundFactorScope', e.target.value)}>
            {ROUND_FACTOR_SCOPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">`RoundFactorScope` — "Transaction total" confirmed via screenshot; "Line" and the value/label pairing are guessed. See this tab's top comment.</p>

          <p className="hint" style={{ marginTop: 10 }}>
            "Allow non rounded amounts" isn't modeled — no matching field exists anywhere in
            SystemParameters' 90 fields.
          </p>
        </div>

        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Apply difference</h3>
          <label>Rounding limit low</label>
          <input type="number" step="0.001" min="-99.999" max="99.999" value={form.PayRoundLimitLow} onChange={(e) => setField('PayRoundLimitLow', e.target.value)} />
          <p className="hint">`PayRoundLimitLow`.</p>

          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-round-PayDiffChangeMode"
              checked={!!form.PayDiffChangeMode}
              onChange={(e) => setField('PayDiffChangeMode', e.target.checked)}
            />
            <label htmlFor="sp-round-PayDiffChangeMode">Don't consider change</label>
          </div>
          <p className="hint">`PayDiffChangeMode` — name match is close but unconfirmed against a real deployment.</p>

          <label className="opt">Article (raw id)</label>
          <input type="number" value={form.PayDifferenceArticleId} onChange={(e) => setField('PayDifferenceArticleId', e.target.value)} />
          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-round-PayDiffArticleVatFree"
              checked={!!form.PayDiffArticleVatFree}
              onChange={(e) => setField('PayDiffArticleVatFree', e.target.checked)}
            />
            <label htmlFor="sp-round-PayDiffArticleVatFree">VAT Free Article</label>
          </div>

          <label className="opt">Discount (raw id)</label>
          <input type="number" value={form.PayDifferenceDiscountId} onChange={(e) => setField('PayDifferenceDiscountId', e.target.value)} />
          <p className="hint">
            `PayDifferenceArticleId`/`PayDifferenceDiscountId` are FK → `Articles`/`Discounts` — large
            catalogs the real screen browses via a search-picker widget (magnifying-glass icon) this
            simulator doesn't reproduce; shown as raw ids instead.
          </p>

          <label>Payment</label>
          <select value={form.PayDifferencePaymentId} onChange={(e) => setField('PayDifferencePaymentId', e.target.value)}>
            {paymentOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">`PayDifferencePaymentId`, fetched from `Payments` — the real screen shows a plain dropdown here (no search icon), unlike Article/Discount above.</p>
        </div>
      </div>

      <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Payment rounding</h3>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ minWidth: 320 }}>
          <label>Rounding method</label>
          <select value={form.PayRoundingMethod} onChange={(e) => setField('PayRoundingMethod', e.target.value)}>
            {PAY_ROUNDING_METHOD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint">`PayRoundingMethod` — "Mathematical round" confirmed via screenshot; "Round up"/"Round down" are guessed.</p>

          <label>Payment round factor</label>
          <input type="number" step="0.001" value={form.PayRoundFactor} onChange={(e) => setField('PayRoundFactor', e.target.value)} />
          <p className="hint">`PayRoundFactor`.</p>
        </div>

        <div style={{ minWidth: 320 }}>
          <label className="opt">Apply for payment</label>
          <table className="mini">
            <thead><tr><th>Payment</th><th></th></tr></thead>
            <tbody>
              {roundedPayments.length === 0 ? (
                <tr><td colSpan={2} className="desc">No payments yet — add one below.</td></tr>
              ) : roundedPayments.map((r) => (
                <tr key={r.Id}>
                  <td>{paymentLabel(r.PaymentId)}</td>
                  <td><button type="button" className="btn secondary" onClick={() => handleRemoveRoundedPayment(r.Id)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 6 }}>
            <select value={addPaymentId} onChange={(e) => setAddPaymentId(e.target.value)} style={{ flex: 1 }}>
              {addablePaymentOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <button type="button" className="btn secondary" disabled={addPaymentId === ''} onClick={handleAddRoundedPayment}>Add</button>
          </div>
          <span className={`status-line ${gridStatus.cls}`}>{gridStatus.text}</span>
          <p className="hint">
            `SysparamRoundedPayments` — a real child entity (`Id`/`PaymentId`), not part of the
            `SystemParameters` record itself; added/removed here via its own create/delete endpoints.
          </p>
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button type="button" className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
      </div>
    </div>
  );
}

function OtherParametersTab({ proxyCall, kumoSignedIn }) {
  const [recordId, setRecordId] = useState(null);
  const [form, setForm] = useState(null);
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const loadTokenRef = useRef(0);

  async function loadParams() {
    if (!kumoSignedIn) return;
    const token = ++loadTokenRef.current;
    setLoadStatus({ text: 'Loading…', cls: '' });
    const result = await fetchKumoEntities(proxyCall, SYSTEM_PARAMETERS_PATH);
    if (token !== loadTokenRef.current) return;
    if (!result.ok || !Array.isArray(result.data) || result.data.length === 0) {
      setLoadStatus({ text: `Could not load SystemParameters (${result.status ?? '?'}).`, cls: 'err' });
      return;
    }
    const record = result.data[0];
    setRecordId(record.Id);
    setForm({
      ShowCreditBalance: !!record.ShowCreditBalance,
      ShowPrepayBalance: !!record.ShowPrepayBalance,
      ShowPrepayCardNum: !!record.ShowPrepayCardNum,
      ShowCreditCardNum: !!record.ShowCreditCardNum,
      ShowCustomerName: !!record.ShowCustomerName,
      ShowPrepayBalancesDet: !!record.ShowPrepayBalancesDet,
      AgeCheckFromCard: !!record.AgeCheckFromCard,
      DecimalsAllowed: !!record.DecimalsAllowed,
      SupplementsToBottom: record.SupplementsToBottom != null ? String(record.SupplementsToBottom) : '',
      AutoRefresh: record.AutoRefresh ?? 0,
      ArticlesAutoNumber: record.ArticlesAutoNumber ?? '',
      PinLength: record.PinLength ?? 4,
      CustomPalette: record.CustomPalette ?? '',
      RepHrShowCodeOnly: !!record.RepHrShowCodeOnly,
      MultiCountry: !!record.MultiCountry,
    });
    setLoadStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadParams();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  function setField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSave() {
    if (recordId == null) return;
    setSaveStatus({ text: 'Saving…', cls: '' });
    const payload = {
      ...form,
      SupplementsToBottom: form.SupplementsToBottom === '' ? null : Number(form.SupplementsToBottom),
      AutoRefresh: Number(form.AutoRefresh) || 0,
      PinLength: Number(form.PinLength) || 4,
    };
    const result = await updateKumoEntity(proxyCall, SYSTEM_PARAMETERS_PATH, recordId, payload);
    setSaveStatus(result.ok
      ? { text: '✔ Saved', cls: 'ok' }
      : { text: `✘ ${result.status ?? '?'} — ${typeof result.data === 'string' ? result.data : (result.data?.detail || result.data?.title || JSON.stringify(result.data ?? {}))}`.slice(0, 300), cls: 'err' });
    if (result.ok) loadParams();
  }

  if (!kumoSignedIn) {
    return <p className="desc" style={{ margin: '10px 0 0' }}>Sign in to Kumo (see "Connection settings" above) to load System parameters.</p>;
  }
  if (!form) {
    return <p className="desc" style={{ margin: '10px 0 0' }}>{loadStatus.text || 'Loading…'}</p>;
  }

  return (
    <div style={{ marginTop: 10 }}>
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Data display settings</h3>
          {CHECKBOX_FIELDS.map((f) => (
            <div className="checkbox-line" key={f.key}>
              <input
                type="checkbox"
                id={`sp-${f.key}`}
                checked={!!form[f.key]}
                onChange={(e) => setField(f.key, e.target.checked)}
              />
              <label htmlFor={`sp-${f.key}`}>{f.label}</label>
            </div>
          ))}
          <div className="checkbox-line" style={{ marginTop: 10 }}>
            <input
              type="checkbox"
              id="sp-DecimalsAllowed"
              checked={!!form.DecimalsAllowed}
              onChange={(e) => setField('DecimalsAllowed', e.target.checked)}
            />
            <label htmlFor="sp-DecimalsAllowed">Decimals Allowed</label>
          </div>
          <p className="hint">
            The real screen shows an adjacent dropdown here too — previously modeled using
            `RoundFactorScope`, the only other unlabeled enum(0,1) on `SystemParameters` at the time. A
            screenshot of the real "Rounding" tab has since confirmed `RoundFactorScope` is actually the
            scope selector next to that tab's "Round factor" (its real values are "Transaction total" /
            similar, not a list position) — moved there, see RoundingTab. That leaves nothing confirmed
            to pair with "Decimals Allowed" here, so it's shown alone until a real field turns up.
          </p>

          <label>Supplements position</label>
          <select value={form.SupplementsToBottom} onChange={(e) => setField('SupplementsToBottom', e.target.value)}>
            <option value="">— not set —</option>
            {LIST_POSITION_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>

          <label>Interval for automatic refresh of grids (minutes)</label>
          <input
            type="number" min="0" max="1439"
            value={form.AutoRefresh}
            onChange={(e) => setField('AutoRefresh', e.target.value)}
          />
          <p className="hint">Shown as HH:MM in the real Admin — {toHhMm(form.AutoRefresh) || '—'}.</p>
        </div>

        <div style={{ minWidth: 320 }}>
          <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Articles auto-numbering</h3>
          <label className="opt">Auto-number format (raw)</label>
          <input
            type="text" maxLength={20}
            value={form.ArticlesAutoNumber}
            onChange={(e) => setField('ArticlesAutoNumber', e.target.value)}
          />
          <p className="hint">
            The real screen builds this from 4 separate controls (digit count / include group code /
            minimum group-code length / a live sample) — the exact mask syntax those controls write
            isn't documented anywhere available here, so this shows the underlying stored string
            (`ArticlesAutoNumber`, max 20 chars) directly rather than guessing an encoding for it.
          </p>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Operator login PIN</h3>
          <label>PIN length (min. 4)</label>
          <input
            type="number" min="4" max="12"
            value={form.PinLength}
            onChange={(e) => setField('PinLength', e.target.value)}
          />

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Custom Palette</h3>
          <label className="opt">Palette data (raw)</label>
          <input
            type="text" maxLength={512}
            value={form.CustomPalette}
            onChange={(e) => setField('CustomPalette', e.target.value)}
          />
          <p className="hint">The real screen is a 10-swatch color picker; this shows the underlying stored string directly.</p>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Report display settings</h3>
          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-RepHrShowCodeOnly"
              checked={!!form.RepHrShowCodeOnly}
              onChange={(e) => setField('RepHrShowCodeOnly', e.target.checked)}
            />
            <label htmlFor="sp-RepHrShowCodeOnly">Show code only in report headers</label>
          </div>

          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Multi Country system</h3>
          <div className="checkbox-line">
            <input
              type="checkbox"
              id="sp-MultiCountry"
              checked={!!form.MultiCountry}
              onChange={(e) => setField('MultiCountry', e.target.checked)}
            />
            <label htmlFor="sp-MultiCountry">Enable Multicountry</label>
          </div>
          <p className="hint">
            `MultiCountry` on the same `SystemParameters` record as everything else on this tab —
            confirmed as a real field via a full schema dump of this installation's SQL Server database
            (`system_parameters.multi_country`), not yet screenshotted from the real Admin screen itself,
            so its exact placement/section on the real "Other parameters" tab is unconfirmed — only that
            it lives on SystemParameters and round-trips through this same GET/PUT like every other
            checkbox here.
          </p>
        </div>
      </div>

      <p className="hint" style={{ marginTop: 12 }}>
        The real screen's "Automatic lock of Admin" section (period of inactivity before locking the
        Admin app) has no matching field anywhere in SystemParameters' 90 fields — it's almost certainly
        a local desktop Admin-app setting, not part of the Kumo API, so it isn't shown here.
      </p>

      <div className="btn-row">
        <button type="button" className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
      </div>

      <LanguagesGrid />
    </div>
  );
}

// Admin > System > System parameters > Other parameters > "Languages" grid —
// NOT a Kumo entity (no Languages/Language lookup table exists anywhere in
// the Kumo API), so this is entirely NGCP-side bookkeeping via
// /api/ngcp/languages. This is also the single source of truth
// TranslationsPopup.jsx reads instead of a hardcoded constants.js list.
//
// IMPORTANT — nothing in this grid is live with Kumo, not even Enabled/Main.
// There's no Kumo entity for any of it (see above), so ticking/unticking a
// checkbox here only ever updates this app's own local ledger; it has zero
// effect on the real tcPOS installation, and a change made in the real
// Admin screen (enabling a new language, changing which one is Main) will
// NOT show up here automatically either. The two copies can drift silently.
// Hence the "EDIT IN TCPOS ONLY" banner below — treat the real Admin screen
// as the single source of truth for Enabled/Main, and mirror any change
// here by hand afterwards if you want this simulator to stay accurate.
//
// English-name suffixes in the Language column (below) are purely a display
// convenience — real tcPOS doesn't show them, and `name` itself (the value
// actually persisted/matched-by-name in Program.cs's LanguageSeedData) is
// untouched, native-script only.
// Exported (not just used by LanguagesGrid below) so ShopsManagerPage.jsx /
// HierarchyPage.jsx can render the same "Deutsch (German)"-style labels for
// the Shop "Language 1"/"Language 2" dropdowns (Main definitions tab,
// `shops.lang1hash`/`lang2hash`) without duplicating this map a second time.
export const ENGLISH_NAME_BY_NATIVE_NAME = {
  'Čeština': 'Czech',
  'Dansk': 'Danish',
  'Deutsch': 'German',
  'Eesti': 'Estonian',
  'Español': 'Spanish',
  'Français': 'French',
  'Hrvatski': 'Croatian',
  'Italiano': 'Italian',
  'Magyar': 'Hungarian',
  'Nederlands': 'Dutch',
  'Norsk': 'Norwegian',
  'Polski': 'Polish',
  'Português': 'Portuguese',
  'Suomi': 'Finnish',
  'Română': 'Romanian',
  'Русский язык': 'Russian',
  'Svenska': 'Swedish',
  'Slovenščina': 'Slovenian',
  'ไทย': 'Thai',
  'Türkçe': 'Turkish',
  'Українська': 'Ukrainian',
  '简体中文': 'Simplified Chinese',
  '繁体中文': 'Traditional Chinese',
  '日本語': 'Japanese',
  'हिन्दी': 'Hindi',
  'العربية': 'Arabic',
  'Български': 'Bulgarian',
  'Ελληνικά': 'Greek',
};

export function displayLanguageName(name) {
  if (name === 'English') return name; // no "(English)" next to itself
  const english = ENGLISH_NAME_BY_NATIVE_NAME[name];
  return english ? `${name} (${english})` : name; // unknown/hand-added rows: no suffix, nothing to guess
}

function LanguagesGrid() {
  const [languages, setLanguages] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [rowStatus, setRowStatus] = useState({});
  const [newName, setNewName] = useState('');
  const [addStatus, setAddStatus] = useState({ text: '', cls: '' });

  async function load() {
    const result = await ngcpListLanguages();
    setLanguages(Array.isArray(result) ? [...result].sort((a, b) => (a.name || '').localeCompare(b.name || '')) : []);
    setLoaded(true);
  }

  useEffect(() => { load(); }, []);

  function setRowStat(id, text, cls) {
    setRowStatus((prev) => ({ ...prev, [id]: { text, cls } }));
  }

  async function patchRow(row, patch) {
    setRowStat(row.id, 'Saving…', '');
    const result = await ngcpUpsertLanguage({ ...row, ...patch });
    if (result?.error) {
      setRowStat(row.id, `✘ ${result.error}`, 'err');
      return;
    }
    setRowStat(row.id, '✔', 'ok');
    await load();
  }

  async function handleDelete(row) {
    setRowStat(row.id, 'Deleting…', '');
    await ngcpDeleteLanguage(row.id);
    await load();
  }

  async function handleAdd() {
    const name = newName.trim();
    if (!name) return;
    setAddStatus({ text: 'Adding…', cls: '' });
    const result = await ngcpUpsertLanguage({ name, enabled: false, main: false, kumoLanguageId: null });
    if (result?.error) {
      setAddStatus({ text: `✘ ${result.error}`, cls: 'err' });
      return;
    }
    setNewName('');
    setAddStatus({ text: '', cls: '' });
    await load();
  }

  return (
    <div style={{ marginTop: 22 }}>
      <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Languages</h3>
      <div style={{ background: '#fff8e6', border: '1px solid var(--warn)', borderRadius: 6, padding: '8px 10px', margin: '0 0 10px' }}>
        <p style={{ margin: 0, fontWeight: 700, color: 'var(--warn)' }}>!! EDIT IN TCPOS ONLY !!</p>
        <p className="desc" style={{ margin: '4px 0 0' }}>
          Enabled/Main are NOT live with Kumo — same as the rest of this table, there is no Languages
          entity in the Kumo API at all, so this grid is a local, hand-maintained mirror only. Ticking a
          box here does not change the real tcPOS installation, and enabling/disabling a language (or
          changing which one is Main) in the real Admin screen will not update here automatically either.
          Make the actual change in tcPOS Admin first, then mirror it here by hand if you want this
          simulator to stay in sync.
        </p>
      </div>
      <p className="desc" style={{ margin: '0 0 8px' }}>
        Not a Kumo entity — hand-maintained here (in this app's own NGCP ledger) to match the real
        Admin grid's Enabled/Main checkboxes, plus one extra column ("Kumo LanguageId") the real screen
        doesn't show at all: the numeric id every translation table (`Lan&lt;Entity&gt;.LanguageId`)
        actually stores rows under. Leave it blank until you've confirmed the real value for a language
        (see the project notes for how) — a blank/wrong id here is exactly why saving a translation can
        400. Language names are shown with their English translation in parentheses for readability
        (e.g. "Deutsch (German)") — English itself is the only one shown without one.
      </p>
      <div style={{ background: '#fff8e6', border: '1px solid var(--warn)', borderRadius: 6, padding: '8px 10px', margin: '0 0 10px' }}>
        <p className="desc" style={{ margin: 0 }}>
          <strong>TODO — ask Emilio:</strong> whether there's an official/documented way to resolve a
          `language_id` to its language name (a lookup table, an endpoint, anything) — every id in this
          list so far was confirmed by hand, one at a time, by cross-referencing a live SQL query against
          `system_languages` with the real Admin's own Language picker screenshots. `system_languages`
          itself only has `language_id`/`enabled`/`main_language`, no name column, so there's currently no
          programmatic way to do this lookup at all.
        </p>
      </div>
      {!loaded ? (
        <p className="desc">Loading…</p>
      ) : (
        <table className="summary-table">
          <thead>
            <tr>
              <th>Language</th>
              <th>Enabled</th>
              <th>Main</th>
              <th>Kumo LanguageId</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {languages.map((row) => (
              <tr key={row.id}>
                <td>{displayLanguageName(row.name)}</td>
                <td>
                  <input
                    type="checkbox"
                    checked={!!row.enabled}
                    onChange={(e) => patchRow(row, { enabled: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={!!row.main}
                    onChange={(e) => patchRow(row, { main: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="number"
                    style={{ width: 90 }}
                    value={row.kumoLanguageId ?? ''}
                    placeholder="unconfirmed"
                    onChange={(e) => patchRow(row, { kumoLanguageId: e.target.value === '' ? null : Number(e.target.value) })}
                  />
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" className="btn muted tiny" onClick={() => handleDelete(row)}>Delete</button>
                  <span className={`status-line ${rowStatus[row.id]?.cls || ''}`} style={{ marginLeft: 6 }}>{rowStatus[row.id]?.text}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row" style={{ marginTop: 10, alignItems: 'flex-end' }}>
        <div style={{ maxWidth: 260 }}>
          <label className="opt">Add a language not listed above</label>
          <input type="text" maxLength={40} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Slovenčina" />
        </div>
        <div style={{ flex: 'none' }}>
          <button type="button" className="btn secondary" style={{ marginTop: 20 }} onClick={handleAdd}>Add</button>
        </div>
        <span className={`status-line ${addStatus.cls}`} style={{ marginTop: 24 }}>{addStatus.text}</span>
      </div>
    </div>
  );
}
