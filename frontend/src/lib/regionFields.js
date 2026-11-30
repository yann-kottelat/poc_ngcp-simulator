// Shared tcPOS Region field helpers — factored out of RegionsManagerPage.jsx (2026-08-26) so
// components/RegionFieldsEditor.jsx (embedded in LocationsManagerPage.jsx's Location detail panel, per
// "Enable to manage all the tcPOS region fields in the Manage location tab") can build/read the exact
// same option lists and save-body/edit-form shapes without hand-copying them — a Region edited from
// either page always agrees on what each field means and how it round-trips to Kumo.
//
// RegionsManagerPage.jsx's own handleSaveEdit/selectRow are left untouched (still build these shapes
// inline) — only the option-list constants and the currency-override snapshot helper were switched to
// import from here, so its already-tested save/load logic wasn't touched. RegionFieldsEditor.jsx is the
// only caller of buildRegionSaveBody/regionEditFormFromRow below.
export const ROUNDING_OPTIONS = [['1', '1 — Mathematical'], ['2', '2 — Round Up'], ['3', '3 — Round Down']];
export const VAT_FREE_OPTIONS = [['1', '1 — Use Default'], ['2', '2 — Yes'], ['3', '3 — No']];
// Same option sets/rationale as HierarchyPage.jsx's own RegionPanel (Kumo's reference doc types these
// two as a bare `double` with no enum annotation).
export const DATE_FORMAT_OPTIONS = [['1', 'ddMMyyyy'], ['2', 'MMddyyyy'], ['3', 'yyyyMMdd']];
export const TIME_FORMAT_OPTIONS = [['1', '24 hours'], ['2', 'AM/PM']];
export const DISPLAY_CURRENCY_OPTIONS = [['1', '1 — Leading'], ['2', '2 — Trailing']];
// The `Regions` "Currency overrides" fields RegionCurrencyFields auto-fills from a selected Currency —
// kept as one list so the auto-fill and "differs from currency default" highlight logic can loop over
// them instead of repeating each field name.
export const CURRENCY_OVERRIDE_FIELDS = ['RoundFactor', 'NumDecimals', 'OptionalDecimals', 'DecimalSeparator', 'ThousandSeparator', 'LocalCurrencySymbol', 'DisplayCurrencySymbol'];

export function num(v) { return (v === '' || v === undefined || v === null) ? undefined : Number(v); }
export function str(v) { return (v === '' || v === undefined || v === null) ? undefined : v; }

// Snapshot of a Currency's own values, in the same shape/format as the override form fields (all
// strings, matching how <input>/<select> values are stored) — used both to auto-fill the override
// fields when a Currency is picked, and afterwards to detect whether the user has since diverged any
// of them from that currency's own default. Identical to HierarchyPage.jsx's own helper of the same
// name — kept in sync deliberately (same Region entity, same fields).
export function currencyOverrideSnapshot(currency) {
  if (!currency) return null;
  return {
    RoundFactor: currency.RoundFactor != null ? String(currency.RoundFactor) : '',
    NumDecimals: currency.Decimals != null ? String(currency.Decimals) : '',
    OptionalDecimals: currency.OptionalDecimals != null ? String(currency.OptionalDecimals) : '',
    DecimalSeparator: currency.DecimalSeparator ?? '',
    ThousandSeparator: currency.ThousandSeparator ?? '',
    LocalCurrencySymbol: currency.CurrencySymbol ?? '',
    DisplayCurrencySymbol: currency.DisplayCurrencySymbol === 1 ? '1' : (currency.DisplayCurrencySymbol === 2 ? '2' : ''),
    RoundingMethod: (currency.RoundingMethod != null && [1, 2, 3].includes(currency.RoundingMethod)) ? String(currency.RoundingMethod) : null,
  };
}

// Mirrors RegionsManagerPage.jsx's own selectRow() editForm shape exactly — a Region row -> the flat
// string-keyed form state RegionFieldsEditor uses (and that RegionsManagerPage's own selectRow, kept
// separate, still builds inline).
export function regionEditFormFromRow(row) {
  return {
    Code: row.Code ?? '',
    Description: row.Description ?? '',
    Country: row.Country != null ? String(row.Country) : '',
    State: row.State != null ? String(row.State) : '',
    RoundingMethod: row.RoundingMethod != null ? String(row.RoundingMethod) : '1',
    PayRoundingMethod: row.PayRoundingMethod != null ? String(row.PayRoundingMethod) : '1',
    PayDiffArticleVatMode: row.PayDiffArticleVatMode != null ? String(row.PayDiffArticleVatMode) : '1',
    CurrencyId: row.CurrencyId != null ? String(row.CurrencyId) : '',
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
  };
}

// Mirrors RegionsManagerPage.jsx's own handleSaveEdit() body construction exactly — every field sent
// explicitly (null when blanked, not omitted), since the GET-then-merge-then-PUT updateKumoEntity does
// would otherwise leave a previously-set value untouched forever once it's in the record.
export function buildRegionSaveBody(editForm) {
  return {
    Code: editForm.Code,
    Description: editForm.Description,
    Country: editForm.Country === '' ? null : Number(editForm.Country),
    State: editForm.State === '' ? null : Number(editForm.State),
    RoundingMethod: Number(editForm.RoundingMethod),
    PayRoundingMethod: Number(editForm.PayRoundingMethod),
    PayDiffArticleVatMode: Number(editForm.PayDiffArticleVatMode),
    CurrencyId: editForm.CurrencyId === '' ? null : Number(editForm.CurrencyId),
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
}
