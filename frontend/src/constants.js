// Reference data used by the Region form.
//
// The Country dropdown (formerly a hardcoded 35-country COUNTRIES array
// here, alongside a matching NUMERIC_TO_ALPHA2 lookup) now comes from NGCP's
// own pre-populated Country reference table instead — the full ~249-entry
// ISO 3166-1 list, seeded server-side (Program.cs's CountryReferenceSeedData)
// and fetched at runtime via api.js's ngcpListCountryReference(). See
// CountryReferenceManagerPage.jsx (#/manage/countries) for the browse/
// archive UI, and RegionStep.jsx/QuickCreatePage.jsx/RegionsManagerPage.jsx/
// RegionTaxesStep.jsx/App.jsx for where the dropdown and the numeric-code-
// to-alpha-2 lookup (needed for Medusa's Region.countries[]/TaxRegion.
// country_code, which want lower-case alpha-2, not tcPOS's ISO numeric) are
// each derived from it.

// Migrated 2026-08-21 into its own backend table (Program.cs's
// TcposKnownCountriesSeedData, seeded into ngcp_tcpos_known_countries) and served over
// GET /api/ngcp/tcpos-known-countries (api.js's ngcpListTcposKnownCountries()) — this file no longer
// carries the list itself. Consumers: CountryReferenceManagerPage.jsx's "Sync with tcPOS" action
// (#/manage/countries) and SystemParametersPage.jsx's "Main parameters" Country dropdown, both now
// fetching it instead of importing a constant. THIS LIST IS STILL MANUAL server-side, and the same
// open question to tcPOS/Zucchetti support (is there a live way to get it, and how would a new
// country get added to tcPOS in the future?) applies — see TcposKnownCountriesSeedData's own comment
// in Program.cs for the full story, not repeated here now that this file no longer owns the data.

// ISO 3166-1 numeric codes for the countries where the TCPOS.net User Manual
// (8.2.1, "Tax overrides (Country Specific)") documents RegionTaxes' "Region
// tax" feature as actually existing/consumed — everywhere else it's "hidden
// in the ribbon". See RegionTaxesStep.jsx for how this is used.
// ⚠ UNCONFIRMED, found 2026-08-23: the live tcPOS DB's own `region_taxes` table comment reads
// "Used only in US" — no mention of Canada/Singapore, contradicting this manual-sourced list.
// Kept as-is (manual is the broader claim) but treat Canada/Singapore as unverified until checked
// against a live system or Zucchetti support; only United States is confirmed by both sources.
// See ngcp_region_state_required_countries.md (project memory) for the fuller writeup — this is a
// separate list from RegionStateRequiredCountriesSeedData (Program.cs), which has its own,
// differently-conflicting manual-vs-DB-comment story for the `State` field.
export const GST_COUNTRY_CODES = ['840', '124', '702']; // United States, Canada, Singapore

// Racing Unleashed's own ownership dimension, per
// region_ownership_structure_own_franchise_jv.md §1/§2.2 — this is NGCP's
// own metadata; neither Kumo's Shop nor Medusa's Region has an ownership
// field natively.
export const OWNERSHIP_TYPES = [
  ['own', 'Own'],
  ['franchisee', 'Franchisee'],
  ['jv', 'Joint Venture'],
];

// Sub-national nodes worth knowing about when adding a child Region, per
// region_ownership_structure_own_franchise_jv.md §2.1: US GST states (the
// tcPOS RegionTaxes "Region tax" feature actually applies here, per
// GST_COUNTRY_CODES above) and Spain's three Basque territories (their own
// Concierto Económico fiscal regime, via the separate FiscalSpain plugin —
// unrelated to GST, same "country needs a state-level child Region" shape).
// `provinceCode` is what Medusa's TaxRegion wants for the matching child tax
// node (medusa_taxregion_creation.md §1); tcPOS has no equivalent code, just
// the child Region's own Code/Description/State fields.
export const SUB_REGION_HINTS = {
  '840': [ // USA
    { label: 'Nevada', provinceCode: 'us-nv' },
    { label: 'California', provinceCode: 'us-ca' },
  ],
  '724': [ // Spain — Basque territories only; a Madrid/Barcelona lounge needs none of these
    { label: 'Araba/Álava (Basque — FiscalSpain plugin)', provinceCode: 'es-vi' },
    { label: 'Bizkaia (Basque — FiscalSpain plugin)', provinceCode: 'es-bi' },
    { label: 'Gipuzkoa (Basque — FiscalSpain plugin)', provinceCode: 'es-ss' },
  ],
};

// Added 2026-08-31, per explicit request ("Is it possible to get the list of states for the region... for
// the countries on which we must use the state?") — RegionsManagerPage.jsx's "State (sub-national code)"
// field was a bare number input because no tcPOS-published lookup table maps a raw integer to a state
// name (still true — see below). But the TCPOS.net User Manual (v8.2.1, p.1221, the same page
// `ngcp_region_state_required_countries`/`RegionStateRequiredCountriesSeedData` in Program.cs already
// cites) DOES publish the actual named list of states/departments/provinces the real Admin screen's combo
// offers, for exactly the same four countries that list is gated on: France, USA, Canada, Brazil. That's
// what's transcribed here — every entry's CODE and NAME is copied directly from the manual (Brazil's "São
// Paulo" corrects an apparent OCR artifact in the extracted manual text, "San Paolo"; the US's plain "DC"
// entry has no name spelled out in the manual at all — "District of Columbia" is standard common knowledge
// filled in here, not from the manual itself).
//
// What is NOT confirmed, and is a real guess: the raw INTEGER `Regions.State` actually stores per state.
// The manual describes this purely as "Select the State from the combo" — the real Admin UI never shows
// the human a number at all, so there is no directly documented mapping. Each entry's `value` below is
// simply its 1-based position in the exact order the manual lists them (same "guess the stored integer
// from the manual's own presentation order" reasoning already used for `DayOfWeek` elsewhere in this
// file) — plausible if the real combo is backed by a lookup table already sorted the way the manual
// happens to print it, but genuinely unverified. RegionsManagerPage.jsx's State field pairs this dropdown
// with the original raw-number input side by side (never removes it) — exactly the lesson from
// TillsManagerPage.jsx's "Till type" field being wrongly restricted to a guessed value set at first: an
// unconfirmed guess is safe to OFFER, never safe to ENFORCE. If a save is later confirmed to store the
// wrong state for a given name, correcting this list is as simple as reordering/renumbering it — nothing
// else depends on these exact values.
export const STATE_OPTIONS_BY_COUNTRY = {
  '250': [ // France
    [1, 'Métropole', 'France métropolitaine'],
    [2, 'Corse', 'Corsica'],
    [3, 'Martinique', 'Martinica'],
    [4, 'Réunion', 'Réunion Island'],
    [5, 'Guadeloupe', 'Guadeloupe'],
    [6, 'Guyane', 'French Guyane'],
  ],
  '840': [ // USA — 50 states + DC + 6 territories, manual's own order
    [1, 'AL', 'Alabama'], [2, 'AK', 'Alaska'], [3, 'AZ', 'Arizona'], [4, 'AR', 'Arkansas'],
    [5, 'CA', 'California'], [6, 'CO', 'Colorado'], [7, 'CT', 'Connecticut'], [8, 'DE', 'Delaware'],
    [9, 'DC', 'District of Columbia'], [10, 'FL', 'Florida'], [11, 'GA', 'Georgia'], [12, 'HI', 'Hawaii'],
    [13, 'ID', 'Idaho'], [14, 'IL', 'Illinois'], [15, 'IN', 'Indiana'], [16, 'IA', 'Iowa'],
    [17, 'KS', 'Kansas'], [18, 'KY', 'Kentucky'], [19, 'LA', 'Louisiana'], [20, 'ME', 'Maine'],
    [21, 'MD', 'Maryland'], [22, 'MA', 'Massachusetts'], [23, 'MI', 'Michigan'], [24, 'MN', 'Minnesota'],
    [25, 'MS', 'Mississippi'], [26, 'MO', 'Missouri'], [27, 'MT', 'Montana'], [28, 'NE', 'Nebraska'],
    [29, 'NV', 'Nevada'], [30, 'NH', 'New Hampshire'], [31, 'NJ', 'New Jersey'], [32, 'NM', 'New Mexico'],
    [33, 'NY', 'New York'], [34, 'NC', 'North Carolina'], [35, 'ND', 'North Dakota'], [36, 'OH', 'Ohio'],
    [37, 'OK', 'Oklahoma'], [38, 'OR', 'Oregon'], [39, 'PA', 'Pennsylvania'], [40, 'RI', 'Rhode Island'],
    [41, 'SC', 'South Carolina'], [42, 'SD', 'South Dakota'], [43, 'TN', 'Tennessee'], [44, 'TX', 'Texas'],
    [45, 'UT', 'Utah'], [46, 'VT', 'Vermont'], [47, 'VA', 'Virginia'], [48, 'WA', 'Washington'],
    [49, 'WV', 'West Virginia'], [50, 'WI', 'Wisconsin'], [51, 'WY', 'Wyoming'],
    [52, 'AS', 'American Samoa'], [53, 'GU', 'Guam'], [54, 'MP', 'Northern Mariana Islands'],
    [55, 'PR', 'Puerto Rico'], [56, 'UM', 'Johnston Atoll'], [57, 'VI', 'Virgin Islands'],
  ],
  '124': [ // Canada — 10 provinces + 3 territories, manual's own order
    [1, 'AB', 'Alberta'], [2, 'BC', 'British Columbia'], [3, 'MB', 'Manitoba'],
    [4, 'NB', 'New Brunswick'], [5, 'NL', 'Newfoundland and Labrador'], [6, 'NS', 'Nova Scotia'],
    [7, 'ON', 'Ontario'], [8, 'PE', 'Prince Edward Island'], [9, 'QC', 'Quebec'],
    [10, 'SK', 'Saskatchewan'], [11, 'NT', 'Northwest Territories'], [12, 'NU', 'Nunavut'],
    [13, 'YT', 'Yukon Territory'],
  ],
  '76': [ // Brazil — 26 federal states + Distrito Federal, manual's own order
    [1, 'AC', 'Acre'], [2, 'AL', 'Alagoas'], [3, 'AM', 'Amazonas'], [4, 'AP', 'Amapá'],
    [5, 'BA', 'Bahia'], [6, 'CE', 'Ceará'], [7, 'DF', 'Distrito Federal do Brasil'],
    [8, 'ES', 'Espírito Santo'], [9, 'GO', 'Goiás'], [10, 'MA', 'Maranhão'], [11, 'MT', 'Mato Grosso'],
    [12, 'MS', 'Mato Grosso do Sul'], [13, 'MG', 'Minas Gerais'], [14, 'PA', 'Pará'],
    [15, 'PB', 'Paraíba'], [16, 'PR', 'Paraná'], [17, 'PE', 'Pernambuco'], [18, 'PI', 'Piauí'],
    [19, 'RJ', 'Rio de Janeiro'], [20, 'RN', 'Rio Grande do Norte'], [21, 'RS', 'Rio Grande do Sul'],
    [22, 'RO', 'Rondônia'], [23, 'RR', 'Roraima'], [24, 'SC', 'Santa Catarina'], [25, 'SP', 'São Paulo'],
    [26, 'SE', 'Sergipe'], [27, 'TO', 'Tocantins'],
  ],
};

// tcPOS `Shops` has 94 fields; only ~40 are required (`R`) and most of those
// are till/drawer/network operational config that Racing Unleashed's own
// ownership question never varies per lounge — same "always-sent, fixed
// placeholder" pattern already used for Currency's till/keypad fields
// (tcpos_currency_creation.md §6). These are sent as-is on every Shop create
// so the form only has to ask about identity + ownership + fiscal fields.
// Flagged, same as that earlier precedent: confirm the exact enum meanings
// with Zucchetti/tcPOS support if a real deployment rejects one of these.
export const SHOP_FIXED_DEFAULTS = {
  EndOfDayOffset: 0,
  PrimaryClosingType: 0,
  SecondaryClosingType: 0,
  Interval24hoursClosing: 0,
  Alert24hoursClosing: 0,
  Reopen24hoursClosing: 0,
  Force24hoursClosing: 0,
  AllowNoNetworkClosings: 0,
  OperatorClosingsPeriod: 0,
  IsOpen: true,
  DrawerCreditcardsDetails: false,
  DrawerChequesDetails: false,
  DrawerExcludeNodrawerart: 0,
  DrawerFilterPayments: false,
  DrawerCashMode: 0,
  FinalDrawerCountMandatory: false,
  InitialDrawerCountMandatory: false,
  ServiceType: 0,
  OperatorMultipleLogin: true,
  PrepayArticleMode: 0,
  ApprovePriceChange: false,
  P2pProtocolType: 1,
  TcpConnectionTimeout: 30,
  MobileDevicesSendDb: false,
  CashflowTime: 0,
  CashflowWeeklyDay: 0,
  CashflowMonthlyDay: 1,
  CashflowAnnualDay: 1,
  CashflowEnabled: false,
  PrintTransactionBarcode: false,
  EncryptLocalDb: false,
  DietaryDisableButtons: false,
  VatExemptionPriority: 0,
  DrawerCheckCashMode: 0,
  DrawerCheckInhTolerances: false,
  IsBackupPrinterEnabled: false,
  PricelevelBlockerMode: 0,
  SagpShowCode: true,
  SagpShowPrice: true,
  SagpShowPrintnotes: true,
  ExcludeOpenDrwCtrl: false,
  ActPromoOnTotZero: false,
  P2pEnableEncrypt: false,
  // Required, enum(1,2,3) — no 0/"unset" option, unlike every other enum
  // field here. Missing entirely from this list originally; confirmed live
  // against a real Kumo/SQL Server deployment that omitting it doesn't fall
  // back to a usable default — it 400s with "970002-DbCheckConstraint" /
  // "chk_shops_vouchdiffrech" (CHECK constraint violation on column
  // voucher_diff_recharge) because the column doesn't default to a value the
  // constraint accepts. 1 is the lowest of the three allowed values; confirm
  // the exact enum meaning with Zucchetti/tcPOS support if a real deployment
  // needs a specific one of the three.
  VoucherDiffRecharge: 1,
};

// Added 2026-08-28 for the new "Manage Tills" tab (TillsManagerPage.jsx). `Tills` has 126 fields, ~60 of
// them required/non-nullable but out of scope for this app's create form (Code, Description, ShopId,
// Enabled, TillType, TillTemplateId, DefaultPricelevelId are the only ones exposed there) — same
// "always-sent, fixed placeholder" reasoning as SHOP_FIXED_DEFAULTS above.
//
// Unlike SHOP_FIXED_DEFAULTS' values (which started as unconfirmed guesses, only settled piecemeal
// against live behavior over the course of this project), every value below was read directly off the
// live SQL Server schema dump's own `ALTER TABLE [dbo].[tills] ADD DEFAULT (...) FOR [column]` clauses —
// i.e. this is exactly what tcPOS's own database would default each column to if a client omitted it.
// Still flagged, same as SHOP_FIXED_DEFAULTS: this assumes the Kumo ERP API's POST validation accepts (or
// itself requires and forwards) these same values — not yet independently confirmed against a live
// Tills create the way SHOP_FIXED_DEFAULTS' individual fields were, one at a time. If a real create 400s
// on one of these, that value is the first place to check.
//
// A few required fields are deliberately left OUT of this object rather than guessed:
// - `Guid` (`R`, max:50) is NOT here despite being required — CORRECTION, confirmed live 2026-08-28: the
//   original assumption below (that it's safely omittable, like `Id`, since `guid` has its own
//   `DEFAULT (newid())` at the DB level) was wrong. A real create 400'd with
//   "981400-BatchPayloadValidationError" / "[Guid]:[System.String[]]" — Kumo's batch-insert validation
//   requires a value regardless of the DB default underneath. It's still not in this object because a
//   fixed constant would collide across every Till (each row needs its OWN unique value) — instead
//   TillsManagerPage.jsx generates a fresh one per create via `generateGuid()` (`crypto.randomUUID()`,
//   with a fallback for non-secure contexts) and sends it explicitly.
// - Every `ond_*`/`wond*`-prefixed column on `dbo.tills` (e.g. `ond_autorefresh_mins`,
//   `wondcards_delta_vldty`) despite several having their own CHECK constraints and DB defaults — none of
//   these appear anywhere in the Kumo API reference's documented `Tills` field list, so they're assumed to
//   sit outside the API's writable surface entirely (server-side-only columns) rather than silently
//   guessed at.
// - `MonitorPrintbills` is documented in the API reference as a plain `double` (max:9, min:-9) but the
//   schema's own `ck_tills_monitorprintbills` CHECK restricts it to exactly 0, 1, or 2 — the schema is
//   trusted over the API doc here; the create form (see TillsManagerPage.jsx) treats it as a small
//   raw-value enum, not a free number, for the same reason.
export const TILL_FIXED_DEFAULTS = {
  InactivityTimeout: 60,
  LogoutTimeout: 600,
  PauseTimeout: 0,
  TotalTimeout: 30,
  FastLogout: false,
  LoginMode: 0,
  ForcePasswordRequest: false,
  NoDrawer: false,
  SuspendOperator: false,
  DumpTransaction: false,
  DumpClosing: false,
  NoSubsidies: false,
  ShowTablesForm: false,
  ForceTableUsage: false,
  AskGuestsNumber: 0,
  DefaultLayer: 1,
  DefaultLayerReturn: 0,
  AmountValue1: 10,
  AmountValue2: 20,
  AmountValue3: 50,
  AmountValue4: 100,
  PrepayValue1: 10,
  PrepayValue2: 20,
  PrepayValue3: 50,
  PrepayValue4: 100,
  LocalDbArticles: false,
  LocalDbTransactions: false,
  LocalDbCards: false,
  PrintoutMandatory: false,
  PrintJoined: false,
  ShowCourseOrder: false,
  CourseDisplayMode: false,
  ShowArticlesNumber: false,
  ForcePricelevel: false,
  SaveItemPricelevel: false,
  CardloaderPrintmode: 0,
  EftPresent: false,
  TicketmanagerPresent: false,
  FingerprintPresent: false,
  MonitorPrintbills: 0,
  MonitorWarntimeout: 600,
  MonitorHideEmpty: false,
  MonitorShowOnhold: false,
  MonitorDivideArts: false,
  MonitorShowCourses: false,
  MultipleItemQuantityMode: false,
  InvFiscDataMandatory: false,
  ShowSeatNumber: false,
  TableFormUserInterface: 0,
  BillShopDataMandatory: false,
  BillrcptRestartNumberMode: 1,
  QrcodeApplyNetworkParam: false,
  IsOrderTakingOnly: false,
  DontPrintEmptyTransactions: false,
  AutoSwap: false,
  DevHealthCheckEnabled: false,
  FastloginCloseBtn: false,
  AutomaticTipAsk: 0,
  PricelevelBlockerMode: 0,
  NotDisableDroidMaintenance: false,
  EnableFunctionsLog: false,
  DefaultLoginMethod: 0,
};

// `DayOfWeek` on `PricelevelConversions`/`SubsidyConversions`/`AbcConversions`
// (Admin › Outlets › Outlets › "Scheduled conversions" tab) and on
// `SubsidyValidities` is documented in the swagger only as `enum
// (1,2,3,4,5,6,7,8,9,10)` — no value labels there. The TCPOS.net User
// Manual's own dropdown for this field lists exactly 10 options, in DISPLAY
// order: Every day, Monday...Sunday, "from Monday to Friday", Weekend.
// Originally this list assumed the stored numeric values simply follow that
// same display order 1-10 (Every day=1 first, Weekend=10 last) — but a
// side-by-side comparison of a live Subsidy validity row (screenshot of the
// real Admin grid showing "Everyday") against this app's own reading of the
// exact same row via Kumo (which decoded it as "Weekend" under the old
// 1-10-in-display-order guess) proved that assumption wrong: the raw value
// that decodes to "Everyday" in real tcPOS is 10, not 1. So "Everyday" is
// evidently the LAST-assigned enum value internally even though the combo
// lists it FIRST for the user's convenience (plausible if it was added to
// the product after the 7 individual days + the two "Mon-Fri"/"Weekend"
// composites already had their values assigned). **Only `10 = Everyday` is
// now confirmed** from that live comparison. Values 1-9 below are still an
// unconfirmed guess — individual days kept in natural Monday-first order,
// with the two composites placed right before Everyday — not yet verified
// against a live record the way 10 was. Confirm the rest with a live GET (or
// Zucchetti/tcPOS support) before relying on a specific 1-9 value mapping to
// a specific day.
export const DAY_OF_WEEK_OPTIONS = [
  ['1', 'Monday'],
  ['2', 'Tuesday'],
  ['3', 'Wednesday'],
  ['4', 'Thursday'],
  ['5', 'Friday'],
  ['6', 'Saturday'],
  ['7', 'Sunday'],
  ['8', 'from Monday to Friday'],
  ['9', 'Weekend'],
  ['10', 'Everyday'],
];

// Sensible default for a brand-new conversion/validity row's day-of-week
// select — "Everyday" (confirmed value 10, see comment above), not simply
// the first entry in the array (that used to be true when "Every day" was
// guessed to be value 1, but no longer is now that the array is ordered
// Monday-first).
export const DEFAULT_DAY_OF_WEEK = '10';

// Multi-language field translations (the "文A" button next to Description/
// Notes-style fields throughout Admin) are stored per-entity in a parallel
// `Lan<Entity>` table — e.g. `LanPricelevels`: `{ Id, ConcurrencyCode,
// ParentId, FieldName, LanguageId, Description }`. There is no `Languages`/
// `Language` lookup entity anywhere in the Kumo API, so the installed-
// languages list this used to hardcode here (`LANGUAGE_OPTIONS`/
// `BASE_LANGUAGE_ID`) has moved to a proper "tcPOS System Management" page
// (`SystemParametersPage.jsx`, `#/manage/system-parameters`) — its "Other
// parameters" tab has a "Languages" grid mirroring the real Admin's own
// Admin > System > System parameters > Other parameters > Languages screen
// (Language/Enabled/Main columns, plus one extra column the real screen
// doesn't have: the actual numeric `LanguageId` to write, since that's what
// this app's translation popups need and nowhere on the real screen shows
// it). That grid is backed by `/api/ngcp/languages` (see api.js) — NGCP-side
// bookkeeping, not Kumo, same as everything else this app tracks that Kumo
// has no entity for — and `TranslationsPopup.jsx` reads it live instead of
// importing a static constant. Edit the language list there, not here.

// Windows TZ IDs (not IANA) — System.TimeZoneInfo. Every Windows-recognized
// zone (138 of them, not just a hand-picked EU/US subset), sorted by UTC
// offset. Each entry's [value, label] pair is [Windows Id, "Windows Id —
// city examples (UTC offset)"] — the label leads with the literal Id
// (e.g. "W. Europe Standard Time") since that's exactly the string this
// field stores and a real Windows tcPOS server's own
// TimeZoneInfo.FindSystemTimeZoneById() expects, not just a human-friendly
// city name. Generated from .NET's own ICU-backed CLDR windowsZones mapping
// (TimeZoneInfo.GetSystemTimeZones() + TryConvertIanaIdToWindowsId()) rather
// than hand-transcribed from a doc page, so both the Id strings and the UTC
// offsets are exactly what .NET/Windows itself reports — see the one-off
// dump script this was generated with, in this round's notes, if the list
// ever needs regenerating (e.g. after a Windows tz-database update).
export const TIMEZONES = [
  ['UTC-11', 'UTC-11 — Niue, Midway, Pago Pago (UTC-11:00)'],
  ['Aleutian Standard Time', 'Aleutian Standard Time — Adak (UTC-10:00)'],
  ['Hawaiian Standard Time', 'Hawaiian Standard Time — Rarotonga, Honolulu, Tahiti (UTC-10:00)'],
  ['Marquesas Standard Time', 'Marquesas Standard Time — Marquesas (UTC-09:30)'],
  ['Alaskan Standard Time', 'Alaskan Standard Time — Anchorage, Juneau, Metlakatla, Nome (UTC-09:00)'],
  ['UTC-09', 'UTC-09 — Gambier (UTC-09:00)'],
  ['Pacific Standard Time', 'Pacific Standard Time — Los Angeles, Vancouver (UTC-08:00)'],
  ['Pacific Standard Time (Mexico)', 'Pacific Standard Time (Mexico) — Tijuana (UTC-08:00)'],
  ['UTC-08', 'UTC-08 — Pitcairn (UTC-08:00)'],
  ['Mountain Standard Time', 'Mountain Standard Time — Boise, Cambridge Bay, Ciudad Juarez, Denver (UTC-07:00)'],
  ['Mountain Standard Time (Mexico)', 'Mountain Standard Time (Mexico) — Mazatlan (UTC-07:00)'],
  ['US Mountain Standard Time', 'US Mountain Standard Time — Hermosillo, Creston, Dawson Creek, Fort Nelson (UTC-07:00)'],
  ['Yukon Standard Time', 'Yukon Standard Time — Dawson, Whitehorse (UTC-07:00)'],
  ['Canada Central Standard Time', 'Canada Central Standard Time — Regina, Swift Current (UTC-06:00)'],
  ['Central America Standard Time', 'Central America Standard Time — Belize, Costa Rica, El Salvador, Guatemala (UTC-06:00)'],
  ['Central Standard Time', 'Central Standard Time — Beulah, Center, Chicago, Knox (UTC-06:00)'],
  ['Central Standard Time (Mexico)', 'Central Standard Time (Mexico) — Bahia Banderas, Chihuahua, Mexico City, Monterrey (UTC-06:00)'],
  ['Easter Island Standard Time', 'Easter Island Standard Time — Easter (UTC-06:00)'],
  ['Cuba Standard Time', 'Cuba Standard Time — Havana (UTC-05:00)'],
  ['Eastern Standard Time', 'Eastern Standard Time — Detroit, Iqaluit, Louisville, Monticello (UTC-05:00)'],
  ['Eastern Standard Time (Mexico)', 'Eastern Standard Time (Mexico) — Cancun (UTC-05:00)'],
  ['Haiti Standard Time', 'Haiti Standard Time — Port-au-Prince (UTC-05:00)'],
  ['SA Pacific Standard Time', 'SA Pacific Standard Time — Eirunepe, Rio Branco, Bogota, Atikokan (UTC-05:00)'],
  ['Turks And Caicos Standard Time', 'Turks And Caicos Standard Time — Grand Turk (UTC-05:00)'],
  ['US Eastern Standard Time', 'US Eastern Standard Time — Indianapolis, Marengo, Vevay (UTC-05:00)'],
  ['Atlantic Standard Time', 'Atlantic Standard Time — Bermuda, Glace Bay, Goose Bay, Halifax (UTC-04:00)'],
  ['Central Brazilian Standard Time', 'Central Brazilian Standard Time — Campo Grande, Cuiaba (UTC-04:00)'],
  ['Pacific SA Standard Time', 'Pacific SA Standard Time — Santiago (UTC-04:00)'],
  ['SA Western Standard Time', 'SA Western Standard Time — Boa Vista, Manaus, Porto Velho, Anguilla (UTC-04:00)'],
  ['Venezuela Standard Time', 'Venezuela Standard Time — Caracas (UTC-04:00)'],
  ['Newfoundland Standard Time', 'Newfoundland Standard Time — St Johns (UTC-03:30)'],
  ['Argentina Standard Time', 'Argentina Standard Time — Buenos Aires, Catamarca, Cordoba, Jujuy (UTC-03:00)'],
  ['Bahia Standard Time', 'Bahia Standard Time — Bahia (UTC-03:00)'],
  ['E. South America Standard Time', 'E. South America Standard Time — Sao Paulo (UTC-03:00)'],
  ['Magallanes Standard Time', 'Magallanes Standard Time — Punta Arenas (UTC-03:00)'],
  ['Montevideo Standard Time', 'Montevideo Standard Time — Montevideo (UTC-03:00)'],
  ['Paraguay Standard Time', 'Paraguay Standard Time — Asuncion (UTC-03:00)'],
  ['SA Eastern Standard Time', 'SA Eastern Standard Time — Belem, Fortaleza, Maceio, Recife (UTC-03:00)'],
  ['Saint Pierre Standard Time', 'Saint Pierre Standard Time — Miquelon (UTC-03:00)'],
  ['Tocantins Standard Time', 'Tocantins Standard Time — Araguaina (UTC-03:00)'],
  ['Azores Standard Time', 'Azores Standard Time — Scoresbysund, Azores (UTC-02:00)'],
  ['Greenland Standard Time', 'Greenland Standard Time — Nuuk (UTC-02:00)'],
  ['UTC-02', 'UTC-02 — Noronha, South Georgia (UTC-02:00)'],
  ['Cape Verde Standard Time', 'Cape Verde Standard Time — Cape Verde (UTC-01:00)'],
  ['GMT Standard Time', 'GMT Standard Time — Guernsey, Dublin, Isle of Man, Jersey (UTC+00:00)'],
  ['Greenwich Standard Time', 'Greenwich Standard Time — Ouagadougou, Abidjan, Danmarkshavn, Banjul (UTC+00:00)'],
  ['Morocco Standard Time', 'Morocco Standard Time — Casablanca, El Aaiun (UTC+00:00)'],
  ['Sao Tome Standard Time', 'Sao Tome Standard Time — Sao Tome (UTC+00:00)'],
  ['UTC', 'UTC — UTC (UTC+00:00)'],
  ['Central Europe Standard Time', 'Central Europe Standard Time — Belgrade, Bratislava, Budapest, Ljubljana (UTC+01:00)'],
  ['Central European Standard Time', 'Central European Standard Time — Sarajevo, Skopje, Warsaw, Zagreb (UTC+01:00)'],
  ['Romance Standard Time', 'Romance Standard Time — Brussels, Ceuta, Copenhagen, Madrid (UTC+01:00)'],
  ['W. Central Africa Standard Time', 'W. Central Africa Standard Time — Algiers, Tunis, Bangui, Brazzaville (UTC+01:00)'],
  ['W. Europe Standard Time', 'W. Europe Standard Time — Amsterdam, Andorra, Berlin, Busingen (UTC+01:00)'],
  ['E. Europe Standard Time', 'E. Europe Standard Time — Chisinau (UTC+02:00)'],
  ['Egypt Standard Time', 'Egypt Standard Time — Cairo (UTC+02:00)'],
  ['FLE Standard Time', 'FLE Standard Time — Helsinki, Kyiv, Mariehamn, Riga (UTC+02:00)'],
  ['GTB Standard Time', 'GTB Standard Time — Athens, Bucharest, Nicosia, Famagusta (UTC+02:00)'],
  ['Israel Standard Time', 'Israel Standard Time — Jerusalem (UTC+02:00)'],
  ['Kaliningrad Standard Time', 'Kaliningrad Standard Time — Kaliningrad (UTC+02:00)'],
  ['Libya Standard Time', 'Libya Standard Time — Tripoli (UTC+02:00)'],
  ['Middle East Standard Time', 'Middle East Standard Time — Beirut (UTC+02:00)'],
  ['Namibia Standard Time', 'Namibia Standard Time — Windhoek (UTC+02:00)'],
  ['South Africa Standard Time', 'South Africa Standard Time — Blantyre, Bujumbura, Gaborone, Harare (UTC+02:00)'],
  ['South Sudan Standard Time', 'South Sudan Standard Time — Juba (UTC+02:00)'],
  ['Sudan Standard Time', 'Sudan Standard Time — Khartoum (UTC+02:00)'],
  ['West Bank Standard Time', 'West Bank Standard Time — Gaza, Hebron (UTC+02:00)'],
  ['Arab Standard Time', 'Arab Standard Time — Aden, Bahrain, Kuwait, Qatar (UTC+03:00)'],
  ['Arabic Standard Time', 'Arabic Standard Time — Baghdad (UTC+03:00)'],
  ['Belarus Standard Time', 'Belarus Standard Time — Minsk (UTC+03:00)'],
  ['E. Africa Standard Time', 'E. Africa Standard Time — Addis Ababa, Antananarivo, Asmara, Comoro (UTC+03:00)'],
  ['Jordan Standard Time', 'Jordan Standard Time — Amman (UTC+03:00)'],
  ['Russian Standard Time', 'Russian Standard Time — Kirov, Moscow, Simferopol (UTC+03:00)'],
  ['Syria Standard Time', 'Syria Standard Time — Damascus (UTC+03:00)'],
  ['Turkey Standard Time', 'Turkey Standard Time — Istanbul (UTC+03:00)'],
  ['Volgograd Standard Time', 'Volgograd Standard Time — Volgograd (UTC+03:00)'],
  ['Iran Standard Time', 'Iran Standard Time — Tehran (UTC+03:30)'],
  ['Arabian Standard Time', 'Arabian Standard Time — Dubai, Muscat (UTC+04:00)'],
  ['Astrakhan Standard Time', 'Astrakhan Standard Time — Astrakhan, Ulyanovsk (UTC+04:00)'],
  ['Azerbaijan Standard Time', 'Azerbaijan Standard Time — Baku (UTC+04:00)'],
  ['Caucasus Standard Time', 'Caucasus Standard Time — Yerevan (UTC+04:00)'],
  ['Georgian Standard Time', 'Georgian Standard Time — Tbilisi (UTC+04:00)'],
  ['Mauritius Standard Time', 'Mauritius Standard Time — Mauritius, Reunion, Mahe (UTC+04:00)'],
  ['Russia Time Zone 3', 'Russia Time Zone 3 — Samara (UTC+04:00)'],
  ['Saratov Standard Time', 'Saratov Standard Time — Saratov (UTC+04:00)'],
  ['Afghanistan Standard Time', 'Afghanistan Standard Time — Kabul (UTC+04:30)'],
  ['Central Asia Standard Time', 'Central Asia Standard Time — Almaty, Qostanay, Vostok, Chagos (UTC+05:00)'],
  ['Ekaterinburg Standard Time', 'Ekaterinburg Standard Time — Yekaterinburg (UTC+05:00)'],
  ['Pakistan Standard Time', 'Pakistan Standard Time — Karachi (UTC+05:00)'],
  ['Qyzylorda Standard Time', 'Qyzylorda Standard Time — Qyzylorda (UTC+05:00)'],
  ['West Asia Standard Time', 'West Asia Standard Time — Kerguelen, Maldives, Mawson, Dushanbe (UTC+05:00)'],
  ['India Standard Time', 'India Standard Time — Kolkata (UTC+05:30)'],
  ['Sri Lanka Standard Time', 'Sri Lanka Standard Time — Colombo (UTC+05:30)'],
  ['Nepal Standard Time', 'Nepal Standard Time — Kathmandu (UTC+05:45)'],
  ['Bangladesh Standard Time', 'Bangladesh Standard Time — Dhaka, Thimphu (UTC+06:00)'],
  ['Omsk Standard Time', 'Omsk Standard Time — Omsk (UTC+06:00)'],
  ['Myanmar Standard Time', 'Myanmar Standard Time — Cocos, Yangon (UTC+06:30)'],
  ['Altai Standard Time', 'Altai Standard Time — Barnaul (UTC+07:00)'],
  ['N. Central Asia Standard Time', 'N. Central Asia Standard Time — Novosibirsk (UTC+07:00)'],
  ['North Asia Standard Time', 'North Asia Standard Time — Krasnoyarsk, Novokuznetsk (UTC+07:00)'],
  ['SE Asia Standard Time', 'SE Asia Standard Time — Christmas, Davis, Bangkok, Ho Chi Minh (UTC+07:00)'],
  ['Tomsk Standard Time', 'Tomsk Standard Time — Tomsk (UTC+07:00)'],
  ['W. Mongolia Standard Time', 'W. Mongolia Standard Time — Hovd (UTC+07:00)'],
  ['Central Pacific Standard Time', 'Central Pacific Standard Time — Casey, Kosrae, Noumea, Pohnpei (UTC+08:00)'],
  ['China Standard Time', 'China Standard Time — Macau, Shanghai, Hong Kong (UTC+08:00)'],
  ['North Asia East Standard Time', 'North Asia East Standard Time — Irkutsk (UTC+08:00)'],
  ['Singapore Standard Time', 'Singapore Standard Time — Brunei, Makassar, Kuala Lumpur, Kuching (UTC+08:00)'],
  ['Taipei Standard Time', 'Taipei Standard Time — Taipei (UTC+08:00)'],
  ['Ulaanbaatar Standard Time', 'Ulaanbaatar Standard Time — Ulaanbaatar (UTC+08:00)'],
  ['W. Australia Standard Time', 'W. Australia Standard Time — Perth (UTC+08:00)'],
  ['Aus Central W. Standard Time', 'Aus Central W. Standard Time — Eucla (UTC+08:45)'],
  ['Korea Standard Time', 'Korea Standard Time — Seoul (UTC+09:00)'],
  ['North Korea Standard Time', 'North Korea Standard Time — Pyongyang (UTC+09:00)'],
  ['Tokyo Standard Time', 'Tokyo Standard Time — Dili, Jayapura, Tokyo, Palau (UTC+09:00)'],
  ['Transbaikal Standard Time', 'Transbaikal Standard Time — Chita (UTC+09:00)'],
  ['Yakutsk Standard Time', 'Yakutsk Standard Time — Yakutsk, Khandyga (UTC+09:00)'],
  ['AUS Central Standard Time', 'AUS Central Standard Time — Darwin (UTC+09:30)'],
  ['Cen. Australia Standard Time', 'Cen. Australia Standard Time — Adelaide, Broken Hill (UTC+09:30)'],
  ['AUS Eastern Standard Time', 'AUS Eastern Standard Time — Melbourne, Sydney (UTC+10:00)'],
  ['E. Australia Standard Time', 'E. Australia Standard Time — Brisbane, Lindeman (UTC+10:00)'],
  ['Tasmania Standard Time', 'Tasmania Standard Time — Hobart, Macquarie (UTC+10:00)'],
  ['Vladivostok Standard Time', 'Vladivostok Standard Time — Vladivostok, Ust-Nera (UTC+10:00)'],
  ['West Pacific Standard Time', 'West Pacific Standard Time — Guam, Saipan, Chuuk, DumontDUrville (UTC+10:00)'],
  ['Lord Howe Standard Time', 'Lord Howe Standard Time — Lord Howe (UTC+10:30)'],
  ['Bougainville Standard Time', 'Bougainville Standard Time — Bougainville (UTC+11:00)'],
  ['Magadan Standard Time', 'Magadan Standard Time — Magadan (UTC+11:00)'],
  ['Norfolk Standard Time', 'Norfolk Standard Time — Norfolk (UTC+11:00)'],
  ['Russia Time Zone 10', 'Russia Time Zone 10 — Srednekolymsk (UTC+11:00)'],
  ['Sakhalin Standard Time', 'Sakhalin Standard Time — Sakhalin (UTC+11:00)'],
  ['Fiji Standard Time', 'Fiji Standard Time — Fiji (UTC+12:00)'],
  ['New Zealand Standard Time', 'New Zealand Standard Time — Auckland, McMurdo (UTC+12:00)'],
  ['Russia Time Zone 11', 'Russia Time Zone 11 — Anadyr, Kamchatka (UTC+12:00)'],
  ['UTC+12', 'UTC+12 — Tarawa, Majuro, Kwajalein, Nauru (UTC+12:00)'],
  ['Chatham Islands Standard Time', 'Chatham Islands Standard Time — Chatham (UTC+12:45)'],
  ['Samoa Standard Time', 'Samoa Standard Time — Apia (UTC+13:00)'],
  ['Tonga Standard Time', 'Tonga Standard Time — Tongatapu (UTC+13:00)'],
  ['UTC+13', 'UTC+13 — Kanton, Fakaofo (UTC+13:00)'],
  ['Line Islands Standard Time', 'Line Islands Standard Time — Kiritimati (UTC+14:00)'],
];

// Windows-zone-ID -> IANA time-zone name, one entry per TIMEZONES row above (same territory-neutral
// mapping Unicode CLDR's windowsZones.xml uses — the standard table date libraries like
// moment-timezone/luxon ship). Added 2026-08-25 so LocationsManagerPage.jsx can suggest a sensible
// Hapio "time_zone" (IANA, REQUIRED by Hapio's Location) straight from a tcPOS Region's own Timezone
// field (Windows format, e.g. "W. Europe Standard Time") instead of always defaulting to
// Europe/Zurich for every venue regardless of its actual Region — see hapio_region_creation.md \xa76.3
// on why the two systems use different zone-ID formats in the first place. Deliberately a courtesy
// SUGGESTION only, never forced: the Hapio time zone field stays a free-text input the admin can
// still override (a Region's Timezone can also be blank/"Current operating system time zone", which
// has no IANA equivalent at all — falls back to Europe/Zurich in that case, same as before this map
// existed).
export const WINDOWS_TZ_TO_IANA = {
  'UTC-11': 'Etc/GMT+11',
  'Aleutian Standard Time': 'America/Adak',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Marquesas Standard Time': 'Pacific/Marquesas',
  'Alaskan Standard Time': 'America/Anchorage',
  'UTC-09': 'Etc/GMT+9',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Pacific Standard Time (Mexico)': 'America/Tijuana',
  'UTC-08': 'Etc/GMT+8',
  'Mountain Standard Time': 'America/Denver',
  'Mountain Standard Time (Mexico)': 'America/Mazatlan',
  'US Mountain Standard Time': 'America/Phoenix',
  'Yukon Standard Time': 'America/Whitehorse',
  'Canada Central Standard Time': 'America/Regina',
  'Central America Standard Time': 'America/Guatemala',
  'Central Standard Time': 'America/Chicago',
  'Central Standard Time (Mexico)': 'America/Mexico_City',
  'Easter Island Standard Time': 'Pacific/Easter',
  'Cuba Standard Time': 'America/Havana',
  'Eastern Standard Time': 'America/New_York',
  'Eastern Standard Time (Mexico)': 'America/Cancun',
  'Haiti Standard Time': 'America/Port-au-Prince',
  'SA Pacific Standard Time': 'America/Bogota',
  'Turks And Caicos Standard Time': 'America/Grand_Turk',
  'US Eastern Standard Time': 'America/Indianapolis',
  'Atlantic Standard Time': 'America/Halifax',
  'Central Brazilian Standard Time': 'America/Cuiaba',
  'Pacific SA Standard Time': 'America/Santiago',
  'SA Western Standard Time': 'America/La_Paz',
  'Venezuela Standard Time': 'America/Caracas',
  'Newfoundland Standard Time': 'America/St_Johns',
  'Argentina Standard Time': 'America/Buenos_Aires',
  'Bahia Standard Time': 'America/Bahia',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'Magallanes Standard Time': 'America/Punta_Arenas',
  'Montevideo Standard Time': 'America/Montevideo',
  'Paraguay Standard Time': 'America/Asuncion',
  'SA Eastern Standard Time': 'America/Cayenne',
  'Saint Pierre Standard Time': 'America/Miquelon',
  'Tocantins Standard Time': 'America/Araguaina',
  'Azores Standard Time': 'Atlantic/Azores',
  'Greenland Standard Time': 'America/Nuuk',
  'UTC-02': 'Etc/GMT+2',
  'Cape Verde Standard Time': 'Atlantic/Cape_Verde',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'Morocco Standard Time': 'Africa/Casablanca',
  'Sao Tome Standard Time': 'Africa/Sao_Tome',
  'UTC': 'Etc/UTC',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'W. Central Africa Standard Time': 'Africa/Lagos',
  'W. Europe Standard Time': 'Europe/Berlin',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'Egypt Standard Time': 'Africa/Cairo',
  'FLE Standard Time': 'Europe/Kiev',
  'GTB Standard Time': 'Europe/Bucharest',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Kaliningrad Standard Time': 'Europe/Kaliningrad',
  'Libya Standard Time': 'Africa/Tripoli',
  'Middle East Standard Time': 'Asia/Beirut',
  'Namibia Standard Time': 'Africa/Windhoek',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'South Sudan Standard Time': 'Africa/Juba',
  'Sudan Standard Time': 'Africa/Khartoum',
  'West Bank Standard Time': 'Asia/Hebron',
  'Arab Standard Time': 'Asia/Riyadh',
  'Arabic Standard Time': 'Asia/Baghdad',
  'Belarus Standard Time': 'Europe/Minsk',
  'E. Africa Standard Time': 'Africa/Nairobi',
  'Jordan Standard Time': 'Asia/Amman',
  'Russian Standard Time': 'Europe/Moscow',
  'Syria Standard Time': 'Asia/Damascus',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Volgograd Standard Time': 'Europe/Volgograd',
  'Iran Standard Time': 'Asia/Tehran',
  'Arabian Standard Time': 'Asia/Dubai',
  'Astrakhan Standard Time': 'Europe/Astrakhan',
  'Azerbaijan Standard Time': 'Asia/Baku',
  'Caucasus Standard Time': 'Asia/Yerevan',
  'Georgian Standard Time': 'Asia/Tbilisi',
  'Mauritius Standard Time': 'Indian/Mauritius',
  'Russia Time Zone 3': 'Europe/Samara',
  'Saratov Standard Time': 'Europe/Saratov',
  'Afghanistan Standard Time': 'Asia/Kabul',
  'Central Asia Standard Time': 'Asia/Almaty',
  'Ekaterinburg Standard Time': 'Asia/Yekaterinburg',
  'Pakistan Standard Time': 'Asia/Karachi',
  'Qyzylorda Standard Time': 'Asia/Qyzylorda',
  'West Asia Standard Time': 'Asia/Tashkent',
  'India Standard Time': 'Asia/Kolkata',
  'Sri Lanka Standard Time': 'Asia/Colombo',
  'Nepal Standard Time': 'Asia/Kathmandu',
  'Bangladesh Standard Time': 'Asia/Dhaka',
  'Omsk Standard Time': 'Asia/Omsk',
  'Myanmar Standard Time': 'Asia/Yangon',
  'Altai Standard Time': 'Asia/Barnaul',
  'N. Central Asia Standard Time': 'Asia/Novosibirsk',
  'North Asia Standard Time': 'Asia/Krasnoyarsk',
  'SE Asia Standard Time': 'Asia/Bangkok',
  'Tomsk Standard Time': 'Asia/Tomsk',
  'W. Mongolia Standard Time': 'Asia/Hovd',
  'Central Pacific Standard Time': 'Pacific/Guadalcanal',
  'China Standard Time': 'Asia/Shanghai',
  'North Asia East Standard Time': 'Asia/Irkutsk',
  'Singapore Standard Time': 'Asia/Singapore',
  'Taipei Standard Time': 'Asia/Taipei',
  'Ulaanbaatar Standard Time': 'Asia/Ulaanbaatar',
  'W. Australia Standard Time': 'Australia/Perth',
  'Aus Central W. Standard Time': 'Australia/Eucla',
  'Korea Standard Time': 'Asia/Seoul',
  'North Korea Standard Time': 'Asia/Pyongyang',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Transbaikal Standard Time': 'Asia/Chita',
  'Yakutsk Standard Time': 'Asia/Yakutsk',
  'AUS Central Standard Time': 'Australia/Darwin',
  'Cen. Australia Standard Time': 'Australia/Adelaide',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'E. Australia Standard Time': 'Australia/Brisbane',
  'Tasmania Standard Time': 'Australia/Hobart',
  'Vladivostok Standard Time': 'Asia/Vladivostok',
  'West Pacific Standard Time': 'Pacific/Guam',
  'Lord Howe Standard Time': 'Australia/Lord_Howe',
  'Bougainville Standard Time': 'Pacific/Bougainville',
  'Magadan Standard Time': 'Asia/Magadan',
  'Norfolk Standard Time': 'Pacific/Norfolk',
  'Russia Time Zone 10': 'Asia/Srednekolymsk',
  'Sakhalin Standard Time': 'Asia/Sakhalin',
  'Fiji Standard Time': 'Pacific/Fiji',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'Russia Time Zone 11': 'Asia/Kamchatka',
  'UTC+12': 'Etc/GMT-12',
  'Chatham Islands Standard Time': 'Pacific/Chatham',
  'Samoa Standard Time': 'Pacific/Apia',
  'Tonga Standard Time': 'Pacific/Tongatapu',
  'UTC+13': 'Etc/GMT-13',
  'Line Islands Standard Time': 'Pacific/Kiritimati',
};

// Added 2026-08-27, per explicit instruction ("USA might have more than one timezone as well. Combobox
// should expose options if more than one. If not stay read-only") — the real bug this fixes: a Location
// under a Region with Country=USA and no explicit Timezone set came out as "Europe/Zurich" (the fallback
// in suggestedHapioTimeZone, LocationsManagerPage.jsx), because a single flat Region's own Timezone field
// can only ever resolve to ONE IANA zone, but a country spanning multiple real time zones needs a
// per-Location choice, not one Region-wide value.
//
// ISO 3166-1 numeric codes for countries widely recognized (common geographic knowledge — e.g. the IANA
// tz database's own zone.tab groupings — NOT sourced from any tcPOS/Kumo doc) as spanning more than one
// standard/official time zone. Deliberately NOT exhaustive (a few small island territories with minor
// zone splits are left out) — extend this list if a deployment hits another multi-zone country the hard
// way, same as this one did for the US.
export const MULTI_TIMEZONE_COUNTRY_NUMERIC_CODES = new Set([
  840, // United States
  124, // Canada
  643, // Russia
  36,  // Australia
  76,  // Brazil
  484, // Mexico
  360, // Indonesia
  398, // Kazakhstan
  496, // Mongolia
  180, // Democratic Republic of the Congo
  152, // Chile (mainland + Easter Island)
  218, // Ecuador (mainland + Galápagos)
  620, // Portugal (mainland + Azores)
  724, // Spain (mainland + Canary Islands)
  250, // France (mainland + overseas territories)
  826, // United Kingdom (mainland + overseas territories)
  208, // Denmark (mainland + Greenland + Faroe Islands)
  554, // New Zealand (mainland + Chatham Islands)
]);

// The full set of IANA zones this app can offer in a picker, derived straight from WINDOWS_TZ_TO_IANA
// above (deduplicated — a small number of Windows zone IDs map to the same IANA identifier) so the option
// list can never drift out of sync with the lookup table itself. Each option's label reuses TIMEZONES'
// own human-readable city list for that Windows zone, so this reads the same as the Region editor's own
// Timezone picker, just keyed/valued by IANA string instead of Windows zone ID.
export const IANA_TIMEZONE_OPTIONS = (() => {
  const seen = new Set();
  const options = [];
  for (const [windowsTz, label] of TIMEZONES) {
    const iana = WINDOWS_TZ_TO_IANA[windowsTz];
    if (!iana || seen.has(iana)) continue;
    seen.add(iana);
    options.push([iana, `${iana} — ${label.split(' — ')[1] || label}`]);
  }
  return options;
})();

