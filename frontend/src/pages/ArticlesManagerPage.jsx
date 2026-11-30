import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived, ngcpListCurrencyReference,
  ngcpListArticleMedusaLinks, ngcpUpsertArticleMedusaLink, ngcpDeleteArticleMedusaLink,
  ngcpUpsertArticleHapioLink, ngcpDeleteArticleHapioLink,
  ngcpUpsertArticleOdooLink, ngcpDeleteArticleOdooLink,
} from '../api.js';
import TranslationsPopup from '../components/TranslationsPopup.jsx';

// New per explicit instruction: "create a NEW tab to create a tcPOS article and manage them. it must
// create a parallel Medusa product." Same generic FIELDS-driven list+detail shape as
// VatsManagerPage.jsx/PricelevelsManagerPage.jsx (`.split-layout`: compact list on the left, one row's
// detail panel on the right, archive/unarchive + delete-with-confirm per row) — but the real tcPOS
// `Articles` schema (kumo_api_reference_full_v2.md: 53 fields) is far bigger than either of those, so
// per explicit instruction ("expose the 53 fields, but organized in sub-tabs") the create/edit forms are
// grouped into a `.tab-strip` (Main definitions / VAT / Classification & groups / Behavior flags /
// Validity & reference), plus two more tabs that aren't part of FIELDS at all: "tcPOS prices" (the
// separate Article×Pricelevel `Prices` join table — pricing isn't a field on Articles itself) and
// "Medusa product" (the paired Medusa Product this Article automatically gets).
//
// No screenshot of the real Admin "Articles definition" screen was available while building this (unlike
// every other manager page in this app, which cites one) — every field below comes straight from the
// Kumo schema dump instead. Boolean flags are unambiguous either way. `DiscountSupplementBehaviour` and
// `PrintBehavior` are now both fully confirmed live (all 4 and all 3 values respectively — see
// `discountSupplementBehaviourOptions`/`printBehaviorOptions` below); `PromotionsBehaviour`/`PrepayMode`/
// `ImagePosition` remain `enum`-typed with no confirmed real-world decode, rendered as plain numeric-range
// selects labelled "(raw value — unconfirmed)", the same "flag it and move on rather than invent a label"
// choice this app already made for Shop's PrimaryClosingType/SecondaryClosingType. `GroupAId..GroupDId`/`SubsidyGroupId`/`AbcGroupId`
// are all real selects backed by the same `Groups` Kumo entity (per explicit instruction: "List of the
// groups (from API)", later confirmed to include Subsidy group too, despite the schema's own FK
// annotation pointing `SubsidyGroupId` at a separate `SubsidyGroups` join entity — the real admin screen
// apparently resolves it against `Groups` directly, so this app follows that rather than the schema
// literal) — see `groupOptions` below. `CourseId` ("Default course" on the Production centers tab) and
// `UomGroupId` are both real selects too, backed by the confirmed `Courses`/`UomGroups` lookup entities
// respectively.
//
// "Behavior" on Main definitions is a *synthetic* control, not a direct FIELDS entry: per a real
// screenshot (Sell Article / Addition / Container / Supplement), it turns out to be a single-select view
// over three real, independent booleans this schema already has — `IsAddition`/`IsContainer`/
// `IsSupplement` (tab: 'behavior') — where "Sell Article" means none of the three is set. This also
// resolves an earlier flagged conflict: "Behavior" was previously (wrongly) bound to the real `ArticleType`
// enum field, which a *different* real screenshot shows under "Article type" on the Prices and units tab
// with a different label set ("Standard" for value 1) — these are two unrelated fields after all; see
// `behaviorValueFromForm`/`applyBehaviorValue` below for the synthetic mapping.
//
// --- Article ↔ Medusa Product -----------------------------------------------------------------------
// Per explicit instruction ("automatically on tcPOS create"), the same flow LocationsManagerPage.jsx
// already uses for Location→Stock Location: the tcPOS Article is created first; only then, if Medusa is
// signed in, a Medusa Product is created (one default variant, priced via the currency price grid on the
// "Medusa product" tab — the same currency-price-grid pattern already used for Shipping Options, just
// without the Region-price complication a Product variant doesn't need) and the pairing is persisted via
// a new `ngcp_article_medusa_link` SQLite table (see Program.cs) — mirroring the
// `ngcp_location_link` table's own kumo-id-to-medusa-id shape, plus one extra column (`medusa_variant_id`) since this app only
// ever creates/manages ONE default variant per Article. If the Medusa call fails (or Medusa isn't signed
// in yet), the tcPOS Article still stands — it just shows as "not linked" and can be retried any time
// from its own "Medusa product" tab. Deleting an Article only removes the NGCP-side link record — the
// Medusa Product itself is left alone, same "ledger cleanup only" philosophy as every other link table
// in this app.
//
// Per explicit instruction ("Both, independently"), an Article's tcPOS pricing (one row per Pricelevel,
// the real `Prices` table) and its Medusa Product's variant pricing (one amount per currency) are two
// separate, unrelated panels — a Pricelevel is not a currency, so there's no meaningful way to derive one
// from the other.
const ARTICLES_PATH = '/api/erp/1.0/Articles';
const PRICES_PATH = '/api/erp/1.0/Prices';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const MEASURE_UNITS_PATH = '/api/erp/1.0/MeasureUnits';
const VATS_PATH = '/api/erp/1.0/Vats';
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
const LAN_ARTICLES_PATH = '/api/erp/1.0/LanArticles';
const GROUPS_PATH = '/api/erp/1.0/Groups';
const UOM_GROUPS_PATH = '/api/erp/1.0/UomGroups';
const REGIONS_PATH = '/api/erp/1.0/Regions';
const ARTICLE_VAT_OVERRIDES_PATH = '/api/erp/1.0/ArticleVatOverrides';
const COURSES_PATH = '/api/erp/1.0/Courses';
const PRODUCTION_CENTERS_PATH = '/api/erp/1.0/ProductionCenters';
const ARTICLES_PROD_CENTERS_PATH = '/api/erp/1.0/ArticlesProdCenters';
const ART_PRODCENTER_OVERRIDES_PATH = '/api/erp/1.0/ArtProdcenterOverrides';
const SHOPS_PATH = '/api/erp/1.0/Shops';
const PRICE_CHANGE_APPROVALS_PATH = '/api/erp/1.0/PriceChangeApprovals';
// "Dietary" (below) has no bespoke entity of its own in the Kumo schema at all — it turns out to be the
// real system's generic Custom Attributes framework, pre-seeded with four specific categories. See the
// `ArticleDietaryPanel` comment further down for the full story and the tcPOS manual references that
// confirm it (chapter "Workability - Dietary Info": "The Dietary info concept is used to manage allergens,
// properties, nutritional values and other information... as custom attributes categories").
const CUSTOM_ATTR_CATEGORIES_PATH = '/api/erp/1.0/CustomAttrCategories';
const CUSTOM_ATTRIBUTES_PATH = '/api/erp/1.0/CustomAttributes';
const CUSTOM_ATTR_DATA_PATH = '/api/erp/1.0/CustomAttrData';

const TABS = [
  { key: 'main', label: 'Main definitions' },
  { key: 'pricesunits', label: 'Prices and units' },
  { key: 'priceapprovals', label: 'Price approvals' },
  { key: 'vatflags', label: 'Vats and flags' },
  { key: 'prodcenters', label: 'Production centers' },
  { key: 'dietary', label: 'Dietary' },
  { key: 'classification', label: 'Classification & groups' },
  { key: 'behavior', label: 'Behavior flags (unplaced)' },
  { key: 'validity', label: 'Validity & reference' },
  { key: 'medusa', label: 'Medusa product' },
  { key: 'hapio', label: 'Hapio Service' },
  { key: 'odoo', label: 'Odoo product' },
];

// Field set/order below follows kumo_api_reference_full_v2.md's `Articles` schema (53 fields; Id/
// ConcurrencyCode excluded as system-managed) grouped into the tabs above — see the file header comment
// for which fields are raw/unconfirmed and why.
const FIELDS = [
  // --- Main definitions --- (matches the real tcPOS "Articles definition > Main definitions" admin
  // screen, per screenshot: left column Code+Fastcode/Short description/Description/Visibility
  // criteria/Notes 1-3/Group A-D/Subsidy group/Abc group/Printout notes; right column Article
  // valid/Extended search (visual parity only, not a real field)/Behavior. Rendered by the bespoke
  // `mainDefinitionsSection` layout below rather than the generic tab-filtered `renderFields`.)
  { key: 'Code', label: 'Code', tab: 'main', required: true, maxLength: 20, placeholder: 'COFFEE-01' },
  { key: 'Fastcode', label: 'Fast code', tab: 'main', maxLength: 4 },
  { key: 'ShortDescription', label: 'Short description', tab: 'main', maxLength: 20, translatable: true },
  { key: 'Description', label: 'Description', tab: 'main', required: true, maxLength: 40, placeholder: 'Espresso', translatable: true },
  { key: 'VisibilityCriteriaId', label: 'Visibility criteria', tab: 'main', type: 'select', required: true },
  { key: 'Notes1', label: 'Notes 1', tab: 'main', maxLength: 40, translatable: true },
  { key: 'Notes2', label: 'Notes 2', tab: 'main', maxLength: 40, translatable: true },
  { key: 'Notes3', label: 'Notes 3', tab: 'main', maxLength: 40, translatable: true },
  { key: 'GroupAId', label: 'Group A', tab: 'main', type: 'select' },
  { key: 'GroupBId', label: 'Group B', tab: 'main', type: 'select' },
  { key: 'GroupCId', label: 'Group C', tab: 'main', type: 'select' },
  { key: 'GroupDId', label: 'Group D', tab: 'main', type: 'select' },
  { key: 'SubsidyGroupId', label: 'Subsidy group', tab: 'main', type: 'select' },
  { key: 'AbcGroupId', label: 'ABC group', tab: 'main', type: 'select' },
  { key: 'PrintoutNotes', label: 'Printout notes', tab: 'main', type: 'textarea', maxLength: 2000 },
  { key: 'IsValid', label: 'Article valid', tab: 'main', type: 'checkbox', default: true, required: true },

  // --- Vats and flags --- (matches the real tcPOS "Articles definition > Vats and flags" admin screen,
  // per screenshot: a "Vats" panel — Vat 1/2 and Vat 3/4 selects plus a per-Region VAT overrides grid
  // (`ArticleVatOverridesPanel` below, a separate `ArticleVatOverrides` join entity) — and a "Flags" panel
  // holding these 12 fields, all confirmed to belong here. Rendered by the bespoke `vatsAndFlagsSection`
  // layout below, not the generic tab-filtered `renderFields`. `PromotionsBehaviour`/`PrepayMode` are
  // declared `type:'select'` (matching their real enum(0,1)/enum(0-3) schema types, so create/edit payloads
  // stay numeric) but rendered as checkboxes in `vatsAndFlagsSection` — confirmed via screenshot to appear
  // as plain checkboxes ("Excluded from promotions"/"Allow prepay") rather than dropdowns; for `PrepayMode`
  // specifically only 0/1 are reachable through this checkbox (2/3 remain unconfirmed and unreachable here
  // — flagged, not guessed at).
  { key: 'Vat1Id', label: 'VAT 1', tab: 'vatflags', type: 'select' },
  { key: 'Vat2Id', label: 'VAT 2', tab: 'vatflags', type: 'select' },
  { key: 'Vat3Id', label: 'VAT 3', tab: 'vatflags', type: 'select' },
  { key: 'Vat4Id', label: 'VAT 4', tab: 'vatflags', type: 'select' },
  { key: 'DiscountSupplementBehaviour', label: 'Discount/Supplement behaviour', tab: 'vatflags', type: 'select', default: 0, required: true },
  { key: 'NonFood', label: 'Non food', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'PrintCoupon', label: 'Print coupon', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'PrintBehavior', label: 'Printing behaviour', tab: 'vatflags', type: 'select', default: 0, required: true },
  { key: 'PromptPrice', label: 'Prompt price', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'NoPriceChange', label: 'No price override', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'NoService', label: 'Excluded from service', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'NotReturnable', label: 'Not returnable', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'PromotionsBehaviour', label: 'Excluded from promotions', tab: 'vatflags', type: 'select', default: 0, required: true },
  { key: 'ApprovePriceChange', label: 'Approve price change', tab: 'vatflags', type: 'checkbox', default: false, required: true },
  { key: 'PrepayMode', label: 'Allow prepay', tab: 'vatflags', type: 'select', default: 0, required: true },
  { key: 'EnableBarcodePriceQty', label: 'Multiple quantities for price barcodes', tab: 'vatflags', type: 'checkbox', default: false, required: true },

  // --- Production centers --- (matches the real tcPOS "Articles definition > Production centers" admin
  // screen, per screenshot: a "Default course" select at the top, then a "Production centers" grid — which
  // production center(s) this Article can be routed to, the real `ArticlesProdCenters` join table — and a
  // "Production center overrides" grid below that — per-Shop routing overrides, the real
  // `ArtProdcenterOverrides` join table (Shop + optional From/To production center). Rendered by the
  // bespoke `productionCentersSection` layout below, not the generic tab-filtered `renderFields`.
  // `CourseId` moved here from Classification & groups and became a real select backed by the confirmed
  // `Courses` lookup entity (no Code/Description pair like `Groups` — labelled from `IndicatorText`/
  // `CallerText` instead, the two real display-text fields that entity has).
  { key: 'CourseId', label: 'Default course', tab: 'prodcenters', type: 'select' },

  // --- Prices and units --- (matches the real tcPOS "Articles definition > Prices and units" admin
  // screen, per screenshot: Article unit/UOM group/Reference price on the left, Ref. shop/Article type on
  // the right, and the per-Pricelevel Prices grid below — rendered by the bespoke
  // `pricesAndUnitsSection` layout, not the generic tab-filtered `renderFields`. "Article type" is the real
  // `ArticleType` enum field — confirmed unrelated to "Behavior" on Main definitions (see the file header
  // comment); all three real values now confirmed live (Standard / No drawer, no turnover / In drawer, no
  // turnover). "UOM group" is a real FK → `UomGroups` (Code/Description lookup, same shape as `Groups`).
  { key: 'MeasureUnitId', label: 'Article unit', tab: 'pricesunits', type: 'select', required: true },
  { key: 'UomGroupId', label: 'UOM group', tab: 'pricesunits', type: 'select' },
  { key: 'ReferencePrice', label: 'Reference price', tab: 'pricesunits', type: 'number', step: '0.001' },
  { key: 'ReferenceFormula', label: 'Reference formula (1 character)', tab: 'pricesunits', maxLength: 1 },
  { key: 'ArticleType', label: 'Article type', tab: 'pricesunits', type: 'select', default: 1, required: true },

  // --- Classification & groups --- (not shown on the real Main definitions or Prices-and-units screens;
  // this tab's own real contents haven't been screenshot-confirmed yet, so these keep this app's prior
  // placement "for now")
  { key: 'Tare', label: 'Tare', tab: 'classification', type: 'number', step: '0.001', default: 0, required: true },
  { key: 'BarcodeTare', label: 'Barcode carries the tare', tab: 'classification', type: 'checkbox', default: false, required: true },

  // --- Behavior flags (unplaced) --- (the remaining fields that were on this app's original generic
  // "Behavior flags" tab but haven't been confirmed against any real tcPOS screen yet — 12 siblings moved
  // to "Vats and flags" once confirmed there; `IsAddition`/`IsContainer`/`IsSupplement` are also still
  // individually editable here even though "Behavior" on Main definitions already exposes them as a
  // synthetic single-select — same underlying fields either way.)
  { key: 'IsAddition', label: 'Is addition', tab: 'behavior', type: 'checkbox', default: false, required: true },
  { key: 'IsContainer', label: 'Is container', tab: 'behavior', type: 'checkbox', default: false, required: true },
  { key: 'IsSupplement', label: 'Is supplement', tab: 'behavior', type: 'checkbox', default: false, required: true },
  { key: 'LinkUomToOwner', label: 'Link UoM to owner', tab: 'behavior', type: 'checkbox', default: false, required: true },
  { key: 'ShowImageInKeys', label: 'Show image in keys', tab: 'behavior', type: 'checkbox', default: false, required: true },
  { key: 'HideDescInAbcArea', label: 'Hide description in ABC area', tab: 'behavior', type: 'checkbox', default: false, required: true },
  { key: 'ImagePosition', label: 'Image position (raw value 0-5 — unconfirmed)', tab: 'behavior', type: 'select', default: 0, required: true },
  { key: 'CanSwap', label: 'Can swap', tab: 'behavior', type: 'checkbox', default: false, required: true },

  // --- Validity & reference ---
  { key: 'ValidFrom', label: 'Valid from', tab: 'validity', type: 'date' },
  { key: 'ValidTo', label: 'Valid to', tab: 'validity', type: 'date' },
  { key: 'LunchValue', label: 'Lunch value', tab: 'validity', type: 'number', step: '0.01' },
];

function numericRangeOptions(min, max) {
  return Array.from({ length: max - min + 1 }, (_, i) => String(min + i)).map((n) => [n, n]);
}

function vcLabel(vc) {
  const parts = [vc.Code, vc.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${vc.Id}`;
}

function measureUnitLabel(mu) {
  const parts = [mu.Code, mu.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${mu.Id}`;
}

function vatLabel(v) {
  const parts = [v.Code, v.VatPercent != null ? `${v.VatPercent}%` : null].filter(Boolean);
  return parts.length ? parts.join(' ') : `#${v.Id}`;
}

// Same shape as PricelevelsManagerPage.jsx's own `groupLabel` — backs Group A-D, Subsidy group, and ABC
// group (per explicit instruction: "List of the groups (from API)" — Subsidy group included, despite the
// schema's own FK annotation pointing it at a separate `SubsidyGroups` entity instead).
function groupLabel(g) {
  const parts = [g.Code, g.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${g.Id}`;
}

// Same Code/Description lookup shape as `Groups` — backs "UOM group" (`UomGroupId`, confirmed live via
// screenshot: e.g. "1 Liter", "2 Kilograms").
function uomGroupLabel(ug) {
  const parts = [ug.Code, ug.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${ug.Id}`;
}

function pricelevelLabel(pricelevels, id) {
  const it = (pricelevels || []).find((p) => p.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

// Same shape as RegionsManagerPage.jsx's own `regionLabel` — backs the per-Region VAT overrides grid's
// Region picker (`ArticleVatOverridesPanel` below).
function regionLabel(regions, id) {
  const it = (regions || []).find((r) => r.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

// `Courses` has no Code/Description pair like most other lookups here — it has `IndicatorText`/
// `CallerText` instead (the two real display-text fields on that entity), so the label is built from those.
function courseLabel(c) {
  const parts = [c.IndicatorText, c.CallerText && c.CallerText !== c.IndicatorText ? c.CallerText : null].filter(Boolean);
  return parts.length ? parts.join(' / ') : `#${c.Id}`;
}

// Same Code/Description lookup shape as `Groups` — backs the "Production centers" tab's assignment grid
// and its per-Shop override grid (both below).
function productionCenterLabel(pc) {
  const parts = [pc.Code, pc.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${pc.Id}`;
}

// Same Code/Description lookup shape as `Groups` — backs the per-Shop production center override grid's
// Shop picker.
function shopLabel(shops, id) {
  const it = (shops || []).find((s) => s.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

// --- Dietary — backs `ArticleDietaryPanel` below. The four groups shown on the real "Dietary" screenshot
// (Properties/Other Information/Nutritional Values/Allergens) are matched against tcPOS's own
// `CustomAttrCategories` list by a normalized name, not by any hardcoded Id — this app never invents
// Dietary categories or attributes, it only displays whatever tcPOS itself already has for these four.
// `widget` decides how a category's values are edited: Properties/Allergens confirmed as checkboxes,
// Nutritional Values as numbers, Other Information as free text — all confirmed live via screenshot. This
// is deliberately keyed off the CATEGORY, not the schema's own `CustomAttributes.AttributeType` enum
// (values 0-7) — the real tcPOS manual names 7 distinct types for that enum (Text/Integer/Decimal
// number/Yes-No/Date/Date and time/List) but never confirms which numeric value maps to which, so relying
// on it here would mean guessing; the per-category widget choice below is the only part actually
// confirmed against a real screenshot.
const DIETARY_GROUPS = [
  { key: 'properties', title: 'Properties', aliases: ['properties'], widget: 'checkbox' },
  { key: 'otherinfo', title: 'Other Information', aliases: ['otherinformation', 'otherinfo'], widget: 'text' },
  { key: 'nutrition', title: 'Nutritional Values', aliases: ['nutritionalvalues', 'nutrvalues', 'nutritionalvalue'], widget: 'number' },
  { key: 'allergens', title: 'Allergens', aliases: ['allergens', 'allergies'], widget: 'checkbox' },
];
function normalizeAttrCategoryName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z]/g, '');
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
  if (field.type === 'textarea') {
    return (
      <textarea rows={4} maxLength={field.maxLength} value={value} onChange={(e) => onChange(e.target.value)} style={{ width: '100%' }} />
    );
  }
  return (
    <input
      type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
      step={field.step}
      maxLength={field.maxLength}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder}
    />
  );
}

// --- tcPOS prices (Article × Pricelevel `Prices` join table) — a "save the Article first" sub-panel.
//
// UPDATED 2026-09-01, per a screenshot of the real Admin "Prices and units" tab: the real grid always
// lists EVERY Pricelevel defined in the system (the screenshot shows all 22, Code order 1, 10, 20…722),
// not just the ones that already have an explicit `Prices` row for this Article — this component used
// to do the latter (filter `prices` by ArticleId and show only those rows, plus a "pick one and Add"
// flow below), so on an Article with only one explicit `Prices` record it rendered a one-row grid where
// Admin shows all 22. Rebuilt as a full Pricelevel × Prices left-join: every Pricelevel gets a row, its
// Price/Formula fields prefilled from the matching `Prices` record if one exists, editable inline with
// its own per-row Save (which creates the `Prices` record on first save, or updates it on subsequent
// ones). Rows without an existing explicit `Prices` record are highlighted (light amber) so it's obvious
// which prices are only a suggested/unset default — this mirrors the screenshot's own yellow-highlighted
// rows, where the one row NOT highlighted (722 - USA Pricelevel) is the one with a real saved price.
// `Formula` (string, max:10) is a real field on the `Prices` schema alongside `Price` — the screenshot's
// own "Formula" column was empty for every row in that example, but the field is included here since
// it's part of the record.
//
// UPDATED 2026-09-01 (same day, follow-up): per explicit instruction, unset rows now inherit and display
// the "System main pricelevel"'s own price ("1 - System main pricelevel EN" in the screenshot — every one
// of the 21 other, unpriced rows showed that same 55.00) rather than a bare "—". The system pricelevel is
// identified by `Code === '1'` (falling back to the lowest-Code pricelevel if no Code "1" exists in a given
// deployment) — not screenshot-confirmed as a formal flag on the schema (no "is this the system pricelevel"
// boolean exists on `Pricelevels`), so this is a heuristic, same "flag it and move on" treatment as other
// unconfirmed enum decodes in this file. Inherited values are shown in italics with an "(inherited)" tag
// and still get the amber row highlight, since they're still not an explicit saved price for this
// Pricelevel — only the system pricelevel's own row (if it itself has no explicit price) falls back to a
// plain "—", since there's nothing above it to inherit from. Starting an edit on an inherited row now
// prefills the input with that inherited value (matching the real form's own behavior of showing 55.00
// ready to be overridden) rather than starting blank.
function ArticlePricesPanel({ proxyCall, articleId, pricelevels }) {
  const [prices, setPrices] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [editingPricelevelId, setEditingPricelevelId] = useState(null);
  const [editPrice, setEditPrice] = useState('');
  const [editFormula, setEditFormula] = useState('');
  const [confirmClearId, setConfirmClearId] = useState(null);

  async function loadPrices() {
    const result = await fetchKumoEntities(proxyCall, PRICES_PATH);
    if (result.ok && Array.isArray(result.data)) setPrices(result.data.filter((p) => p.ArticleId === articleId));
    setLoaded(true);
  }

  useEffect(() => {
    if (articleId == null) return;
    loadPrices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  if (articleId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this Article first (see "Main definitions") — then reopen it here to set its per-Pricelevel prices.
      </p>
    );
  }
  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading prices…</p>;

  const priceByPricelevelId = new Map(prices.map((p) => [p.PricelevelId, p]));
  const sortedPricelevels = [...pricelevels].sort((a, b) => {
    const an = Number(a.Code); const bn = Number(b.Code);
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
    return String(a.Code ?? '').localeCompare(String(b.Code ?? ''));
  });

  // The "System main pricelevel" other unset rows inherit from — identified by Code "1" (see header
  // comment for why this is a heuristic, not a confirmed schema flag).
  const systemPricelevel = pricelevels.find((pl) => String(pl.Code) === '1') || sortedPricelevels[0] || null;
  const systemPriceRow = systemPricelevel ? priceByPricelevelId.get(systemPricelevel.Id) : undefined;
  const systemPrice = systemPriceRow ? systemPriceRow.Price : null;

  function startEdit(pl, existing, inheritedPrice) {
    setEditingPricelevelId(pl.Id);
    setEditPrice(existing ? String(existing.Price) : (inheritedPrice != null ? String(inheritedPrice) : ''));
    setEditFormula(existing ? (existing.Formula ?? '') : '');
    setStatus({ text: '', cls: '' });
  }

  async function handleSaveEdit(pl, existing) {
    if (editPrice === '') { setStatus({ text: 'Price is required.', cls: 'err' }); return; }
    setStatus({ text: 'Saving…', cls: '' });
    const formula = editFormula.trim();
    const result = existing
      ? await updateKumoEntity(proxyCall, PRICES_PATH, existing.Id, { Price: Number(editPrice) || 0, Formula: formula })
      : await createKumoEntity(proxyCall, PRICES_PATH, {
          ArticleId: articleId, PricelevelId: pl.Id, Price: Number(editPrice) || 0, ...(formula ? { Formula: formula.slice(0, 10) } : {}),
        });
    if (result.ok) {
      await loadPrices();
      setEditingPricelevelId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleClear(existing) {
    setConfirmClearId(null);
    setStatus({ text: 'Clearing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, PRICES_PATH, existing.Id);
    if (result.ok) {
      await loadPrices();
      setStatus({ text: '✔ Cleared back to unset', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        One price per Pricelevel (tcPOS's own <code>Prices</code> table) — independent of the Medusa
        product's own currency prices in the "Medusa product" tab, since a Pricelevel isn't a currency.
        Every Pricelevel is listed; rows highlighted amber don't have an explicit price saved yet — they
        show{systemPricelevel ? <> the {pricelevelLabel(pricelevels, systemPricelevel.Id)} price, inherited</> : ' nothing to inherit (no system pricelevel found)'}, until you save one.
      </p>
      <table className="summary-table">
        <thead><tr><th>Pricelevel</th><th>Price</th><th>Formula</th><th>Actions</th></tr></thead>
        <tbody>
          {sortedPricelevels.map((pl) => {
            const existing = priceByPricelevelId.get(pl.Id);
            const isSystemRow = systemPricelevel && pl.Id === systemPricelevel.Id;
            const inheritedPrice = !existing && !isSystemRow ? systemPrice : null;
            const isEditing = editingPricelevelId === pl.Id;
            return (
              <tr key={pl.Id} style={!existing ? { background: '#fff8e1' } : undefined}>
                <td>{pricelevelLabel(pricelevels, pl.Id)}</td>
                <td>
                  {isEditing ? (
                    <input type="number" step="0.001" style={{ width: 100 }} value={editPrice} onChange={(e) => setEditPrice(e.target.value)} />
                  ) : existing ? (
                    existing.Price
                  ) : inheritedPrice != null ? (
                    <span style={{ fontStyle: 'italic' }} title="Inherited from the System pricelevel — not yet an explicit price for this Pricelevel">
                      {inheritedPrice} <span className="desc">(inherited)</span>
                    </span>
                  ) : (
                    <span className="desc">—</span>
                  )}
                </td>
                <td>
                  {isEditing ? (
                    <input maxLength={10} style={{ width: 80 }} value={editFormula} onChange={(e) => setEditFormula(e.target.value)} />
                  ) : (
                    existing?.Formula || <span className="desc">—</span>
                  )}
                </td>
                <td>
                  <span className="row-actions">
                    {isEditing ? (
                      <>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(pl, existing)}>Save</button>
                        <button className="btn muted tiny" onClick={() => setEditingPricelevelId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn secondary tiny" onClick={() => startEdit(pl, existing, inheritedPrice)}>{existing ? 'Edit' : 'Set price'}</button>
                    )}
                    {existing && (confirmClearId === pl.Id ? (
                      <>
                        <button className="btn danger tiny" onClick={() => handleClear(existing)}>Confirm</button>
                        <button className="btn muted tiny" onClick={() => setConfirmClearId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn danger tiny" onClick={() => setConfirmClearId(pl.Id)}>Clear</button>
                    ))}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// --- Per-Region VAT overrides (`ArticleVatOverrides`) — a "save the Article first" sub-panel, same shape
// as `ArticlePricesPanel` above, embedded in the "Vats and flags" tab's "Vats" column per the real
// screenshot's own grid (Region/Country/State/Vat 1-4). `Country`/`State` are plain optional numbers per
// the schema (no FK annotation on either), but per explicit instruction they are never entered by hand —
// picking a Region auto-fills both from that Region's own `Country`/`State` (the `Regions` entity has these
// same two fields), and they stay disabled/read-only from then on, both when adding a new override and
// once it's saved (Region itself can't be changed after a row is created, so there's nothing left that
// could make them stale).
function ArticleVatOverridesPanel({ proxyCall, articleId, regions, vats }) {
  const [overrides, setOverrides] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const emptyForm = { RegionId: '', Country: '', State: '', Vat1Id: '', Vat2Id: '', Vat3Id: '', Vat4Id: '' };
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  // Region (and therefore Country/State, which are derived from it) can't change once a row exists — only
  // Vat 1-4 are ever part of an edit.
  const emptyEditForm = { Vat1Id: '', Vat2Id: '', Vat3Id: '', Vat4Id: '' };
  const [editForm, setEditForm] = useState(emptyEditForm);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  async function loadOverrides() {
    const result = await fetchKumoEntities(proxyCall, ARTICLE_VAT_OVERRIDES_PATH);
    if (result.ok && Array.isArray(result.data)) setOverrides(result.data.filter((o) => o.ArticleId === articleId));
    setLoaded(true);
  }

  useEffect(() => {
    if (articleId == null) return;
    loadOverrides();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  if (articleId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this Article first — then reopen it here to add per-Region VAT overrides.
      </p>
    );
  }
  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading VAT overrides…</p>;

  const regionOptionsLocal = [
    ['', '— select —'],
    ...regions.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((r) => [String(r.Id), regionLabel(regions, r.Id)]),
  ];
  const vatOptionsLocal = [
    ['', '— none —'],
    ...vats.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((v) => [String(v.Id), vatLabel(v)]),
  ];
  function vatLabelById(id) {
    if (id == null) return '—';
    const v = vats.find((x) => x.Id === id);
    return v ? vatLabel(v) : `#${id}`;
  }

  // Looks up a Region's own Country/State so the Add form can auto-fill them the moment a Region is picked
  // — as strings, matching every other numeric form field in this app, or '' when the Region itself has
  // no Country/State set (both are optional on `Regions` too).
  function regionDerivedCountryState(regionId) {
    const region = regions.find((r) => String(r.Id) === regionId);
    return {
      Country: region && region.Country != null ? String(region.Country) : '',
      State: region && region.State != null ? String(region.State) : '',
    };
  }

  function overrideBody(f) {
    const body = { ArticleId: articleId, RegionId: Number(f.RegionId) };
    if (f.Country !== '') body.Country = Number(f.Country);
    if (f.State !== '') body.State = Number(f.State);
    for (const k of ['Vat1Id', 'Vat2Id', 'Vat3Id', 'Vat4Id']) {
      if (f[k] !== '') body[k] = Number(f[k]);
    }
    return body;
  }

  async function handleAdd() {
    if (!form.RegionId) { setStatus({ text: 'Region required.', cls: 'err' }); return; }
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, ARTICLE_VAT_OVERRIDES_PATH, overrideBody(form));
    if (result.ok) {
      await loadOverrides();
      setForm(emptyForm);
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  // Only Vat 1-4 are ever editable here — Region (and the Country/State derived from it) is fixed once the
  // row exists, so the PATCH body never touches those three fields at all.
  async function handleSaveEdit(row) {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {};
    for (const k of ['Vat1Id', 'Vat2Id', 'Vat3Id', 'Vat4Id']) {
      body[k] = editForm[k] !== '' ? Number(editForm[k]) : null;
    }
    const result = await updateKumoEntity(proxyCall, ARTICLE_VAT_OVERRIDES_PATH, row.Id, body);
    if (result.ok) {
      await loadOverrides();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setConfirmDeleteId(null);
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, ARTICLE_VAT_OVERRIDES_PATH, row.Id);
    if (result.ok) {
      await loadOverrides();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditForm({
      Vat1Id: row.Vat1Id != null ? String(row.Vat1Id) : '',
      Vat2Id: row.Vat2Id != null ? String(row.Vat2Id) : '',
      Vat3Id: row.Vat3Id != null ? String(row.Vat3Id) : '',
      Vat4Id: row.Vat4Id != null ? String(row.Vat4Id) : '',
    });
  }

  return (
    <div style={{ marginTop: 8 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Per-Region VAT overrides (tcPOS's own <code>ArticleVatOverrides</code> table) — a Region's own Vat
        1-4 take priority over the ones set above for that Region.
      </p>
      {overrides.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No overrides set yet.</p>
      ) : (
        <table className="summary-table">
          <thead><tr><th>Region</th><th>Country</th><th>State</th><th>Vat 1</th><th>Vat 2</th><th>Vat 3</th><th>Vat 4</th><th>Actions</th></tr></thead>
          <tbody>
            {overrides.map((row) => (
              <tr key={row.Id}>
                <td>{regionLabel(regions, row.RegionId)}</td>
                <td>{row.Country ?? '—'}</td>
                <td>{row.State ?? '—'}</td>
                {editingId === row.Id ? (
                  <>
                    <td><select value={editForm.Vat1Id} onChange={(e) => setEditForm((prev) => ({ ...prev, Vat1Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><select value={editForm.Vat2Id} onChange={(e) => setEditForm((prev) => ({ ...prev, Vat2Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><select value={editForm.Vat3Id} onChange={(e) => setEditForm((prev) => ({ ...prev, Vat3Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><select value={editForm.Vat4Id} onChange={(e) => setEditForm((prev) => ({ ...prev, Vat4Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                  </>
                ) : (
                  <>
                    <td>{vatLabelById(row.Vat1Id)}</td>
                    <td>{vatLabelById(row.Vat2Id)}</td>
                    <td>{vatLabelById(row.Vat3Id)}</td>
                    <td>{vatLabelById(row.Vat4Id)}</td>
                  </>
                )}
                <td>
                  <span className="row-actions">
                    {editingId === row.Id ? (
                      <>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                        <button className="btn muted tiny" onClick={() => setEditingId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn secondary tiny" onClick={() => startEdit(row)}>Edit</button>
                    )}
                    {confirmDeleteId === row.Id ? (
                      <>
                        <button className="btn danger tiny" onClick={() => handleRemove(row)}>Confirm</button>
                        <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.Id)}>Remove</button>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row" style={{ flexWrap: 'wrap', marginTop: 10 }}>
        <div>
          <label className="opt">Region</label>
          <select
            value={form.RegionId}
            onChange={(e) => {
              const RegionId = e.target.value;
              setForm((prev) => ({ ...prev, RegionId, ...regionDerivedCountryState(RegionId) }));
            }}
          >
            {regionOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt" title="Auto-filled from the selected Region — not directly editable.">Country</label>
          <input type="number" style={{ width: 80 }} value={form.Country} disabled />
        </div>
        <div>
          <label className="opt" title="Auto-filled from the selected Region — not directly editable.">State</label>
          <input type="number" style={{ width: 80 }} value={form.State} disabled />
        </div>
        <div>
          <label className="opt">Vat 1</label>
          <select value={form.Vat1Id} onChange={(e) => setForm((prev) => ({ ...prev, Vat1Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
        <div>
          <label className="opt">Vat 2</label>
          <select value={form.Vat2Id} onChange={(e) => setForm((prev) => ({ ...prev, Vat2Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
        <div>
          <label className="opt">Vat 3</label>
          <select value={form.Vat3Id} onChange={(e) => setForm((prev) => ({ ...prev, Vat3Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
        <div>
          <label className="opt">Vat 4</label>
          <select value={form.Vat4Id} onChange={(e) => setForm((prev) => ({ ...prev, Vat4Id: e.target.value }))}>{vatOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
        <div style={{ alignSelf: 'flex-end' }}>
          <button className="btn secondary tiny" disabled={!form.RegionId} onClick={handleAdd}>Add</button>
        </div>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// --- Production centers this Article can be routed to (`ArticlesProdCenters`) — a "save the Article
// first" sub-panel, same add/remove-only shape as ShopTypesOwnersTab.jsx's own assign-groups (there's
// nothing else on a row to edit — it's just an Article↔ProductionCenter pairing).
function ArticleProductionCentersPanel({ proxyCall, articleId, productionCenters }) {
  const [rows, setRows] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [pickProductionCenterId, setPickProductionCenterId] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  async function loadRows() {
    const result = await fetchKumoEntities(proxyCall, ARTICLES_PROD_CENTERS_PATH);
    if (result.ok && Array.isArray(result.data)) setRows(result.data.filter((r) => r.ArticleId === articleId));
    setLoaded(true);
  }

  useEffect(() => {
    if (articleId == null) return;
    loadRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  if (articleId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this Article first — then reopen it here to assign Production centers.
      </p>
    );
  }
  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Production centers…</p>;

  const assignedIds = new Set(rows.map((r) => r.ProductionCenterId));
  const available = productionCenters.filter((pc) => !assignedIds.has(pc.Id));

  async function handleAdd() {
    if (!pickProductionCenterId) return;
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, ARTICLES_PROD_CENTERS_PATH, {
      ArticleId: articleId, ProductionCenterId: Number(pickProductionCenterId),
    });
    if (result.ok) {
      await loadRows();
      setPickProductionCenterId('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setConfirmDeleteId(null);
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, ARTICLES_PROD_CENTERS_PATH, row.Id);
    if (result.ok) {
      await loadRows();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4 }}>
      {rows.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No Production centers assigned yet.</p>
      ) : (
        <table className="summary-table">
          <thead><tr><th>Production center</th><th>Actions</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.Id}>
                <td>{productionCenterLabel(productionCenters.find((pc) => pc.Id === row.ProductionCenterId) || { Id: row.ProductionCenterId })}</td>
                <td>
                  <span className="row-actions">
                    {confirmDeleteId === row.Id ? (
                      <>
                        <button className="btn danger tiny" onClick={() => handleRemove(row)}>Confirm</button>
                        <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.Id)}>Remove</button>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff' }}>
        <select className="grow" value={pickProductionCenterId} onChange={(e) => setPickProductionCenterId(e.target.value)} disabled={available.length === 0}>
          <option value="">{available.length === 0 ? 'Every Production center already assigned' : 'Pick a Production center…'}</option>
          {available.map((pc) => <option key={pc.Id} value={pc.Id}>{productionCenterLabel(pc)}</option>)}
        </select>
        <button className="btn secondary tiny" disabled={!pickProductionCenterId} onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// --- Per-Shop production center routing overrides (`ArtProdcenterOverrides`) — a "save the Article first"
// sub-panel, same CRUD shape as `ArticleVatOverridesPanel` above. Shop is required (matches the schema's
// own `ShopId` FK being non-nullable); From/To production center are both optional per the schema.
function ArticleProdCenterOverridesPanel({ proxyCall, articleId, shops, productionCenters }) {
  const [overrides, setOverrides] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const emptyForm = { ShopId: '', FromProdCenterId: '', ProductionCenterId: '' };
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  async function loadOverrides() {
    const result = await fetchKumoEntities(proxyCall, ART_PRODCENTER_OVERRIDES_PATH);
    if (result.ok && Array.isArray(result.data)) setOverrides(result.data.filter((o) => o.ArticleId === articleId));
    setLoaded(true);
  }

  useEffect(() => {
    if (articleId == null) return;
    loadOverrides();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  if (articleId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this Article first — then reopen it here to add per-Shop production center overrides.
      </p>
    );
  }
  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Production center overrides…</p>;

  const shopOptionsLocal = [
    ['', '— select —'],
    ...shops.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((s) => [String(s.Id), shopLabel(shops, s.Id)]),
  ];
  const pcOptionsLocal = [
    ['', '— none —'],
    ...productionCenters.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((pc) => [String(pc.Id), productionCenterLabel(pc)]),
  ];
  function pcLabelById(id) {
    if (id == null) return '—';
    const pc = productionCenters.find((x) => x.Id === id);
    return pc ? productionCenterLabel(pc) : `#${id}`;
  }

  function overrideBody(f, isEdit) {
    const body = { ArticleId: articleId };
    if (f.ShopId !== '') body.ShopId = Number(f.ShopId);
    // isEdit distinction: blank means "nothing to send" on add, but must be sent explicitly as null on
    // edit so a previously-set value can be cleared. (Unlike this panel, ArticleVatOverridesPanel's own
    // per-Region VAT overrides no longer need this same distinction — Region there is now fixed once a row
    // exists, so its only editable fields, Vat 1-4, use a simpler dedicated save path instead.)
    const optional = ['FromProdCenterId', 'ProductionCenterId'];
    for (const k of optional) {
      if (f[k] !== '') body[k] = Number(f[k]);
      else if (isEdit) body[k] = null;
    }
    return body;
  }

  async function handleAdd() {
    if (!form.ShopId) { setStatus({ text: 'Shop required.', cls: 'err' }); return; }
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, ART_PRODCENTER_OVERRIDES_PATH, overrideBody(form));
    if (result.ok) {
      await loadOverrides();
      setForm(emptyForm);
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleSaveEdit(row) {
    setStatus({ text: 'Saving…', cls: '' });
    const { ArticleId, ...rest } = overrideBody({ ...editForm, ShopId: String(row.ShopId) }, true);
    const result = await updateKumoEntity(proxyCall, ART_PRODCENTER_OVERRIDES_PATH, row.Id, rest);
    if (result.ok) {
      await loadOverrides();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setConfirmDeleteId(null);
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, ART_PRODCENTER_OVERRIDES_PATH, row.Id);
    if (result.ok) {
      await loadOverrides();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditForm({
      ShopId: String(row.ShopId ?? ''),
      FromProdCenterId: row.FromProdCenterId != null ? String(row.FromProdCenterId) : '',
      ProductionCenterId: row.ProductionCenterId != null ? String(row.ProductionCenterId) : '',
    });
  }

  return (
    <div style={{ marginTop: 8 }}>
      {overrides.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No overrides set yet.</p>
      ) : (
        <table className="summary-table">
          <thead><tr><th>Shop</th><th>From production center</th><th>To production center</th><th>Actions</th></tr></thead>
          <tbody>
            {overrides.map((row) => (
              <tr key={row.Id}>
                <td>{shopLabel(shops, row.ShopId)}</td>
                {editingId === row.Id ? (
                  <>
                    <td><select value={editForm.FromProdCenterId} onChange={(e) => setEditForm((prev) => ({ ...prev, FromProdCenterId: e.target.value }))}>{pcOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><select value={editForm.ProductionCenterId} onChange={(e) => setEditForm((prev) => ({ ...prev, ProductionCenterId: e.target.value }))}>{pcOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                  </>
                ) : (
                  <>
                    <td>{pcLabelById(row.FromProdCenterId)}</td>
                    <td>{pcLabelById(row.ProductionCenterId)}</td>
                  </>
                )}
                <td>
                  <span className="row-actions">
                    {editingId === row.Id ? (
                      <>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                        <button className="btn muted tiny" onClick={() => setEditingId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn secondary tiny" onClick={() => startEdit(row)}>Edit</button>
                    )}
                    {confirmDeleteId === row.Id ? (
                      <>
                        <button className="btn danger tiny" onClick={() => handleRemove(row)}>Confirm</button>
                        <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.Id)}>Remove</button>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row" style={{ flexWrap: 'wrap', marginTop: 10 }}>
        <div>
          <label className="opt">Shop</label>
          <select value={form.ShopId} onChange={(e) => setForm((prev) => ({ ...prev, ShopId: e.target.value }))}>
            {shopOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">From production center</label>
          <select value={form.FromProdCenterId} onChange={(e) => setForm((prev) => ({ ...prev, FromProdCenterId: e.target.value }))}>{pcOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
        <div>
          <label className="opt">To production center</label>
          <select value={form.ProductionCenterId} onChange={(e) => setForm((prev) => ({ ...prev, ProductionCenterId: e.target.value }))}>{pcOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </div>
        <div style={{ alignSelf: 'flex-end' }}>
          <button className="btn secondary tiny" disabled={!form.ShopId} onClick={handleAdd}>Add</button>
        </div>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// --- Price approvals (`PriceChangeApprovals`) — a "save the Article first" sub-panel, same CRUD shape as
// `ArticleVatOverridesPanel`/`ArticleProdCenterOverridesPanel` above. Matches the real tcPOS "Price
// approvals" grid: Target shop/Pricelevel/Old price/Valid from/Valid to are all required per the schema;
// "Approved"/"Approved on" are a synthetic pair over the schema's single optional `ApprovalTimestamp` field
// (no separate boolean exists) — the checkbox is directly clickable in the read view (no edit mode needed
// for it) and sets/clears that timestamp; "Approved on" just displays it.
function ArticlePriceApprovalsPanel({ proxyCall, articleId, shops, pricelevels }) {
  const [rows, setRows] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const emptyForm = { ShopId: '', PricelevelId: '', OldPrice: '', ValidFrom: '', ValidTo: '' };
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [toggleBusyId, setToggleBusyId] = useState(null);

  async function loadRows() {
    const result = await fetchKumoEntities(proxyCall, PRICE_CHANGE_APPROVALS_PATH);
    if (result.ok && Array.isArray(result.data)) setRows(result.data.filter((r) => r.ArticleId === articleId));
    setLoaded(true);
  }

  useEffect(() => {
    if (articleId == null) return;
    loadRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  if (articleId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this Article first — then reopen it here to add Price approvals.
      </p>
    );
  }
  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Price approvals…</p>;

  const shopOptionsLocal = [
    ['', '— select —'],
    ...shops.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((s) => [String(s.Id), shopLabel(shops, s.Id)]),
  ];
  const pricelevelOptionsLocal = [
    ['', '— select —'],
    ...pricelevels.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((pl) => [String(pl.Id), pricelevelLabel(pricelevels, pl.Id)]),
  ];

  function approvalBody(f) {
    return {
      ArticleId: articleId,
      ShopId: Number(f.ShopId),
      PricelevelId: Number(f.PricelevelId),
      OldPrice: Number(f.OldPrice) || 0,
      ValidFrom: f.ValidFrom,
      ValidTo: f.ValidTo,
    };
  }

  function missingRequired(f) {
    return !f.ShopId || !f.PricelevelId || f.OldPrice === '' || !f.ValidFrom || !f.ValidTo;
  }

  async function handleAdd() {
    if (missingRequired(form)) { setStatus({ text: 'Target shop, Pricelevel, Old price, Valid from and Valid to are all required.', cls: 'err' }); return; }
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, PRICE_CHANGE_APPROVALS_PATH, approvalBody(form));
    if (result.ok) {
      await loadRows();
      setForm(emptyForm);
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleSaveEdit(row) {
    if (missingRequired(editForm)) { setStatus({ text: 'Target shop, Pricelevel, Old price, Valid from and Valid to are all required.', cls: 'err' }); return; }
    setStatus({ text: 'Saving…', cls: '' });
    const { ArticleId, ...rest } = approvalBody(editForm);
    const result = await updateKumoEntity(proxyCall, PRICE_CHANGE_APPROVALS_PATH, row.Id, rest);
    if (result.ok) {
      await loadRows();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setConfirmDeleteId(null);
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, PRICE_CHANGE_APPROVALS_PATH, row.Id);
    if (result.ok) {
      await loadRows();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleToggleApproved(row) {
    const key = row.Id;
    setToggleBusyId(key);
    const nextTimestamp = row.ApprovalTimestamp ? null : new Date().toISOString();
    const result = await updateKumoEntity(proxyCall, PRICE_CHANGE_APPROVALS_PATH, row.Id, { ApprovalTimestamp: nextTimestamp });
    if (result.ok) {
      await loadRows();
    } else {
      setStatus({ text: `✘ Could not update approval (${result.status}: ${JSON.stringify(result.data).slice(0, 150)}).`, cls: 'err' });
    }
    setToggleBusyId(null);
  }

  function startEdit(row) {
    setEditingId(row.Id);
    setEditForm({
      ShopId: String(row.ShopId ?? ''),
      PricelevelId: String(row.PricelevelId ?? ''),
      OldPrice: row.OldPrice != null ? String(row.OldPrice) : '',
      ValidFrom: row.ValidFrom ? String(row.ValidFrom).slice(0, 10) : '',
      ValidTo: row.ValidTo ? String(row.ValidTo).slice(0, 10) : '',
    });
  }

  return (
    <div style={{ marginTop: 4 }}>
      {rows.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No Price approvals set yet.</p>
      ) : (
        <table className="summary-table">
          <thead>
            <tr>
              <th>Target shop</th><th>Pricelevel</th><th>Old price</th><th>Valid from</th><th>Valid to</th>
              <th>Approved</th><th>Approved on</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.Id}>
                {editingId === row.Id ? (
                  <>
                    <td><select value={editForm.ShopId} onChange={(e) => setEditForm((prev) => ({ ...prev, ShopId: e.target.value }))}>{shopOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><select value={editForm.PricelevelId} onChange={(e) => setEditForm((prev) => ({ ...prev, PricelevelId: e.target.value }))}>{pricelevelOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><input type="number" step="0.001" style={{ width: 100 }} value={editForm.OldPrice} onChange={(e) => setEditForm((prev) => ({ ...prev, OldPrice: e.target.value }))} /></td>
                    <td><input type="date" value={editForm.ValidFrom} onChange={(e) => setEditForm((prev) => ({ ...prev, ValidFrom: e.target.value }))} /></td>
                    <td><input type="date" value={editForm.ValidTo} onChange={(e) => setEditForm((prev) => ({ ...prev, ValidTo: e.target.value }))} /></td>
                  </>
                ) : (
                  <>
                    <td>{shopLabel(shops, row.ShopId)}</td>
                    <td>{pricelevelLabel(pricelevels, row.PricelevelId)}</td>
                    <td>{row.OldPrice}</td>
                    <td>{row.ValidFrom ? String(row.ValidFrom).slice(0, 10) : '—'}</td>
                    <td>{row.ValidTo ? String(row.ValidTo).slice(0, 10) : '—'}</td>
                  </>
                )}
                <td>
                  <input
                    type="checkbox"
                    checked={!!row.ApprovalTimestamp}
                    disabled={toggleBusyId === row.Id}
                    onChange={() => handleToggleApproved(row)}
                  />
                </td>
                <td>{row.ApprovalTimestamp ? new Date(row.ApprovalTimestamp).toLocaleString() : '—'}</td>
                <td>
                  <span className="row-actions">
                    {editingId === row.Id ? (
                      <>
                        <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                        <button className="btn muted tiny" onClick={() => setEditingId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn secondary tiny" onClick={() => startEdit(row)}>Edit</button>
                    )}
                    {confirmDeleteId === row.Id ? (
                      <>
                        <button className="btn danger tiny" onClick={() => handleRemove(row)}>Confirm</button>
                        <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.Id)}>Remove</button>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row" style={{ flexWrap: 'wrap', marginTop: 10 }}>
        <div>
          <label className="opt">Target shop</label>
          <select value={form.ShopId} onChange={(e) => setForm((prev) => ({ ...prev, ShopId: e.target.value }))}>
            {shopOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Pricelevel</label>
          <select value={form.PricelevelId} onChange={(e) => setForm((prev) => ({ ...prev, PricelevelId: e.target.value }))}>
            {pricelevelOptionsLocal.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Old price</label>
          <input type="number" step="0.001" style={{ width: 100 }} value={form.OldPrice} onChange={(e) => setForm((prev) => ({ ...prev, OldPrice: e.target.value }))} />
        </div>
        <div>
          <label className="opt">Valid from</label>
          <input type="date" value={form.ValidFrom} onChange={(e) => setForm((prev) => ({ ...prev, ValidFrom: e.target.value }))} />
        </div>
        <div>
          <label className="opt">Valid to</label>
          <input type="date" value={form.ValidTo} onChange={(e) => setForm((prev) => ({ ...prev, ValidTo: e.target.value }))} />
        </div>
        <div style={{ alignSelf: 'flex-end' }}>
          <button className="btn secondary tiny" disabled={missingRequired(form)} onClick={handleAdd}>Add</button>
        </div>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// --- Dietary info (`CustomAttrData`) — a "save the Article first" sub-panel, per-cell autosave rather
// than a batch Save button (there can be dozens of attributes, one row each). Backed entirely by tcPOS's
// generic Custom Attributes framework: `categories`/`attributes` are the live `CustomAttrCategories`/
// `CustomAttributes` lists (fetched once, same as this page's other reference lookups), and this panel
// only fetches+filters the per-Article `CustomAttrData` values by `ArticleId`, same pattern as every other
// Article-scoped sub-panel in this file. Checkbox fields save immediately on click (same precedent as the
// Price approvals tab's "Approved" checkbox); text/number fields save on blur, not per keystroke, so
// typing doesn't fire a request per character.
function ArticleDietaryPanel({ proxyCall, articleId, categories, attributes }) {
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [values, setValues] = useState({}); // CustomAttributeId -> string value
  const [dataIdByAttributeId, setDataIdByAttributeId] = useState({}); // CustomAttributeId -> CustomAttrData.Id
  const [busyIds, setBusyIds] = useState({});

  async function loadData() {
    const result = await fetchKumoEntities(proxyCall, CUSTOM_ATTR_DATA_PATH);
    if (result.ok && Array.isArray(result.data)) {
      const rows = result.data.filter((r) => r.ArticleId === articleId);
      const vals = {};
      const ids = {};
      for (const r of rows) {
        vals[r.CustomAttributeId] = r.CustomAttributeValue ?? '';
        ids[r.CustomAttributeId] = r.Id;
      }
      setValues(vals);
      setDataIdByAttributeId(ids);
    }
    setLoaded(true);
  }

  useEffect(() => {
    if (articleId == null) return;
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  if (articleId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this Article first — then reopen it here to set its Dietary info.
      </p>
    );
  }
  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Dietary info…</p>;

  const groups = DIETARY_GROUPS.map((g) => {
    const category = categories.find((c) =>
      g.aliases.includes(normalizeAttrCategoryName(c.Description)) || g.aliases.includes(normalizeAttrCategoryName(c.Code))
    );
    const attrs = category
      ? attributes
          .filter((a) => a.CategoryId === category.Id)
          .sort((a, b) => String(a.Code ?? a.AttributeName ?? '').localeCompare(String(b.Code ?? b.AttributeName ?? '')))
      : [];
    return { ...g, category, attrs };
  });
  const noCategoriesFound = groups.every((g) => !g.category);

  // Only ever called with the value already applied to local `values` state by the caller — this never
  // touches `values` itself, so an in-flight save for one attribute can't clobber another attribute's
  // freshly-typed-but-not-yet-blurred value.
  async function saveField(attributeId, value) {
    setBusyIds((prev) => ({ ...prev, [attributeId]: true }));
    const existingDataId = dataIdByAttributeId[attributeId];
    let result;
    if (existingDataId != null) {
      result = await updateKumoEntity(proxyCall, CUSTOM_ATTR_DATA_PATH, existingDataId, { CustomAttributeValue: value });
    } else {
      result = await createKumoEntity(proxyCall, CUSTOM_ATTR_DATA_PATH, {
        CustomAttributeId: attributeId, ArticleId: articleId, CustomAttributeValue: value,
      });
      if (result.ok && result.data?.Id != null) {
        setDataIdByAttributeId((prev) => ({ ...prev, [attributeId]: result.data.Id }));
      }
    }
    setBusyIds((prev) => { const next = { ...prev }; delete next[attributeId]; return next; });
    setStatus(
      result.ok
        ? { text: '', cls: '' }
        : { text: `✘ Could not save (${result.status}: ${JSON.stringify(result.data).slice(0, 150)}).`, cls: 'err' }
    );
  }

  function handleCheckboxChange(attributeId, checked) {
    const next = checked ? '1' : '0';
    setValues((prev) => ({ ...prev, [attributeId]: next }));
    saveField(attributeId, next);
  }
  function handleTextChange(attributeId, raw) {
    setValues((prev) => ({ ...prev, [attributeId]: raw }));
  }
  function handleTextBlur(attributeId) {
    saveField(attributeId, values[attributeId] ?? '');
  }

  return (
    <div style={{ marginTop: 4 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Backed by tcPOS's own generic Custom Attributes framework — the real "Dietary" screen is this same
        framework, pre-seeded with the four categories below. Whatever attributes tcPOS already has defined
        for them are shown here; nothing on this tab is hardcoded.
      </p>
      {noCategoriesFound && (
        <p className="desc">
          None of the four Dietary categories (Properties / Other Information / Nutritional Values /
          Allergens) were found among tcPOS's Custom attribute categories yet — set them up from
          Admin &gt; Sale items &gt; Dietary Info (or Custom attributes — same underlying table) first, then
          reopen this Article.
        </p>
      )}
      {groups.map((g) => (
        !g.category ? (
          noCategoriesFound ? null : (
            <div key={g.key} style={{ marginTop: 14 }}>
              <h4 style={{ marginTop: 0, marginBottom: 4 }}>{g.title}</h4>
              <p className="desc" style={{ margin: '4px 0' }}>
                Not found among tcPOS's Custom attribute categories yet — set it up from
                Admin &gt; Sale items &gt; Dietary Info (or Custom attributes) first.
              </p>
            </div>
          )
        ) : (
          <div key={g.key} style={{ marginTop: 14 }}>
            <h4 style={{ marginTop: 0, marginBottom: 4 }}>{g.title}</h4>
            {g.attrs.length === 0 ? (
              <p className="desc" style={{ margin: '4px 0' }}>No attributes defined yet for this category in tcPOS.</p>
            ) : (
              <table className="summary-table">
                <thead><tr><th>Attribute</th><th style={{ width: 160 }}>Value</th></tr></thead>
                <tbody>
                  {g.attrs.map((a) => (
                    <tr key={a.Id}>
                      <td>{a.AttributeName || a.Code || `#${a.Id}`}</td>
                      <td>
                        {g.widget === 'checkbox' ? (
                          <input
                            type="checkbox"
                            checked={values[a.Id] === '1'}
                            disabled={!!busyIds[a.Id]}
                            onChange={(e) => handleCheckboxChange(a.Id, e.target.checked)}
                          />
                        ) : g.widget === 'number' ? (
                          <input
                            type="number"
                            style={{ width: 120 }}
                            value={values[a.Id] ?? ''}
                            disabled={!!busyIds[a.Id]}
                            onChange={(e) => handleTextChange(a.Id, e.target.value)}
                            onBlur={() => handleTextBlur(a.Id)}
                          />
                        ) : (
                          <input
                            type="text"
                            style={{ width: '100%' }}
                            value={values[a.Id] ?? ''}
                            disabled={!!busyIds[a.Id]}
                            onChange={(e) => handleTextChange(a.Id, e.target.value)}
                            onBlur={() => handleTextBlur(a.Id)}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )
      ))}
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

// --- Medusa product pricing helpers — {currency_code: amount}[] <-> {currencyCode: 'amount'} object,
// same shape/amount convention (raw decimal, not cents — see @medusajs/medusa's own BigNumber-based
// prices) as LocationsManagerPage.jsx's pricesPayload/pricesToObject for Shipping Option prices, minus
// the Region-price complication a Product variant doesn't need.
function currencyPricesToObject(variant) {
  const obj = {};
  for (const p of variant?.prices || []) {
    if (p.currency_code) obj[p.currency_code] = String(p.amount);
  }
  return obj;
}
function currencyPricesPayload(pricesObj) {
  return Object.entries(pricesObj || {})
    .filter(([, v]) => v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0)
    .map(([currency_code, v]) => ({ currency_code, amount: Number(v) || 0 }));
}

// One default variant per Article-backed Product — no real "options" (size/color/etc.) modeled; Medusa
// v2 still requires a variant to reference SOME product-level option value, so a single throwaway
// "Default" option/value pair is created purely to satisfy that, not because this Article has variants.
//
// `opts` (all optional, per explicit instruction: "Add the description when pushing to medusa, the
// possibility to set the status, to define the SKU, to set the sales channel(s)", then, mid-turn: "EAN,
// UPC, Barcode as well, manage inventory"):
//   - description: free text -> Product.description (omitted entirely if blank, same as Medusa's own
//     default of no description rather than sending an empty string).
//   - status: one of Medusa's own Product status values — falls back to 'draft' (the pre-existing
//     hardcoded behaviour) if not given, so every older call site that doesn't pass one is unaffected.
//   - sku: overrides the variant's sku instead of defaulting to the Article's own Code — still falls
//     back to `article.Code` when left blank, same as before this change.
//   - salesChannelIds: array of Medusa sales channel ids -> Product.sales_channels: [{id}, ...]. Omitted
//     entirely when empty, matching how Medusa itself treats "no explicit sales channel" (it assigns the
//     Store's own default sales channel automatically server-side — see Medusa's own product-create
//     behavior — so an empty array here is "let Medusa decide", not "no sales channels at all").
//   - ean/upc/barcode: the variant's own three identifier fields (AdminCreateProductVariant) — each
//     omitted entirely when left blank rather than sent as an empty string.
//   - manageInventory: the variant's own `manage_inventory` flag — Medusa's own create-variant default
//     is `true` (inventory IS tracked) when the field is left out entirely, so that's this helper's
//     default too when `opts.manageInventory` is left undefined; only an explicit `false` turns it off.
async function createMedusaProductForArticle(medusaCallCtx, article, pricesObj, opts = {}) {
  const sku = (opts.sku && opts.sku.trim()) || article.Code || undefined;
  const variantBody = {
    title: 'Default',
    sku,
    options: { Default: 'Default' },
    prices: currencyPricesPayload(pricesObj),
    manage_inventory: opts.manageInventory === undefined ? true : !!opts.manageInventory,
  };
  if (opts.ean && opts.ean.trim()) variantBody.ean = opts.ean.trim();
  if (opts.upc && opts.upc.trim()) variantBody.upc = opts.upc.trim();
  if (opts.barcode && opts.barcode.trim()) variantBody.barcode = opts.barcode.trim();
  const body = {
    title: article.Description || article.Code,
    status: opts.status || 'draft',
    options: [{ title: 'Default', values: ['Default'] }],
    variants: [variantBody],
  };
  if (opts.description && opts.description.trim()) body.description = opts.description.trim();
  if (Array.isArray(opts.salesChannelIds) && opts.salesChannelIds.length) {
    body.sales_channels = opts.salesChannelIds.map((id) => ({ id }));
  }
  const result = await medusaCallCtx('POST', '/admin/products', body);
  if (!result.ok) return { ok: false, status: result.status, data: result.data };
  const product = result.data?.product;
  const variant = product?.variants?.[0];
  return { ok: true, product, variant };
}

// Medusa's own Product.status enum (AdminCreateProduct/AdminProduct in Medusa Admin.yaml) — same four
// values MedusaShippingTab.jsx-adjacent product tooling already assumes elsewhere in this app.
const MEDUSA_PRODUCT_STATUS_OPTIONS = [
  ['draft', 'Draft'],
  ['proposed', 'Proposed'],
  ['published', 'Published'],
  ['rejected', 'Rejected'],
];

export default function ArticlesManagerPage({ proxyCall, kumoSignedIn, medusaCallCtx, medusaSignedIn, engineCallCtx, engineConfigured, odooCallCtx, odooConfigured }) {
  const [items, setItems] = useState(null);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [measureUnits, setMeasureUnits] = useState([]);
  const [vats, setVats] = useState([]);
  const [pricelevels, setPricelevels] = useState([]);
  const [currencyReference, setCurrencyReference] = useState([]);
  const [groups, setGroups] = useState([]);
  const [uomGroups, setUomGroups] = useState([]);
  const [regions, setRegions] = useState([]);
  const [courses, setCourses] = useState([]);
  const [productionCenters, setProductionCenters] = useState([]);
  const [shops, setShops] = useState([]);
  const [customAttrCategories, setCustomAttrCategories] = useState([]);
  const [customAttributes, setCustomAttributes] = useState([]);

  const [createForm, setCreateForm] = useState(() => defaultFormState());
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  const [createActiveTab, setCreateActiveTab] = useState('main');
  const [createMedusaPrices, setCreateMedusaPrices] = useState({});
  // New Medusa-product-creation fields, per explicit instruction: "Add the description when pushing to
  // medusa, the possibility to set the status, to define the SKU, to set the sales channel(s)" — mirrors
  // `createMedusaPrices` above: create-form-only state, read by handleCreate's own auto-create-on-save
  // call to createMedusaProductForArticle. `createMedusaProductStatus` is named apart from the unrelated
  // `createStatus`/`createMedusaStatus`-shaped {text,cls} status-message state used elsewhere in this
  // file — this one is the actual Medusa Product.status field, not a UI status line.
  const [createMedusaDescription, setCreateMedusaDescription] = useState('');
  const [createMedusaProductStatus, setCreateMedusaProductStatus] = useState('draft');
  const [createMedusaSku, setCreateMedusaSku] = useState('');
  const [createMedusaSalesChannelIds, setCreateMedusaSalesChannelIds] = useState([]);
  // Variant-level identifier fields + the manage-inventory flag, per the same follow-up's mid-turn
  // addition: "EAN, UPC, Barcode as well, manage inventory". `createMedusaManageInventory` defaults to
  // `true` to match Medusa's own create-variant default (inventory tracked unless explicitly turned off).
  const [createMedusaEan, setCreateMedusaEan] = useState('');
  const [createMedusaUpc, setCreateMedusaUpc] = useState('');
  const [createMedusaBarcode, setCreateMedusaBarcode] = useState('');
  const [createMedusaManageInventory, setCreateMedusaManageInventory] = useState(true);

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editActiveTab, setEditActiveTab] = useState('main');
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  // Which translatable Main-definitions field's "文A" popup is open — shared between the create form
  // (where the button stays disabled, since there's no Id to attach translations to until the Article is
  // saved) and the edit panel, same pattern as PricelevelsManagerPage.jsx's own `translateOpenField`.
  const [translateOpenField, setTranslateOpenField] = useState(null);

  // --- Article ↔ Medusa Product link ledger + live Medusa product cache ---
  const [articleMedusaLinks, setArticleMedusaLinks] = useState([]);
  const [medusaProductById, setMedusaProductById] = useState({}); // kumo_article_id -> live { id, title, status, variant }
  const [editMedusaPrices, setEditMedusaPrices] = useState({});
  const [editMedusaStatus, setEditMedusaStatus] = useState({ text: '', cls: '' });
  const [medusaLoadingId, setMedusaLoadingId] = useState(null);
  // Same new fields as the create-form's own createMedusaDescription/createMedusaProductStatus/
  // createMedusaSku/createMedusaSalesChannelIds above, for the "Create Medusa product" action on an
  // existing, not-yet-linked Article (handleCreateMedusaProductForExisting) — reset alongside
  // editMedusaPrices whenever a different row is opened/closed (see selectRow) so one Article's
  // half-filled description/sales-channel picks can't leak into the next one you open.
  const [editMedusaDescription, setEditMedusaDescription] = useState('');
  const [editMedusaProductStatus, setEditMedusaProductStatus] = useState('draft');
  const [editMedusaSku, setEditMedusaSku] = useState('');
  const [editMedusaSalesChannelIds, setEditMedusaSalesChannelIds] = useState([]);
  const [editMedusaEan, setEditMedusaEan] = useState('');
  const [editMedusaUpc, setEditMedusaUpc] = useState('');
  const [editMedusaBarcode, setEditMedusaBarcode] = useState('');
  const [editMedusaManageInventory, setEditMedusaManageInventory] = useState(true);
  // Title — only meaningful for the "already linked" full-edit view (loadLiveMedusaProduct populates it
  // from the live product); the "not yet linked / Create Medusa product" branch still derives its title
  // automatically from the Article's own Description/Code at creation time, same as before, so this
  // isn't part of that branch's own fields.
  const [editMedusaTitle, setEditMedusaTitle] = useState('');
  // Sales channels are store-wide, not per-Article, so this one list (loaded once) backs both the
  // create-form's and every edit-panel's sales-channel checkboxes — same query MedusaStoreTab.jsx's own
  // default-sales-channel picker already uses.
  const [medusaSalesChannels, setMedusaSalesChannels] = useState([]);
  // Stock Locations — same real Medusa entity LocationsManagerPage.jsx already pairs 1:1 with tcPOS
  // Locations elsewhere in this app; loaded here too (own copy, store-wide list) purely to back the
  // "already linked" product's own Inventory levels grid below.
  const [medusaStockLocations, setMedusaStockLocations] = useState([]);
  // Real per-location stock quantities for the linked variant — per explicit follow-up clarifying that
  // "manage inventory" meant actual inventory levels, not just the manage_inventory on/off flag added
  // earlier (that flag is still its own separate field, above). Only meaningful once a real variant +
  // Medusa InventoryItem exist, so — like Title — these are populated by `loadLiveMedusaProduct` for the
  // "already linked" full-edit view only; the "not yet linked / Create Medusa product" branch has nothing
  // to attach stock levels to yet (no InventoryItem exists before the product itself does).
  const [editMedusaInventoryItemId, setEditMedusaInventoryItemId] = useState(null);
  const [editMedusaInventoryLevels, setEditMedusaInventoryLevels] = useState({}); // { [locationId]: quantityString }
  // Which location ids already had a saved level as of the last load — decides create vs update endpoint
  // per row at save time (Medusa v2's own location-levels API has separate create/update routes; see
  // handleSaveMedusaProduct's own comment). A ref, not state: purely an internal bookkeeping snapshot,
  // never itself rendered, so it doesn't need to trigger a re-render when it changes.
  const editMedusaInventoryExistingLocationIdsRef = useRef(new Set());
  // Two-step confirm for "Delete Medusa product only" (below) — same danger/confirm/cancel shape the
  // row-level tcPOS Delete button already uses (`confirmDeleteId`), kept as its own piece of state since
  // this one lives inside a single open row's edit panel rather than the list.
  const [confirmDeleteMedusaProductId, setConfirmDeleteMedusaProductId] = useState(null);
  // Guards `handleSaveMedusaProduct` against a double-click firing two overlapping saves for the same
  // row (its multi-step product/variant/inventory-item/inventory-levels save sequence has no other
  // built-in protection against re-entrancy) — see that function's own comment for the full reasoning,
  // including the more serious cross-row race this also protects against.
  const [savingMedusaProductRowId, setSavingMedusaProductRowId] = useState(null);

  // --- Manual tcPOS ↔ Medusa sync panel (per explicit instruction: "Manual pairing panel only", pairs
  // persisted into the same `ngcp_article_medusa_link` SQLite table the automatic-creation flow already
  // writes to — no auto-matching heuristic, the user picks both sides themselves). ---
  const [showSyncPanel, setShowSyncPanel] = useState(false);
  const [medusaProductsAll, setMedusaProductsAll] = useState([]);
  const [medusaProductsLoaded, setMedusaProductsLoaded] = useState(false);
  // "Delete Medusa product" for an orphan (no linked tcPOS Article at all, so there's no edit panel to
  // host a confirm step) shown directly on its row in the list below — its own confirm-id/status-map
  // pair, keyed by Medusa product id rather than an Article Id since there is no Article here.
  const [confirmDeleteOrphanId, setConfirmDeleteOrphanId] = useState(null);
  const [orphanStatus, setOrphanStatus] = useState({});
  const [pickSyncArticleId, setPickSyncArticleId] = useState('');
  const [pickSyncMedusaProductId, setPickSyncMedusaProductId] = useState('');
  const [syncStatus, setSyncStatus] = useState({ text: '', cls: '' });
  // Only used by the "push a Medusa product to tcPOS" flow below — Code/Description come from the Medusa
  // product itself, but VisibilityCriteriaId/MeasureUnitId are required Article fields with no default
  // (same as everywhere else in this app), so pushing needs the user to pick both explicitly.
  const [pushVisibilityCriteriaId, setPushVisibilityCriteriaId] = useState('');
  const [pushMeasureUnitId, setPushMeasureUnitId] = useState('');
  // Guards all three sync-panel actions (Link / push either direction) against a double-click or slow
  // network firing a second overlapping call before the first has updated `items`/`articleMedusaLinks` —
  // the two push actions create a new Medusa product or tcPOS Article, so a duplicate fire there would
  // leave an orphaned extra object behind, not just a harmless duplicate link write.
  const [syncBusy, setSyncBusy] = useState(false);

  // --- Article ↔ Hapio Service pairing (shares ngcp_article_medusa_link's own hapio_service_id column
  // — see api.js/Program.cs). Only reachable once the Article already has a linked Medusa product (that
  // row is where the column lives); there's no "is this a ride" flag anywhere in the Article schema, so
  // matching a ride-type Article to a Service is a manual, per-Article action from this page's own
  // "Hapio Service" tab, mirroring the "Medusa product" tab's create-new/link-existing shape. ---
  // --- Article ↔ Odoo product pairing (shares the SAME ngcp_article_medusa_link row, via its
  // odoo_product_tmpl_id column) — added 2026-09-15 per explicit instruction: "I want to host the link
  // between the different systems in NGCP. The linkage to Odoo must live in the same page as it leaves
  // for Medusa Hapio and tcPOS." So this sits beside the Medusa and Hapio tabs rather than on the
  // Products (Odoo) page, and writes the fourth id onto the one hub row that already carries the other
  // three. Unlike the Hapio pairing, this one does NOT require a Medusa product to exist first: the
  // hub row's medusa_product_id was relaxed to nullable in the same change, because Medusa being a
  // precondition for the row is precisely what stopped it being a hub. ---
  const [odooProductsAll, setOdooProductsAll] = useState([]); // eager product.template snapshot for the picker
  const [odooProductsLoaded, setOdooProductsLoaded] = useState(false);
  const [pickOdooProductId, setPickOdooProductId] = useState('');
  // Free-text filter over the picker's options. Needed rather than nice-to-have: the eager snapshot is
  // up to 500 product.templates, and a 500-entry <select> is unusable — the browser's own type-ahead
  // only matches from the start of the option label, which here begins with the internal reference, so
  // searching by product NAME is impossible without this.
  const [odooPickerFilter, setOdooPickerFilter] = useState('');
  const [odooProductsTotal, setOdooProductsTotal] = useState(null);   // search_count, so a short list is explainable
  const [odooProductsTruncated, setOdooProductsTruncated] = useState(false);
  const [editOdooStatus, setEditOdooStatus] = useState({ text: '', cls: '' });

  const [hapioServiceById, setHapioServiceById] = useState({}); // kumo_article_id -> live Hapio Service object
  const [hapioServicesAll, setHapioServicesAll] = useState([]); // eager GET /services snapshot, for the "link existing" picker
  const [hapioServicesLoaded, setHapioServicesLoaded] = useState(false);
  const [editHapioStatus, setEditHapioStatus] = useState({ text: '', cls: '' });
  const [hapioLoadingId, setHapioLoadingId] = useState(null);
  // "Create a new Hapio Service" fields — Type is always `fixed` (one set session length), the natural
  // fit for a ride/experience per hapio_api_reference.md §3 and the earlier
  // [[product_variant_modeling_ride_durations_and_sizes]] decision; `flexible`/`day` aren't exposed here.
  // Reused for the "already linked" edit view too (same pattern editMedusa* fields use for Medusa),
  // reset on every row open/close/unlink (see selectRow, handleForgetHapioLink, handleForgetMedusaLink).
  const [editHapioName, setEditHapioName] = useState('');
  const [editHapioDurationMinutes, setEditHapioDurationMinutes] = useState('');
  const [editHapioPrice, setEditHapioPrice] = useState('');
  const [editHapioEnabled, setEditHapioEnabled] = useState(true);
  // Buffer time before/after a booking on this Service — Hapio blocks that much extra time
  // immediately before/after every booked slot (e.g. rig reset/cleanup time) so the next booking can't
  // start right on top of it. Field names (`buffer_time_before`/`buffer_time_after`) confirmed directly
  // from Hapio's own PHP SDK source (`Hapio\Sdk\Models\Service`'s property list on GitHub — Hapio's own
  // docs site is an unreachable JS-only SPA from here, same issue noted throughout this app's other
  // Hapio work), not from public docs. The ISO-8601 duration STRING FORMAT (reusing
  // minutesToIsoDuration/isoDurationToMinutes below) is inferred by analogy to this same Service's
  // `duration`/`min_duration`/`max_duration`/`default_duration` fields, which already are confirmed
  // ISO-8601 — the SDK source only confirms the two field NAMES exist, not their value format, since the
  // SDK itself passes every property through untouched (see its Model base class: only `created_at`/
  // `updated_at` get any special casting). Worth a live sanity check against a real Hapio account.
  const [editHapioBufferBeforeMinutes, setEditHapioBufferBeforeMinutes] = useState('');
  const [editHapioBufferAfterMinutes, setEditHapioBufferAfterMinutes] = useState('');
  // Which already-existing, not-yet-matched Hapio Service is picked in the "...or match an existing
  // Service" dropdown.
  const [pickHapioServiceId, setPickHapioServiceId] = useState('');
  const [confirmDeleteHapioServiceId, setConfirmDeleteHapioServiceId] = useState(null);

  const linksByArticleId = useMemo(() => {
    const map = new Map();
    for (const l of articleMedusaLinks) map.set(l.kumo_article_id, l);
    return map;
  }, [articleMedusaLinks]);

  async function loadArticleMedusaLinks() {
    const result = await ngcpListArticleMedusaLinks();
    if (Array.isArray(result)) setArticleMedusaLinks(result);
  }

  const linkedMedusaProductIds = useMemo(
    () => new Set(articleMedusaLinks.map((l) => l.medusa_product_id)),
    [articleMedusaLinks]
  );
  // Feeds the Medusa sync panel's "Articles with no Medusa product" list, so it must test the Medusa
  // column rather than the row's existence — an Odoo-only row would otherwise hide the Article from the
  // very panel meant to surface it.
  const unlinkedArticles = useMemo(
    () => (items || []).filter((it) => !linksByArticleId.get(it.Id)?.medusa_product_id),
    [items, linksByArticleId]
  );
  const unlinkedMedusaProducts = useMemo(
    () => medusaProductsAll.filter((p) => !linkedMedusaProductIds.has(p.id)),
    [medusaProductsAll, linkedMedusaProductIds]
  );

  const linkedHapioServiceIds = useMemo(
    () => new Set(articleMedusaLinks.filter((l) => l.hapio_service_id).map((l) => l.hapio_service_id)),
    [articleMedusaLinks]
  );
  const unlinkedHapioServices = useMemo(
    () => hapioServicesAll.filter((s) => !linkedHapioServiceIds.has(s.id)),
    [hapioServicesAll, linkedHapioServiceIds]
  );

  // Odoo products already matched to some Article — so the picker never offers a product that is
  // already spoken for, mirroring `unlinkedHapioServices` above.
  const linkedOdooProductIds = useMemo(
    () => new Set(articleMedusaLinks.filter((l) => l.odoo_product_tmpl_id != null).map((l) => l.odoo_product_tmpl_id)),
    [articleMedusaLinks]
  );
  const unlinkedOdooProducts = useMemo(
    () => odooProductsAll.filter((p) => !linkedOdooProductIds.has(p.id)),
    [odooProductsAll, linkedOdooProductIds]
  );
  // Matches across all three identifying fields at once, so the same box works whether you think of a
  // product by its name, its internal reference or its barcode.
  const filteredOdooProducts = useMemo(() => {
    const needle = odooPickerFilter.trim().toLowerCase();
    if (!needle) return unlinkedOdooProducts;
    return unlinkedOdooProducts.filter((p) =>
      String(p.id).includes(needle)
      || String(p.name ?? '').toLowerCase().includes(needle)
      || String(p.default_code ?? '').toLowerCase().includes(needle)
      || String(p.barcode ?? '').toLowerCase().includes(needle));
  }, [unlinkedOdooProducts, odooPickerFilter]);

  // Ceiling on how much of the Odoo catalogue this picker will pull into the browser. Not a limit on
  // what Odoo holds — the loop below pages until the catalogue is exhausted or this is hit, and the UI
  // says which happened, so a short list is never silently short.
  const ODOO_PICKER_MAX = 10000;
  const ODOO_PICKER_PAGE = 1000;

  async function loadOdooProductsAll() {
    if (!odooConfigured) { setOdooProductsAll([]); setOdooProductsLoaded(false); setOdooProductsTotal(null); return; }
    setOdooProductsTruncated(false);

    // How many there actually are, asked separately and first — without it there is no way to tell
    // "you have 380 products" from "you have 3,800 and this only fetched some", which is precisely the
    // confusion the old single capped call caused.
    const countResult = await odooCallCtx('product.template', 'search_count', { domain: [] });
    const total = typeof countResult.data === 'number' && countResult.ok ? countResult.data : null;
    setOdooProductsTotal(total);

    // Paged rather than one capped call. Ordered by `id asc`, NOT by default_code: ordering by an
    // internal reference is hostile to paging because that column is empty on plenty of products, and
    // rows that sort equal have no guaranteed order between pages — the same product can then appear on
    // two pages while another appears on none. `id` is unique, never null and monotonic, so the pages
    // tile the catalogue exactly. Display order is applied client-side afterwards.
    const collected = [];
    for (let offset = 0; offset < ODOO_PICKER_MAX; offset += ODOO_PICKER_PAGE) {
      const result = await odooCallCtx('product.template', 'search_read', {
        domain: [],
        fields: ['name', 'default_code', 'barcode'],
        order: 'id asc',
        offset,
        limit: ODOO_PICKER_PAGE,
      });
      if (!result.ok || !Array.isArray(result.data)) {
        if (collected.length === 0) { setOdooProductsAll([]); setOdooProductsLoaded(false); return; }
        break; // keep whatever was already fetched rather than throwing the whole picker away
      }
      collected.push(...result.data);
      if (result.data.length < ODOO_PICKER_PAGE) break; // last page
      if (collected.length >= ODOO_PICKER_MAX) { setOdooProductsTruncated(true); break; }
    }

    // Read order for the dropdown: internal reference first (matching how the tcPOS Article list reads),
    // then name. Products with NO internal reference sort last rather than first — otherwise every
    // unreferenced product would crowd the top of the list, which is the opposite of useful.
    collected.sort((a, b) => {
      const ra = String(a.default_code ?? '').trim();
      const rb = String(b.default_code ?? '').trim();
      if (ra && rb && ra !== rb) return ra.localeCompare(rb);
      if (ra && !rb) return -1;
      if (!ra && rb) return 1;
      return String(a.name ?? '').localeCompare(String(b.name ?? ''));
    });

    setOdooProductsAll(collected);
    setOdooProductsLoaded(true);
  }

  async function loadHapioServicesAll() {
    if (!engineConfigured) { setHapioServicesAll([]); setHapioServicesLoaded(false); return; }
    const result = await engineCallCtx('GET', '/products?per_page=100');
    const list = result.data?.data;
    if (result.ok && Array.isArray(list)) {
      setHapioServicesAll(list);
      setHapioServicesLoaded(true);
    }
  }

  // Minutes <-> ISO-8601 duration (Hapio's `duration` field on a `fixed` Service, e.g. "PT45M" or
  // "PT1H30M", also reused below for `buffer_time_before`/`buffer_time_after` — see the state comment
  // above for how confident that reuse is) — kept local to this page since it's the only place in this
  // app that edits a Service's own duration-shaped fields (HapioResourcesManagerPage.jsx only manages
  // Resources, which have none).
  function minutesToIsoDuration(totalMinutes) {
    const n = Math.max(0, Math.trunc(Number(totalMinutes) || 0));
    const hours = Math.floor(n / 60);
    const minutes = n % 60;
    if (hours === 0 && minutes === 0) return 'PT0M';
    return `PT${hours > 0 ? `${hours}H` : ''}${minutes > 0 ? `${minutes}M` : ''}`;
  }
  // Unlike editHapioDurationMinutes (validated inline at each call site with a blocking error), a
  // buffer field left blank is a legitimate "no buffer" — so this only rejects a non-empty value that
  // isn't a valid non-negative number, rather than requiring one at all. Without this,
  // minutesToIsoDuration's own clamping (Math.max(0, Math.trunc(Number(x) || 0))) would silently turn
  // a typo like "abc" or a mistaken "-5" into "PT0M" with no sign anything was discarded.
  function validateBufferMinutes(value, label) {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return `${label} must be 0 or a positive number of minutes.`;
    return null;
  }
  function isoDurationToMinutes(iso) {
    if (!iso) return '';
    const match = /^PT(?:(\d+)H)?(?:(\d+)M)?/.exec(iso);
    if (!match) return '';
    const hours = Number(match[1] || 0);
    const minutes = Number(match[2] || 0);
    return String(hours * 60 + minutes);
  }

  // medusaProductsLoadingRef guards against a duplicate concurrent fetch — e.g. the eager mount-time load
  // (below) and a manual "Show sync panel" click racing each other before `medusaProductsLoaded` (a state
  // flag, only set true *after* the awaited fetch resolves) has had a chance to update. A plain ref updates
  // synchronously, so the second caller sees it immediately instead of after a render cycle.
  const medusaProductsLoadingRef = useRef(false);
  // Guards `loadLiveMedusaProduct` (below) against exactly the race an adversarial review caught: click
  // linked row A (fires its GET), then click linked row B before A's response lands. Without this, A's
  // slower-to-resolve response could still overwrite B's now-open edit fields (title/description/SKU/
  // etc.) with A's data after B is already the one on screen — and a later "Save changes to Medusa" on B
  // would then silently push A's values into B's Medusa product. Same "only the newest call wins"
  // token-ref pattern this app's other manager pages already use for their own list loads.
  const medusaProductLoadTokenRef = useRef(0);
  async function loadMedusaProductsAll() {
    if (!medusaSignedIn || medusaProductsLoadingRef.current) return;
    medusaProductsLoadingRef.current = true;
    setSyncStatus({ text: 'Loading Medusa products…', cls: '' });
    try {
      const result = await medusaCallCtx('GET', '/admin/products?limit=200&fields=id,title,status,variants.id,variants.title,variants.sku');
      setMedusaProductsLoaded(true);
      if (result.ok && Array.isArray(result.data?.products)) {
        setMedusaProductsAll(result.data.products);
        setSyncStatus({ text: '', cls: '' });
      } else {
        setSyncStatus({ text: `✘ Could not load Medusa products (${result.status}).`, cls: 'err' });
      }
    } finally {
      medusaProductsLoadingRef.current = false;
    }
  }

  function toggleSyncPanel() {
    setShowSyncPanel((prev) => {
      const next = !prev;
      if (next && medusaSignedIn && !medusaProductsLoaded) loadMedusaProductsAll();
      return next;
    });
  }

  async function handleManualLink() {
    if (syncBusy || !pickSyncArticleId || !pickSyncMedusaProductId) return;
    setSyncBusy(true);
    try {
      const articleId = Number(pickSyncArticleId);
      const product = medusaProductsAll.find((p) => p.id === pickSyncMedusaProductId);
      const variant = product?.variants?.[0];
      setSyncStatus({ text: 'Linking…', cls: '' });
      const linkResult = await ngcpUpsertArticleMedusaLink({
        kumo_article_id: articleId,
        medusa_product_id: pickSyncMedusaProductId,
        medusa_variant_id: variant?.id ?? null,
      });
      // `ngcpUpsertArticleMedusaLink` returns the `{ ok, status, data }` envelope every proxyCall-style
      // helper in this file does — the saved link row itself is `linkResult.data`, not `linkResult` itself.
      // Check `.ok` (same as LocationsManagerPage.jsx's own link-result checks) and refresh from the server
      // afterward rather than splicing the raw envelope into state.
      if (linkResult.ok) {
        await loadArticleMedusaLinks();
        setMedusaProductById((prev) => ({ ...prev, [articleId]: { ...product, variant } }));
        setPickSyncArticleId('');
        setPickSyncMedusaProductId('');
        setSyncStatus({ text: '✔ Linked.', cls: 'ok' });
      } else {
        setSyncStatus({ text: `✘ Could not save the link (${linkResult.status}).`, cls: 'err' });
      }
    } finally {
      setSyncBusy(false);
    }
  }

  // Push an existing, unlinked tcPOS Article → create its paired Medusa product (same underlying
  // `createMedusaProductForArticle` the automatic "Create article" flow already uses, just triggered here
  // for an Article that already existed beforehand) — with no starting prices, since there's no price
  // grid in this compact panel; the new product can be priced afterward from that Article's own "Medusa
  // product" tab.
  async function handlePushArticleToMedusa() {
    if (syncBusy || !pickSyncArticleId) return;
    const row = (items || []).find((it) => it.Id === Number(pickSyncArticleId));
    if (!row) return;
    setSyncBusy(true);
    try {
      setSyncStatus({ text: 'Creating Medusa product…', cls: '' });
      const medusaResult = await createMedusaProductForArticle(medusaCallCtx, row, {});
      if (!medusaResult.ok || !medusaResult.product) {
        setSyncStatus({ text: `✘ Could not create the Medusa product (${medusaResult.status}: ${JSON.stringify(medusaResult.data).slice(0, 150)}).`, cls: 'err' });
        return;
      }
      const linkResult = await ngcpUpsertArticleMedusaLink({
        kumo_article_id: row.Id,
        medusa_product_id: medusaResult.product.id,
        medusa_variant_id: medusaResult.variant?.id ?? null,
      });
      if (linkResult.ok) {
        await loadArticleMedusaLinks();
        setMedusaProductById((prev) => ({ ...prev, [row.Id]: { ...medusaResult.product, variant: medusaResult.variant } }));
        setPickSyncArticleId('');
        setSyncStatus({ text: `✔ Created a Medusa product for "${row.Code}" and linked. Set its prices from that Article's own "Medusa product" tab.`, cls: 'ok' });
      } else {
        setSyncStatus({ text: `✔ Created a Medusa product for "${row.Code}", but saving the link failed (${linkResult.status}) — link it manually above instead.`, cls: 'err' });
      }
    } finally {
      setSyncBusy(false);
    }
  }

  // Push an existing, unlinked Medusa product → create a matching tcPOS Article from it (the reverse
  // direction — nothing else in this app can do this). Every other required Article field either already
  // has a default (see `defaultFormState`) or is filled in here from the Medusa product itself; only
  // VisibilityCriteriaId/MeasureUnitId have neither, hence the two extra pickers this flow alone needs.
  async function handlePushMedusaToArticle() {
    if (syncBusy || !pickSyncMedusaProductId || !pushVisibilityCriteriaId || !pushMeasureUnitId) return;
    const product = medusaProductsAll.find((p) => p.id === pickSyncMedusaProductId);
    if (!product) return;
    setSyncBusy(true);
    try {
      const variant = product.variants?.[0];
      setSyncStatus({ text: 'Creating Article in tcPOS…', cls: '' });
      const body = {};
      for (const f of FIELDS) {
        if (f.type === 'checkbox') { body[f.key] = f.default ?? false; continue; }
        if (f.default !== undefined) body[f.key] = f.default;
      }
      body.VisibilityCriteriaId = Number(pushVisibilityCriteriaId);
      body.MeasureUnitId = Number(pushMeasureUnitId);
      body.Code = String(variant?.sku || product.title || product.id).slice(0, 20);
      body.Description = String(product.title || body.Code).slice(0, 40);
      const result = await createKumoEntity(proxyCall, ARTICLES_PATH, body);
      if (!result.ok) {
        setSyncStatus({ text: `✘ Could not create the Article (${result.status}: ${JSON.stringify(result.data).slice(0, 150)}).`, cls: 'err' });
        return;
      }
      const newArticle = result.data;
      setItems((prev) => [...(prev || []), newArticle]);
      const linkResult = await ngcpUpsertArticleMedusaLink({
        kumo_article_id: newArticle.Id,
        medusa_product_id: product.id,
        medusa_variant_id: variant?.id ?? null,
      });
      if (linkResult.ok) {
        await loadArticleMedusaLinks();
        setMedusaProductById((prev) => ({ ...prev, [newArticle.Id]: { ...product, variant } }));
        setPickSyncMedusaProductId('');
        setPushVisibilityCriteriaId('');
        setPushMeasureUnitId('');
        setSyncStatus({ text: `✔ Created Article "${newArticle.Code}" in tcPOS and linked.`, cls: 'ok' });
      } else {
        setSyncStatus({ text: `✔ Created Article "${newArticle.Code}" in tcPOS, but saving the link failed (${linkResult.status}) — link it manually above instead.`, cls: 'err' });
      }
    } finally {
      setSyncBusy(false);
    }
  }

  // Jumps from a Medusa-orphan row in the main list (below) straight into the sync panel with that
  // product pre-picked, so the user only has to choose Visibility criteria/Article unit and hit "Push to
  // tcPOS" — rather than duplicating handlePushMedusaToArticle's whole required-field logic per row.
  function jumpToPushOrphan(product) {
    setPickSyncArticleId('');
    setPickSyncMedusaProductId(product.id);
    setShowSyncPanel(true);
    if (medusaSignedIn && !medusaProductsLoaded) loadMedusaProductsAll();
    setSyncStatus({ text: `Pick a Visibility criteria and Article unit below, then "Push to tcPOS →" to bring in "${product.title}".`, cls: '' });
  }

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.articles || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    setListStatus({ text: 'Loading Articles…', cls: '' });
    const [result, vcRes, muRes, vatRes, plRes, groupsRes, ugRes, regionsRes, coursesRes, pcRes, shopsRes, attrCatRes, attrRes] = await Promise.all([
      fetchKumoEntities(proxyCall, ARTICLES_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, MEASURE_UNITS_PATH),
      fetchKumoEntities(proxyCall, VATS_PATH),
      fetchKumoEntities(proxyCall, PRICELEVELS_PATH),
      fetchKumoEntities(proxyCall, GROUPS_PATH),
      fetchKumoEntities(proxyCall, UOM_GROUPS_PATH),
      fetchKumoEntities(proxyCall, REGIONS_PATH),
      fetchKumoEntities(proxyCall, COURSES_PATH),
      fetchKumoEntities(proxyCall, PRODUCTION_CENTERS_PATH),
      fetchKumoEntities(proxyCall, SHOPS_PATH),
      fetchKumoEntities(proxyCall, CUSTOM_ATTR_CATEGORIES_PATH),
      fetchKumoEntities(proxyCall, CUSTOM_ATTRIBUTES_PATH),
    ]);
    if (result.ok && Array.isArray(result.data)) {
      setItems(result.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Articles — see Activity log.', cls: 'err' });
    }
    setVisibilityCriteria(vcRes.ok && Array.isArray(vcRes.data) ? vcRes.data : []);
    setMeasureUnits(muRes.ok && Array.isArray(muRes.data) ? muRes.data : []);
    setVats(vatRes.ok && Array.isArray(vatRes.data) ? vatRes.data : []);
    setPricelevels(plRes.ok && Array.isArray(plRes.data) ? plRes.data : []);
    setGroups(groupsRes.ok && Array.isArray(groupsRes.data) ? groupsRes.data : []);
    setUomGroups(ugRes.ok && Array.isArray(ugRes.data) ? ugRes.data : []);
    setRegions(regionsRes.ok && Array.isArray(regionsRes.data) ? regionsRes.data : []);
    setCourses(coursesRes.ok && Array.isArray(coursesRes.data) ? coursesRes.data : []);
    setProductionCenters(pcRes.ok && Array.isArray(pcRes.data) ? pcRes.data : []);
    setShops(shopsRes.ok && Array.isArray(shopsRes.data) ? shopsRes.data : []);
    setCustomAttrCategories(attrCatRes.ok && Array.isArray(attrCatRes.data) ? attrCatRes.data : []);
    setCustomAttributes(attrRes.ok && Array.isArray(attrRes.data) ? attrRes.data : []);
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    loadArticleMedusaLinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  // Loaded eagerly (not only when the sync panel is opened) so the main list below can surface Medusa
  // orphans — Medusa products with no linked Article — without the user having to open that panel first.
  useEffect(() => {
    if (medusaSignedIn && !medusaProductsLoaded) loadMedusaProductsAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  // Same eager-load reasoning as the Medusa-products effect above, but keyed on the Hapio connection
  // instead — so the "...or match an existing Service" picker on the "Hapio Service" tab has its options
  // ready the first time a row is opened, without an extra fetch-on-open delay.
  useEffect(() => {
    loadHapioServicesAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

  // Same eager-load reasoning again, for the "Odoo product" tab's picker.
  useEffect(() => {
    loadOdooProductsAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // Sales channels are store-wide (not per-Article), so loaded once here — eagerly, same reasoning as
  // the Medusa-products load just above — rather than re-fetched per Article/per open of the Medusa
  // product tab. Same query MedusaStoreTab.jsx's own default-sales-channel picker already uses.
  useEffect(() => {
    if (!medusaSignedIn) { setMedusaSalesChannels([]); return; }
    medusaCallCtx('GET', '/admin/sales-channels?limit=1000&fields=id,name').then((result) => {
      if (result.ok) setMedusaSalesChannels(result.data?.sales_channels || []);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  // Stock Locations, same reasoning as sales channels above — store-wide, loaded once, backs the
  // Inventory levels grid on the "already linked" full-edit view.
  useEffect(() => {
    if (!medusaSignedIn) { setMedusaStockLocations([]); return; }
    medusaCallCtx('GET', '/admin/stock-locations?limit=1000&fields=id,name').then((result) => {
      if (result.ok) setMedusaStockLocations(result.data?.stock_locations || []);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  useEffect(() => {
    ngcpListCurrencyReference().then((result) => { if (Array.isArray(result)) setCurrencyReference(result); });
  }, []);
  // Same "usable at checkout right now" restriction LocationsManagerPage.jsx applies to its own
  // Shipping Option price grid.
  const currencyOptions = useMemo(
    () => currencyReference
      .filter((c) => c.MedusaCode && c.MedusaAssignedToStore)
      .map((c) => [c.MedusaCode.toLowerCase(), `${c.Code} (${c.MedusaCode.toUpperCase()})`])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [currencyReference]
  );

  // No "0 — Default" sentinel here — per explicit correction ("The visibility criteria don't have a 0,
  // only the list of the visibility criterias"), this is just the real list plus a placeholder, same as
  // MeasureUnitId already does below.
  const visibilityCriteriaOptions = [
    ['', '— select —'],
    ...visibilityCriteria.slice().sort((a, b) => a.Id - b.Id).map((vc) => [String(vc.Id), vcLabel(vc)]),
  ];
  const measureUnitOptions = [
    ['', '— select —'],
    ...measureUnits.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((mu) => [String(mu.Id), measureUnitLabel(mu)]),
  ];
  const vatOptions = [
    ['', '— none —'],
    ...vats.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((v) => [String(v.Id), vatLabel(v)]),
  ];
  // All three values confirmed live via screenshot. Confirmed unrelated to "Behavior" on Main
  // definitions — see the file header comment.
  const articleTypeOptions = [
    ['1', 'Standard'],
    ['2', 'No drawer, no turnover'],
    ['3', 'In drawer, no turnover'],
  ];
  // Backs Group A-D, Subsidy group, and ABC group — all confirmed to show "the groups" (i.e. this same
  // `Groups` entity), per explicit instruction.
  const groupOptions = [
    ['', '— none —'],
    ...groups.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((g) => [String(g.Id), groupLabel(g)]),
  ];
  // Confirmed live via screenshot ("None" / "1 Liter" / "2 Kilograms").
  const uomGroupOptions = [
    ['', 'None'],
    ...uomGroups.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((ug) => [String(ug.Id), uomGroupLabel(ug)]),
  ];
  // All four values confirmed live via screenshot.
  const discountSupplementBehaviourOptions = [
    ['0', 'Discounts and supplements allowed'],
    ['1', 'No discounts'],
    ['2', 'No supplements'],
    ['3', 'No discounts No supplements'],
  ];
  // All three values confirmed live via screenshot.
  const printBehaviorOptions = [
    ['0', 'NoForcePrinted'],
    ['1', 'PrintOnlyNonFiscalDocument'],
    ['2', 'AlwaysPrint'],
  ];
  // "None" confirmed live via screenshot (an unselected Default course shows as "None").
  const courseOptions = [
    ['', 'None'],
    ...courses.slice().sort((a, b) => (a.CourseOrder ?? 0) - (b.CourseOrder ?? 0)).map((c) => [String(c.Id), courseLabel(c)]),
  ];
  const fieldOptions = {
    VisibilityCriteriaId: visibilityCriteriaOptions,
    MeasureUnitId: measureUnitOptions,
    UomGroupId: uomGroupOptions,
    ArticleType: articleTypeOptions,
    Vat1Id: vatOptions, Vat2Id: vatOptions, Vat3Id: vatOptions, Vat4Id: vatOptions,
    GroupAId: groupOptions, GroupBId: groupOptions, GroupCId: groupOptions, GroupDId: groupOptions,
    AbcGroupId: groupOptions, SubsidyGroupId: groupOptions,
    DiscountSupplementBehaviour: discountSupplementBehaviourOptions,
    PrintBehavior: printBehaviorOptions,
    ImagePosition: numericRangeOptions(0, 5),
    CourseId: courseOptions,
  };

  async function handleCreate() {
    const body = {};
    for (const f of FIELDS) {
      const parsed = parseFieldValue(f, createForm[f.key]);
      if (parsed !== undefined) body[f.key] = parsed;
    }
    const missing = FIELDS.filter((f) => f.required && f.type !== 'checkbox' && body[f.key] === undefined);
    if (missing.length) {
      setCreateStatus({ text: `${missing.map((f) => f.label).join(', ')} required.`, cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, ARTICLES_PATH, body);
    if (!result.ok) {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    const newArticle = result.data;
    setItems((prev) => [...(prev || []), newArticle]);
    const messages = [`✔ Created — Id ${newArticle.Id}.`];
    let linkedVariant = null;

    if (medusaSignedIn) {
      const medusaResult = await createMedusaProductForArticle(medusaCallCtx, { ...newArticle, ...body }, createMedusaPrices, {
        description: createMedusaDescription,
        status: createMedusaProductStatus,
        sku: createMedusaSku,
        salesChannelIds: createMedusaSalesChannelIds,
        ean: createMedusaEan,
        upc: createMedusaUpc,
        barcode: createMedusaBarcode,
        manageInventory: createMedusaManageInventory,
      });
      if (medusaResult.ok && medusaResult.product) {
        const linkResult = await ngcpUpsertArticleMedusaLink({
          kumo_article_id: newArticle.Id,
          medusa_product_id: medusaResult.product.id,
          medusa_variant_id: medusaResult.variant?.id ?? null,
        });
        // Bugfix: `linkResult` is the `{ ok, status, data }` envelope, not the saved row itself — checking
        // `linkResult.kumo_article_id` (the previous code here) was always undefined, so this branch never
        // actually ran even when the link saved successfully. Check `.ok` and refresh the ledger from the
        // server instead of relying on the envelope's shape.
        if (linkResult.ok) {
          await loadArticleMedusaLinks();
          setMedusaProductById((prev) => ({ ...prev, [newArticle.Id]: { ...medusaResult.product, variant: medusaResult.variant } }));
          linkedVariant = medusaResult.variant;
          messages.push('✔ Created a paired Medusa product.');
        } else {
          messages.push(`✘ Created a Medusa product, but saving the link failed (${linkResult.status}) — see "Medusa product" tab to retry.`);
        }
      } else {
        messages.push(`✘ Could not create the Medusa product (${medusaResult.status}: ${JSON.stringify(medusaResult.data).slice(0, 150)}) — retry from "Medusa product" tab.`);
      }
    } else {
      messages.push('Medusa is not connected — sign in, then use "Create Medusa product" on the "Medusa product" tab to link this Article.');
    }

    setCreateForm(defaultFormState());
    setCreateMedusaPrices({});
    setCreateMedusaDescription('');
    setCreateMedusaProductStatus('draft');
    setCreateMedusaSku('');
    setCreateMedusaSalesChannelIds([]);
    setCreateMedusaEan('');
    setCreateMedusaUpc('');
    setCreateMedusaBarcode('');
    setCreateMedusaManageInventory(true);
    setCreateActiveTab('main');
    setCreateStatus({ text: messages.join(' '), cls: messages.some((m) => m.startsWith('✘')) ? 'err' : 'ok' });

    // Open the new Article directly, using what's already known locally, rather than via selectRow:
    // selectRow looks the link up through `linksByArticleId`, which is derived from `articleMedusaLinks`
    // state — the `await loadArticleMedusaLinks()` call above only guarantees the *fetch* has completed by
    // this point, not that the resulting `setArticleMedusaLinks` state update has been committed within
    // this same closure, so selectRow could still see no link at all even though one was just created (and
    // worse, opening "Medusa product" and clicking "Save Medusa prices" would then send an empty price
    // array and wipe what was just saved to Medusa).
    setSelectedId(newArticle.Id);
    setEditForm(formStateFromRow(newArticle));
    setEditActiveTab('main');
    setSaveStatus({ text: '', cls: '' });
    setEditMedusaStatus({ text: '', cls: '' });
    setEditMedusaPrices(linkedVariant ? currencyPricesToObject(linkedVariant) : {});
    // Same reset `selectRow` always does on every other row-open (see its own comment) — this path
    // bypasses selectRow entirely (see comment above), so it has to repeat that reset itself. Missing
    // this would leak whatever was left in a *previously* open Article's "Create Medusa product" fields
    // (description/SKU/sales channels/EAN/UPC/Barcode) into this brand-new Article's panel.
    setEditMedusaDescription('');
    setEditMedusaProductStatus('draft');
    setEditMedusaSku('');
    setEditMedusaSalesChannelIds([]);
    setEditMedusaEan('');
    setEditMedusaUpc('');
    setEditMedusaBarcode('');
    setEditMedusaManageInventory(true);
    setEditMedusaTitle('');
    setEditMedusaInventoryItemId(null);
    setEditMedusaInventoryLevels({});
    editMedusaInventoryExistingLocationIdsRef.current = new Set();
  }

  // Fields expanded (from just id/title/status/variant-prices) to cover full-product editing, per
  // explicit instruction: "when a medusa product is linked, we should be able to edit it fully (now we
  // can only edit the prices)". Populates the SAME edit* fields the "not yet linked / Create Medusa
  // product" branch already uses for its own creation-time inputs — reusing that state (and the shared
  // `medusaProductExtraFields` UI helper) rather than inventing a second set for the "already linked,
  // full edit" case.
  async function loadLiveMedusaProduct(articleId, link) {
    if (!link || !medusaSignedIn) return;
    const myToken = ++medusaProductLoadTokenRef.current;
    setMedusaLoadingId(articleId);
    // `variants.inventory_items.inventory.*` traverses variant -> ProductVariantInventoryItem link ->
    // the real InventoryItem -> its per-Stock-Location levels — this specific nested field path is this
    // app's best-effort reading of Medusa v2's own remote-query associations, NOT confirmed against a
    // live deployment (same "flag it, don't guess" caveat this app already carries for a few other
    // not-yet-screenshot-confirmed details elsewhere) — if a given deployment names this differently, the
    // Inventory levels grid below will simply come back empty rather than throwing.
    const result = await medusaCallCtx('GET', `/admin/products/${link.medusa_product_id}?fields=id,title,description,status,sales_channels.id,sales_channels.name,variants.id,variants.title,variants.sku,variants.ean,variants.upc,variants.barcode,variants.manage_inventory,variants.prices.currency_code,variants.prices.amount,variants.inventory_items.inventory.id,variants.inventory_items.inventory.sku,variants.inventory_items.inventory.location_levels.location_id,variants.inventory_items.inventory.location_levels.stocked_quantity`);
    // A newer call (a different row opened, or another Refresh click) has since started — this response
    // is stale, drop it. Without this check, a slow-to-resolve fetch for row A could still overwrite row
    // B's already-open, already-being-edited fields after the user has moved on to B (see
    // medusaProductLoadTokenRef's own comment above).
    if (myToken !== medusaProductLoadTokenRef.current) return;
    setMedusaLoadingId(null);
    if (result.ok && result.data?.product) {
      const product = result.data.product;
      const variant = (product.variants || []).find((v) => v.id === link.medusa_variant_id) || product.variants?.[0];
      setMedusaProductById((prev) => ({ ...prev, [articleId]: { ...product, variant } }));
      setEditMedusaPrices(currencyPricesToObject(variant));
      setEditMedusaTitle(product.title || '');
      setEditMedusaDescription(product.description || '');
      setEditMedusaProductStatus(product.status || 'draft');
      setEditMedusaSalesChannelIds((product.sales_channels || []).map((sc) => sc.id));
      setEditMedusaSku(variant?.sku || '');
      setEditMedusaEan(variant?.ean || '');
      setEditMedusaUpc(variant?.upc || '');
      setEditMedusaBarcode(variant?.barcode || '');
      setEditMedusaManageInventory(variant?.manage_inventory === undefined ? true : !!variant.manage_inventory);
      // Only the FIRST linked inventory item is shown/edited — Medusa allows a variant to have more than
      // one (e.g. bundles), but this app's own variant model is always "one variant per Article" (see
      // createMedusaProductForArticle's own header comment), so there's never a reason to expect more
      // than one here in practice.
      const inventoryItem = variant?.inventory_items?.[0]?.inventory;
      setEditMedusaInventoryItemId(inventoryItem?.id || null);
      const levels = {};
      const existingIds = new Set();
      for (const lvl of inventoryItem?.location_levels || []) {
        levels[lvl.location_id] = String(lvl.stocked_quantity ?? '');
        existingIds.add(lvl.location_id);
      }
      setEditMedusaInventoryLevels(levels);
      editMedusaInventoryExistingLocationIdsRef.current = existingIds;
      if (!variant) {
        setEditMedusaStatus({ text: 'This product has no variant yet — prices, SKU, EAN/UPC/Barcode, "Manage inventory" and inventory levels have nothing to attach to until it gets one; only Title/Description/Status/Sales channels can be saved.', cls: 'err' });
      }
    } else {
      // Fetch failed — leave the fields blank rather than pretending they reflect the live product, and
      // say so, instead of silently flipping from "Loading…" straight to an editable-but-wrong panel.
      setEditMedusaStatus({ text: `✘ Could not load the live product (${result.status}) — click Refresh to retry.`, cls: 'err' });
    }
  }

  // Populates the edit* Hapio fields from the live Service — same "only the newest call wins" guard the
  // Medusa equivalent doesn't strictly need here (no cross-field race as elaborate as inventory levels),
  // but kept simple since a single hapioLoadingId flag is enough for this much smaller entity.
  async function loadLiveHapioService(articleId, serviceId) {
    if (!serviceId || !engineConfigured) return;
    setHapioLoadingId(articleId);
    const result = await engineCallCtx('GET', `/products/${serviceId}`);
    const service = result.data?.data || result.data;
    setHapioLoadingId(null);
    if (result.ok && service) {
      setHapioServiceById((prev) => ({ ...prev, [articleId]: service }));
      setEditHapioName(service.name || '');
      setEditHapioDurationMinutes(isoDurationToMinutes(service.duration));
      setEditHapioPrice(service.price != null ? String(service.price) : '');
      setEditHapioEnabled(service.enabled !== false);
      setEditHapioBufferBeforeMinutes(isoDurationToMinutes(service.buffer_time_before));
      setEditHapioBufferAfterMinutes(isoDurationToMinutes(service.buffer_time_after));
    } else {
      setEditHapioStatus({ text: `✘ Could not load the live Hapio Service (${result.status}) — click Refresh to retry.`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      // Always close any open translations popup on a row switch (or on closing the panel) — it's keyed
      // only by field name, not by which row opened it, so leaving it set would otherwise auto-reopen the
      // same field's popup against whatever row is selected next (a stale `parentId`).
      setTranslateOpenField(null);
      if (prev === row.Id) return null;
      setEditForm(formStateFromRow(row));
      setSaveStatus({ text: '', cls: '' });
      setEditActiveTab('main');
      setEditMedusaStatus({ text: '', cls: '' });
      // Fresh per-row state for the "Create Medusa product" fields (below FIELDS array) every time a
      // different row is opened — otherwise one Article's half-filled description/SKU/sales-channel
      // picks could leak into the next unlinked Article you open.
      setEditMedusaDescription('');
      setEditMedusaProductStatus('draft');
      setEditMedusaSku('');
      setEditMedusaSalesChannelIds([]);
      setEditMedusaEan('');
      setEditMedusaUpc('');
      setEditMedusaBarcode('');
      setEditMedusaManageInventory(true);
      setEditMedusaTitle('');
      setEditMedusaInventoryItemId(null);
      setEditMedusaInventoryLevels({});
      editMedusaInventoryExistingLocationIdsRef.current = new Set();
      // Same fresh-per-row reset as the Medusa fields above, for the "Hapio Service" tab's own fields.
      setEditHapioStatus({ text: '', cls: '' });
      setEditHapioName('');
      setEditHapioDurationMinutes('');
      setEditHapioPrice('');
      setEditHapioEnabled(true);
      setEditHapioBufferBeforeMinutes('');
      setEditHapioBufferAfterMinutes('');
      setPickHapioServiceId('');
      const link = linksByArticleId.get(row.Id);
      if (link?.medusa_product_id) {
        loadLiveMedusaProduct(row.Id, link);
      } else {
        setEditMedusaPrices({});
      }
      if (link?.hapio_service_id) {
        loadLiveHapioService(row.Id, link.hapio_service_id);
      }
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
    const result = await updateKumoEntity(proxyCall, ARTICLES_PATH, row.Id, body);
    if (result.ok) {
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleCreateMedusaProductForExisting(row) {
    setEditMedusaStatus({ text: 'Creating Medusa product…', cls: '' });
    const medusaResult = await createMedusaProductForArticle(medusaCallCtx, row, editMedusaPrices, {
      description: editMedusaDescription,
      status: editMedusaProductStatus,
      sku: editMedusaSku,
      salesChannelIds: editMedusaSalesChannelIds,
      ean: editMedusaEan,
      upc: editMedusaUpc,
      barcode: editMedusaBarcode,
      manageInventory: editMedusaManageInventory,
    });
    if (!medusaResult.ok || !medusaResult.product) {
      setEditMedusaStatus({ text: `✘ ${medusaResult.status}: ${JSON.stringify(medusaResult.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    const linkResult = await ngcpUpsertArticleMedusaLink({
      kumo_article_id: row.Id,
      medusa_product_id: medusaResult.product.id,
      medusa_variant_id: medusaResult.variant?.id ?? null,
    });
    // Same bugfix as handleCreate/handleManualLink above — check `.ok`, not `linkResult.kumo_article_id`
    // (the envelope has no such top-level property; the saved row is `linkResult.data`).
    if (linkResult.ok) {
      await loadArticleMedusaLinks();
      setMedusaProductById((prev) => ({ ...prev, [row.Id]: { ...medusaResult.product, variant: medusaResult.variant } }));
      setEditMedusaPrices(currencyPricesToObject(medusaResult.variant));
      setEditMedusaStatus({ text: '✔ Created and linked.', cls: 'ok' });
    } else {
      setEditMedusaStatus({ text: `✘ Created the Medusa product, but saving the link failed (${linkResult.status}) — retry, or use "Refresh".`, cls: 'err' });
    }
  }

  // Replaces the old prices-only `handleSaveMedusaPrices` — per explicit instruction: "when a medusa
  // product is linked, we should be able to edit it fully (now we can only edit the prices)". Two
  // separate Medusa API calls, same shape as this app's own creation flow (createMedusaProductForArticle)
  // splits product-level fields from variant-level ones:
  //   1. POST /admin/products/:id — product-level: title/description/status/sales_channels (full
  //      replacement array, mirroring how sales_channels is sent on create).
  //   2. POST /admin/products/:id/variants/:variantId — variant-level: sku/ean/upc/barcode/
  //      manage_inventory/prices. Same endpoint `handleSaveMedusaPrices` already used successfully for
  //      prices alone; the other fields are documented as accepted by Medusa v2's own
  //      AdminUpdateProductVariant shape, but — like updateKumoEntity's PUT elsewhere in this app —
  //      haven't been separately confirmed against a live Medusa deployment one field at a time, so if
  //      any single one of them is rejected by a given deployment, the error message below will name the
  //      real HTTP status/body from Medusa itself rather than silently swallowing it.
  // Unlike the create-time flow (which omits a blank optional field so Medusa gets nothing rather than an
  // empty string), a full EDIT explicitly sends `null` for each blanked-out text field below — clearing a
  // previously-set value is exactly what "fully editable" means; leaving it out would just silently no-op
  // instead of clearing it (the same "GET-merge-PUT" gap this app's own updateKumoEntity comment
  // elsewhere already flags for optional Kumo fields).
  async function handleSaveMedusaProduct(row) {
    const link = linksByArticleId.get(row.Id);
    if (!link?.medusa_product_id) return;
    if (!editMedusaTitle.trim()) {
      setEditMedusaStatus({ text: 'Title is required.', cls: 'err' });
      return;
    }
    // Guards against two distinct races an adversarial review caught: (a) a double-click firing two
    // overlapping saves for the same row, and (b) the more serious one — the user switching to a
    // DIFFERENT row while this save is still in flight. `selectRow`/`handleForgetMedusaLink` reset
    // `editMedusaInventoryExistingLocationIdsRef` (a mutable ref, read live by `saveInventoryLevels`)
    // the moment a different row opens; without a snapshot taken here, a save already in progress for
    // THIS row could finish its create-vs-update decision using a DIFFERENT row's existing-location
    // data. Snapshotting a plain copy of the Set right now, before any `await`, and threading it through
    // as a parameter (rather than reading the ref again later) makes this call immune to whatever the
    // ref gets mutated into afterward.
    if (savingMedusaProductRowId != null) return;
    setSavingMedusaProductRowId(row.Id);
    const existingLocationIdsSnapshot = new Set(editMedusaInventoryExistingLocationIdsRef.current);
    try {
      await handleSaveMedusaProductInner(row, link, existingLocationIdsSnapshot);
    } finally {
      setSavingMedusaProductRowId(null);
    }
  }

  async function handleSaveMedusaProductInner(row, link, existingLocationIdsSnapshot) {
    setEditMedusaStatus({ text: 'Saving to Medusa…', cls: '' });
    const productResult = await medusaCallCtx('POST', `/admin/products/${link.medusa_product_id}`, {
      title: editMedusaTitle.trim(),
      description: editMedusaDescription.trim() || null,
      status: editMedusaProductStatus,
      sales_channels: editMedusaSalesChannelIds.map((id) => ({ id })),
    });
    if (!productResult.ok) {
      setEditMedusaStatus({ text: `✘ Could not save product (${productResult.status}): ${JSON.stringify(productResult.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    if (!link.medusa_variant_id) {
      // Nothing to attach prices/SKU/EAN/UPC/Barcode/manage-inventory to — say so explicitly rather than
      // reporting a blanket "✔ Saved to Medusa." that would wrongly imply those fields were saved too.
      setEditMedusaStatus({ text: '✔ Title/Description/Status/Sales channels saved — but this product has no variant, so prices/SKU/EAN/UPC/Barcode/"Manage inventory" could NOT be saved (nothing to attach them to).', cls: 'err' });
      await loadLiveMedusaProduct(row.Id, link);
      return;
    }
    const variantResult = await medusaCallCtx('POST', `/admin/products/${link.medusa_product_id}/variants/${link.medusa_variant_id}`, {
      sku: editMedusaSku.trim() || null,
      ean: editMedusaEan.trim() || null,
      upc: editMedusaUpc.trim() || null,
      barcode: editMedusaBarcode.trim() || null,
      manage_inventory: editMedusaManageInventory,
      prices: currencyPricesPayload(editMedusaPrices),
    });
    if (!variantResult.ok) {
      setEditMedusaStatus({ text: `✔ Product saved, but ✘ could not save variant fields (${variantResult.status}): ${JSON.stringify(variantResult.data).slice(0, 200)}`, cls: 'err' });
      await loadLiveMedusaProduct(row.Id, link);
      return;
    }
    // Per explicit instruction after seeing a real Medusa screenshot: a variant's own `sku` and its
    // linked Inventory Item's own `sku` are two SEPARATE fields in Medusa (the screenshot showed them
    // holding two different values — variant SKU "745662222" vs. its Inventory Item's own SKU "6501") —
    // Medusa does not keep them in sync on its own. "When editing the SKU, we must also edit the
    // inventory SKU" — so this app's single SKU field is now pushed to BOTH places on every save, keeping
    // them locked together going forward (existing pre-drifted deployments won't be silently corrected
    // beyond whatever the next save here pushes).
    let inventorySkuNote = '';
    if (editMedusaInventoryItemId) {
      const invSkuResult = await medusaCallCtx('POST', `/admin/inventory-items/${editMedusaInventoryItemId}`, {
        sku: editMedusaSku.trim() || null,
      });
      if (!invSkuResult.ok) {
        inventorySkuNote = ` ✘ Could not sync the inventory item's own SKU (${invSkuResult.status}).`;
      }
    }
    // Inventory levels only make sense while "Manage inventory" is on — an item like a ride/experience
    // (availability managed elsewhere, e.g. Hapio, not by Medusa stock) has it off and has no per-location
    // quantities to save here at all; skip silently in that case rather than reporting a false failure.
    let inventoryNote = '';
    const enteredQuantities = Object.entries(editMedusaInventoryLevels).filter(([, v]) => v !== '' && v != null);
    if (editMedusaManageInventory && enteredQuantities.length) {
      if (!editMedusaInventoryItemId) {
        inventoryNote = ' ✘ Could not save inventory levels — no Medusa inventory item found for this variant yet (try Refresh).';
      } else {
        const failures = await saveInventoryLevels(editMedusaInventoryItemId, enteredQuantities, existingLocationIdsSnapshot);
        if (failures.length) {
          inventoryNote = ` ✘ ${failures.length} inventory location${failures.length === 1 ? '' : 's'} failed to save (${failures.map((f) => `location ${f.locationId}: ${f.result.status}`).join('; ')}).`;
        }
      }
    }
    setEditMedusaStatus({ text: `✔ Saved to Medusa.${inventorySkuNote}${inventoryNote}`, cls: (inventorySkuNote || inventoryNote) ? 'err' : 'ok' });
    await loadLiveMedusaProduct(row.Id, link);
  }

  // Real per-location stock quantities — Medusa v2's own location-levels API has a separate
  // create-a-new-level route vs. update-an-existing-one route (unlike the product/variant update calls
  // above, which are both plain upsert-style POSTs), so this picks the right one per Stock Location based
  // on whether that location already had a level as of the last load. `existingLocationIds` is a plain
  // snapshot `Set` passed in by the caller (NOT read live off `editMedusaInventoryExistingLocationIdsRef`
  // here) — see `handleSaveMedusaProduct`'s own comment for why reading the ref live during this
  // (possibly slow, multi-request) loop was a real cross-row race. A location left blank in the grid is
  // skipped entirely, both on create and on update — this app never clears/removes a level on its own,
  // only ever sets one.
  async function saveInventoryLevels(inventoryItemId, entries, existingLocationIds) {
    const failures = [];
    for (const [locationId, rawQty] of entries) {
      const qty = Number(rawQty);
      if (!Number.isFinite(qty) || qty < 0) continue;
      const isExisting = existingLocationIds.has(locationId);
      const result = isExisting
        ? await medusaCallCtx('POST', `/admin/inventory-items/${inventoryItemId}/location-levels/${locationId}`, { stocked_quantity: qty })
        : await medusaCallCtx('POST', `/admin/inventory-items/${inventoryItemId}/location-levels`, { location_id: locationId, stocked_quantity: qty });
      if (!result.ok) failures.push({ locationId, result });
    }
    return failures;
  }

  // Unlink — removes only this app's own ledger row (`ngcp_article_medusa_link`); both the tcPOS
  // Article and the Medusa product it was paired with are left completely untouched in their own
  // systems, exactly like unarchiving/archiving a reference-data row never touches the real record.
  // After this, the Article shows as "not linked" and the Medusa product reappears in the "unlinked
  // Medusa products" list below, ready to be paired again (with this or a different Article) from the
  // sync panel.
  async function handleForgetMedusaLink(row) {
    // This row is also where a Hapio Service pairing (if any) lives — `ngcpDeleteArticleMedusaLink`
    // removes the WHOLE row (medusa_product_id is NOT NULL, so the row can't survive without it), which
    // means any Hapio Service match is forgotten too. The Hapio Service itself is untouched in Hapio —
    // only this app's memory of the pairing is lost — but it's worth flagging in the status message
    // below rather than silently dropping it with no explanation.
    const priorLink = linksByArticleId.get(row.Id);
    const hadHapioLink = !!priorLink?.hapio_service_id;
    await ngcpDeleteArticleMedusaLink(row.Id);
    setArticleMedusaLinks((prev) => prev.filter((l) => l.kumo_article_id !== row.Id));
    setMedusaProductById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setHapioServiceById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setEditHapioName('');
    setEditHapioDurationMinutes('');
    setEditHapioPrice('');
    setEditHapioEnabled(true);
    setEditHapioBufferBeforeMinutes('');
    setEditHapioBufferAfterMinutes('');
    setPickHapioServiceId('');
    setEditMedusaPrices({});
    // This row's panel switches straight to the "not yet linked" branch, which reads these same
    // description/status/SKU/sales-channel/EAN/UPC/Barcode fields for its own "Create Medusa product"
    // action — reset them here too (same fields selectRow resets on every other row-open) so nothing
    // left over from *before* this unlink (e.g. from an in-progress edit) gets reused.
    setEditMedusaDescription('');
    setEditMedusaProductStatus('draft');
    setEditMedusaSku('');
    setEditMedusaSalesChannelIds([]);
    setEditMedusaEan('');
    setEditMedusaUpc('');
    setEditMedusaBarcode('');
    setEditMedusaManageInventory(true);
    setEditMedusaTitle('');
    setEditMedusaInventoryItemId(null);
    setEditMedusaInventoryLevels({});
    editMedusaInventoryExistingLocationIdsRef.current = new Set();
    setEditMedusaStatus({
      text: hadHapioLink
        ? '✔ Unlinked — the tcPOS Article and the Medusa product are both untouched, just no longer paired. This also forgot its Hapio Service match (the Hapio Service itself is untouched — re-match it from the "Hapio Service" tab once this Article has a Medusa product again).'
        : '✔ Unlinked — the tcPOS Article and the Medusa product are both untouched, just no longer paired.',
      cls: 'ok',
    });
  }

  // Delete Medusa product only — a real DELETE against Medusa for the linked product, then the ledger
  // link is dropped too (there's nothing left for it to point at). The tcPOS Article itself is never
  // touched, same "one system only" removal the plain row-level Delete button already gives you for
  // the tcPOS side (see handleDelete below, which likewise never calls Medusa).
  async function handleDeleteMedusaProductOnly(row) {
    const link = linksByArticleId.get(row.Id);
    if (!link?.medusa_product_id) return;
    setConfirmDeleteMedusaProductId(null);
    setEditMedusaStatus({ text: 'Deleting Medusa product…', cls: '' });
    const result = await medusaCallCtx('DELETE', `/admin/products/${link.medusa_product_id}`);
    if (!result.ok) {
      setEditMedusaStatus({ text: `✘ Could not delete Medusa product (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    await ngcpDeleteArticleMedusaLink(row.Id).catch(() => {});
    setArticleMedusaLinks((prev) => prev.filter((l) => l.kumo_article_id !== row.Id));
    setMedusaProductById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setHapioServiceById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setEditMedusaPrices({});
    setEditMedusaStatus({ text: '✔ Medusa product deleted — this Article stays in tcPOS, now unlinked (and, if it had one, its Hapio Service match is forgotten too — the Hapio Service itself is untouched).', cls: 'ok' });
  }

  // Delete an orphan Medusa product (no linked tcPOS Article) straight from the list below — same real
  // DELETE as handleDeleteMedusaProductOnly above, just with no ledger link to also clean up since an
  // orphan was never linked in the first place.
  async function handleDeleteOrphanMedusaProduct(product) {
    const key = `orphan-${product.id}`;
    setConfirmDeleteOrphanId(null);
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Deleting Medusa product…', cls: '' } }));
    const result = await medusaCallCtx('DELETE', `/admin/products/${product.id}`);
    if (!result.ok) {
      setOrphanStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    setMedusaProductsAll((prev) => prev.filter((p) => p.id !== product.id));
    setOrphanStatus((prev) => { const next = { ...prev }; delete next[key]; return next; });
  }

  // Creates a brand-new Hapio Service (always `type: fixed`, see the state comment above) and matches it
  // to this Article in one step — the "match a ride product to a Hapio Service" flow for a Service that
  // doesn't exist in Hapio yet.
  async function handleCreateHapioServiceForArticle(row) {
    const name = editHapioName.trim() || row.Description || row.Code || `Article ${row.Id}`;
    const minutes = Number(editHapioDurationMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setEditHapioStatus({ text: 'Duration (minutes) must be a positive number.', cls: 'err' });
      return;
    }
    const bufferBeforeErr = validateBufferMinutes(editHapioBufferBeforeMinutes, 'Buffer before');
    const bufferAfterErr = validateBufferMinutes(editHapioBufferAfterMinutes, 'Buffer after');
    if (bufferBeforeErr || bufferAfterErr) {
      setEditHapioStatus({ text: bufferBeforeErr || bufferAfterErr, cls: 'err' });
      return;
    }
    setEditHapioStatus({ text: 'Creating…', cls: '' });
    const body = { name, type: 'fixed', duration: minutesToIsoDuration(minutes), enabled: editHapioEnabled };
    const priceTrimmed = editHapioPrice.trim();
    if (priceTrimmed) body.price = priceTrimmed;
    // Buffer fields are optional — only sent if a value was actually entered, same "don't force a
    // value the person never asked for" treatment as price above (an omitted buffer just means "no
    // buffer" as far as this app is concerned; Hapio's own default for an unset buffer applies).
    if (editHapioBufferBeforeMinutes.trim()) body.buffer_time_before = minutesToIsoDuration(Number(editHapioBufferBeforeMinutes));
    if (editHapioBufferAfterMinutes.trim()) body.buffer_time_after = minutesToIsoDuration(Number(editHapioBufferAfterMinutes));
    const result = await engineCallCtx('POST', '/products', body);
    const created = result.data?.data || result.data;
    if (!result.ok || !created?.id) {
      setEditHapioStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    const linkResult = await ngcpUpsertArticleHapioLink(row.Id, created.id);
    if (linkResult.ok) {
      await loadArticleMedusaLinks();
      setHapioServiceById((prev) => ({ ...prev, [row.Id]: created }));
      setEditHapioStatus({ text: '✔ Created and matched.', cls: 'ok' });
    } else {
      setEditHapioStatus({ text: `✘ Created the Hapio Service, but saving the match failed (${linkResult.status}) — retry, or use "Refresh".`, cls: 'err' });
    }
  }

  // Matches this Article to an already-existing, not-yet-matched Hapio Service (picked from
  // `unlinkedHapioServices` — populated by `pickHapioServiceId`), instead of creating a new one.
  async function handleLinkExistingHapioService(row) {
    if (!pickHapioServiceId) return;
    setEditHapioStatus({ text: 'Matching…', cls: '' });
    const linkResult = await ngcpUpsertArticleHapioLink(row.Id, pickHapioServiceId);
    if (linkResult.ok) {
      await loadArticleMedusaLinks();
      const service = hapioServicesAll.find((s) => s.id === pickHapioServiceId);
      if (service) setHapioServiceById((prev) => ({ ...prev, [row.Id]: service }));
      setPickHapioServiceId('');
      setEditHapioStatus({ text: '✔ Matched.', cls: 'ok' });
    } else {
      setEditHapioStatus({ text: `✘ ${linkResult.status}: ${JSON.stringify(linkResult.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  // Saves edits to an already-matched Hapio Service — a real PATCH against Hapio, same "already linked,
  // full edit" shape as handleSaveMedusaProduct, just far simpler (no variant/inventory layer to a
  // Service).
  async function handleSaveHapioService(row) {
    const link = linksByArticleId.get(row.Id);
    if (!link?.hapio_service_id) return;
    const name = editHapioName.trim();
    if (!name) { setEditHapioStatus({ text: 'Name is required.', cls: 'err' }); return; }
    const minutes = Number(editHapioDurationMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setEditHapioStatus({ text: 'Duration (minutes) must be a positive number.', cls: 'err' });
      return;
    }
    const bufferBeforeErr = validateBufferMinutes(editHapioBufferBeforeMinutes, 'Buffer before');
    const bufferAfterErr = validateBufferMinutes(editHapioBufferAfterMinutes, 'Buffer after');
    if (bufferBeforeErr || bufferAfterErr) {
      setEditHapioStatus({ text: bufferBeforeErr || bufferAfterErr, cls: 'err' });
      return;
    }
    setEditHapioStatus({ text: 'Saving…', cls: '' });
    const priceTrimmed = editHapioPrice.trim();
    const bufferBeforeTrimmed = editHapioBufferBeforeMinutes.trim();
    const bufferAfterTrimmed = editHapioBufferAfterMinutes.trim();
    const body = {
      name,
      duration: minutesToIsoDuration(minutes),
      enabled: editHapioEnabled,
      price: priceTrimmed || null,
      // Always included (unlike the create form's "only send if entered") since this is an edit of an
      // already-live Service — an emptied field here means "clear the existing buffer back to none",
      // same null-to-clear treatment price already gets on this same PATCH.
      buffer_time_before: bufferBeforeTrimmed ? minutesToIsoDuration(Number(bufferBeforeTrimmed)) : null,
      buffer_time_after: bufferAfterTrimmed ? minutesToIsoDuration(Number(bufferAfterTrimmed)) : null,
    };
    const result = await engineCallCtx('PATCH', `/products/${link.hapio_service_id}`, body);
    if (result.ok) {
      setHapioServiceById((prev) => ({ ...prev, [row.Id]: { ...prev[row.Id], ...body } }));
      setEditHapioStatus({ text: '✔ Saved.', cls: 'ok' });
    } else {
      setEditHapioStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  // Unlink — removes only this app's own ledger note (the hapio_service_id column on the shared row);
  // both the Article/Medusa product and the Hapio Service itself are left completely untouched, same
  // "ledger-only" philosophy as handleForgetMedusaLink above.
  async function handleForgetHapioLink(row) {
    await ngcpDeleteArticleHapioLink(row.Id);
    setArticleMedusaLinks((prev) => prev.map((l) => (l.kumo_article_id === row.Id ? { ...l, hapio_service_id: null } : l)));
    setHapioServiceById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setEditHapioName('');
    setEditHapioDurationMinutes('');
    setEditHapioPrice('');
    setEditHapioEnabled(true);
    setEditHapioBufferBeforeMinutes('');
    setEditHapioBufferAfterMinutes('');
    setPickHapioServiceId('');
    setEditHapioStatus({ text: '✔ Unlinked — the Hapio Service itself is untouched, just no longer matched to this Article.', cls: 'ok' });
  }

  // Delete Hapio Service only — a real DELETE against Hapio for the matched Service, then the ledger
  // note is dropped too. This Article and its Medusa product are never touched, same "one system only"
  // removal handleDeleteMedusaProductOnly gives you on the Medusa side.
  async function handleDeleteHapioServiceOnly(row) {
    const link = linksByArticleId.get(row.Id);
    if (!link?.hapio_service_id) return;
    setConfirmDeleteHapioServiceId(null);
    setEditHapioStatus({ text: 'Deleting Hapio Service…', cls: '' });
    const result = await engineCallCtx('DELETE', `/products/${link.hapio_service_id}`);
    if (!result.ok) {
      setEditHapioStatus({ text: `✘ Could not delete (${result.status}): ${JSON.stringify(result.data).slice(0, 200)} — likely still associated with a Resource, or referenced by an existing Booking.`, cls: 'err' });
      return;
    }
    await ngcpDeleteArticleHapioLink(row.Id).catch(() => {});
    setArticleMedusaLinks((prev) => prev.map((l) => (l.kumo_article_id === row.Id ? { ...l, hapio_service_id: null } : l)));
    setHapioServiceById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setEditHapioStatus({ text: '✔ Hapio Service deleted — this Article stays linked to Medusa, now unmatched from Hapio.', cls: 'ok' });
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('article', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Article ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, ARTICLES_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('article', row.Id, false);
    await ngcpDeleteArticleMedusaLink(row.Id).catch(() => {});
    setArticleMedusaLinks((prev) => prev.filter((l) => l.kumo_article_id !== row.Id));
    setHapioServiceById((prev) => { const next = { ...prev }; delete next[row.Id]; return next; });
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));

  function renderFields(form, onChange, tab, entityId) {
    return (
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {FIELDS.filter((f) => f.tab === tab).map((f) => (
          <div key={f.key}>
            <label className={f.required ? '' : 'opt'}>{f.label}</label>
            <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
          </div>
        ))}
      </div>
    );
  }

  // Bespoke "Main definitions" layout matching the real tcPOS screenshot (left column: Code/Fastcode on
  // one row, then Short description/Description/Visibility criteria/Notes 1-3/Group A-D/Subsidy
  // group/Abc group/Printout notes; right column: Article valid/Extended search (disabled, visual parity
  // only — not a real tcPOS Article field)/Behavior) — used in place of the generic `renderFields` for
  // the 'main' tab only. `entityId` is null in the create form (nothing to attach translations to until
  // the Article is saved, same "save first" gate PricelevelsManagerPage.jsx's own renderFields uses) and
  // the real Id in the edit panel, where the "文A" buttons become clickable.
  function renderMainField(form, onChange, entityId, key) {
    const f = FIELDS.find((x) => x.key === key);
    return (
      <div key={f.key} style={f.translatable ? { position: 'relative' } : undefined}>
        <label className={f.required ? '' : 'opt'}>{f.label}</label>
        {f.translatable ? (
          <div className="translate-field-row">
            <div>
              <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
            </div>
            <button
              type="button"
              className="translate-btn"
              title={entityId == null ? 'Save the Article first to add translations' : `Translations for ${f.label}`}
              disabled={entityId == null}
              onClick={() => setTranslateOpenField((prev) => (prev === f.key ? null : f.key))}
            >
              文A
            </button>
            {entityId != null && translateOpenField === f.key && (
              <TranslationsPopup
                proxyCall={proxyCall}
                lanPath={LAN_ARTICLES_PATH}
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
      </div>
    );
  }

  // "Behavior" (Sell Article / Addition / Container / Supplement, confirmed live via screenshot) is a
  // synthetic single-select view over three real, independent, mutually-exclusive-in-practice booleans —
  // `IsAddition`/`IsContainer`/`IsSupplement` (tab: 'behavior', still individually editable there too,
  // same underlying state either way) — where "Sell Article" means none of the three is set. Not a
  // FIELDS entry itself since it doesn't map 1:1 to a single schema field.
  const BEHAVIOR_OPTIONS = [
    { value: 'sell', label: 'Sell Article' },
    { value: 'addition', label: 'Addition' },
    { value: 'container', label: 'Container' },
    { value: 'supplement', label: 'Supplement' },
  ];
  function behaviorValueFromForm(form) {
    if (form.IsAddition) return 'addition';
    if (form.IsContainer) return 'container';
    if (form.IsSupplement) return 'supplement';
    return 'sell';
  }
  function applyBehaviorValue(onChange, value) {
    onChange('IsAddition', value === 'addition');
    onChange('IsContainer', value === 'container');
    onChange('IsSupplement', value === 'supplement');
  }

  function mainDefinitionsSection(form, onChange, entityId) {
    const rf = (key) => renderMainField(form, onChange, entityId, key);
    return (
      <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 420px', minWidth: 320 }}>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {rf('Code')}
            {rf('Fastcode')}
          </div>
          {rf('ShortDescription')}
          {rf('Description')}
          {rf('VisibilityCriteriaId')}
          {rf('Notes1')}
          {rf('Notes2')}
          {rf('Notes3')}
          {rf('GroupAId')}
          {rf('GroupBId')}
          {rf('GroupCId')}
          {rf('GroupDId')}
          {rf('SubsidyGroupId')}
          {rf('AbcGroupId')}
          {rf('PrintoutNotes')}
        </div>
        <div style={{ flex: '0 1 220px', minWidth: 180 }}>
          {rf('IsValid')}
          <div>
            <label className="opt" title="Visual parity with the real tcPOS screen only — not a real Article field, not wired to anything.">
              Extended search
            </label>
            <input type="checkbox" disabled title="Visual parity only — not a real tcPOS Article field." />
          </div>
          <div>
            <label>Behavior</label>
            <select value={behaviorValueFromForm(form)} onChange={(e) => applyBehaviorValue(onChange, e.target.value)}>
              {BEHAVIOR_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>
      </div>
    );
  }

  // Bespoke "Prices and units" layout matching the real tcPOS screenshot: Article unit/UOM group/
  // Reference price on the left, Ref. shop/Article type on the right, and the per-Pricelevel Prices grid
  // (the same `ArticlePricesPanel` this app already had under its own former standalone "tcPOS prices"
  // tab, now embedded here instead, matching the real screen's own layout) below. "Ref. shop" has no
  // matching field anywhere in the Kumo Articles schema this app was built from, so it's shown disabled
  // for visual parity only, same precedent as Main definitions' "Extended search" checkbox. "Article
  // type" is the real `ArticleType` enum field, confirmed unrelated to "Behavior" on Main definitions
  // (see the file header comment) — value 1 confirmed live as "Standard".
  function pricesAndUnitsSection(form, onChange, entityId) {
    const rf = (key, options) => {
      const f = FIELDS.find((x) => x.key === key);
      return (
        <div key={f.key}>
          <label className={f.required ? '' : 'opt'}>{f.label}</label>
          <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={options ?? fieldOptions[f.key]} />
        </div>
      );
    };
    return (
      <div style={{ marginTop: 4 }}>
        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px', minWidth: 280 }}>
            {rf('MeasureUnitId')}
            {rf('UomGroupId')}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {rf('ReferencePrice')}
              {rf('ReferenceFormula')}
            </div>
          </div>
          <div style={{ flex: '0 1 260px', minWidth: 220 }}>
            <div>
              <label
                className="opt"
                title="Shown for visual parity with the real tcPOS screen only — no matching field in the Kumo Articles schema this app was built from, so it isn't wired to anything."
              >
                Ref. shop
              </label>
              <select disabled><option>— not wired (no schema field) —</option></select>
            </div>
            {rf('ArticleType')}
          </div>
        </div>
        <h4 style={{ marginTop: 14, marginBottom: 4 }}>Prices</h4>
        {entityId == null ? (
          <p className="desc" style={{ marginTop: 4 }}>Save this Article first — then reopen it here to set its per-Pricelevel prices.</p>
        ) : (
          <ArticlePricesPanel proxyCall={proxyCall} articleId={entityId} pricelevels={pricelevels} />
        )}
      </div>
    );
  }

  // Bespoke "Vats and flags" layout matching the real tcPOS screenshot: a "Vats" column (Vat 1/2 and Vat
  // 3/4 selects side by side, plus the per-Region override grid below) and a "Flags" column (12 confirmed
  // flags in the exact order/labels shown). `PromotionsBehaviour`/`PrepayMode` render as plain checkboxes
  // here (see the FIELDS header comment for why) rather than through the generic `FieldInput` select path.
  function vatsAndFlagsSection(form, onChange, entityId) {
    const rf = (key) => {
      const f = FIELDS.find((x) => x.key === key);
      return (
        <div key={f.key}>
          <label className={f.required ? '' : 'opt'}>{f.label}</label>
          <FieldInput field={f} value={form[f.key]} onChange={(v) => onChange(f.key, v)} options={fieldOptions[f.key]} />
        </div>
      );
    };
    // Both fields are declared `type:'select'` in FIELDS (so their form value is always a numeric string,
    // matching the real enum type sent to tcPOS) but are confirmed to render as plain checkboxes here —
    // "checked" means value `'1'`; for `PrepayMode` specifically, values 2/3 are unreachable through this
    // checkbox (unconfirmed, and there's no dropdown here to reach them) — unchecking always writes `'0'`.
    const flagSelect = (key, label) => (
      <div key={key} className="checkbox-line" style={{ marginTop: 0 }}>
        <input type="checkbox" checked={form[key] === '1'} onChange={(e) => onChange(key, e.target.checked ? '1' : '0')} />
        <span>{label}</span>
      </div>
    );
    return (
      <div style={{ marginTop: 4 }}>
        <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 420px', minWidth: 340 }}>
            <h4 style={{ marginTop: 0, marginBottom: 4 }}>Vats</h4>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {rf('Vat1Id')}
              {rf('Vat2Id')}
            </div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {rf('Vat3Id')}
              {rf('Vat4Id')}
            </div>
            {entityId == null ? (
              <p className="desc" style={{ marginTop: 8 }}>Save this Article first — then reopen it here to add per-Region VAT overrides.</p>
            ) : (
              <ArticleVatOverridesPanel proxyCall={proxyCall} articleId={entityId} regions={regions} vats={vats} />
            )}
          </div>
          <div style={{ flex: '0 1 300px', minWidth: 260 }}>
            <h4 style={{ marginTop: 0, marginBottom: 4 }}>Flags</h4>
            {rf('DiscountSupplementBehaviour')}
            {flagSelect('NonFood', 'Non food')}
            {flagSelect('PrintCoupon', 'Print coupon')}
            {rf('PrintBehavior')}
            {flagSelect('PromptPrice', 'Prompt price')}
            {flagSelect('NoPriceChange', 'No price override')}
            {flagSelect('NoService', 'Excluded from service')}
            {flagSelect('NotReturnable', 'Not returnable')}
            {flagSelect('PromotionsBehaviour', 'Excluded from promotions')}
            {flagSelect('ApprovePriceChange', 'Approve price change')}
            {flagSelect('PrepayMode', 'Allow prepay')}
            {flagSelect('EnableBarcodePriceQty', 'Multiple quantities for price barcodes')}
          </div>
        </div>
      </div>
    );
  }

  // Bespoke "Production centers" layout matching the real tcPOS screenshot: a "Default course" select at
  // the top, then the "Production centers" assignment grid (`ArticleProductionCentersPanel`, the real
  // `ArticlesProdCenters` join table) and the "Production center overrides" grid below it
  // (`ArticleProdCenterOverridesPanel`, the real `ArtProdcenterOverrides` join table) — both "save the
  // Article first" sub-panels, same shape as the Vats-and-flags tab's own `ArticleVatOverridesPanel`.
  function productionCentersSection(form, onChange, entityId) {
    const f = FIELDS.find((x) => x.key === 'CourseId');
    return (
      <div style={{ marginTop: 4 }}>
        <div>
          <label className="opt">{f.label}</label>
          <FieldInput field={f} value={form.CourseId} onChange={(v) => onChange('CourseId', v)} options={fieldOptions.CourseId} />
        </div>
        <h4 style={{ marginTop: 14, marginBottom: 4 }}>Production centers</h4>
        {entityId == null ? (
          <p className="desc" style={{ marginTop: 4 }}>Save this Article first — then reopen it here to assign Production centers.</p>
        ) : (
          <ArticleProductionCentersPanel proxyCall={proxyCall} articleId={entityId} productionCenters={productionCenters} />
        )}
        <h4 style={{ marginTop: 14, marginBottom: 4 }}>Production center overrides</h4>
        {entityId == null ? (
          <p className="desc" style={{ marginTop: 4 }}>Save this Article first — then reopen it here to add per-Shop overrides.</p>
        ) : (
          <ArticleProdCenterOverridesPanel proxyCall={proxyCall} articleId={entityId} shops={shops} productionCenters={productionCenters} />
        )}
      </div>
    );
  }

  // "Price approvals" tab — matches the real tcPOS screenshot: just the one grid, no other Article field
  // lives on this tab, so this is a thin wrapper around `ArticlePriceApprovalsPanel` for consistency with
  // every other tab being dispatched through a `*Section(form, onChange, entityId)` function.
  function priceApprovalsSection(form, onChange, entityId) {
    return (
      <div style={{ marginTop: 4 }}>
        {entityId == null ? (
          <p className="desc" style={{ marginTop: 4 }}>Save this Article first — then reopen it here to add Price approvals.</p>
        ) : (
          <ArticlePriceApprovalsPanel proxyCall={proxyCall} articleId={entityId} shops={shops} pricelevels={pricelevels} />
        )}
      </div>
    );
  }

  // "Dietary" tab — same thin-wrapper shape as Price approvals above; all the real work happens in
  // `ArticleDietaryPanel`.
  function dietarySection(form, onChange, entityId) {
    return (
      <div style={{ marginTop: 4 }}>
        {entityId == null ? (
          <p className="desc" style={{ marginTop: 4 }}>Save this Article first — then reopen it here to set its Dietary info.</p>
        ) : (
          <ArticleDietaryPanel proxyCall={proxyCall} articleId={entityId} categories={customAttrCategories} attributes={customAttributes} />
        )}
      </div>
    );
  }

  function currencyPriceGrid(pricesObj, onChange) {
    if (!currencyOptions.length) {
      return <p className="desc" style={{ margin: '4px 0' }}>No currency is both in Medusa's catalog and assigned to the Store yet — see "Manage Currencies (tcPOS + Medusa)".</p>;
    }
    return (
      <table className="summary-table" style={{ maxWidth: 320 }}>
        <thead><tr><th>Currency</th><th style={{ width: 120 }}>Price</th></tr></thead>
        <tbody>
          {currencyOptions.map(([code, label]) => (
            <tr key={code}>
              <td>{label}</td>
              <td>
                <input
                  type="number" step="0.01" style={{ width: 100 }}
                  value={pricesObj[code] ?? ''}
                  onChange={(e) => onChange({ ...pricesObj, [code]: e.target.value })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  // Shared description/status/SKU/sales channel(s)/EAN/UPC/Barcode/manage-inventory fields, per explicit
  // instruction (first "Add the description when pushing to medusa, the possibility to set the status,
  // to define the SKU, to set the sales channel(s)", then, mid-turn, "EAN, UPC, Barcode as well, manage
  // inventory"). Originally scoped to product-CREATION time only (the create form, and the "not yet
  // linked" edit-panel branch's own "Create Medusa product" action) — editing an already-linked
  // product's own copy of these fields was a separate, larger feature, deliberately left out at the
  // time. That gap was then explicitly closed: "when a medusa product is linked, we should be able to
  // edit it fully (now we can only edit the prices)" — so this same helper is now ALSO used by the
  // "already linked" branch (see medusaProductTab below), backed by `handleSaveMedusaProduct`'s two Medusa
  // API calls (product-level POST, then variant-level POST) instead of just create-time defaults.
  function medusaProductExtraFields({
    description, setDescription, status, setStatus, sku, setSku, salesChannelIds, setSalesChannelIds,
    ean, setEan, upc, setUpc, barcode, setBarcode, manageInventory, setManageInventory, skuPlaceholder,
    // Only true at product-creation time — an empty `sales_channels` array there is omitted from the
    // POST body entirely (createMedusaProductForArticle), so Medusa is left to assign its own default.
    // When editing an ALREADY-linked product, `handleSaveMedusaProduct` always sends the full array
    // (even `[]`), so leaving every box unchecked there means "remove every sales channel", not "use the
    // default" — the hint text below reflects whichever this call site actually means.
    emptySalesChannelsMeansDefault = true,
  }) {
    const sortedChannels = medusaSalesChannels.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return (
      <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
        <div style={{ minWidth: 220, flexBasis: 260 }}>
          <label className="opt">Description</label>
          <textarea rows={2} style={{ width: '100%' }} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <label className="opt">Status</label>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            {MEDUSA_PRODUCT_STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">SKU</label>
          <input type="text" value={sku} onChange={(e) => setSku(e.target.value)} placeholder={skuPlaceholder} />
        </div>
        <div>
          <label className="opt">EAN</label>
          <input type="text" value={ean} onChange={(e) => setEan(e.target.value)} />
        </div>
        <div>
          <label className="opt">UPC</label>
          <input type="text" value={upc} onChange={(e) => setUpc(e.target.value)} />
        </div>
        <div>
          <label className="opt">Barcode</label>
          <input type="text" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
        </div>
        <div>
          <label className="opt">&nbsp;</label>
          <label className="checkbox-line" style={{ marginTop: 0 }}>
            <input type="checkbox" checked={manageInventory} onChange={(e) => setManageInventory(e.target.checked)} />
            <span>Manage inventory</span>
          </label>
        </div>
        <div style={{ minWidth: 200 }}>
          <label className="opt">Sales channel(s)</label>
          {sortedChannels.length === 0 ? (
            <p className="hint" style={{ margin: '2px 0' }}>
              {medusaSignedIn ? 'No sales channels found in Medusa.' : 'Sign in to Medusa to pick one.'}
            </p>
          ) : (
            <div style={{ maxHeight: 110, overflowY: 'auto', border: '1px solid var(--border, #d8dee6)', borderRadius: 4, padding: 6 }}>
              {sortedChannels.map((sc) => (
                <label key={sc.id} className="checkbox-line" style={{ display: 'flex', marginTop: 0 }}>
                  <input
                    type="checkbox"
                    checked={salesChannelIds.includes(sc.id)}
                    onChange={(e) => setSalesChannelIds(
                      e.target.checked ? [...salesChannelIds, sc.id] : salesChannelIds.filter((id) => id !== sc.id)
                    )}
                  />
                  <span>{sc.name}</span>
                </label>
              ))}
            </div>
          )}
          <p className="hint" style={{ margin: '2px 0' }}>
            {emptySalesChannelsMeansDefault
              ? 'Leave all unchecked to let Medusa assign its own default sales channel.'
              : 'Unchecking every box and saving removes this product from all sales channels — it will no longer be purchasable anywhere until you assign at least one.'}
          </p>
        </div>
      </div>
    );
  }

  function medusaProductTab(row, isCreateForm) {
    if (isCreateForm) {
      return (
        <div style={{ marginTop: 4 }}>
          <p className="hint" style={{ marginTop: 0 }}>
            {medusaSignedIn
              ? 'Set a starting price per currency — the paired Medusa product is created automatically once you click "Create article" below.'
              : 'Medusa is not connected, so no product will be created yet — sign in to Medusa (see the connection status at the top of the page), then link this Article from its own "Medusa product" tab after creating it.'}
          </p>
          {currencyPriceGrid(createMedusaPrices, setCreateMedusaPrices)}
          {medusaSignedIn && medusaProductExtraFields({
            description: createMedusaDescription, setDescription: setCreateMedusaDescription,
            status: createMedusaProductStatus, setStatus: setCreateMedusaProductStatus,
            sku: createMedusaSku, setSku: setCreateMedusaSku, skuPlaceholder: '(defaults to this Article\'s own Code)',
            salesChannelIds: createMedusaSalesChannelIds, setSalesChannelIds: setCreateMedusaSalesChannelIds,
            ean: createMedusaEan, setEan: setCreateMedusaEan,
            upc: createMedusaUpc, setUpc: setCreateMedusaUpc,
            barcode: createMedusaBarcode, setBarcode: setCreateMedusaBarcode,
            manageInventory: createMedusaManageInventory, setManageInventory: setCreateMedusaManageInventory,
          })}
        </div>
      );
    }
    const link = linksByArticleId.get(row.Id);
    const live = medusaProductById[row.Id];
    // Tests the Medusa column, not the row: an Article linked only to Odoo has a hub row but no Medusa
    // product, and `!link` alone would fall through to the "already linked" view with a null product id.
    if (!link?.medusa_product_id) {
      return (
        <div style={{ marginTop: 4 }}>
          <p className="desc" style={{ margin: '4px 0' }}>No Medusa product linked yet.</p>
          {!medusaSignedIn ? (
            <p className="desc">Sign in to Medusa (see the connection status at the top of the page) to create one.</p>
          ) : (
            <>
              {currencyPriceGrid(editMedusaPrices, setEditMedusaPrices)}
              {medusaProductExtraFields({
                description: editMedusaDescription, setDescription: setEditMedusaDescription,
                status: editMedusaProductStatus, setStatus: setEditMedusaProductStatus,
                sku: editMedusaSku, setSku: setEditMedusaSku, skuPlaceholder: `(defaults to ${row.Code || 'this Article\'s own Code'})`,
                salesChannelIds: editMedusaSalesChannelIds, setSalesChannelIds: setEditMedusaSalesChannelIds,
                ean: editMedusaEan, setEan: setEditMedusaEan,
                upc: editMedusaUpc, setUpc: setEditMedusaUpc,
                barcode: editMedusaBarcode, setBarcode: setEditMedusaBarcode,
                manageInventory: editMedusaManageInventory, setManageInventory: setEditMedusaManageInventory,
              })}
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn secondary tiny" onClick={() => handleCreateMedusaProductForExisting(row)}>Create Medusa product</button>
              </div>
            </>
          )}
          {editMedusaStatus.text && <div className={`status-line ${editMedusaStatus.cls}`} style={{ marginTop: 6 }}>{editMedusaStatus.text}</div>}
        </div>
      );
    }
    return (
      <div style={{ marginTop: 4 }}>
        <p className="desc" style={{ margin: '4px 0' }}>
          Linked to Medusa product <code>{link.medusa_product_id}</code>
          {live ? ` — "${live.title}" (${live.status})` : medusaLoadingId === row.Id ? ' — loading…' : ''}.
        </p>
        {medusaSignedIn ? (
          <>
            {medusaLoadingId === row.Id ? (
              <p className="hint">Loading the full product from Medusa…</p>
            ) : (
              <>
                <div className="row" style={{ marginTop: 4 }}>
                  <div style={{ minWidth: 220, flexBasis: 260 }}>
                    <label>Title</label>
                    <input type="text" value={editMedusaTitle} onChange={(e) => setEditMedusaTitle(e.target.value)} />
                  </div>
                </div>
                {currencyPriceGrid(editMedusaPrices, setEditMedusaPrices)}
                {medusaProductExtraFields({
                  description: editMedusaDescription, setDescription: setEditMedusaDescription,
                  status: editMedusaProductStatus, setStatus: setEditMedusaProductStatus,
                  sku: editMedusaSku, setSku: setEditMedusaSku, skuPlaceholder: '',
                  salesChannelIds: editMedusaSalesChannelIds, setSalesChannelIds: setEditMedusaSalesChannelIds,
                  ean: editMedusaEan, setEan: setEditMedusaEan,
                  upc: editMedusaUpc, setUpc: setEditMedusaUpc,
                  barcode: editMedusaBarcode, setBarcode: setEditMedusaBarcode,
                  manageInventory: editMedusaManageInventory, setManageInventory: setEditMedusaManageInventory,
                  emptySalesChannelsMeansDefault: false,
                })}
                {(() => {
                  const liveInventorySku = live?.variant?.inventory_items?.[0]?.inventory?.sku || '';
                  if (!liveInventorySku || liveInventorySku === editMedusaSku.trim()) return null;
                  // Real Medusa keeps a variant's own `sku` and its linked Inventory Item's own `sku` as
                  // two separate fields that can drift apart (confirmed via a live screenshot) — this app
                  // pushes the SKU field above to both on save, but flags an existing mismatch up front
                  // rather than silently overwriting it with no warning.
                  return (
                    <p className="hint" style={{ margin: '4px 0' }}>
                      This product's Inventory Item currently has its own SKU, <code>{liveInventorySku}</code>,
                      different from the variant SKU above — saving will overwrite it to match.
                    </p>
                  );
                })()}
                {!editMedusaManageInventory ? (
                  <p className="hint" style={{ marginTop: 8 }}>
                    "Manage inventory" is off, so Medusa won't track stock levels for this item — expected for
                    something whose availability is handled elsewhere (e.g. a bookable/ride item tracked in
                    Hapio, not as physical stock). Turn it on above only for items Medusa itself should count.
                  </p>
                ) : !editMedusaInventoryItemId ? (
                  <p className="hint" style={{ marginTop: 8 }}>
                    "Manage inventory" is on, but no Medusa inventory item was found for this variant yet —
                    try Refresh.
                  </p>
                ) : (
                  <div style={{ marginTop: 8 }}>
                    <label className="opt">Inventory levels</label>
                    {medusaStockLocations.length === 0 ? (
                      <p className="hint" style={{ margin: '2px 0' }}>No Stock Locations found in Medusa.</p>
                    ) : (
                      <table className="summary-table" style={{ maxWidth: 360 }}>
                        <thead><tr><th>Stock Location</th><th style={{ width: 120 }}>Quantity</th></tr></thead>
                        <tbody>
                          {medusaStockLocations.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))).map((sloc) => (
                            <tr key={sloc.id}>
                              <td>{sloc.name}</td>
                              <td>
                                <input
                                  type="number" min="0" step="1" style={{ width: 100 }}
                                  value={editMedusaInventoryLevels[sloc.id] ?? ''}
                                  onChange={(e) => setEditMedusaInventoryLevels((prev) => ({ ...prev, [sloc.id]: e.target.value }))}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <p className="hint" style={{ margin: '2px 0' }}>Leave a location blank to leave its stock untouched.</p>
                  </div>
                )}
              </>
            )}
            <div className="btn-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <button
                className="btn secondary tiny"
                disabled={savingMedusaProductRowId === row.Id}
                onClick={() => handleSaveMedusaProduct(row)}
              >
                {savingMedusaProductRowId === row.Id ? 'Saving…' : 'Save changes to Medusa'}
              </button>
              <button className="btn muted tiny" onClick={() => loadLiveMedusaProduct(row.Id, link)}>Refresh</button>
              <button
                className="btn danger tiny"
                title="Removes only this app's own link record — both the tcPOS Article and the Medusa product stay exactly as they are."
                onClick={() => handleForgetMedusaLink(row)}
              >
                Unlink (both stay)
              </button>
              {confirmDeleteMedusaProductId === row.Id ? (
                <>
                  <button className="btn danger tiny" onClick={() => handleDeleteMedusaProductOnly(row)}>Confirm delete Medusa product</button>
                  <button className="btn muted tiny" onClick={() => setConfirmDeleteMedusaProductId(null)}>Cancel</button>
                </>
              ) : (
                <button
                  className="btn danger tiny"
                  title="Deletes the Medusa product itself — the tcPOS Article stays, now unlinked."
                  onClick={() => setConfirmDeleteMedusaProductId(row.Id)}
                >
                  Delete Medusa product only
                </button>
              )}
            </div>
          </>
        ) : (
          <p className="desc">Sign in to Medusa (see the connection status at the top of the page) to edit it.</p>
        )}
        {editMedusaStatus.text && <div className={`status-line ${editMedusaStatus.cls}`} style={{ marginTop: 6 }}>{editMedusaStatus.text}</div>}
      </div>
    );
  }

  // Mirrors medusaProductTab's create-vs-linked-vs-unlinked branching, for the "Hapio Service" tab. A
  // Hapio Service pairing can only attach to a row that already has a Medusa link (see Program.cs's own
  // comment on why), so the create-form branch here can't do anything useful yet — it just points the
  // admin back at this same tab once the Article has been saved.
  // --- Article ↔ Odoo handlers ------------------------------------------------
  async function handleLinkOdooProduct(row, odooProductTmplId) {
    if (!odooProductTmplId) return;
    setEditOdooStatus({ text: 'Matching…', cls: '' });
    const result = await ngcpUpsertArticleOdooLink(row.Id, Number(odooProductTmplId));
    if (result?.kumo_article_id) {
      // The endpoint returns the whole hub row, so replace it wholesale rather than patching one field
      // — that keeps the Medusa/Hapio columns in this page's state exactly as the backend now has them.
      setArticleMedusaLinks((prev) => {
        const without = prev.filter((l) => l.kumo_article_id !== row.Id);
        return [...without, result];
      });
      setPickOdooProductId('');
      setEditOdooStatus({ text: '✔ Matched.', cls: 'ok' });
    } else {
      setEditOdooStatus({ text: `✘ ${result?.error || 'Could not save the match.'}`, cls: 'err' });
    }
  }

  // Ledger-only: forgets this app's own note. The Article stays in tcPOS and the product stays in Odoo.
  async function handleForgetOdooLink(row) {
    setEditOdooStatus({ text: 'Unmatching…', cls: '' });
    const result = await ngcpDeleteArticleOdooLink(row.Id);
    if (result?.kumo_article_id) {
      setArticleMedusaLinks((prev) => prev.map((l) => (l.kumo_article_id === row.Id ? { ...l, odoo_product_tmpl_id: null } : l)));
      setEditOdooStatus({ text: '✔ Unmatched — both sides untouched.', cls: 'ok' });
    } else {
      setEditOdooStatus({ text: `✘ ${result?.error || 'Could not unmatch.'}`, cls: 'err' });
    }
  }

  function odooProductTab(row, isCreateForm) {
    if (isCreateForm) {
      return (
        <div style={{ marginTop: 4 }}>
          <p className="hint" style={{ marginTop: 0 }}>
            Save this Article first, then match it to an Odoo product from its own detail panel.
          </p>
        </div>
      );
    }
    if (!odooConfigured) {
      return <p className="desc" style={{ margin: '4px 0' }}>Configure the Odoo connection (see the connection status at the top of the page) to match this Article to an Odoo product.</p>;
    }
    const link = linksByArticleId.get(row.Id);
    const odooId = link?.odoo_product_tmpl_id ?? null;

    if (odooId == null) {
      // Suggestion by internal reference: tcPOS Article Code vs Odoo `default_code`. Deliberately NOT
      // by barcode — an Article carries no barcode field at all in tcPOS (barcodes are their own
      // many-per-article entity), so there is nothing on this record to compare, and offering a
      // barcode suggestion here would mean a second fetch for data this tab doesn't otherwise need.
      const codeKey = String(row.Code ?? '').trim().toUpperCase();
      const suggestion = codeKey
        ? unlinkedOdooProducts.find((p) => String(p.default_code ?? '').trim().toUpperCase() === codeKey)
        : null;
      return (
        <div style={{ marginTop: 4 }}>
          <p className="desc" style={{ margin: '4px 0' }}>
            No Odoo product matched yet. This records the pairing in NGCP only — nothing is created or
            changed in Odoo.
          </p>
          {suggestion && (
            <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <p className="hint" style={{ margin: '0 8px 0 0' }}>
                Suggested by internal reference: <strong>#{suggestion.id} · {suggestion.default_code} — {suggestion.name}</strong>
              </p>
              <button className="btn secondary tiny" onClick={() => handleLinkOdooProduct(row, suggestion.id)}>Match suggested</button>
            </div>
          )}
          <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
            <div style={{ flex: '1 1 220px' }}>
              <label className="opt">Filter (id, name, reference or barcode)</label>
              <input
                type="text"
                value={odooPickerFilter}
                placeholder="type to narrow the list"
                onChange={(e) => {
                  setOdooPickerFilter(e.target.value);
                  // Drop a selection the filter has just hidden, so "Match" can never fire against a
                  // product no longer visible in the list.
                  setPickOdooProductId('');
                }}
              />
            </div>
            <div style={{ flex: '1 1 320px' }}>
              <label>Odoo product</label>
              <select value={pickOdooProductId} onChange={(e) => setPickOdooProductId(e.target.value)} disabled={!odooProductsLoaded}>
                <option value="">{odooProductsLoaded ? '— pick a product —' : 'Loading Odoo products…'}</option>
                {filteredOdooProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {/* The Odoo id leads the label because it is the value actually stored in the link
                        (odoo_product_tmpl_id) and the column the Products (Odoo) tab sorts and shows —
                        so it is the one token that lets you check you picked the right product against
                        that tab, or against Odoo's own URL (.../product.template/<id>). Names repeat;
                        internal references are sometimes blank; the id never is. */}
                    #{p.id} · {p.default_code ? `${p.default_code} — ` : ''}{p.name}{p.barcode ? ` (${p.barcode})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <button className="btn secondary tiny" disabled={!pickOdooProductId} onClick={() => handleLinkOdooProduct(row, pickOdooProductId)}>Match</button>
            </div>
          </div>
          {odooProductsLoaded && (
            <p className="hint" style={{ marginTop: 4 }}>
              Showing <strong>{filteredOdooProducts.length}</strong> of {unlinkedOdooProducts.length} unmatched
              {odooProductsTotal != null ? <> · {odooProductsAll.length} loaded of {odooProductsTotal} in Odoo</> : null}
              {odooProductsAll.length > unlinkedOdooProducts.length
                ? <> · {odooProductsAll.length - unlinkedOdooProducts.length} hidden because they are already matched to another Article</>
                : null}
              {odooProductsTruncated ? <> · <strong>capped at {ODOO_PICKER_MAX}</strong> — use the filter</> : null}
              . Archived products are excluded.
            </p>
          )}
          {odooProductsLoaded && unlinkedOdooProducts.length === 0 && odooProductsAll.length > 0 && (
            <p className="hint" style={{ marginTop: 8 }}>Every Odoo product this app can see is already matched to an Article.</p>
          )}
          {editOdooStatus.text && <div className={`status-line ${editOdooStatus.cls}`} style={{ marginTop: 6 }}>{editOdooStatus.text}</div>}
        </div>
      );
    }

    const matched = odooProductsAll.find((p) => p.id === odooId);
    return (
      <div style={{ marginTop: 4 }}>
        <p className="desc" style={{ margin: '4px 0' }}>
          Matched to Odoo <code>product.template</code> <code>{odooId}</code>
          {matched ? ` — "${matched.name}"` : ''}.
        </p>
        {matched && (
          <table className="summary-table" style={{ maxWidth: 420, marginTop: 6 }}>
            <tbody>
              <tr><th style={{ width: 150 }}>Odoo id</th><td><code>{odooId}</code></td></tr>
              <tr><th>Name</th><td>{matched.name}</td></tr>
              <tr><th>Internal reference</th><td>{matched.default_code || '—'}</td></tr>
              <tr><th>Barcode</th><td>{matched.barcode || '—'}</td></tr>
            </tbody>
          </table>
        )}
        {!matched && odooProductsLoaded && (
          <p className="hint">This id isn't in the first 500 Odoo products loaded for the picker — the match is still recorded.</p>
        )}
        <div className="btn-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
          <button className="btn muted tiny" onClick={() => loadOdooProductsAll()}>Refresh Odoo products</button>
          <button
            className="btn danger tiny"
            title="Removes only this app's own match record — the Article and the Odoo product both stay exactly as they are."
            onClick={() => handleForgetOdooLink(row)}
          >
            Unmatch (both stay)
          </button>
        </div>
        {editOdooStatus.text && <div className={`status-line ${editOdooStatus.cls}`} style={{ marginTop: 6 }}>{editOdooStatus.text}</div>}
      </div>
    );
  }

  function hapioServiceTab(row, isCreateForm) {
    if (isCreateForm) {
      return (
        <div style={{ marginTop: 4 }}>
          <p className="hint" style={{ marginTop: 0 }}>
            Save this Article first — a Hapio Service can only be matched to an Article that already has
            its own Medusa product (the "Medusa product" tab above creates that automatically). Come back
            to this tab from the Article's own detail panel afterward.
          </p>
        </div>
      );
    }
    if (!engineConfigured) {
      return <p className="desc" style={{ margin: '4px 0' }}>Configure the Hapio connection (see the connection status at the top of the page) to match this Article to a Hapio Service.</p>;
    }
    const link = linksByArticleId.get(row.Id);
    if (!link) {
      return <p className="desc" style={{ margin: '4px 0' }}>This Article has no NGCP link row yet — match it to a Medusa product or an Odoo product first (either creates the row), then a Hapio Service can attach to that same row.</p>;
    }
    const hapioServiceId = link.hapio_service_id;
    const live = hapioServiceById[row.Id];
    if (!hapioServiceId) {
      return (
        <div style={{ marginTop: 4 }}>
          <p className="desc" style={{ margin: '4px 0' }}>
            No Hapio Service matched yet. Only ride/experience Articles need one — everything else can
            leave this tab empty.
          </p>
          <p className="hint" style={{ marginTop: 0 }}>Create a new Hapio Service for this Article:</p>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div>
              <label className="opt">Name</label>
              <input type="text" maxLength={100} placeholder={row.Description || row.Code} value={editHapioName} onChange={(e) => setEditHapioName(e.target.value)} />
            </div>
            <div>
              <label>Duration (minutes)</label>
              <input type="number" min={1} step={1} placeholder="45" value={editHapioDurationMinutes} onChange={(e) => setEditHapioDurationMinutes(e.target.value)} />
            </div>
            <div>
              <label className="opt">Price</label>
              <input type="text" placeholder="149.000" value={editHapioPrice} onChange={(e) => setEditHapioPrice(e.target.value)} />
            </div>
            <div>
              <label className="opt">Buffer before (minutes)</label>
              <input type="number" min={0} step={1} placeholder="0" value={editHapioBufferBeforeMinutes} onChange={(e) => setEditHapioBufferBeforeMinutes(e.target.value)} />
            </div>
            <div>
              <label className="opt">Buffer after (minutes)</label>
              <input type="number" min={0} step={1} placeholder="0" value={editHapioBufferAfterMinutes} onChange={(e) => setEditHapioBufferAfterMinutes(e.target.value)} />
            </div>
            <div>
              <label className="checkbox-line" style={{ marginTop: 22 }}>
                <input type="checkbox" checked={editHapioEnabled} onChange={(e) => setEditHapioEnabled(e.target.checked)} />
                <span>Enabled</span>
              </label>
            </div>
          </div>
          <p className="hint" style={{ margin: '4px 0' }}>
            Service type is always "fixed" (one set session length) — the fit for a ride/experience.
            Buffer before/after blocks that much extra time immediately before/after every booked slot
            (e.g. rig reset/cleanup) so back-to-back bookings can't start right on top of one another —
            leave at 0 for no buffer.
          </p>
          <div className="btn-row" style={{ marginTop: 4 }}>
            <button className="btn secondary tiny" onClick={() => handleCreateHapioServiceForArticle(row)}>Create Hapio Service</button>
          </div>

          {unlinkedHapioServices.length > 0 && (
            <>
              <p className="hint" style={{ marginTop: 12 }}>...or match an already-existing Hapio Service:</p>
              <div className="row" style={{ alignItems: 'flex-end' }}>
                <div>
                  <label className="opt">Existing Hapio Service</label>
                  <select value={pickHapioServiceId} onChange={(e) => setPickHapioServiceId(e.target.value)}>
                    <option value="">— choose —</option>
                    {unlinkedHapioServices.map((s) => (
                      <option key={s.id} value={s.id}>{s.name} ({isoDurationToMinutes(s.duration) || '?'} min)</option>
                    ))}
                  </select>
                </div>
                <div>
                  <button className="btn secondary tiny" disabled={!pickHapioServiceId} onClick={() => handleLinkExistingHapioService(row)}>Match</button>
                </div>
              </div>
            </>
          )}
          {hapioServicesLoaded && unlinkedHapioServices.length === 0 && hapioServicesAll.length > 0 && (
            <p className="hint" style={{ marginTop: 8 }}>Every Hapio Service this app can see is already matched to an Article.</p>
          )}
          {editHapioStatus.text && <div className={`status-line ${editHapioStatus.cls}`} style={{ marginTop: 6 }}>{editHapioStatus.text}</div>}
        </div>
      );
    }
    return (
      <div style={{ marginTop: 4 }}>
        <p className="desc" style={{ margin: '4px 0' }}>
          Matched to Hapio Service <code>{hapioServiceId}</code>
          {live ? ` — "${live.name}"` : hapioLoadingId === row.Id ? ' — loading…' : ''}.
        </p>
        {hapioLoadingId === row.Id ? (
          <p className="hint">Loading the full service from Hapio…</p>
        ) : (
          <>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <div>
                <label>Name</label>
                <input type="text" maxLength={100} value={editHapioName} onChange={(e) => setEditHapioName(e.target.value)} />
              </div>
              <div>
                <label>Duration (minutes)</label>
                <input type="number" min={1} step={1} value={editHapioDurationMinutes} onChange={(e) => setEditHapioDurationMinutes(e.target.value)} />
              </div>
              <div>
                <label className="opt">Price</label>
                <input type="text" placeholder="149.000" value={editHapioPrice} onChange={(e) => setEditHapioPrice(e.target.value)} />
              </div>
              <div>
                <label className="opt">Buffer before (minutes)</label>
                <input type="number" min={0} step={1} placeholder="0" value={editHapioBufferBeforeMinutes} onChange={(e) => setEditHapioBufferBeforeMinutes(e.target.value)} />
              </div>
              <div>
                <label className="opt">Buffer after (minutes)</label>
                <input type="number" min={0} step={1} placeholder="0" value={editHapioBufferAfterMinutes} onChange={(e) => setEditHapioBufferAfterMinutes(e.target.value)} />
              </div>
              <div>
                <label className="checkbox-line" style={{ marginTop: 22 }}>
                  <input type="checkbox" checked={editHapioEnabled} onChange={(e) => setEditHapioEnabled(e.target.checked)} />
                  <span>Enabled</span>
                </label>
              </div>
            </div>
            <div className="btn-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              <button className="btn secondary tiny" onClick={() => handleSaveHapioService(row)}>Save changes to Hapio</button>
              <button className="btn muted tiny" onClick={() => loadLiveHapioService(row.Id, hapioServiceId)}>Refresh</button>
              <button
                className="btn danger tiny"
                title="Removes only this app's own match record — both this Article and the Hapio Service stay exactly as they are."
                onClick={() => handleForgetHapioLink(row)}
              >
                Unmatch (both stay)
              </button>
              {confirmDeleteHapioServiceId === row.Id ? (
                <>
                  <button className="btn danger tiny" onClick={() => handleDeleteHapioServiceOnly(row)}>Confirm delete Hapio Service</button>
                  <button className="btn muted tiny" onClick={() => setConfirmDeleteHapioServiceId(null)}>Cancel</button>
                </>
              ) : (
                <button
                  className="btn danger tiny"
                  title="Deletes the Hapio Service itself — this Article stays, now unmatched."
                  onClick={() => setConfirmDeleteHapioServiceId(row.Id)}
                >
                  Delete Hapio Service only
                </button>
              )}
            </div>
          </>
        )}
        {editHapioStatus.text && <div className={`status-line ${editHapioStatus.cls}`} style={{ marginTop: 6 }}>{editHapioStatus.text}</div>}
      </div>
    );
  }

  function tabStrip(activeTab, setActiveTab) {
    return (
      <div className="tab-strip pill">
        {TABS.map((t) => (
          <button key={t.key} type="button" className={activeTab === t.key ? 'active' : ''} onClick={() => setActiveTab(t.key)}>{t.label}</button>
        ))}
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Articles — manage</h2>
      <p className="desc">
        Every Article in your tcPOS deployment — create, edit, archive (hide from this app's own comboboxes
        only) or delete (a real DELETE against tcPOS). Creating an Article here also creates a paired Medusa
        product automatically (see the "Medusa product" tab) — pricing is split into two independent panels:
        "Prices and units" (one price per Pricelevel) and "Medusa product" (one per currency), since a
        Pricelevel isn't a currency.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Articles.</p>
      ) : (
        <>
          <div className="btn-row" style={{ marginTop: 4 }}>
            <button className="btn secondary" type="button" onClick={toggleSyncPanel}>
              {showSyncPanel ? 'Hide' : 'Show'} sync panel — tcPOS ↔ Medusa
            </button>
          </div>
          {showSyncPanel && (
            <div style={{ margin: '8px 0 4px', padding: 10, border: '1px solid var(--border, #d8dee6)', borderRadius: 6 }}>
              <p className="desc" style={{ marginTop: 0 }}>
                Pick an unlinked tcPOS Article and/or an unlinked Medusa product below, then: pick both to
                <strong> link</strong> them as an existing pair (no auto-matching by SKU or name — you choose
                both sides); pick only an Article to <strong>push it to Medusa</strong> (creates a new Medusa
                product from it); or pick only a Medusa product to <strong>push it to tcPOS</strong> (creates
                a new Article from it). Every pairing — however it's made — is saved into the same link table
                this app's automatic pairing already uses, so it shows up everywhere else in this page too
                (e.g. that Article's own "Medusa product" tab).
              </p>
              {!medusaSignedIn ? (
                <p className="desc">Sign in to Medusa (see the connection status at the top of the page) to use this.</p>
              ) : (
                <>
                  <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
                    <div>
                      <label className="opt">Unlinked tcPOS Article</label>
                      <select value={pickSyncArticleId} onChange={(e) => setPickSyncArticleId(e.target.value)}>
                        <option value="">— select —</option>
                        {unlinkedArticles.map((it) => (
                          <option key={it.Id} value={it.Id}>{it.Code} — {it.Description}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="opt">Unlinked Medusa product</label>
                      <select value={pickSyncMedusaProductId} onChange={(e) => setPickSyncMedusaProductId(e.target.value)}>
                        <option value="">— select —</option>
                        {unlinkedMedusaProducts.map((p) => (
                          <option key={p.id} value={p.id}>{p.title} ({p.status})</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <button className="btn secondary tiny" type="button" onClick={loadMedusaProductsAll}>Refresh Medusa products</button>
                    </div>
                  </div>

                  {pickSyncArticleId && pickSyncMedusaProductId && (
                    <div className="btn-row" style={{ marginTop: 8 }}>
                      <button className="btn tiny" type="button" disabled={syncBusy} onClick={handleManualLink}>Link</button>
                    </div>
                  )}

                  {pickSyncArticleId && !pickSyncMedusaProductId && (
                    <div className="btn-row" style={{ marginTop: 8, alignItems: 'center' }}>
                      <button className="btn tiny" type="button" disabled={syncBusy} onClick={handlePushArticleToMedusa}>Push to Medusa →</button>
                      <span className="hint">Creates a new Medusa product from this Article (no starting prices — set those afterward from its "Medusa product" tab) and links them.</span>
                    </div>
                  )}

                  {pickSyncMedusaProductId && !pickSyncArticleId && (
                    <div style={{ marginTop: 8 }}>
                      <p className="hint" style={{ margin: '0 0 6px' }}>
                        Creating a tcPOS Article from this Medusa product needs two required fields tcPOS has
                        no default for:
                      </p>
                      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div>
                          <label className="opt">Visibility criteria</label>
                          <select value={pushVisibilityCriteriaId} onChange={(e) => setPushVisibilityCriteriaId(e.target.value)}>
                            {visibilityCriteriaOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="opt">Article unit</label>
                          <select value={pushMeasureUnitId} onChange={(e) => setPushMeasureUnitId(e.target.value)}>
                            {measureUnitOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </div>
                      </div>
                      <div className="btn-row" style={{ marginTop: 8 }}>
                        <button
                          className="btn tiny" type="button"
                          disabled={syncBusy || !pushVisibilityCriteriaId || !pushMeasureUnitId}
                          onClick={handlePushMedusaToArticle}
                        >
                          ← Push to tcPOS
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="btn-row" style={{ marginTop: 8 }}>
                    <span className={`status-line ${syncStatus.cls}`}>{syncStatus.text}</span>
                  </div>
                  {items != null && unlinkedArticles.length === 0 && (
                    <p className="desc" style={{ marginTop: 8 }}>Every tcPOS Article is already linked.</p>
                  )}
                  {medusaProductsLoaded && unlinkedMedusaProducts.length === 0 && (
                    <p className="desc">Every Medusa product this app can see is already linked.</p>
                  )}
                </>
              )}
            </div>
          )}
          <p className="desc" style={{ marginTop: 4 }}>Create a new Article:</p>
          {tabStrip(createActiveTab, setCreateActiveTab)}
          {createActiveTab === 'medusa' ? (
            medusaProductTab(null, true)
          ) : createActiveTab === 'hapio' ? (
            hapioServiceTab(null, true)
          ) : createActiveTab === 'odoo' ? (
            odooProductTab(null, true)
          ) : createActiveTab === 'main' ? (
            mainDefinitionsSection(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)
          ) : createActiveTab === 'pricesunits' ? (
            pricesAndUnitsSection(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)
          ) : createActiveTab === 'priceapprovals' ? (
            priceApprovalsSection(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)
          ) : createActiveTab === 'vatflags' ? (
            vatsAndFlagsSection(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)
          ) : createActiveTab === 'prodcenters' ? (
            productionCentersSection(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)
          ) : createActiveTab === 'dietary' ? (
            dietarySection(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), null)
          ) : (
            renderFields(createForm, (key, v) => setCreateForm((prev) => ({ ...prev, [key]: v })), createActiveTab, null)
          )}
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>Create article</button>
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
              {items === null ? null : visibleItems.length === 0 && (!medusaSignedIn || unlinkedMedusaProducts.length === 0) ? (
                <p className="desc">No Articles {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Valid</th><th>Medusa product</th><th>Hapio Service</th><th>Odoo product</th><th>Linked</th><th>Status</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleItems.map((row) => {
                      const isArchived = archivedIds.has(row.Id);
                      const key = `row-${row.Id}`;
                      const status = rowStatus[key];
                      const isSelected = selectedId === row.Id;
                      const link = linksByArticleId.get(row.Id);
                      // Prefer the live per-row cache (freshest — populated whenever this row has been
                      // opened, via loadLiveMedusaProduct) over the eagerly-loaded, possibly-stale
                      // `medusaProductsAll` snapshot; fall back to a bare Id if neither has this product's
                      // title yet (e.g. just linked via the sync panel, list not refreshed since).
                      const linkedProductLabel = link
                        ? (medusaProductById[row.Id]?.title
                          || medusaProductsAll.find((p) => p.id === link.medusa_product_id)?.title
                          || `Id ${link.medusa_product_id}`)
                        : null;
                      // Same "prefer the live per-row cache, fall back to the eager snapshot, then a
                      // bare Id" precedence as linkedProductLabel above, for the Hapio Service column.
                      const linkedHapioLabel = link?.hapio_service_id
                        ? (hapioServiceById[row.Id]?.name
                          || hapioServicesAll.find((s) => s.id === link.hapio_service_id)?.name
                          || `Id ${link.hapio_service_id}`)
                        : null;
                      // Same fall-back-to-a-bare-Id shape as the two columns above. There is no live
                      // per-row Odoo cache to prefer (nothing on the Odoo tab fetches a single product
                      // — the eager snapshot is the only source), so this is a two-step lookup, not
                      // three.
                      // Always carries the id, not only as a fall-back the way the Medusa/Hapio columns
                      // treat theirs: the id is what's stored in the link and what the Products (Odoo)
                      // tab displays, so showing it here is what makes the two views checkable against
                      // each other at a glance.
                      const linkedOdooName = link?.odoo_product_tmpl_id != null
                        ? odooProductsAll.find((p) => p.id === link.odoo_product_tmpl_id)?.name
                        : null;
                      const linkedOdooLabel = link?.odoo_product_tmpl_id != null
                        ? `#${link.odoo_product_tmpl_id}${linkedOdooName ? ` · ${linkedOdooName}` : ''}`
                        : null;
                      return (
                        <Fragment key={row.Id}>
                          <tr
                            className={`clickable${isArchived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                            onClick={() => selectRow(row)}
                          >
                            <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                            <td>{row.Code}</td>
                            <td>{row.Description}</td>
                            <td>{row.IsValid === false ? <span className="pill archived">no</span> : <span className="pill">yes</span>}</td>
                            <td>{linkedProductLabel || '—'}</td>
                            <td>{linkedHapioLabel || '—'}</td>
                            <td>{linkedOdooLabel || '—'}</td>
                            {/* Reads the Medusa column specifically, not merely "a hub row exists".
                                Until 2026-09-15 those were the same thing (medusa_product_id was NOT
                                NULL, so a row implied a Medusa product); now that an Article can have a
                                hub row carrying only an Odoo id, `link &&` alone would show "✔ linked"
                                for an Article that was never published to Medusa at all. */}
                            <td>{link?.medusa_product_id ? <span className="pill">✔ linked</span> : <span className="pill archived">not linked</span>}</td>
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
                                  <button
                                    className="btn danger tiny"
                                    title={link ? 'Deletes only the tcPOS Article — the linked Medusa product stays (now unlinked).' : undefined}
                                    onClick={() => setConfirmDeleteId(row.Id)}
                                  >
                                    Delete{link ? ' (tcPOS only)' : ''}
                                  </button>
                                )}
                              </span>
                            </td>
                          </tr>
                          {status && (
                            <tr key={`${key}-status`}>
                              <td colSpan={9}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                    {medusaSignedIn && unlinkedMedusaProducts.map((product) => {
                      const orphanKey = `orphan-${product.id}`;
                      const status = orphanStatus[orphanKey];
                      return (
                        <Fragment key={`medusa-orphan-${product.id}`}>
                          <tr className="archived">
                            <td>—</td>
                            <td>—</td>
                            <td>—</td>
                            <td>—</td>
                            <td>{product.title || `Id ${product.id}`}</td>
                            <td>—</td>
                            <td><span className="pill archived">no tcPOS Article</span></td>
                            <td><span className="pill archived">orphan</span></td>
                            <td>
                              <span className="row-actions">
                                <button className="btn secondary tiny" onClick={() => jumpToPushOrphan(product)}>Push to tcPOS →</button>
                                {confirmDeleteOrphanId === product.id ? (
                                  <>
                                    <button className="btn danger tiny" onClick={() => handleDeleteOrphanMedusaProduct(product)}>Confirm delete</button>
                                    <button className="btn muted tiny" onClick={() => setConfirmDeleteOrphanId(null)}>Cancel</button>
                                  </>
                                ) : (
                                  <button className="btn danger tiny" onClick={() => setConfirmDeleteOrphanId(product.id)}>Delete Medusa product</button>
                                )}
                              </span>
                            </td>
                          </tr>
                          {status && (
                            <tr>
                              <td colSpan={9}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {medusaSignedIn && unlinkedMedusaProducts.length > 0 && (
                <p className="hint" style={{ marginTop: 6 }}>
                  {unlinkedMedusaProducts.length} Medusa product{unlinkedMedusaProducts.length === 1 ? '' : 's'} above{' '}
                  {unlinkedMedusaProducts.length === 1 ? 'has' : 'have'} no linked tcPOS Article yet — use "Push to tcPOS →"
                  or the sync panel above to pair or create one.
                </p>
              )}
            </div>

            <div className="split-detail">
              {selectedId == null ? (
                <p className="placeholder">Select an Article from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => { setSelectedId(null); setTranslateOpenField(null); }}>Close</button>
                    </h3>
                    {tabStrip(editActiveTab, setEditActiveTab)}
                    {editActiveTab === 'medusa' ? (
                      medusaProductTab(row, false)
                    ) : editActiveTab === 'hapio' ? (
                      hapioServiceTab(row, false)
                    ) : editActiveTab === 'odoo' ? (
                      odooProductTab(row, false)
                    ) : editActiveTab === 'main' ? (
                      mainDefinitionsSection(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)
                    ) : editActiveTab === 'pricesunits' ? (
                      pricesAndUnitsSection(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)
                    ) : editActiveTab === 'priceapprovals' ? (
                      priceApprovalsSection(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)
                    ) : editActiveTab === 'vatflags' ? (
                      vatsAndFlagsSection(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)
                    ) : editActiveTab === 'prodcenters' ? (
                      productionCentersSection(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)
                    ) : editActiveTab === 'dietary' ? (
                      dietarySection(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), row.Id)
                    ) : (
                      renderFields(editForm, (key, v) => setEditForm((prev) => ({ ...prev, [key]: v })), editActiveTab, row.Id)
                    )}
                    {editActiveTab !== 'medusa' && editActiveTab !== 'hapio' && (
                      <div className="btn-row">
                        <button className="btn tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                        <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                      </div>
                    )}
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
