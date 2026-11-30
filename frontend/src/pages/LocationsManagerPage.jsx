import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
  ngcpGetArchived, ngcpSetArchived,
  ngcpListLocationMedusaLinks, ngcpUpsertLocationMedusaLink, ngcpDeleteLocationMedusaLink,
  ngcpListCountryReference, ngcpListCurrencyReference,
  ngcpListMedusaOnlyStockLocations, ngcpMarkMedusaOnlyStockLocation, ngcpUnmarkMedusaOnlyStockLocation,
  ngcpListLocationHapioLinks, ngcpUpsertLocationHapioLink, ngcpDeleteLocationHapioLink,
  ngcpListLocationOdooLinks, ngcpUpsertLocationOdooLink, ngcpDeleteLocationOdooLink,
} from '../api.js';
import { WINDOWS_TZ_TO_IANA, MULTI_TIMEZONE_COUNTRY_NUMERIC_CODES, IANA_TIMEZONE_OPTIONS } from '../constants.js';
// Embedded Region-field editor for the Location detail panel below — added 2026-08-26 per explicit
// instruction ("Enable to manage all the tcPOS region fields in the Manage location tab"). See that
// component's own header comment.
import RegionFieldsEditor from '../components/RegionFieldsEditor.jsx';

// Same list-then-select `.split-layout` shape as RegionsManagerPage.jsx (a
// compact summary table on the left, one row's detail panel on the right),
// same create-form-above-the-list layout, and the same Archive/Unarchive +
// Delete (with inline confirm) row actions — this app's own dedicated
// Locations manager, matching the real tcPOS admin's "Locations definition"
// screen (Code, Description, Region only — a Location has no rounding/VAT/
// currency fields of its own, those live on its Region). Until now Locations
// could only ever be created via the wizard's Lounges step, Quick Create, or
// the Hierarchy page's side panel (right-click a Region -> "New location
// here") — this is the first *flat, list-based* place to manage them, per
// explicit instruction to mirror the Regions manager's own conditions.
//
// Added 2026-08-24, per explicit instruction ("Creating a location in tcPOS means creating a stock
// location in Medusa. Source of truth is NGCP."): every tcPOS Location created here now also creates
// a matching Medusa Stock Location (a bare `POST /admin/stock-locations` — that's a NATIVE Medusa v2
// admin endpoint, no custom route needed, unlike Currencies which required one because Medusa never
// shipped a POST for its Currency Module). The cross-reference itself is tracked in a new SQLite
// table (`ngcp_location_link`, Program.cs — later also holds the Hapio Location cross-reference on the
// same row, see that table's own comment) — a fresh, ACTIVE table, not to be confused with
// the dead `ngcp_currency_medusa_link` (see that table's own comment). Below the main list, a
// "Medusa Stock Location sync" panel lists orphans on either side (a tcPOS Location with no linked
// Stock Location, or a Medusa Stock Location with no linked tcPOS Location) and lets the admin create
// the missing counterpart for either — since NGCP is the source of truth, but real data can still
// drift out of sync (a Location created before this page tracked links, a Stock Location created
// directly in Medusa Admin, a failed create on one side after the other already succeeded).
//
// Updated 2026-08-24 (same day, follow-up): the auto-created Medusa Stock Location's name is now an
// editable field at creation time (defaulting to the tcPOS Description, not "Code — Description" as
// before), and its Shipping/Pickup fulfillment flags are editable both at creation and afterward —
// the latter from the row's own editor panel (not the list table, to keep that scannable) — see the
// `enableFulfillmentType`/`disableFulfillmentType` helpers below for how Medusa actually models that
// (fulfillment_sets, not a bare boolean).
//
// Updated 2026-08-24 (same day, second follow-up): every field the create form can set is now also
// editable from the row's editor panel. If an already-linked row's Description and the live Medusa
// Stock Location name have drifted apart, selecting it shows a resolve prompt (pick one side) instead
// of silently picking one — see selectRow/resolveDescriptionConflict.
//
// Updated 2026-08-24 (same day, third follow-up): collapsed to a SINGLE Description field — per
// explicit instruction to "use only one field for both location description and [Medusa description]"
// — rather than a separate editable Medusa-name field. tcPOS's Description IS the Medusa name now
// (see stockLocationNameFor); Save pushes it to Medusa via `POST /admin/stock-locations/:id` whenever
// it differs from what's live there. Also added client-side validation for tcPOS's real `code` CHECK
// constraint (`ck_locations_code` — letters/digits/`_`/`/`/`-` only, no spaces) after a raw
// "TEST LOCATION" Code 400'd straight through to a DbUpdateException wall of text — see
// LOCATION_CODE_PATTERN/locationCodeError, applied in handleCreate, handleSaveEdit, and
// handleCreateTcposForOrphan (everywhere a Code gets typed in fresh, never on Codes already in tcPOS).
//
// Updated 2026-08-24 (same day, seventh follow-up), per explicit instruction ("if shipping is checked
// -> we need to manage service zone as well, is it possible to do so inline when ticking?", then "apply
// the same for pickup" as an immediate follow-up in the same turn): a bare `fulfillment_set` — whether
// type "shipping" or "pickup" — restricts nothing by itself; Medusa only actually offers that
// fulfillment method at checkout once the fulfillment set has at least one Service Zone (a named group
// of "geo zones" — country/province/city/zip areas) attached to it. Ticking EITHER checkbox anywhere in
// this page (create form, an existing row's editor panel, the tcPOS-orphan "Create in Medusa"
// mini-form) now reveals an inline Zone name + country picker for that type right there, submitted
// together with the same action that creates the fulfillment set — see
// createServiceZone/enableFulfillmentWithZone below. Both types share the exact same mechanism; nothing
// about a Service Zone itself is shipping-specific in Medusa's own model.
//
// Updated 2026-08-24 (same day, eighth follow-up), per explicit instruction ("limit the Shipping Zones
// to the countries that are in the list of countries. Actually we can have more than one shipping zone
// -> Make it possible with the UI. When enabling, force to create at least one, but enable the
// possibility to add more"): the country picker for a Service Zone is now restricted to
// `ngcp_country_reference` rows with `AvailableInMedusa` set (see countryOptions/allowedCountryCodes) —
// "the list of countries" being this app's own Country Reference manager page, the established flag for
// "usable with Medusa at all". A fulfillment type is no longer limited to exactly one Service Zone: the
// data model moved from a single `{Name, Countries}` object per type to an ARRAY of zones (see makeZone/
// ServiceZonesEditor below), each independently named with its own countries. Enabling a type still
// forces at least one zone to exist (seeded via seedFirstZone, defaulting to the Region's own country
// when that country is itself AvailableInMedusa) but ServiceZonesEditor's "+ Add zone" button lets more
// be added before submitting, and each extra zone beyond the first can be removed again (down to a
// minimum of one) — see serviceZoneValidationError, which now validates every zone that has at least one
// country, not just checks that one exists.
//
// Updated 2026-08-24 (same day, ninth follow-up), per explicit instruction ("For a Shipping zone, we
// need to add as well the Shipping Option and the Return Option", then "and for pickup Pickup options
// and return options" as an immediate follow-up in the same turn): a Service Zone with countries but no
// Shipping Option still can't be selected at actual checkout — Medusa needs a priced, provider-backed
// Option on the zone. Each zone in the UI now also carries an Option name/price and a Return Option
// name/price (see makeZone's OptionName/OptionPrice/ReturnName/ReturnPrice fields), created right after
// the zone itself in createZoneWithOptions below. Verified directly against Medusa v2.19.0's own shipped
// source (GitHub blocks robots.txt for raw browsing, so the published npm package source was read
// instead): a Shipping Option has NO `is_return` field anywhere in its model — a "Return Option" is a
// perfectly ordinary Shipping Option distinguished purely by two `rules` entries (`is_return: "true"` and
// `enabled_in_store: "true"`), copied verbatim from Medusa's own admin dashboard source
// (create-shipping-options-form.tsx) — see RETURN_OPTION_RULES. Creating a Shipping Option also requires
// a Shipping Profile (POST /admin/shipping-options needs a `shipping_profile_id`) — Medusa core does not
// auto-seed one, so ensureDefaultShippingProfileId finds or creates a single "Default Shipping Profile"
// once and caches its id at module scope (a fact about the whole Medusa install, not per-location) — and
// a Fulfillment Provider explicitly linked to the Stock Location, or Medusa's own validation step throws
// `NOT_ALLOWED`; ensureManualProviderLinked links the built-in `manual_manual` provider (present with
// zero extra config on any fresh Medusa install) the first time a type on that location gets a zone.
// Prices need a real Currency, not just any code — the currency picker is now backed by
// `ngcp_currency_reference` restricted to `MedusaAssignedToStore` (a stricter flag than
// `AvailableInMedusa`: this one means "currently in the Medusa Store's supported_currencies", i.e.
// actually usable for checkout right now, not just cataloged) and each new zone defaults to its Region's
// own currency via a direct `TcposCurrencyId` lookup (see regionMedusaCurrencyCode) — the exact same
// lookup pattern RegionsManagerPage.jsx already uses for the same purpose.
//
// Updated 2026-08-24 (same day, tenth follow-up), per explicit instruction ("enable the fact that I
// can have orphan Stock location in Medusa that doesn't have a pendant location in tcPOS. Mark them
// clearly in SQLite so they will appear correctly in the list. They will never have a tcPOS pendant.
// Use a flag for that (set at creation and disable the fields that are tcPOS only. The underlying
// creation of zones must be possible"): a brand-new "Medusa-only Stock Location" checkbox on the
// create form (`createForm.MedusaOnly`) creates a Stock Location directly in Medusa with NO tcPOS
// Location at all (`handleCreateMedusaOnlyStockLocation`) — Code and Region, both tcPOS-only concepts
// with nothing to attach to when there's no tcPOS row, are disabled on the form while it's checked;
// Description (the Medusa name) and Shipping/Pickup + their Service Zones/Options work exactly as for
// a normal Location. The flag itself lives in a brand-new, tiny SQLite table
// (`ngcp_medusa_only_stock_location`, Program.cs) — deliberately separate from
// `ngcp_location_link` (which PAIRS a tcPOS Location with its Medusa/Hapio counterparts; a
// Medusa-only Stock Location has no tcPOS counterpart to pair with, ever). The "Medusa Stock
// Locations without a tcPOS Location" sync-panel table now splits on this flag: a flagged row shows a
// clear "Medusa-only" label plus its own inline Shipping/Pickup + Service Zone management (so zone
// creation stays possible after the fact too, not just at creation time) instead of the "Create in
// tcPOS" mini-form, and an existing untracked orphan can also be flagged Medusa-only after the fact
// via a new "Mark Medusa-only" button (with "Unmark" to undo). Flagged rows are excluded from the
// panel's own orphan count and from possible-match detection, since they're intentional, not drift —
// see trueStockLocationOrphans/medusaOnlyOrphans below.
//
// Updated 2026-08-24 (same day, eleventh follow-up), per two explicit instructions in the same
// message: (1) "deletion of a location actually doesn't remove the Medusa one, it removes only the
// tcPOS one" — `handleDelete` now also calls Medusa's native `DELETE /admin/stock-locations/:id` for
// the linked Stock Location (if any) right after the tcPOS delete succeeds, instead of only
// forgetting the link; a failure on the Medusa side (not signed in, or Medusa rejects it) is reported
// but doesn't block the tcPOS delete — the Stock Location just reappears as a Medusa-side orphan, same
// fallback this page already uses everywhere else. (2) "Editing the Shipping zone is not possible from
// the editing pane after selecting the location in the table list" — an already-enabled row (and a
// Medusa-only orphan-table row) now gets an "Edit"/"Add Service Zone" button next to its read-only
// zone summary, which loads the CURRENT live Service Zones (via the new `zonesFromLiveServiceZones`,
// reversing `makeZone`'s shape, tagging each with its real `ServiceZoneId`/`OptionId`/
// `ReturnOptionId`) into the same `ServiceZonesEditor` used for creating new ones — `zone` names,
// countries, currency, and Option/Return Option names+prices are all editable, zones can be added or
// removed, and "Save changes" persists it all: `enableFulfillmentWithZone` (renamed in spirit, not in
// name — it now does double duty as "enable OR edit") updates each zone that already exists in Medusa
// (`updateServiceZone`/`updateShippingOption`, both verified full-replace semantics straight from
// @medusajs/fulfillment's own module-service source), creates any brand-new zone the same way as
// before, and deletes any zone that existed but is no longer in the edited list (a Service Zone's
// delete cascades its own Options/geo-zones for free — confirmed in the ServiceZone model's own
// `.cascades()` config). `STOCK_LOCATIONS_QUERY` was extended with each zone's `shipping_options.*`
// (id, name, prices, rules) so there's enough live data to reconstruct an editable draft without an
// extra round-trip.
//
// Updated 2026-08-24 (same day, twelfth follow-up), per explicit feedback comparing this page's editor
// to Medusa Admin's real "Edit Shipping Option" dialog (screenshots supplied): that dialog has no
// per-zone Currency picker at all — Price type, Name, Shipping profile, Shipping option type,
// Fulfillment provider, and an "Enable in store" toggle, with a SEPARATE price grid keyed by whichever
// currencies the Store currently has assigned (a follow-up screenshot showed exactly this: one price
// column per Store currency, e.g. "Price EUR"/"Price CHF"/"Price USD", plus a Region-level override
// column — this app does not attempt the Region-level override, only the per-currency grid). Per
// explicit instruction ("Currencies are coming implicitely from the selected currencies in the store"):
// the single `Currency` field per zone is GONE. Each zone's Option/Return Option now carries a whole
// `OptionPrices`/`ReturnPrices` object (`{ [medusaCurrencyCode]: amountString }`), pre-seeded with a
// blank entry for every currency in `currencyOptions` (i.e. every `ngcp_currency_reference` row with
// `MedusaAssignedToStore` set — already this app's own definition of "the currencies the Store
// currently has assigned", no new lookup needed) — the admin fills in as many as apply; at least one
// must be filled for a "flat"-priced option (see serviceZoneValidationError/pricesPayload). Also added,
// matching the rest of that real dialog: a Shipping Profile picker (`ShippingProfileId`, from a
// newly-fetched `GET /admin/shipping-profiles` list — falls back to `ensureDefaultShippingProfileId`'s
// cached id if left blank, same safety net as before this existed as a picker at all), a Fulfillment
// Provider picker (`ProviderId`, from a newly-fetched `GET /admin/fulfillment-providers` list —
// `ensureManualProviderLinked` generalized to `ensureProviderLinked(providerId)` so picking a
// non-Manual provider still gets it linked to the Stock Location first), an editable Shipping-option-
// type label (`OptionTypeLabel`/`ReturnTypeLabel` — only editable while the option doesn't exist yet;
// once `OptionId`/`ReturnOptionId` is set the field is shown disabled, since Medusa's own `type`/
// `type_id` XOR shape makes safely renaming an already-created option's type ambiguous and this app
// doesn't attempt it), a Price type radio (`OptionPriceType`/`ReturnPriceType`, "flat" or "calculated"
// — "calculated" is exposed per explicit choice even though the built-in Manual provider this app
// always links doesn't support it, so a Calculated option just won't price anything until a
// calculated-capable provider exists), and an "Enable in store" toggle (`OptionEnabled`/`ReturnEnabled`
// — encoded the same way Medusa's own Return Option already was, as an explicit `enabled_in_store`
// rule, now sent for BOTH options instead of only ever being fixed `true` on the Return Option — see
// buildOptionRules).
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
const REGIONS_PATH = '/api/erp/1.0/Regions';
// `fulfillment_sets` is NOT in the default field set for a Stock Location (confirmed against Medusa
// v2.19.0 source — `defaultAdminStockLocationFields` has no such entry) so it must be requested
// explicitly to know the current Shipping/Pickup toggle state for each row below. `.service_zones.*`
// added in the seventh follow-up above, so an already-enabled row can show what its Service Zone
// currently covers (see fulfillmentServiceZonesSummary).
// `.service_zones.shipping_options.*` added 2026-08-24 (eleventh follow-up) so an already-enabled
// row's Service Zones can be loaded back into an editable draft (see zonesFromLiveServiceZones) —
// without the options/prices/rules, editing could only ever re-derive the countries, not the
// existing Option/Return Option names and prices to pre-fill the editor with.
// `.shipping_options.price_type`, `.shipping_options.type.label`, `.shipping_options.shipping_profile_id`,
// and `.shipping_options.provider_id` added 2026-08-24 (twelfth follow-up) so the editable draft can
// also pre-fill the new Price type radio, Shipping-option-type label, Shipping Profile picker, and
// Fulfillment Provider picker — see zonesFromLiveServiceZones.
// `.shipping_options.prices.price_rules.attribute`/`.value` added 2026-08-24 (thirteenth follow-up) —
// confirmed via @medusajs/medusa's own `defaultAdminShippingOptionFields` (which includes
// `*prices.price_rules` by default; this app's own narrower `fields=` list has to ask for it
// explicitly) — needed so zonesFromLiveServiceZones can tell a Region-scoped price apart from a plain
// currency price when reconstructing an editable draft (a `price_rules` entry with
// `attribute: 'region_id'` marks the former — see that function's own comment).
const STOCK_LOCATIONS_QUERY = '/admin/stock-locations?limit=1000&fields=id,name,fulfillment_sets.id,fulfillment_sets.name,fulfillment_sets.type,fulfillment_sets.service_zones.id,fulfillment_sets.service_zones.name,fulfillment_sets.service_zones.geo_zones.type,fulfillment_sets.service_zones.geo_zones.country_code,fulfillment_sets.service_zones.shipping_options.id,fulfillment_sets.service_zones.shipping_options.name,fulfillment_sets.service_zones.shipping_options.price_type,fulfillment_sets.service_zones.shipping_options.shipping_profile_id,fulfillment_sets.service_zones.shipping_options.provider_id,fulfillment_sets.service_zones.shipping_options.type.label,fulfillment_sets.service_zones.shipping_options.shipping_option_type_id,fulfillment_sets.service_zones.shipping_options.prices.currency_code,fulfillment_sets.service_zones.shipping_options.prices.amount,fulfillment_sets.service_zones.shipping_options.prices.price_rules.attribute,fulfillment_sets.service_zones.shipping_options.prices.price_rules.value,fulfillment_sets.service_zones.shipping_options.rules.attribute,fulfillment_sets.service_zones.shipping_options.rules.value';

// tcPOS's own `locations.code` column has a real DB-level CHECK constraint — confirmed against the
// live SQL Server schema dump (tcPOS Database Schema.sql, UTF-16, table `dbo.locations`):
//   ALTER TABLE [dbo].[locations] ... ADD CONSTRAINT [ck_locations_code]
//     CHECK ((NOT [code] like '%[^a-zA-Z0-9_/-]%'))
// i.e. letters, digits, underscore, slash, and hyphen only — no spaces, no other punctuation. Without
// client-side validation a Code like "TEST LOCATION" sails past this page's own checks, gets POSTed,
// and comes back as a raw EF Core `DbUpdateException` / SqlException wall of text (status 970002-
// DbCheckConstraint) instead of a readable error — this regex mirrors the constraint exactly so the
// admin gets a clear message before the round-trip.
const LOCATION_CODE_PATTERN = /^[A-Za-z0-9_/-]+$/;
const LOCATION_CODE_HINT = 'Letters, digits, "_", "/", and "-" only — no spaces (tcPOS\'s own ck_locations_code constraint).';
function locationCodeError(code) {
  if (!code) return 'Code is required.';
  if (!LOCATION_CODE_PATTERN.test(code)) return `Invalid Code "${code}" — ${LOCATION_CODE_HINT}`;
  return null;
}

function regionLabel(regions, id) {
  const it = (regions || []).find((r) => r.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

// The Alpha-2 country code for a Region's own Country field, used to seed a sensible default Service
// Zone (below) the moment "Shipping" gets ticked — a tcPOS Location always belongs to exactly one
// Region, and that Region's Country is the obvious first guess for "which countries does shipping
// from here cover". Same lookup App.jsx's own `alpha2ByNumericCode` does (region.Country is tcPOS's
// ISO-numeric code; `ngcp_country_reference.Alpha2`, already lowercase ISO 3166-1 alpha-2 — see
// CountryReferenceSeedData in Program.cs — is what Medusa's geo_zones actually want), just inlined
// here since this page fetches its own `countryReference` copy (RegionsManagerPage's own established
// pattern) rather than threading it down as a prop.
function regionCountryAlpha2(regions, countryReference, regionId) {
  const region = (regions || []).find((r) => String(r.Id) === String(regionId));
  if (!region || region.Country == null || region.Country === '') return null;
  const match = (countryReference || []).find((c) => String(Number(c.NumericCode)) === String(Number(region.Country)));
  return match?.Alpha2 || null;
}

// A tcPOS Location has no timezone field of its own (hapio_region_creation.md §6.3) — only its
// Region does, and in Windows zone-ID format ("W. Europe Standard Time"), not the IANA format Hapio's
// Location.time_zone requires ("Europe/Zurich"). This maps one to the other via WINDOWS_TZ_TO_IANA
// (constants.js). A Region's Timezone can also be unset ("Current operating system time zone" in the
// Regions manager's own dropdown) — there's no IANA equivalent for that, so this falls back to
// Europe/Zurich.
//
// AUTHORITATIVE, not just a suggestion (changed 2026-08-25, per explicit instruction: "timezone IANA
// is also not editable, it flows automatically from the region on which the location is attached to").
// Earlier this page let the admin free-type a Hapio time zone that could drift from the Region; that
// editable field is gone everywhere on this page now (create form, orphan-sync panel, edit box) — this
// function's return value IS the Hapio time zone, always, computed fresh wherever it's needed (display
// or submit) rather than stored as its own independent form value that could go stale. The other half
// of "flows automatically": if an existing Region's Timezone is later CHANGED and saved,
// RegionsManagerPage.jsx's propagateTimezoneToHapio pushes the new value to every already-linked Hapio
// Location under it — this function alone only ever computes today's correct value, it doesn't by
// itself keep a previously-created Hapio Location in sync with a Region edited afterward.
function suggestedHapioTimeZone(regions, regionId) {
  const region = (regions || []).find((r) => String(r.Id) === String(regionId));
  const windowsTz = region?.Timezone;
  if (!windowsTz) return 'Europe/Zurich';
  return WINDOWS_TZ_TO_IANA[windowsTz] || 'Europe/Zurich';
}

// Added 2026-08-27 — a real bug caught live: a Location under a Region with Country=USA and no explicit
// Timezone came out with Hapio time zone "Europe/Zurich" (suggestedHapioTimeZone's own fallback above).
// Root cause: one flat Region can only ever carry ONE Windows Timezone value, but the US (like several
// other countries — see MULTI_TIMEZONE_COUNTRY_NUMERIC_CODES's own comment in constants.js) genuinely
// spans several real time zones, so no single Region-derived value can be correct for every Location
// under it. For those countries, this Location's own Hapio time zone needs to be a real per-Location
// choice instead of always trusting the Region's derived suggestion — see resolveHapioTimeZone below and
// the "Hapio time zone" field in the create form / edit box / orphan-sync panel, which now render an
// editable combobox instead of read-only text whenever this returns true. Every other (single-timezone)
// country keeps the exact previous behavior: derived, read-only, per the "if not stay read-only" answer.
function isMultiTimezoneCountry(regions, regionId) {
  const region = (regions || []).find((r) => String(r.Id) === String(regionId));
  if (!region || region.Country == null || region.Country === '') return false;
  return MULTI_TIMEZONE_COUNTRY_NUMERIC_CODES.has(Number(region.Country));
}

// The actual value to send/display for a Location's Hapio time zone: the operator's own override for a
// multi-timezone country (when one has actually been picked), else the Region-derived suggestion exactly
// as before. Centralizes the "is this country multi-zone, and if so has an override been chosen" check
// so every call site (create, edit, orphan-sync) applies it identically.
function resolveHapioTimeZone(regions, regionId, override) {
  if (override && isMultiTimezoneCountry(regions, regionId)) return override;
  return suggestedHapioTimeZone(regions, regionId);
}

// The Medusa Stock Location's name — 2026-08-24, changed from "Code — Description" to just the tcPOS
// Description, per explicit instruction ("the description should match the tcPOS description"), then
// 2026-08-24 (same day, later) made the ONLY description field in the UI at all — per explicit
// instruction to "use only one field for both location description and [Medusa stock location
// description]" — rather than a separate editable Medusa-name field that merely defaulted to this.
// tcPOS's Description is that one field; whatever it is IS the Medusa name, full stop (kept in sync
// on Save by handleSaveEdit/handleCreate/the orphan-create flows below).
function stockLocationNameFor(location) {
  return location.Description || location.Code || `Location ${location.Id}`;
}

// Loose equality check for names/descriptions coming from two different systems — used both for
// possible-match detection (below) and for detecting tcPOS Description ↔ Medusa name drift on an
// already-linked pair (in the component, selectRow).
function normalizeForMatch(s) {
  return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// --- Medusa Stock Location "Shipping"/"Pickup" flags -----------------------------------------------
// Medusa v2 has no bare boolean for this — a location "supports shipping" (resp. "pickup") by having
// a linked fulfillment_set of type "shipping" (resp. "pickup"); the real Medusa Admin dashboard
// itself treats this as an effectively 0-or-1-per-type relationship, so we model it as two booleans
// here too. Verified against @medusajs/medusa v2.19.0 source: POST .../fulfillment-sets requires
// {name, type} (name must be globally unique across ALL fulfillment sets, not just per-location —
// hence embedding the Stock Location's own name into it, same convention the real dashboard uses);
// removing one is a real DELETE against the fulfillment set's OWN id (`/admin/fulfillment-sets/:id`,
// not a stock-locations sub-route) — there's no "unlink but keep it" operation, re-enabling later
// creates a brand-new set with a new id.
async function enableFulfillmentType(medusaCallCtx, sloc, type) {
  const label = `${sloc.name} ${type === 'pickup' ? 'pick up' : 'shipping'}`;
  return medusaCallCtx('POST', `/admin/stock-locations/${sloc.id}/fulfillment-sets`, { name: label, type });
}
async function disableFulfillmentType(medusaCallCtx, sloc, type) {
  const existing = (sloc.fulfillment_sets || []).find((fs) => fs.type === type);
  if (!existing) return { ok: true, status: 200, data: null };
  return medusaCallCtx('DELETE', `/admin/fulfillment-sets/${existing.id}`);
}

// Service Zone `name` is globally unique across the whole `service_zone` table (same DB-level unique
// index as fulfillment_set.name — confirmed against @medusajs/fulfillment v2.19.0's ServiceZone
// model) — a Stock Location can have MORE THAN ONE Service Zone per type (2026-08-24, eighth
// follow-up: "we can have more than one shipping zone -> Make it possible with the UI"). This used to
// be pre-filled with a generated default name (`defaultServiceZoneName`, embedding the Stock
// Location's own name and the fulfillment type) — REMOVED 2026-08-24 (thirteenth follow-up), per
// explicit instruction ("Zone name should not be auto filled"): `makeZone`'s `Name` now starts blank
// so the admin always types their own; `ServiceZonesEditor`'s Zone-name input shows a generic
// `e.g. {label} Zone {n}` placeholder instead, a suggestion rather than a pre-filled value.

// A brand-new zone row — the shape every "+ Add zone" click and every first-tick default produces.
// `Name` starts BLANK (2026-08-24, thirteenth follow-up — see defaultServiceZoneName's own comment
// above); `Countries` is seeded separately by the caller (regionCountryAlpha2) only for the very
// first zone of a freshly-ticked checkbox — every other zone starts blank. `priceKeys` (2026-08-24,
// thirteenth follow-up, replacing the twelfth follow-up's `currencyCodes` — see the module comment on
// "The currencies are the currencies set to the store as well as the regions (Medusa Regions) set")
// is the combined list of every Store currency code AND every Medusa Region id — each key seeds a
// BLANK price entry, so `OptionPrices`/`ReturnPrices` render one row per Store currency AND one row
// per Medusa Region straight away (see ServiceZonesEditor's per-option price TABLE), matching Medusa's
// own real price grid which offers both. A price keyed by a Medusa Region id (always `reg_...` —
// Medusa's own id-prefix convention) is a REGION-SPECIFIC override, distinct from a plain currency
// price — see pricesPayload's own comment on how the two are told apart when submitting.
// `shippingProfileId` defaults the new Shipping Profile picker (left blank/`''` falls back to
// `ensureDefaultShippingProfileId`'s cached id at submit time — see createZoneWithOptions).
// `OptionName`/`ReturnName`/`OptionPrices`/`ReturnPrices` back the Shipping (or Pickup) and Return
// Shipping Options this zone will get once it has at least one country — see createZoneWithOptions
// below (2026-08-24, ninth follow-up: "we need to add as well the Shipping Option and the Return
// Option" — then, immediately, "and for pickup Pickup options and return options"; Medusa's Shipping
// Option model has no fulfillment-type-specific shape at all, so the exact same option-creation code
// serves both — only the default label text below differs).
// A single Shipping/Return Option row within a zone's `Options` array (2026-08-24, fourteenth
// follow-up, replacing the previous fixed "exactly one Option + exactly one Return Option" shape —
// per explicit instruction: "make sure that multiple shipping options and return options are
// possible under one shipping zone. Same for Pickup." Medusa itself places no limit on how many
// Shipping Options a Service Zone can have, and a "Return Option" is just a normal one with an
// `is_return` rule (see buildOptionRules) — `IsReturn` here is this app's own equivalent of that
// rule, carried on the option object itself so `Options` can hold BOTH kinds mixed together and
// `ServiceZonesEditor` can still group them into two visual lists.
function makeOption(kind, isReturn, index, priceKeys) {
  const blankPrices = Object.fromEntries((priceKeys || []).map((k) => [k, '']));
  return {
    OptionId: null,
    // See newOptionKey's own comment (2026-08-24, fifteenth follow-up) — the stable key
    // ServiceZonesEditor's collapse/expand state keys off before this option ever gets a real OptionId.
    _key: newOptionKey(),
    Name: isReturn ? (index === 0 ? 'Return' : `Return ${index + 1}`) : (index === 0 ? `Standard ${kind}` : `${kind} ${index + 1}`),
    // `TypeId` (2026-08-24, fourteenth follow-up) references an EXISTING `shipping_option_type` (see
    // the `shippingOptionTypes` fetch's own comment) — null/'' means no type picked yet, in which case
    // ServiceZonesEditor's "Create Shipping Option Type" panel (sixteenth follow-up) must be used to
    // create and pick one before this option can be saved (see serviceZoneValidationError).
    TypeId: null,
    PriceType: 'flat',
    Prices: { ...blankPrices },
    Enabled: true,
    IsReturn: isReturn,
  };
}
function makeZone(medusaName, type, index, priceKeys, shippingProfileId) {
  const kind = type === 'pickup' ? 'Pickup' : 'Shipping';
  return {
    Name: '',
    Countries: [],
    ShippingProfileId: shippingProfileId || '',
    ProviderId: MANUAL_PROVIDER_ID,
    // Every brand-new zone still starts with exactly one Option + one Return Option (same default a
    // fresh zone always had before this follow-up) — the admin can now add more of either kind, or
    // remove down to zero, via ServiceZonesEditor's own "+ Add option"/"+ Add return option" buttons.
    Options: [makeOption(kind, false, 0, priceKeys), makeOption(kind, true, 0, priceKeys)],
  };
}

// Every {key: amountString} entry that actually has a value typed in — an untouched row (blank, per
// makeZone's seeding above) is simply not sent to Medusa at all, rather than as a forced 0 amount, so
// a zone only ever prices the currencies/Regions the admin actually cared about.
function filledPriceEntries(pricesObj) {
  return Object.entries(pricesObj || {}).filter(([, v]) => v !== '' && v != null);
}
function validPriceValue(v) {
  return v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0;
}
// A price row's key is EITHER a Medusa currency code (e.g. "eur") or a Medusa Region id (always
// "reg_..." — Medusa's own id-prefix convention, used the same way elsewhere in this app to recognize
// e.g. `sloc_...` Stock Location ids) — this is how ServiceZonesEditor's two price tables and
// pricesPayload below tell a currency row from a Region row apart without needing a second field.
function isRegionPriceKey(key) {
  return String(key || '').startsWith('reg_');
}
// `{currency_code, amount}[]` / `{region_id, amount}[]` payload for POST /admin/shipping-options /
// POST .../shipping-options/:id — verified directly against @medusajs/medusa v2.19.0's own
// `CreateAdminShippingOptionsPrice`/`UpdateAdminShippingOptionsPrice` zod schemas (both accept EITHER
// shape in the same `prices` array) and confirmed end-to-end in @medusajs/core-flows's own
// `setShippingOptionsPricesStep` source: a `{region_id, amount}` entry is resolved to that Region's
// own currency and stored as a Price with a `region_id`-attribute `PriceRule` — i.e. Medusa itself
// treats a Region price as "this currency, but ONLY when checkout is happening in this specific
// Region" (an override), not a wholly separate pricing axis from currency.
function pricesPayload(pricesObj) {
  return filledPriceEntries(pricesObj).map(([key, v]) => (
    isRegionPriceKey(key)
      ? { region_id: key, amount: Number(v) || 0 }
      : { currency_code: key, amount: Number(v) || 0 }
  ));
}

// A stable client-side identifier for a brand-new option row that has no `OptionId` yet (Medusa hasn't
// assigned one) — 2026-08-24, fifteenth follow-up ("make sure to collapse each of them"):
// `ServiceZonesEditor` needs SOME stable key per option to remember which ones are expanded/collapsed
// across re-renders (an array index isn't stable — adding/removing a sibling option shifts every index
// after it, which would silently expand/collapse the wrong row). Every option object carries either its
// real `OptionId` (once it exists in Medusa) or this synthetic `_key` (set once, at creation, and
// preserved by every `{...opt, ...patch}` spread thereafter) — `optionBlock` below keys off
// `opt.OptionId || opt._key`, always exactly one of which is present.
let nextOptionKeySeq = 1;
function newOptionKey() {
  return `optkey-${nextOptionKeySeq++}`;
}

// One-line, human-readable summary of a flat-priced option's filled-in prices — e.g. "EUR 12.00, CHF
// 10.00" or "Region: Europe 9.50" — used by ServiceZonesEditor's COLLAPSED option header (2026-08-24,
// fifteenth follow-up: "as they can be multiple, make sure to collapse each of them (with a clear line
// that can be understood)") so the admin can tell what's already configured without opening every one.
function summarizeOptionPrices(prices, currencyOptions, medusaRegionOptions) {
  const filled = filledPriceEntries(prices);
  if (!filled.length) return 'no price set';
  return filled.map(([key, v]) => {
    if (isRegionPriceKey(key)) {
      const region = medusaRegionOptions.find(([id]) => id === key);
      return `Region: ${region ? region[1] : key} ${v}`;
    }
    return `${key.toUpperCase()} ${v}`;
  }).join(', ');
}

// Enabling a fulfillment type is only actually useful once at least one of its Service Zones covers at
// least one country AND has a valid price set up for its Shipping/Return options — Medusa itself
// enforces nothing here (a zone-less, country-less, or option-less fulfillment set is all perfectly
// valid data, just useless at checkout), so this page enforces it client-side instead of letting an
// admin tick the box, click through, and end up with something that silently doesn't work. A zone with
// zero countries picked is otherwise allowed to exist in the UI (an admin mid-way through filling in a
// second zone shouldn't be blocked by the first one still being empty) and is simply skipped when
// actually creating anything (see createZoneWithOptions's `usableZones` filter) — but every zone that
// DOES have a country must also have a Name, and valid, non-negative prices/names for both options
// (unless the option's Price type is "calculated", which needs none), or Medusa's own
// `POST /admin/shipping-options` would reject it anyway (a "flat" option's `prices` is a required,
// non-empty array).
function serviceZoneValidationError(zones, label) {
  // An existing zone being edited (has ServiceZoneId — see zonesFromLiveServiceZones) is validated
  // even with zero countries, since enableFulfillmentWithZone always sends its Option/Return Option
  // updates regardless of country count (clearing a zone down to no countries is a legitimate edit,
  // not something silently skipped) — only a BRAND-NEW zone needs a country before its fields matter.
  const usable = (zones || []).filter((z) => z.ServiceZoneId || (z.Countries || []).length > 0);
  if (!usable.length) {
    return `${label} needs at least one Service Zone with at least one country — add a country to one of the zones below.`;
  }
  for (const z of usable) {
    // 2026-08-24, thirteenth follow-up: Zone name is no longer auto-filled (see makeZone's own
    // comment), so it now needs an explicit non-empty check here — previously this was implicitly
    // always true since every zone started with a generated default.
    if (!z.Name?.trim()) return `Enter a zone name for the ${label} zone (it's no longer auto-filled).`;
    // 2026-08-24, fourteenth follow-up: `Options` is now a variable-length array (mixing regular and
    // Return Options, told apart by `IsReturn` — see makeOption's own comment) instead of exactly one
    // fixed Option + one fixed Return Option, so both "is there anything to save at all" and each
    // option's own field checks are now loops instead of two hardcoded checks.
    const options = z.Options || [];
    if (!options.length) return `Add at least one ${label} option (or Return option) for the "${z.Name}" zone.`;
    for (const opt of options) {
      const kind = opt.IsReturn ? 'Return' : label;
      if (!opt.Name?.trim()) return `Enter a ${kind} option name for the "${z.Name}" zone.`;
      // 2026-08-24, sixteenth follow-up: a `TypeId` is now REQUIRED before save — the old fallback
      // that silently created a "Standard"/"Return"-labeled type from a stale `TypeLabel` field is
      // gone (see newOptionArgs's own comment). Twentieth follow-up removed the ability to create a new
      // type from this file at all, so the message below now points to "Manage Shipping" instead of
      // implying it can be done in-place here.
      if (!opt.TypeId) return `Pick a Shipping option type for the ${kind} option "${opt.Name}" in the "${z.Name}" zone (create one from the "Manage Shipping" tab first if it doesn't exist yet).`;
      if (opt.PriceType === 'flat') {
        const filled = filledPriceEntries(opt.Prices);
        if (!filled.length) return `Enter at least one ${kind} option price (in one of the Store's currencies or Regions) for the "${z.Name}" zone.`;
        for (const [key, v] of filled) if (!validPriceValue(v)) return `Enter a valid (non-negative) ${kind} option price (${isRegionPriceKey(key) ? 'Region row' : key.toUpperCase()}) in the "${z.Name}" zone.`;
      }
    }
  }
  return null;
}

// Creates a Service Zone on an existing Fulfillment Set — verified against @medusajs/medusa v2.19.0 /
// @medusajs/fulfillment v2.19.0 published npm source (GitHub itself was blocked by robots.txt, so the
// actual shipped dist source was read instead — same code, just compiled): `POST
// /admin/fulfillment-sets/:id/service-zones` with `{ name, geo_zones }`, where a country-level geo
// zone is `{ type: "country", country_code }` — `country_code` is lower-case ISO 3166-1 alpha-2, which
// is exactly what this app's own `ngcp_country_reference.Alpha2` already stores (see
// CountryReferenceSeedData in Program.cs), so no case-conversion is needed here. (province/city/zip
// geo zones take extra fields Medusa also supports, but this app only ever offers whole-country zones
// — a tcPOS Location maps to a Region, which maps to a Country, not to a sub-national area.)
async function createServiceZone(medusaCallCtx, fulfillmentSetId, name, countryCodes) {
  const geo_zones = (countryCodes || []).filter(Boolean).map((country_code) => ({ type: 'country', country_code }));
  return medusaCallCtx('POST', `/admin/fulfillment-sets/${fulfillmentSetId}/service-zones`, { name, geo_zones });
}

// Update — same endpoint shape as create, one level deeper (`/service-zones/:zone_id`). Verified
// directly against @medusajs/fulfillment v2.19.0's own `updateServiceZones_` source: passing
// `geo_zones` REPLACES the zone's whole set — any existing geo zone not present in the new array (by
// id) gets deleted, any entry with no `id` gets created fresh. Since this app never tracks individual
// geo-zone ids (only which countries are currently selected), sending the whole desired country list
// with no ids each time is exactly the right shape — it's a full "make it match this" replace, not a
// diff the caller has to compute by hand.
async function updateServiceZone(medusaCallCtx, fulfillmentSetId, zoneId, name, countryCodes) {
  const geo_zones = (countryCodes || []).filter(Boolean).map((country_code) => ({ type: 'country', country_code }));
  return medusaCallCtx('POST', `/admin/fulfillment-sets/${fulfillmentSetId}/service-zones/${zoneId}`, { name, geo_zones });
}

// Deleting a Service Zone cascades to its geo zones AND its Shipping/Return Options for free
// (confirmed directly in @medusajs/fulfillment's own ServiceZone model: `.cascades({ delete:
// ["geo_zones", "shipping_options"] })`) — so removing a zone the admin deleted from the editor is
// just this one call, nothing extra to clean up on the Options side.
async function deleteServiceZone(medusaCallCtx, fulfillmentSetId, zoneId) {
  return medusaCallCtx('DELETE', `/admin/fulfillment-sets/${fulfillmentSetId}/service-zones/${zoneId}`);
}

// --- Shipping/Return Options ------------------------------------------------------------------------
// Verified against real @medusajs/medusa / @medusajs/fulfillment / @medusajs/core-flows v2.19.0 source
// (subagent research, same "read the actual shipped dist source" approach as everything else in this
// file): `POST /admin/shipping-options` requires `name`, `service_zone_id`, `shipping_profile_id`,
// `provider_id`, `price_type` ("flat" or "calculated" — "calculated" needs a provider that supports it,
// which the built-in manual provider doesn't, but the choice is exposed anyway per explicit request —
// see the twelfth-follow-up module comment up top), `type: {label, code}`, and `prices` (at least one
// `{currency_code, amount}` entry for a "flat" option; empty/omitted for "calculated"). There is NO
// `is_return` field anywhere in the model — a "Return Option" is just a normal Shipping Option on the
// same service zone, distinguished purely by two `rules` entries (`is_return`/`enabled_in_store`) —
// verbatim from Medusa's own admin dashboard's return-option form, except this app now sets
// `enabled_in_store` from the admin's own "Enable in store" toggle instead of always `"true"` — see
// buildOptionRules. `AdminUpdateShippingOption`'s own zod schema (verified the same way) additionally
// confirms `provider_id`/`shipping_profile_id`/`price_type`/`rules` are all independently UPDATABLE
// after creation, not just at creation time — which is what makes the Fulfillment Provider picker,
// Shipping Profile picker, Price type radio, and Enable-in-store toggle all editable on an
// already-existing option, not just a brand-new one (see updateShippingOption). Before ANY option can
// be created, two prerequisites must exist: (1) at least one Shipping Profile (Medusa's core module
// doesn't auto-seed one — only create-medusa-app's separate demo-data script does — see
// ensureDefaultShippingProfileId, used as a fallback when the zone's own Shipping Profile picker is
// left blank), and (2) whichever Fulfillment Provider the zone picked must be explicitly LINKED to the
// Stock Location (`POST /admin/stock-locations/:id/fulfillment-providers`) — Medusa's own
// validateFulfillmentProvidersStep throws "NOT_ALLOWED" otherwise, even though the provider exists
// globally (see ensureProviderLinked, generalized from the old manual-only ensureManualProviderLinked
// now that the Fulfillment Provider picker lets the admin choose a different one). Both are ensured
// lazily/idempotently, once per call.
const MANUAL_PROVIDER_ID = 'manual_manual';

// Cached at module scope (not component state) since it's a fact about the whole Medusa install, not
// this page's session — once found/created it never needs to change, and every Stock Location shares
// the same one. Deliberately simple ("the first Shipping Profile that exists, or a freshly-created
// 'Default Shipping Profile' if none do") — used as the fallback for any zone whose own Shipping
// Profile picker (component-level `shippingProfileOptions`, fetched fresh from Medusa) was left blank.
let cachedShippingProfileId = null;
async function ensureDefaultShippingProfileId(medusaCallCtx) {
  if (cachedShippingProfileId) return { ok: true, id: cachedShippingProfileId };
  const list = await medusaCallCtx('GET', '/admin/shipping-profiles?limit=1');
  const existing = list.data?.shipping_profiles?.[0];
  if (list.ok && existing?.id) { cachedShippingProfileId = existing.id; return { ok: true, id: existing.id }; }
  const created = await medusaCallCtx('POST', '/admin/shipping-profiles', { name: 'Default Shipping Profile', type: 'default' });
  if (created.ok && created.data?.shipping_profile?.id) {
    cachedShippingProfileId = created.data.shipping_profile.id;
    return { ok: true, id: cachedShippingProfileId };
  }
  return { ok: false, status: created.status, data: created.data };
}

// A Stock Location must have a Fulfillment Provider explicitly linked before a Shipping Option on one
// of its zones can reference it (see the module comment above) — `fulfillment_providers` isn't in
// Medusa's default Stock Location field set either, so it has to be requested explicitly to check
// what's already linked before deciding whether the POST below is even needed. Generalized 2026-08-24
// (twelfth follow-up) from the old hardcoded-to-Manual `ensureManualProviderLinked`, now that the new
// Fulfillment Provider picker lets a zone choose a provider other than Manual.
async function ensureProviderLinked(medusaCallCtx, stockLocationId, providerId) {
  const check = await medusaCallCtx('GET', `/admin/stock-locations/${stockLocationId}?fields=id,*fulfillment_providers`);
  const providers = check.data?.stock_location?.fulfillment_providers || [];
  if (providers.some((p) => p.id === providerId)) return { ok: true, status: 200, data: null };
  return medusaCallCtx('POST', `/admin/stock-locations/${stockLocationId}/fulfillment-providers`, { add: [providerId] });
}

// `primaryOptionType`, which used to supply a "Shipping"/"Pickup" fallback label for an old
// inline-type-creation path, was removed with that path (2026-08-24, sixteenth follow-up — see
// newOptionArgs's own comment) since a real `TypeId` is now always required before save. Creating a new
// Shipping Option Type at all (`createShippingOptionType`/`slugifyTypeCode`, plus the "Create Shipping
// Option Type" panel) was moved OUT of this file entirely (2026-08-24, twentieth follow-up, explicit
// instruction: "Please only create the shipping option type in that tab") and now lives only in
// MedusaShippingTab.jsx ("Manage Shipping") — this file's Shipping-option-type picker below only ever
// lists existing types now; see its own comment for where to point an admin who needs a new one.
// Verbatim from Medusa's own admin dashboard's create-shipping-options-form.tsx — the `is_return` rule,
// not a boolean field, is what makes an option a "return" option (see the module comment above).
// `enabled_in_store` used to be hardcoded `"true"` on the Return Option only; 2026-08-24 (twelfth
// follow-up) it's now driven by the admin's own "Enable in store" toggle for BOTH options, via
// buildOptionRules below.
function buildOptionRules(isReturn, enabled) {
  const rules = [];
  if (isReturn) rules.push({ attribute: 'is_return', operator: 'eq', value: 'true' });
  rules.push({ attribute: 'enabled_in_store', operator: 'eq', value: enabled ? 'true' : 'false' });
  return rules;
}

// `type`/`typeId` are a strict XOR, matching `AdminCreateShippingOption`'s own zod `.refine` (verified
// directly in @medusajs/medusa v2.19.0's `api/admin/shipping-options/validators.js`) — pass exactly
// one: `typeId` to reuse an EXISTING `shipping_option_type` (see the `shippingOptionTypes` fetch's own
// comment, 2026-08-24 fourteenth follow-up), or `type: {label, code}` to create/reuse one inline by
// name, same as before that follow-up.
async function createShippingOption(medusaCallCtx, { serviceZoneId, shippingProfileId, providerId, name, type, typeId, priceType, prices, rules }) {
  return medusaCallCtx('POST', '/admin/shipping-options', {
    name,
    service_zone_id: serviceZoneId,
    shipping_profile_id: shippingProfileId,
    provider_id: providerId,
    price_type: priceType || 'flat',
    ...(typeId ? { type_id: typeId } : { type }),
    prices: prices || [],
    ...(rules ? { rules } : {}),
  });
}

// Update — `POST /admin/shipping-options/:id`, verified against @medusajs/medusa v2.19.0's own
// `AdminUpdateShippingOption` zod schema and the `updateShippingOptionsWorkflow`'s own doc comment.
// `prices` (when provided) REPLACES the option's existing flat-rate prices (matching `id` updates, no
// `id` creates, an existing price whose id isn't included gets deleted) — this app never tracks
// individual price-row ids, so sending the whole current `pricesPayload(...)` each time is exactly the
// right "make it match this" shape, same as updateServiceZone's own geo_zones replace. `rules` (when
// provided) similarly replaces the option's rules wholesale — this app always recomputes the FULL rule
// set via buildOptionRules (including `is_return` for a Return Option) before calling this, so a
// Return Option's identity is never at risk of being dropped by an edit. `shippingProfileId`/
// `providerId`/`priceType` are only included in the body when truthy, so a caller that has nothing new
// to say about one of them can simply omit it (per that same schema, an omitted field is left
// unchanged) rather than having to look up and resend the current value just to avoid clearing it.
async function updateShippingOption(medusaCallCtx, optionId, { name, shippingProfileId, providerId, priceType, prices, rules }) {
  const body = { name };
  if (shippingProfileId) body.shipping_profile_id = shippingProfileId;
  if (providerId) body.provider_id = providerId;
  if (priceType) body.price_type = priceType;
  if (prices) body.prices = prices;
  if (rules) body.rules = rules;
  return medusaCallCtx('POST', `/admin/shipping-options/${optionId}`, body);
}

// `DELETE /admin/shipping-options/:id` — verified directly against @medusajs/medusa v2.19.0's own
// route source (`api/admin/shipping-options/[id]/route.js`'s exported `DELETE`, which runs
// `deleteShippingOptionsWorkflow`) — a standard admin CRUD route, same shape as deleteServiceZone
// above. Used by updateZoneWithOptions below (2026-08-24, fourteenth follow-up) when the admin
// removes an option from an already-saved zone's `Options` array.
async function deleteShippingOption(medusaCallCtx, optionId) {
  return medusaCallCtx('DELETE', `/admin/shipping-options/${optionId}`);
}

// Builds one createShippingOption(...) call's args for a given option row — shared by
// createZoneWithOptions and updateZoneWithOptions's own "create the ones with no OptionId yet"
// branch (2026-08-24, fourteenth follow-up: `zone.Options` can now mix any number of regular and
// Return options — see makeOption's own comment — so both call sites loop over the same array
// instead of having one hardcoded "primary" and one hardcoded "return" call each).
function newOptionArgs(type, serviceZoneId, effectiveProfileId, zone, opt) {
  // 2026-08-24 (sixteenth follow-up): used to fall back to an inline `type: {label, code}` built from
  // a free-text `TypeLabel` field when `TypeId` wasn't set — silently created a "Standard"/"Return"
  // typed option if the admin never finished picking a real type, with no warning.
  // `serviceZoneValidationError` below now requires `TypeId` before a save is even attempted, so this
  // always sends a real `type_id` and never needs an inline-`type` XOR branch. Twentieth follow-up
  // ("Please only create the shipping option type in that tab") removed this file's own ability to
  // create a new type at all — that flow now lives only in MedusaShippingTab.jsx ("Manage Shipping").
  return {
    serviceZoneId, shippingProfileId: effectiveProfileId, providerId: zone.ProviderId || MANUAL_PROVIDER_ID,
    name: opt.Name,
    typeId: opt.TypeId,
    priceType: opt.PriceType, prices: pricesPayload(opt.Prices),
    rules: buildOptionRules(opt.IsReturn, opt.Enabled !== false),
  };
}

// Creates one zone plus every option in its `Options` array (any mix of regular/Return — see
// makeOption's own comment), in order — the fulfillment set must already exist (fulfillmentSetId).
// `shippingProfileId` is the module-wide fallback (from ensureDefaultShippingProfileId, resolved once
// by enableFulfillmentWithZone) used only when the zone's own `ShippingProfileId` picker was left
// blank — `zone.ShippingProfileId || shippingProfileId`. Stops at the first failing step; whichever
// stage failed is reported back so the caller can tell the admin exactly how far it got (the zone
// itself, and any options before the failing one, may already have been created — Medusa has no
// "create zone + options atomically" endpoint, so a partial result is a real possibility, not just
// defensive code).
async function createZoneWithOptions(medusaCallCtx, { fulfillmentSetId, stockLocationId, type, zone, shippingProfileId }) {
  const zoneResult = await createServiceZone(medusaCallCtx, fulfillmentSetId, zone.Name, zone.Countries);
  if (!zoneResult.ok) return { ok: false, stage: 'zone', status: zoneResult.status, data: zoneResult.data };
  // The create-service-zone response is the WHOLE updated fulfillment_set, with `service_zones`
  // populated by default (confirmed: Medusa's query-config defaults include `*service_zones` on this
  // route) — find the one we just created by name, which is safe because Service Zone names are
  // globally unique (same as fulfillment_set.name — a duplicate would have 422'd above already).
  const serviceZoneId = (zoneResult.data?.fulfillment_set?.service_zones || []).find((z) => z.name === zone.Name)?.id;
  if (!serviceZoneId) return { ok: false, stage: 'zone-id-missing', status: zoneResult.status, data: zoneResult.data };

  const effectiveProfileId = zone.ShippingProfileId || shippingProfileId;
  const providerLink = await ensureProviderLinked(medusaCallCtx, stockLocationId, zone.ProviderId || MANUAL_PROVIDER_ID);
  if (!providerLink.ok) return { ok: false, stage: 'provider-link', status: providerLink.status, data: providerLink.data };

  for (const opt of zone.Options || []) {
    const r = await createShippingOption(medusaCallCtx, newOptionArgs(type, serviceZoneId, effectiveProfileId, zone, opt));
    if (!r.ok) return { ok: false, stage: opt.IsReturn ? 'return-option' : 'option', status: r.status, data: r.data };
  }
  return { ok: true };
}

// Updates an EXISTING zone (found via `zone.ServiceZoneId`, set only by zonesFromLiveServiceZones
// below) — the counterpart to createZoneWithOptions above, for editing a Service Zone after it's
// already been set up rather than creating one from scratch. Same per-stage short-circuit shape.
// 2026-08-24, fourteenth follow-up: `zone.Options` can now be any length, mixing regular and Return
// options (see makeOption's own comment) rather than exactly one of each, so this now: (1) DELETES any
// live option (from `existingOptions`, the matching live zone's own current `.shipping_options` —
// passed in by enableFulfillmentWithZone below) whose id is no longer present in `zone.Options` at all
// (the admin clicked "Remove this option"), THEN (2) loops `zone.Options`, updating each that already
// has an `OptionId` and creating each that doesn't (a zone that predates this app, or was hand-edited
// in Medusa Admin, may have options this app didn't create — those still update fine by id). The
// Shipping-option-type Label is deliberately NOT sent on an update for an already-existing option (see
// the twelfth-follow-up module comment: Medusa's `type`/`type_id` XOR shape makes safely renaming an
// already-created option's type ambiguous, and the editor itself disables that field once `OptionId`
// is set, so there's nothing new to send) — newOptionArgs is only used for the CREATE branch here.
async function updateZoneWithOptions(medusaCallCtx, { fulfillmentSetId, stockLocationId, type, zone, shippingProfileId, existingOptions }) {
  const zoneResult = await updateServiceZone(medusaCallCtx, fulfillmentSetId, zone.ServiceZoneId, zone.Name, zone.Countries);
  if (!zoneResult.ok) return { ok: false, stage: 'zone', status: zoneResult.status, data: zoneResult.data };

  const effectiveProfileId = zone.ShippingProfileId || shippingProfileId;
  const providerLink = await ensureProviderLinked(medusaCallCtx, stockLocationId, zone.ProviderId || MANUAL_PROVIDER_ID);
  if (!providerLink.ok) return { ok: false, stage: 'provider-link', status: providerLink.status, data: providerLink.data };

  const keptOptionIds = new Set((zone.Options || []).filter((o) => o.OptionId).map((o) => o.OptionId));
  const optionIdsToDelete = (existingOptions || []).map((o) => o.id).filter((id) => !keptOptionIds.has(id));
  for (const optionId of optionIdsToDelete) {
    const r = await deleteShippingOption(medusaCallCtx, optionId);
    if (!r.ok) return { ok: false, stage: 'option-delete', status: r.status, data: r.data };
  }

  for (const opt of zone.Options || []) {
    if (opt.OptionId) {
      const r = await updateShippingOption(medusaCallCtx, opt.OptionId, {
        name: opt.Name, shippingProfileId: effectiveProfileId, providerId: zone.ProviderId,
        priceType: opt.PriceType, prices: pricesPayload(opt.Prices),
        rules: buildOptionRules(opt.IsReturn, opt.Enabled !== false),
      });
      if (!r.ok) return { ok: false, stage: opt.IsReturn ? 'return-option' : 'option', status: r.status, data: r.data };
    } else {
      const r = await createShippingOption(medusaCallCtx, newOptionArgs(type, zone.ServiceZoneId, effectiveProfileId, zone, opt));
      if (!r.ok) return { ok: false, stage: opt.IsReturn ? 'return-option' : 'option', status: r.status, data: r.data };
    }
  }
  return { ok: true };
}

// Reverse of makeZone — turns a live Service Zone (as fetched by STOCK_LOCATIONS_QUERY, complete with
// its geo_zones and shipping_options) back into this app's editable zone shape, so an already-enabled
// row's zones can be loaded into ServiceZonesEditor for editing rather than only ever being created
// fresh. `ServiceZoneId`/`OptionId` are the "this already exists in Medusa" markers
// enableFulfillmentWithZone/updateZoneWithOptions use to decide update vs create (resp. which live
// options to delete) per zone (see their own comments) — a zone/option built by makeZone/makeOption
// for a brand-new row never has these, so the two shapes are safely distinguishable by their mere
// presence. A Return Option is identified the same way buildOptionRules marks one (an `is_return`
// rule) — never by name, since the admin is free to rename it to anything. 2026-08-24, fourteenth
// follow-up ("make sure that multiple shipping options and return options are possible under one
// shipping zone"): this now maps EVERY live `shipping_options` entry into `Options` (tagged
// `IsReturn` per its own rules), not just the first primary + first return — see makeOption's own
// comment on why `Options` can freely mix any number of both kinds. `priceKeys` (2026-08-24, twelfth
// follow-up as `currencyCodes`, widened in the thirteenth follow-up to include Medusa Region ids too)
// seeds a blank price entry for every currency the Store currently has assigned AND every Medusa
// Region, THEN overlays each option's actual live prices on top — same as makeZone's own seeding — so
// editing a zone shows a row for every current Store currency/Region, not just the ones it happens to
// already have a price in. A live price is a Region-specific override (as opposed to a plain currency
// price) when one of its `price_rules` has `attribute === 'region_id'` — confirmed directly in
// @medusajs/pricing v2.19.0's own `PriceRule` model source and in @medusajs/core-flows's
// `setShippingOptionsPricesStep`, which is exactly how a `{region_id, amount}` entry sent on
// create/update gets persisted (see pricesPayload's own comment) — so reading it back means keying
// that price by the Region id from its `price_rules` entry instead of its `currency_code` (Medusa
// always still fills in `currency_code` too, derived from the Region's own currency, but that's not
// the key this app's price map uses for a Region row).
function zonesFromLiveServiceZones(serviceZones, priceKeys) {
  const blankPrices = Object.fromEntries((priceKeys || []).map((k) => [k, '']));
  function priceKeyFor(p) {
    const regionRule = (p.price_rules || []).find((r) => r.attribute === 'region_id');
    return regionRule ? regionRule.value : p.currency_code;
  }
  function pricesToObject(opt) {
    const obj = { ...blankPrices };
    for (const p of opt?.prices || []) obj[priceKeyFor(p)] = String(p.amount);
    return obj;
  }
  // 2026-08-24 (seventeenth follow-up — reported via screenshot: a real "Express" Shipping option was
  // showing up under "Return options"). Bug: this used to check only whether an `is_return` rule
  // EXISTED, not its `value` — but Medusa's own admin dashboard's create-shipping-options-form.tsx
  // always sends an explicit `is_return` rule on every option it creates, `value: "true"` OR `"false"`
  // (never omitted) — see its own `rules: [{value: isReturn ? "true" : "false", attribute: "is_return",
  // ...}, ...]`. So ANY option created via Medusa's real admin (or anything else following that same
  // pattern) that is NOT a return option still carries an `is_return` rule, just with value `"false"` —
  // which this function was wrongly treating as return-flagged purely because the rule was present.
  // This app's OWN `buildOptionRules` only ever pushes the rule when `isReturn` is true (never an
  // explicit `"false"` one) — a narrower convention than Medusa's own — so this bug was invisible for
  // options created entirely through this tool, only surfacing for options created via Medusa Admin
  // directly (or already existing before this tool touched a Location).
  function isReturnOption(opt) {
    return (opt?.rules || []).some((r) => r.attribute === 'is_return' && r.value === 'true');
  }
  function enabledFromRules(opt) {
    const rule = (opt?.rules || []).find((r) => r.attribute === 'enabled_in_store');
    return rule ? rule.value === 'true' : true;
  }
  return (serviceZones || []).map((z) => {
    const liveOptions = z.shipping_options || [];
    const options = liveOptions.map((opt) => ({
      OptionId: opt.id,
      Name: opt.name || (isReturnOption(opt) ? 'Return' : 'Standard'),
      TypeId: opt.shipping_option_type_id || null,
      PriceType: opt.price_type || 'flat',
      Prices: pricesToObject(opt),
      Enabled: enabledFromRules(opt),
      IsReturn: isReturnOption(opt),
    }));
    // Shipping Profile/Fulfillment Provider are zone-level fields in this app's own editor (Medusa
    // itself sets them per-option, but every option this app ever creates on a zone shares the same
    // pair — see createZoneWithOptions/updateZoneWithOptions) — read from whichever live option has
    // one set, not just the first, in case a hand-edited option left an earlier one blank.
    const withProfile = liveOptions.find((o) => o.shipping_profile_id);
    const withProvider = liveOptions.find((o) => o.provider_id);
    return {
      ServiceZoneId: z.id,
      Name: z.name,
      Countries: (z.geo_zones || []).filter((g) => g.type === 'country').map((g) => g.country_code),
      ShippingProfileId: withProfile?.shipping_profile_id || '',
      ProviderId: withProvider?.provider_id || MANUAL_PROVIDER_ID,
      Options: options,
    };
  });
}

// Enabling a fulfillment type (shipping OR pickup) also needs at least one Service Zone — with its
// Shipping/Return Options — to actually be usable at checkout, so this wraps enableFulfillmentType(type)
// with the rest of the setup. The fulfillment-sets create response's own shape for the new
// fulfillment_set's id isn't something to trust blindly here (fulfillment_sets isn't in Medusa's
// default Stock Location field set at all — see STOCK_LOCATIONS_QUERY's own comment — and it's not
// documented whether this particular sub-route echoes it back either way) — same "authoritative
// refresh over trusting the create response" approach this page already uses elsewhere (see
// handleCreate's own comment on tcPOS Id recovery) — so this re-fetches the one Stock Location with
// fulfillment_sets explicitly requested to get the real id, but ONLY when the type isn't already
// enabled — an already-enabled type already has its real fulfillment_set (with `.service_zones`
// fully populated by STOCK_LOCATIONS_QUERY) sitting right there on `sloc` itself, no re-fetch needed.
//
// This function now does double duty (2026-08-24, eleventh follow-up, per explicit instruction —
// "Editing the Shipping zone is not possible from the editing pane" — this used to be create-only):
// it's both "first-time enable" (type not yet on `sloc.fulfillment_sets`) AND "edit an already-enabled
// type's zones" (type already there, with its own existing `service_zones`). `zones` may contain a mix
// of BRAND-NEW zones (from makeZone — no `ServiceZoneId`) and EXISTING ones being edited (from
// zonesFromLiveServiceZones — carries `ServiceZoneId`/`OptionId`/`ReturnOptionId`) — each existing zone
// gets updateZoneWithOptions, each new one gets createZoneWithOptions (unchanged from before), and any
// zone that existed on `sloc` for this type but is no longer present in `zones` at all (the admin
// clicked "Remove this zone" on it) gets deleted outright — deleting a Service Zone cascades its own
// Shipping/Return Options and geo zones for free (see deleteServiceZone's own comment). A brand-new
// zone with zero countries is silently skipped, same as before; an EXISTING zone is always processed
// even with zero countries (clearing a zone down to no countries is itself a legitimate edit, not
// something to silently ignore).
async function enableFulfillmentWithZone(medusaCallCtx, sloc, type, zones) {
  const alreadyEnabled = (sloc.fulfillment_sets || []).some((fs) => fs.type === type);
  let fset;
  if (alreadyEnabled) {
    fset = (sloc.fulfillment_sets || []).find((fs) => fs.type === type);
  } else {
    const fsResult = await enableFulfillmentType(medusaCallCtx, sloc, type);
    if (!fsResult.ok) return { ok: false, status: fsResult.status, data: fsResult.data, stage: 'fulfillment-set' };
    const refetch = await medusaCallCtx(
      'GET',
      `/admin/stock-locations/${sloc.id}?fields=id,name,fulfillment_sets.id,fulfillment_sets.name,fulfillment_sets.type`
    );
    fset = (refetch.data?.stock_location?.fulfillment_sets || []).find((fs) => fs.type === type);
    if (!fset?.id) return { ok: false, status: refetch.status, data: refetch.data, stage: 'refetch' };
  }
  const existingZones = fset.service_zones || [];
  const keptZoneIds = new Set((zones || []).filter((z) => z.ServiceZoneId).map((z) => z.ServiceZoneId));
  const zoneIdsToDelete = existingZones.map((z) => z.id).filter((id) => !keptZoneIds.has(id));
  // A zone already in Medusa (has ServiceZoneId) is always processed, even with zero countries — see
  // module comment above. A brand-new zone only gets created once it has at least one country.
  const usableZones = (zones || []).filter((z) => z.ServiceZoneId || (z.Countries || []).length > 0);
  if (!usableZones.length && !zoneIdsToDelete.length) return { ok: true, status: 200, data: null, stage: 'skipped-no-countries' };
  const profileResult = await ensureDefaultShippingProfileId(medusaCallCtx);
  if (!profileResult.ok) return { ok: false, status: profileResult.status, data: profileResult.data, stage: 'shipping-profile' };
  const failures = [];
  // Deletions run FIRST, before any create/update — Service Zone names are globally unique, and a
  // brand-new zone added as a same-index replacement for one just removed (e.g. remove zone 2, add a
  // new zone which lands back at index 1 and gets the SAME default name "...zone 2") would otherwise
  // collide with the old zone's still-live name and 422, while the delete loop ran anyway afterward —
  // silently losing the old zone with no working replacement. Deleting first frees the name up before
  // it's ever needed again.
  let deletedCount = 0;
  for (const zoneId of zoneIdsToDelete) {
    const r = await deleteServiceZone(medusaCallCtx, fset.id, zoneId);
    if (r.ok) deletedCount++; else failures.push({ zone: zoneId, stage: 'delete', status: r.status, data: r.data });
  }
  let updatedCount = 0;
  let createdCount = 0;
  for (const zone of usableZones) {
    if (zone.ServiceZoneId) {
      // The matching LIVE zone's own current `.shipping_options` (ids only needed) — lets
      // updateZoneWithOptions tell "an option the admin removed from `zone.Options`" apart from "an
      // option that was never here to begin with" (2026-08-24, fourteenth follow-up — see its own
      // comment on the delete-then-upsert sequence this now runs).
      const liveZone = existingZones.find((ez) => ez.id === zone.ServiceZoneId);
      const r = await updateZoneWithOptions(medusaCallCtx, {
        fulfillmentSetId: fset.id, stockLocationId: sloc.id, type, zone, shippingProfileId: profileResult.id,
        existingOptions: liveZone?.shipping_options || [],
      });
      if (r.ok) updatedCount++; else failures.push({ zone: zone.Name, ...r });
    } else {
      const r = await createZoneWithOptions(medusaCallCtx, { fulfillmentSetId: fset.id, stockLocationId: sloc.id, type, zone, shippingProfileId: profileResult.id });
      if (r.ok) createdCount++; else failures.push({ zone: zone.Name, ...r });
    }
  }
  if (failures.length) return { ok: false, status: failures[0].status, data: failures, stage: 'zone-or-options' };
  return { ok: true, status: 200, data: null, stage: 'created', createdCount, updatedCount, deletedCount };
}

// Shared success-message formatter for both handleEnableFulfillmentWithZone (row editor panel) and
// handleEnableSlocFulfillmentWithZone (Medusa-only orphan table) — same enableFulfillmentWithZone
// result shape, same "was this a first-time enable or an edit of an already-enabled type" distinction
// (decided by the CALLER before the call, since the call itself flips a not-yet-enabled type on).
function fulfillmentSaveSummary(label, wasAlreadyEnabled, result) {
  if (result.stage === 'skipped-no-countries') {
    return wasAlreadyEnabled
      ? `${label} zones saved — no countries left on any zone, so it won't apply at checkout until one is added.`
      : `${label} enabled — no countries were picked, so its Service Zone wasn’t created yet; add one later.`;
  }
  const parts = [];
  if (result.createdCount) parts.push(`created ${result.createdCount === 1 ? 'a new Service Zone' : `${result.createdCount} new Service Zones`}`);
  if (result.updatedCount) parts.push(`updated ${result.updatedCount === 1 ? '1 Service Zone' : `${result.updatedCount} Service Zones`}`);
  if (result.deletedCount) parts.push(`removed ${result.deletedCount === 1 ? '1 Service Zone' : `${result.deletedCount} Service Zones`}`);
  const detail = parts.length ? parts.join(', ') : 'no changes';
  return wasAlreadyEnabled ? `${label} saved — ${detail}.` : `${label} enabled — ${detail}.`;
}

// Manages a LIST of Service Zones for one fulfillment type, each with its own list of Shipping/Return
// Options — reused everywhere a Shipping/Pickup checkbox reveals its inline editor (create form, an
// existing row's editor panel, the tcPOS-orphan mini-form, the Medusa-only orphan table), kept as one
// component rather than duplicating this JSX many times over. At least one zone row is always present
// (the parent never calls onChange with an empty array — Remove is a no-op on the last remaining row);
// `addZone` is supplied by the caller since building a fresh zone needs the Stock Location's own name
// context this component doesn't have. `countryOptions` are `[Alpha2, Name]` pairs already filtered to
// `AvailableInMedusa` (2026-08-24, ninth follow-up: "limit the Shipping Zones to the countries that are
// in the list of countries"); `currencyOptions` are `[MedusaCode, Label]` pairs already filtered to
// `MedusaAssignedToStore` — i.e. every currency the Store currently has assigned, per explicit
// instruction ("Currencies are coming implicitely from the selected currencies in the store"), and
// `medusaRegionOptions` are `[id, "{name} ({CURRENCY})"]` pairs for every Medusa Region — per the
// thirteenth follow-up's own explicit correction ("The currencies are the currencies set to the store
// as well as the regions (Medusa Regions) set") — together they back the per-option price TABLE below
// (2026-08-24, thirteenth follow-up, replacing the twelfth follow-up's flex-wrap row of bare inputs —
// "Create a table for that edition as the list can become quite overwhelming. One table per shipping
// option or return option"), no separate Currency picker (that was already removed in the twelfth
// follow-up). `shippingProfileOptions` are `[id, name]` pairs (from `GET /admin/shipping-profiles`);
// `providerOptions` are `[id, label]` pairs (from `GET /admin/fulfillment-providers`, always includes
// at least Manual). 2026-08-24, fourteenth follow-up ("make sure that multiple shipping options and
// return options are possible under one shipping zone. Same for Pickup."): each zone's single fixed
// Option + single fixed Return Option became a variable-length `Options` array (see makeOption's own
// comment) — this component now renders it as TWO separately-labelled lists of the same price-table
// block (one for the regular options, one for the Return options), each with its own "+ Add" button,
// and each option row gets its own "Remove this option" button.
function ServiceZonesEditor({ label, zones, onChange, addZone, countryOptions, currencyOptions, medusaRegionOptions, shippingProfileOptions, providerOptions, shippingOptionTypeOptions }) {
  // Which options are currently expanded, keyed by `opt.OptionId || opt._key` (see newOptionKey's own
  // comment on why an array index can't be used) — 2026-08-24, fifteenth follow-up. Starts empty, so
  // every option ALREADY saved in Medusa (loaded via zonesFromLiveServiceZones) renders collapsed by
  // default — with several options per zone now possible, showing every one's full price table at once
  // would be exactly the "overwhelming" list the admin asked to avoid. `addOption` below explicitly
  // opens each option it creates, so a freshly added one is immediately editable without an extra click.
  // Initial value: any option that doesn't have an OptionId yet (i.e. it's a brand-new, unsaved-to-
  // Medusa default option — see makeOption/makeZone, used when a new Location/zone form is first built)
  // starts OPEN, since the admin needs to see its price fields to fill them in before the first Save.
  // Anything already saved (has an OptionId — i.e. loaded via zonesFromLiveServiceZones) starts collapsed.
  const [openKeys, setOpenKeys] = useState(() => new Set(
    (zones || []).flatMap((z) => (z.Options || []).filter((o) => !o.OptionId).map((o) => o.OptionId || o._key))
  ));
  function toggleOpen(key) {
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function updateZone(i, patch) {
    onChange(zones.map((z, idx) => (idx === i ? { ...z, ...patch } : z)));
  }
  function removeZone(i) {
    if (zones.length <= 1) return;
    onChange(zones.filter((_, idx) => idx !== i));
  }
  function updateOption(i, optId, patch) {
    onChange(zones.map((z, idx) => (idx === i ? { ...z, Options: z.Options.map((o) => (o === optId ? { ...o, ...patch } : o)) } : z)));
  }
  function updateOptionPrice(i, optId, key, value) {
    onChange(zones.map((z, idx) => (idx === i ? { ...z, Options: z.Options.map((o) => (o === optId ? { ...o, Prices: { ...o.Prices, [key]: value } } : o)) } : z)));
  }
  function blankOptionPrices() {
    return Object.fromEntries([...currencyOptions.map(([c]) => c), ...medusaRegionOptions.map(([id]) => id)].map((k) => [k, '']));
  }
  function addOption(i, isReturn) {
    const key = newOptionKey();
    onChange(zones.map((z, idx) => {
      if (idx !== i) return z;
      const sameKindCount = z.Options.filter((o) => o.IsReturn === isReturn).length;
      const newOption = {
        OptionId: null,
        _key: key,
        Name: isReturn ? (sameKindCount === 0 ? 'Return' : `Return ${sameKindCount + 1}`) : (sameKindCount === 0 ? `Standard ${label}` : `${label} ${sameKindCount + 1}`),
        TypeId: null,
        PriceType: 'flat',
        Prices: blankOptionPrices(),
        Enabled: true,
        IsReturn: isReturn,
      };
      return { ...z, Options: [...z.Options, newOption] };
    }));
    // A freshly added option should be immediately editable, not collapsed behind an extra click —
    // see openKeys' own comment above for why existing (already-saved) options start collapsed instead.
    setOpenKeys((prev) => new Set(prev).add(key));
  }
  function removeOption(i, optId) {
    onChange(zones.map((z, idx) => (idx === i ? { ...z, Options: z.Options.filter((o) => o !== optId) } : z)));
  }
  // One Option block, reused for every regular AND every Return option row — identified by object
  // identity (`optId`, the option object itself) rather than an index, since an add/remove elsewhere
  // in the same list would otherwise shift indexes out from under an in-flight edit.
  function optionBlock(zone, i, opt, optionLabel) {
    const isExisting = !!opt.OptionId;
    const key = opt.OptionId || opt._key;
    const isOpen = openKeys.has(key);
    // Collapsed by default so a zone with several Shipping/Return options reads as a scannable list
    // instead of a wall of price tables — 2026-08-24, fifteenth follow-up ("as they can be multiple,
    // make sure to collapse each of them (with a clear line that can be understood)"). The summary line
    // repeats everything needed to tell options apart at a glance: name, which category it is (this is
    // also where Shipping-vs-Return categorization is visibly confirmed to the admin), its price(s) or
    // "Calculated", and whether it's enabled in store.
    const priceSummary = opt.PriceType === 'flat' ? summarizeOptionPrices(opt.Prices, currencyOptions, medusaRegionOptions) : 'Calculated at checkout';
    return (
      <div style={{ marginTop: 8, border: '1px solid var(--border-color, #ddd)', borderRadius: 4, padding: '6px 8px' }}>
        <div
          className="row"
          style={{ marginTop: 0, alignItems: 'center', cursor: 'pointer', flexWrap: 'nowrap', gap: 8 }}
          onClick={() => toggleOpen(key)}
        >
          <span style={{ fontFamily: 'monospace', width: 14, flex: '0 0 auto' }}>{isOpen ? '▾' : '▸'}</span>
          <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <strong>{opt.Name || '(unnamed)'}</strong>
            {' — '}{opt.IsReturn ? 'Return option' : `${label} option`}
            {' — '}{priceSummary}
            {' — '}{opt.Enabled !== false ? 'Enabled' : 'Disabled'}
          </span>
          <button
            type="button" className="btn secondary tiny" style={{ flex: '0 0 auto' }}
            onClick={(e) => { e.stopPropagation(); toggleOpen(key); }}
          >
            {isOpen ? 'Collapse' : 'Expand'}
          </button>
        </div>
        {isOpen && (
        <div style={{ marginTop: 8 }}>
        <div className="row" style={{ marginTop: 0, alignItems: 'flex-end' }}>
          <div>
            <label>{optionLabel} name</label>
            <input type="text" value={opt.Name} onChange={(e) => updateOption(i, opt, { Name: e.target.value })} />
          </div>
          <div>
            <label>Shipping option type{isExisting ? ' (set at creation)' : ''}</label>
            {/* 2026-08-24, fourteenth follow-up ("are you able to get the possible options from the
                API?") — lists every `shipping_option_type` Medusa already has (see the
                `shippingOptionTypes` fetch's own comment). Twentieth follow-up ("Please only create the
                shipping option type in that tab") removed the "+ Create new type…" choice this used to
                have — creating a new type now only happens in the "Manage Shipping" tab
                (MedusaShippingTab.jsx); this picker is existing-types-only. */}
            <select
              value={opt.TypeId || ''} disabled={isExisting}
              title={isExisting ? "Can't be changed here once the option exists in Medusa — remove and recreate it to change it." : undefined}
              onChange={(e) => updateOption(i, opt, { TypeId: e.target.value || null })}
            >
              <option value="">— pick a type —</option>
              {shippingOptionTypeOptions.map(([id, typeLabel]) => <option key={id} value={id}>{typeLabel}</option>)}
            </select>
          </div>
          <div>
            <label>Price type</label>
            <select value={opt.PriceType} onChange={(e) => updateOption(i, opt, { PriceType: e.target.value })}>
              <option value="flat">Fixed</option>
              <option value="calculated">Calculated</option>
            </select>
          </div>
          <div>
            <label>&nbsp;</label>
            <label className="checkbox-line" style={{ marginTop: 6 }}>
              <input type="checkbox" checked={opt.Enabled !== false} onChange={(e) => updateOption(i, opt, { Enabled: e.target.checked })} />
              <span>Enable in store</span>
            </label>
          </div>
          <div>
            <label>&nbsp;</label>
            <button type="button" className="btn muted tiny" style={{ marginTop: 6 }} onClick={() => removeOption(i, opt)}>
              Remove this {opt.IsReturn ? 'return option' : 'option'}
            </button>
          </div>
        </div>
        {!opt.TypeId && !isExisting && (
          // 2026-08-24 (twentieth follow-up, explicit instruction: "Please only create the shipping
          // option type in that tab") — this used to have its own inline "Create Shipping Option Type"
          // panel; that flow now lives ONLY in the "Manage Shipping" tab (MedusaShippingTab.jsx), so this
          // is just a pointer there instead of a duplicate way to do the same thing in two places.
          <p className="hint" style={{ margin: '4px 0' }}>
            No type picked yet — pick one above, or create a new Shipping Option Type from the
            "Manage Shipping" tab first, then come back and pick it here.
          </p>
        )}
        {opt.PriceType === 'flat' ? (
          currencyOptions.length || medusaRegionOptions.length ? (
            // 2026-08-24 (per screenshot follow-up: "in the Shipping option, I should see only the
            // shipping options, there is much more around") — Manage Locations is also a
            // FULL_WIDTH_ROUTE, so without a cap here this table's Price column (a single input with
            // no intrinsic width) would stretch to fill however wide the surrounding `.card` is on a
            // wide monitor, same issue found on the Manage Shipping page's identical table.
            <div style={{ marginTop: 4, maxWidth: 480 }}>
              <table className="summary-table">
                <thead><tr><th>Currency / Region</th><th style={{ width: 160 }}>Price</th></tr></thead>
                <tbody>
                  {currencyOptions.map(([code, currencyName]) => (
                    <tr key={code}>
                      <td>{currencyName}</td>
                      <td>
                        <input
                          type="number" min="0" step="0.01" placeholder="—"
                          value={opt.Prices?.[code] ?? ''}
                          onChange={(e) => updateOptionPrice(i, opt, code, e.target.value)}
                        />
                      </td>
                    </tr>
                  ))}
                  {medusaRegionOptions.map(([id, regionName]) => (
                    <tr key={id}>
                      <td>Region: {regionName}</td>
                      <td>
                        <input
                          type="number" min="0" step="0.01" placeholder="—"
                          value={opt.Prices?.[id] ?? ''}
                          onChange={(e) => updateOptionPrice(i, opt, id, e.target.value)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="hint" style={{ margin: '4px 0' }}>
              No currencies are currently assigned to the Store, and no Medusa Regions exist yet — set
              one of those up first (Currency Reference page, or Medusa Admin's Regions).
            </p>
          )
        ) : (
          <p className="hint" style={{ margin: '4px 0' }}>
            Price is computed by the fulfillment provider at checkout — no manual price needed (the
            built-in Manual provider this app links doesn't support Calculated pricing yet).
          </p>
        )}
        </div>
        )}
      </div>
    );
  }
  return (
    <div style={{ marginTop: 6 }}>
      {zones.map((zone, i) => {
        const primaryOptions = zone.Options.filter((o) => !o.IsReturn);
        const returnOptions = zone.Options.filter((o) => o.IsReturn);
        return (
          <div key={i} className="field-overridden" style={{ margin: '6px 0 0 0' }}>
            {zones.length > 1 && <p className="hint" style={{ margin: '0 0 4px 0' }}><strong>{label} zone {i + 1}</strong></p>}
            <div className="row" style={{ marginTop: 0 }}>
              <div>
                <label>Zone name</label>
                <input
                  type="text" value={zone.Name} placeholder={`e.g. ${label} Zone ${i + 1}`}
                  onChange={(e) => updateZone(i, { Name: e.target.value })}
                />
              </div>
              <div>
                <label>Covers these countries</label>
                <select
                  multiple size={4} value={zone.Countries}
                  onChange={(e) => updateZone(i, { Countries: Array.from(e.target.selectedOptions).map((o) => o.value) })}
                >
                  {countryOptions.map(([code, countryName]) => <option key={code} value={code}>{countryName}</option>)}
                </select>
              </div>
              <div>
                <label>Shipping profile</label>
                <select value={zone.ShippingProfileId} onChange={(e) => updateZone(i, { ShippingProfileId: e.target.value })}>
                  <option value="">— use default —</option>
                  {shippingProfileOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </div>
              <div>
                <label>Fulfillment provider</label>
                <select value={zone.ProviderId} onChange={(e) => updateZone(i, { ProviderId: e.target.value })}>
                  {providerOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </div>
            </div>

            <p className="hint" style={{ margin: '8px 0 0 0' }}><strong>{label} options</strong></p>
            {primaryOptions.length === 0 && <p className="hint" style={{ margin: '2px 0' }}>None yet.</p>}
            {primaryOptions.map((opt) => <Fragment key={opt.OptionId || opt._key}>{optionBlock(zone, i, opt, `${label} option`)}</Fragment>)}
            <div className="btn-row" style={{ marginTop: 6 }}>
              <button type="button" className="btn secondary tiny" onClick={() => addOption(i, false)}>+ Add {label} option</button>
            </div>

            <p className="hint" style={{ margin: '10px 0 0 0' }}><strong>Return options</strong></p>
            {returnOptions.length === 0 && <p className="hint" style={{ margin: '2px 0' }}>None yet.</p>}
            {returnOptions.map((opt) => <Fragment key={opt.OptionId || opt._key}>{optionBlock(zone, i, opt, 'Return option')}</Fragment>)}
            <div className="btn-row" style={{ marginTop: 6 }}>
              <button type="button" className="btn secondary tiny" onClick={() => addOption(i, true)}>+ Add return option</button>
            </div>

            {zones.length > 1 && (
              <div className="btn-row" style={{ marginTop: 10 }}>
                <button type="button" className="btn muted tiny" onClick={() => removeZone(i)}>Remove this zone</button>
              </div>
            )}
          </div>
        );
      })}
      <div className="btn-row" style={{ marginTop: 6 }}>
        <button type="button" className="btn secondary tiny" onClick={addZone}>+ Add another {label} zone</button>
      </div>
    </div>
  );
}

// Applies desired {shipping, pickup} booleans on a freshly created (i.e. currently flag-less) Stock
// Location — there is nothing to disable yet, only to optionally enable. Returns any error messages so
// the caller can report them without failing the whole create (the Stock Location itself already
// exists at this point either way). `ShippingZones`/`PickupZones` (each an array of zone objects — see
// makeZone) are only consulted when the matching flag is true — see enableFulfillmentWithZone above.
async function applyInitialFulfillmentFlags(medusaCallCtx, sloc, { Shipping, Pickup, ShippingZones, PickupZones }) {
  const errors = [];
  async function applyOne(enabled, type, zones) {
    if (!enabled) return;
    const label = type === 'pickup' ? 'Pickup' : 'Shipping';
    const r = await enableFulfillmentWithZone(medusaCallCtx, sloc, type, zones);
    if (!r.ok) {
      errors.push(
        r.stage === 'zone-or-options'
          ? `${label} was enabled, but its Service Zone/options could not be fully created (${r.status}: ${JSON.stringify(r.data).slice(0, 100)}) — finish setting it up by hand in Medusa Admin.`
          : `${label} flag: ${r.status} ${JSON.stringify(r.data).slice(0, 100)}.`
      );
    } else if (r.stage === 'skipped-no-countries') {
      errors.push(`${label} enabled, but no countries were picked for its Service Zone — it won’t actually apply at checkout until one is added (in Medusa Admin, or by re-opening this row here).`);
    }
  }
  await applyOne(Shipping, 'shipping', ShippingZones);
  await applyOne(Pickup, 'pickup', PickupZones);
  return { errors };
}

export default function LocationsManagerPage({ proxyCall, kumoSignedIn, medusaCallCtx, medusaSignedIn, engineCallCtx, engineConfigured, odooCallCtx, odooConfigured }) {
  const [items, setItems] = useState(null);
  const [regions, setRegions] = useState([]);
  const [archivedIds, setArchivedIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const regionOptions = regions
    .slice()
    .sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? '')))
    .map((r) => [String(r.Id), `${r.Code} — ${r.Description}`]);

  // NGCP's own pre-populated Country reference table (#/manage/countries) — loaded independently here
  // rather than threaded down as a prop, same as RegionsManagerPage's own `countryReference` state.
  // Only needed for the Service Zone country picker below (regionCountryAlpha2, countryOptions).
  const [countryReference, setCountryReference] = useState([]);
  useEffect(() => {
    ngcpListCountryReference().then((result) => { if (Array.isArray(result)) setCountryReference(result); });
  }, []);
  // Restricted to `AvailableInMedusa` (2026-08-24, ninth follow-up: "limit the Shipping Zones to the
  // countries that are in the list of countries") — CountryReferenceManagerPage's own flag for "this
  // country is meant to be used with Medusa at all", same concept this app already applies to
  // Currencies below. Previously this offered the FULL ~249-country reference list regardless.
  const countryOptions = useMemo(
    () => countryReference
      .filter((c) => !c.Archived && c.AvailableInMedusa)
      .map((c) => [c.Alpha2, c.Name])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [countryReference]
  );
  const allowedCountryCodes = useMemo(() => new Set(countryOptions.map(([code]) => code)), [countryOptions]);

  // NGCP's own pre-populated Currency reference table (#/manage/currency-reference) — needed for the
  // Shipping/Return Option price currency picker (2026-08-24, ninth follow-up: "we need to add as well
  // the Shipping Option and the Return Option"). Restricted to `MedusaAssignedToStore` — not just
  // `AvailableInMedusa` — since a price is only actually usable at checkout in a currency the Store
  // currently supports; `AvailableInMedusa` alone only means the currency exists in Medusa's permanent
  // catalog, which per that table's own comment is a weaker, first-stage flag.
  const [currencyReference, setCurrencyReference] = useState([]);
  useEffect(() => {
    ngcpListCurrencyReference().then((result) => { if (Array.isArray(result)) setCurrencyReference(result); });
  }, []);
  const currencyOptions = useMemo(
    () => currencyReference
      .filter((c) => c.MedusaCode && c.MedusaAssignedToStore)
      .map((c) => [c.MedusaCode.toLowerCase(), `${c.Code} (${c.MedusaCode.toUpperCase()})`])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [currencyReference]
  );

  // Shipping Profiles and Fulfillment Providers, live from Medusa — 2026-08-24 (twelfth follow-up),
  // backing the new pickers on ServiceZonesEditor that replaced the hardcoded "always the Default
  // profile"/"always the built-in Manual provider" behavior. Fetched once per sign-in, same pattern as
  // medusaStockLocations below (null/empty when not signed in — a picker with nothing loaded just shows
  // "— use default —" plus whatever is already selected on an existing zone).
  const [shippingProfiles, setShippingProfiles] = useState([]);
  useEffect(() => {
    if (!medusaSignedIn) { setShippingProfiles([]); return; }
    medusaCallCtx('GET', '/admin/shipping-profiles?limit=100').then((r) => {
      if (r.ok && Array.isArray(r.data?.shipping_profiles)) setShippingProfiles(r.data.shipping_profiles);
    });
  }, [medusaSignedIn]);
  const shippingProfileOptions = useMemo(() => shippingProfiles.map((p) => [p.id, p.name]), [shippingProfiles]);

  const [fulfillmentProviders, setFulfillmentProviders] = useState([]);
  useEffect(() => {
    if (!medusaSignedIn) { setFulfillmentProviders([]); return; }
    medusaCallCtx('GET', '/admin/fulfillment-providers?limit=100').then((r) => {
      if (r.ok && Array.isArray(r.data?.fulfillment_providers)) setFulfillmentProviders(r.data.fulfillment_providers);
    });
  }, [medusaSignedIn]);
  // Always includes Manual even if the fetch above hasn't loaded yet (or returned nothing) — this app
  // always links Manual itself the first time a zone needs it (see ensureProviderLinked), so the
  // picker should never be empty even before the live list arrives.
  const providerOptions = useMemo(() => {
    const list = fulfillmentProviders.map((p) => [p.id, p.id === MANUAL_PROVIDER_ID ? 'Manual' : p.id]);
    return list.some(([id]) => id === MANUAL_PROVIDER_ID) ? list : [[MANUAL_PROVIDER_ID, 'Manual'], ...list];
  }, [fulfillmentProviders]);

  // Medusa's own reusable Shipping Option Types ("Standard", "Express", etc.) — 2026-08-24, fourteenth
  // follow-up, per explicit instruction ("For the shipping options, are you able to get the possible
  // options from the API?"). Verified against @medusajs/medusa v2.19.0's own admin route source
  // (`api/admin/shipping-option-types/route.js`'s `GET`, `@since 2.10.0`) — a real, dedicated, listable
  // resource, not something only creatable inline. `AdminCreateShippingOption`'s own zod schema (same
  // package) confirms `type_id` (reference an EXISTING type from this list) and `type` (an inline
  // `{label, code}` that creates/reuses one) are a strict XOR on both create AND update — so
  // `ServiceZonesEditor`'s Shipping-option-type picker below offers every type this Medusa install
  // already has — `TypeId` is required before save (see serviceZoneValidationError). Creating a NEW
  // type used to be possible right here too (an inline "Create Shipping Option Type" panel, sixteenth
  // follow-up); removed 2026-08-24 (twentieth follow-up, explicit instruction: "Please only create the
  // shipping option type in that tab") — that flow now only lives in MedusaShippingTab.jsx ("Manage
  // Shipping"), so this list is purely for picking an existing one.
  const [shippingOptionTypes, setShippingOptionTypes] = useState([]);
  async function loadShippingOptionTypes() {
    if (!medusaSignedIn) { setShippingOptionTypes([]); return; }
    const r = await medusaCallCtx('GET', '/admin/shipping-option-types?limit=100&fields=id,label,code');
    if (r.ok && Array.isArray(r.data?.shipping_option_types)) setShippingOptionTypes(r.data.shipping_option_types);
  }
  useEffect(() => {
    loadShippingOptionTypes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);
  const shippingOptionTypeOptions = useMemo(() => shippingOptionTypes.map((t) => [t.id, t.label]), [shippingOptionTypes]);

  // Medusa's own Regions — a completely different concept from this app's tcPOS-mirroring "Region"
  // used everywhere else in this file (a Region here always means `regions`/`RegionsManagerPage`'s
  // tcPOS entity unless explicitly called a "Medusa Region"). Added 2026-08-24 (thirteenth follow-up),
  // per explicit instruction ("The currencies are the currencies set to the store as well as the
  // regions (Medusa Regions) set") — Medusa's real per-option price grid offers a price column per
  // Store currency AND a price column per Medusa Region (a Region-scoped override on top of its own
  // currency's price — see pricesPayload/zonesFromLiveServiceZones's own comments on how that's
  // represented). Fetched once per sign-in, same pattern as Shipping Profiles/Fulfillment Providers
  // above; `medusaRegionOptions` pairs an id with a "{name} ({CURRENCY})" label for the price table.
  const [medusaRegions, setMedusaRegions] = useState([]);
  useEffect(() => {
    if (!medusaSignedIn) { setMedusaRegions([]); return; }
    medusaCallCtx('GET', '/admin/regions?limit=100&fields=id,name,currency_code').then((r) => {
      if (r.ok && Array.isArray(r.data?.regions)) setMedusaRegions(r.data.regions);
    });
  }, [medusaSignedIn]);
  const medusaRegionOptions = useMemo(
    () => medusaRegions.map((r) => [r.id, `${r.name} (${String(r.currency_code || '').toUpperCase()})`]),
    [medusaRegions]
  );
  // Every valid price-row key (Store currency codes + Medusa Region ids) — the combined seed list for
  // a brand-new zone (blankZone) and for reconstructing an existing one (zonesFromLiveServiceZones),
  // so both always show a row for every CURRENT currency/Region, not a stale set from whenever the
  // zone was first built.
  const allPriceKeys = useMemo(
    () => [...currencyOptions.map(([c]) => c), ...medusaRegionOptions.map(([id]) => id)],
    [currencyOptions, medusaRegionOptions]
  );

  // The very first zone of a freshly-ticked Shipping/Pickup checkbox, pre-filled with the Location's
  // own Region's Country where resolvable (so the common case needs zero typing before the admin can
  // just hit Enable/Create) — used by the create form, the tcPOS-orphan mini-form, the Medusa-only
  // orphan table, and the editor panel's own checkbox handlers below. The seeded country is only
  // applied if it's actually in `allowedCountryCodes` (i.e. AvailableInMedusa) — a Region whose own
  // Country isn't itself flagged available in Medusa yet seeds an empty country list rather than one
  // the picker wouldn't even show as selected. `blankZone` is the same "closes over this component's
  // currencyOptions/medusaRegionOptions/shippingProfileOptions" helper every "+ Add zone" callback
  // below also uses, so a brand-new zone (first or additional) always gets one blank price row per
  // Store currency AND per Medusa Region, and defaults to the first available Shipping Profile
  // (2026-08-24, twelfth follow-up, replacing the old per-zone Currency default derived from the
  // Location's own Region; widened to include Medusa Region price rows in the thirteenth follow-up).
  function blankZone(medusaName, type, index) {
    return makeZone(medusaName, type, index, allPriceKeys, shippingProfileOptions[0]?.[0] || '');
  }
  function seedFirstZone(medusaName, type, regionId) {
    const zone = blankZone(medusaName, type, 0);
    const country = regionCountryAlpha2(regions, countryReference, regionId);
    if (country && allowedCountryCodes.has(country)) zone.Countries = [country];
    return zone;
  }

  const EMPTY_CREATE_FORM = {
    Code: '', Description: '', RegionId: '', Shipping: false, Pickup: false,
    ShippingZones: [], PickupZones: [],
    // MedusaOnly: create a Stock Location directly in Medusa with no tcPOS Location at all — see
    // handleCreateMedusaOnlyStockLocation. Code/RegionId are tcPOS-only concepts (Code is tcPOS's own
    // Locations.code column; RegionId is a FK to a tcPOS Region) and don't apply when there's no
    // tcPOS row being created, so the create form disables both while this is checked.
    MedusaOnly: false,
    // Hapio resource selection strategy — added 2026-08-25. Hapio's `POST /locations` REQUIRES a
    // resource_selection_strategy that nothing on the tcPOS side provides, so this needs its own input;
    // defaulting to 'randomize' (Hapio's own suggested default) rather than leaving it blank.
    // Per the 2026-08-25 decision ("timezone IANA is also not editable, it flows automatically from the
    // region"), the Hapio time zone is STILL always derived from whichever Region is picked above for a
    // normal (single-timezone) country — see suggestedHapioTimeZone/WINDOWS_TZ_TO_IANA (constants.js).
    // REVISED 2026-08-27, per explicit instruction and a real bug it fixes (a USA Region with no
    // Timezone set produced "Europe/Zurich"): `HapioTimeZoneOverride` is a genuine per-Location choice,
    // but ONLY takes effect for a Region whose Country is in MULTI_TIMEZONE_COUNTRY_NUMERIC_CODES (see
    // isMultiTimezoneCountry/resolveHapioTimeZone above) — everywhere else this field is simply never
    // shown or read, and behavior is unchanged from before.
    HapioTimeZoneOverride: '',
    HapioResourceSelectionStrategy: 'randomize',
  };
  const [createForm, setCreateForm] = useState(EMPTY_CREATE_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  // Separate from saveStatus: reports the background fetch of the row's CURRENT Hapio Location fields
  // (selectRow, below) — Hapio has no bulk-loaded live cache the way Medusa Stock Locations do
  // (linksByLocationIdHapio's own comment), so opening a row's edit box fetches that one Hapio Location
  // on demand. Kept separate from saveStatus so a stale "loading" message from opening a row can never
  // overwrite (or be overwritten by) an actual Save result, and vice versa.
  const [hapioEditStatus, setHapioEditStatus] = useState({ text: '', cls: '' });
  // Set when selecting an already-linked row whose tcPOS Description and the live Medusa Stock
  // Location name don't match (drift that predates this page, or a rename on either side) — surfaces
  // a resolve prompt (pick a side) instead of silently overwriting one when Save next runs. There's
  // only the one Description field, so "resolving" just means choosing what value goes in it.
  const [descriptionConflict, setDescriptionConflict] = useState(null);
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  // Staged Service Zone (name + countries) for the currently-selected row's editor panel, while the
  // admin is mid-way through ticking "Shipping" and/or "Pickup" on there — keyed by type ('shipping' /
  // 'pickup'), `{}` the rest of the time. Only ever set for one row at a time (whichever `selectedId`
  // currently is), same scoping as editForm/saveStatus above; reset to `{}` on every selectRow (open OR
  // close) and on Close, so switching rows never leaks a half-filled draft onto a different Location.
  // See handleEnableFulfillmentWithZone below.
  const [zoneDrafts, setZoneDrafts] = useState({});

  // --- tcPOS Location ↔ Medusa Stock Location cross-reference (ngcp_location_link, Program.cs) -----
  // Shares its SQLite table with the Hapio cross-reference just below (consolidated 2026-08-25, per
  // explicit instruction "use only one SQLite table for the hapio-tcpos-medusa linkage") — this state
  // and loadLocationMedusaLinks() only ever see/touch the rows' medusa_stock_location_id side, via the
  // unchanged /api/ngcp/location-medusa-links endpoints (same request/response shape as before the
  // consolidation, so nothing here needed to change).
  const [locationMedusaLinks, setLocationMedusaLinks] = useState([]);
  const linksByLocationId = useMemo(() => {
    const m = new Map();
    for (const l of locationMedusaLinks) m.set(l.kumo_location_id, l);
    return m;
  }, [locationMedusaLinks]);
  const linkedStockLocationIds = useMemo(
    () => new Set(locationMedusaLinks.map((l) => l.medusa_stock_location_id)),
    [locationMedusaLinks]
  );
  async function loadLocationMedusaLinks() {
    const result = await ngcpListLocationMedusaLinks();
    if (Array.isArray(result)) setLocationMedusaLinks(result);
  }

  // --- tcPOS Location ↔ Hapio Location cross-reference (same ngcp_location_link table as above) ----
  // Same shape as the Medusa link state just above, and the SAME underlying table row (just the
  // hapio_location_id column of it) since the 2026-08-25 consolidation — this state and
  // loadLocationHapioLinks() only ever see/touch that column, via the unchanged
  // /api/ngcp/location-hapio-links endpoints. Hapio has no "list all Locations with live details" call
  // this page already fetches for a name lookup the way medusaStockLocationById does (Hapio Locations
  // aren't otherwise loaded here) — the id itself is what's tracked and shown; see hapioLocationLabel
  // below. The Hapio Location id itself is never a user-editable form field anywhere on this page (see
  // the read-only "Hapio Location id" field in the row editor) — it only ever gets written here as the
  // result of Hapio's own `POST /locations` succeeding.
  const [locationHapioLinks, setLocationHapioLinks] = useState([]);
  const linksByLocationIdHapio = useMemo(() => {
    const m = new Map();
    for (const l of locationHapioLinks) m.set(l.kumo_location_id, l);
    return m;
  }, [locationHapioLinks]);
  async function loadLocationHapioLinks() {
    const result = await ngcpListLocationHapioLinks();
    if (Array.isArray(result)) setLocationHapioLinks(result);
  }
  function hapioLocationLabel(kumoLocationId) {
    return linksByLocationIdHapio.get(kumoLocationId)?.hapio_location_id || '—';
  }

  // --- tcPOS Location ↔ Odoo Point of Sale (third column of the SAME ngcp_location_link row) --------
  // Added 2026-09-17 per "in manage location, I would like to match the Odoo POS to the other
  // locations". Follows the standing hub-row rule: one row per tcPOS Location carrying its Medusa,
  // BookingEngine and Odoo counterparts — no third table, and no link editor on the Odoo tabs.
  //
  // LINK ONLY, confirmed up front: nothing here writes to Odoo. Picking a Point of Sale changes which
  // id this NGCP row holds and nothing else, and unlinking forgets the pairing without touching the
  // pos.config (which this app could not delete anyway — `unlink` is allow-listed on no model).
  //
  // Unlike the Medusa and BookingEngine ids, this one IS user-picked, so the page loads the actual POS
  // list to pick from and to resolve a name for the column.
  const [locationOdooLinks, setLocationOdooLinks] = useState([]);
  const [odooPosConfigs, setOdooPosConfigs] = useState([]);
  const [odooLinkStatus, setOdooLinkStatus] = useState({});
  const linksByLocationIdOdoo = useMemo(() => {
    const m = new Map();
    for (const l of locationOdooLinks) m.set(l.kumo_location_id, l);
    return m;
  }, [locationOdooLinks]);
  const odooPosById = useMemo(() => {
    const m = new Map();
    for (const p of odooPosConfigs) m.set(p.id, p);
    return m;
  }, [odooPosConfigs]);
  // A Point of Sale already matched to ANOTHER Location is kept out of the picker, so the same till
  // cannot quietly end up on two lounges — the same rule the Articles page uses for Odoo products.
  const linkedOdooPosIds = useMemo(
    () => new Set(locationOdooLinks.map((l) => l.odoo_pos_config_id)),
    [locationOdooLinks]
  );
  async function loadLocationOdooLinks() {
    const result = await ngcpListLocationOdooLinks();
    if (Array.isArray(result)) setLocationOdooLinks(result);
  }
  async function loadOdooPosConfigs() {
    if (!odooConfigured) { setOdooPosConfigs([]); return; }
    // active_test:false so a POS that has been archived in Odoo still resolves to a name here rather
    // than showing as a bare id — an existing link must stay readable.
    const result = await odooCallCtx('pos.config', 'search_read', {
      domain: [], fields: ['name', 'company_id', 'active'], order: 'name asc', limit: 300,
      context: { active_test: false },
    });
    setOdooPosConfigs(result.ok && Array.isArray(result.data) ? result.data : []);
  }
  function odooPosLabel(kumoLocationId) {
    const link = linksByLocationIdOdoo.get(kumoLocationId);
    if (!link) return '—';
    const pos = odooPosById.get(link.odoo_pos_config_id);
    if (!pos) return `#${link.odoo_pos_config_id}`;
    return `${pos.name}${pos.active === false ? ' (archived)' : ''}`;
  }
  // Suggestion is by name only: a tcPOS Location has a Code and a Description, a pos.config has a name,
  // and nothing else is comparable between them without inventing a convention.
  function suggestedOdooPos(row) {
    const wanted = String(row.Description || '').trim().toLowerCase();
    if (!wanted) return null;
    return odooPosConfigs.find((p) => String(p.name || '').trim().toLowerCase() === wanted
      && !linkedOdooPosIds.has(p.id)) || null;
  }
  async function handleLinkOdooPos(row, posConfigId) {
    const key = `odoo-${row.Id}`;
    if (!posConfigId) {
      const result = await ngcpDeleteLocationOdooLink(row.Id);
      setOdooLinkStatus((prev) => ({ ...prev, [key]: result.ok
        ? { text: '✔ Unlinked. The Point of Sale itself is untouched in Odoo.', cls: 'ok' }
        : { text: `✘ Could not unlink (${result.status}).`, cls: 'err' } }));
      await loadLocationOdooLinks();
      return;
    }
    const result = await ngcpUpsertLocationOdooLink({ kumo_location_id: row.Id, odoo_pos_config_id: Number(posConfigId) });
    setOdooLinkStatus((prev) => ({ ...prev, [key]: result.ok
      ? { text: `✔ Matched to ${odooPosById.get(Number(posConfigId))?.name || `#${posConfigId}`}.`, cls: 'ok' }
      : { text: `✘ Could not save the match (${result.status}): ${result.data?.error || ''}`, cls: 'err' } }));
    await loadLocationOdooLinks();
  }

  // --- Medusa-only Stock Locations (ngcp_medusa_only_stock_location) — intentionally have no tcPOS
  // counterpart, ever, per explicit instruction ("I can have orphan Stock location in Medusa that
  // doesn't have a pendant location in tcPOS ... mark them clearly in SQLite ... use a flag for
  // that"). A flagged id is excluded from the "needs a tcPOS Location" orphan count/actions below,
  // and shown instead with a clear "Medusa-only" label plus its own Shipping/Pickup + Service Zone
  // management (see handleCreateMedusaOnlyStockLocation / the stockLocationOrphans rendering).
  const [medusaOnlyStockLocations, setMedusaOnlyStockLocations] = useState([]);
  const medusaOnlyStockLocationIds = useMemo(
    () => new Set(medusaOnlyStockLocations.map((m) => m.medusa_stock_location_id)),
    [medusaOnlyStockLocations]
  );
  async function loadMedusaOnlyStockLocations() {
    const result = await ngcpListMedusaOnlyStockLocations();
    if (Array.isArray(result)) setMedusaOnlyStockLocations(result);
  }
  // Staged Service Zones for a Medusa-only Stock Location's inline fulfillment management in the
  // sync panel's orphan table — same idea as `zoneDrafts` for the row editor panel, but keyed by
  // `${slocId}:${type}` instead of just `type`, since more than one Medusa-only row's draft can be
  // open in that table at once (unlike the row editor, which only ever has one row selected).
  const [slocZoneDrafts, setSlocZoneDrafts] = useState({});

  // Live Medusa Stock Location catalog — this, not the link table, is what actually decides what
  // exists in Medusa right now (the link table only records what NGCP knows was linked at some
  // point; a Stock Location created directly in Medusa Admin, outside this app, would never appear
  // there at all). null = not loaded (either not signed in, or hasn't been fetched yet).
  const [medusaStockLocations, setMedusaStockLocations] = useState(null);
  const [medusaStockLocationsStatus, setMedusaStockLocationsStatus] = useState({ text: '', cls: '' });
  async function loadMedusaStockLocations() {
    if (!medusaSignedIn) { setMedusaStockLocations(null); return; }
    setMedusaStockLocationsStatus({ text: 'Loading Medusa Stock Locations…', cls: '' });
    const result = await medusaCallCtx('GET', STOCK_LOCATIONS_QUERY);
    if (result.ok && Array.isArray(result.data?.stock_locations)) {
      setMedusaStockLocations(result.data.stock_locations);
      setMedusaStockLocationsStatus({ text: '', cls: '' });
    } else {
      setMedusaStockLocations([]);
      setMedusaStockLocationsStatus({ text: `Could not load Medusa Stock Locations (${result.status}).`, cls: 'err' });
    }
  }

  // Live Stock Location objects indexed by id — needed to read a row's current Shipping/Pickup state
  // (via `.fulfillment_sets`) and to have the full object on hand for enableFulfillmentType/
  // disableFulfillmentType, which need `.name`/`.fulfillment_sets`, not just the id. Also the ONLY
  // source for a linked Stock Location's name — the link table itself doesn't cache one (removed
  // 2026-08-24, per explicit instruction "in the SQLite table, the Medusa name is not necessary" —
  // see Program.cs's own note on ngcp_location_link for the full reasoning).
  const medusaStockLocationById = useMemo(() => {
    const m = new Map();
    for (const sl of medusaStockLocations || []) m.set(sl.id, sl);
    return m;
  }, [medusaStockLocations]);

  function medusaStockLocationLabel(kumoLocationId) {
    const link = linksByLocationId.get(kumoLocationId);
    if (!link) return '—';
    return medusaStockLocationById.get(link.medusa_stock_location_id)?.name || link.medusa_stock_location_id;
  }

  // null = not linked yet, or the Medusa catalog hasn't loaded — renders as "—" (nothing to toggle).
  function fulfillmentEnabledFor(kumoLocationId, type) {
    const link = linksByLocationId.get(kumoLocationId);
    if (!link) return null;
    const sloc = medusaStockLocationById.get(link.medusa_stock_location_id);
    if (!sloc) return null;
    return (sloc.fulfillment_sets || []).some((fs) => fs.type === type);
  }

  async function handleToggleFulfillment(row, type, currentlyEnabled) {
    const key = `row-${row.Id}`;
    const link = linksByLocationId.get(row.Id);
    const sloc = link && medusaStockLocationById.get(link.medusa_stock_location_id);
    if (!sloc) return;
    const label = type === 'pickup' ? 'Pickup' : 'Shipping';
    setRowStatus((prev) => ({ ...prev, [key]: { text: `${currentlyEnabled ? 'Disabling' : 'Enabling'} ${label}…`, cls: '' } }));
    const result = currentlyEnabled
      ? await disableFulfillmentType(medusaCallCtx, sloc, type)
      : await enableFulfillmentType(medusaCallCtx, sloc, type);
    if (result.ok) {
      await loadMedusaStockLocations();
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✔ ${label} ${currentlyEnabled ? 'disabled' : 'enabled'}.`, cls: 'ok' } }));
    } else {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${label}: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`, cls: 'err' } }));
    }
  }

  // Human-readable summary of an already-enabled row's current Service Zone(s) for one fulfillment
  // type — read-only (editing an existing zone's countries isn't built here, only setting it up the
  // moment the checkbox gets ticked on; the countries are still changeable by hand in Medusa Admin
  // afterward). null when that type isn't enabled, or is enabled but has no Service Zone yet (see the
  // 'skipped-no-countries' case in applyInitialFulfillmentFlags/enableFulfillmentWithZone).
  function fulfillmentServiceZonesSummary(kumoLocationId, type) {
    const link = linksByLocationId.get(kumoLocationId);
    const sloc = link && medusaStockLocationById.get(link.medusa_stock_location_id);
    const fset = sloc && (sloc.fulfillment_sets || []).find((fs) => fs.type === type);
    const zones = fset?.service_zones || [];
    if (!zones.length) return null;
    return zones
      .map((z) => {
        const countries = (z.geo_zones || [])
          .filter((g) => g.type === 'country')
          .map((g) => countryReference.find((c) => c.Alpha2 === g.country_code)?.Name || String(g.country_code || '').toUpperCase())
          .join(', ');
        return `${z.name}${countries ? ` — ${countries}` : ' — no countries yet'}`;
      })
      .join('; ');
  }

  // Confirms a staged zoneDrafts[type] (see selectRow/the Shipping+Pickup checkboxes in the editor
  // panel JSX below) — actually creates the fulfillment set + Service Zone(s) + Shipping/Return
  // Options via enableFulfillmentWithZone. Left as a separate function from handleToggleFulfillment
  // above because enabling either type here always needs the extra zone/option step first; disabling
  // doesn't, and keeps using handleToggleFulfillment directly. `zones` is the whole array staged for
  // this type (possibly more than one — see ServiceZonesEditor's "+ Add zone").
  async function handleEnableFulfillmentWithZone(row, type, zones) {
    const key = `row-${row.Id}`;
    const label = type === 'pickup' ? 'Pickup' : 'Shipping';
    // Whether this call is a first-time enable or an edit of an already-enabled type's zones is
    // decided BEFORE the call, not after — enableFulfillmentWithZone itself flips the fulfillment set
    // into existence as its first step when it's missing, so checking after would always say "edit".
    const wasAlreadyEnabled = !!fulfillmentEnabledFor(row.Id, type);
    const validationError = serviceZoneValidationError(zones, label);
    if (validationError) { setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${validationError}`, cls: 'err' } })); return; }
    const link = linksByLocationId.get(row.Id);
    const sloc = link && medusaStockLocationById.get(link.medusa_stock_location_id);
    if (!sloc) return;
    setRowStatus((prev) => ({ ...prev, [key]: { text: `${wasAlreadyEnabled ? 'Saving' : 'Enabling'} ${label}…`, cls: '' } }));
    const result = await enableFulfillmentWithZone(medusaCallCtx, sloc, type, zones);
    if (result.ok) {
      await loadMedusaStockLocations();
      setZoneDrafts((prev) => { const next = { ...prev }; delete next[type]; return next; });
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✔ ${fulfillmentSaveSummary(label, wasAlreadyEnabled, result)}`, cls: 'ok' } }));
    } else {
      setRowStatus((prev) => ({
        ...prev,
        [key]: {
          text: result.stage === 'zone-or-options'
            ? `✘ ${label} ${wasAlreadyEnabled ? 'changes' : 'was enabled, but its Service Zone/options'} could not be fully ${wasAlreadyEnabled ? 'saved' : 'created'} (${result.status}: ${JSON.stringify(result.data).slice(0, 120)}).`
            : `✘ ${label}: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`,
          cls: 'err',
        },
      }));
      // On a zone-or-options-stage failure, the fulfillment type itself IS enabled (the fulfillment set
      // exists) — drop the draft form (nothing left to retry inline) but refresh so the checkbox
      // reflects reality.
      if (result.stage === 'zone-or-options') {
        await loadMedusaStockLocations();
        setZoneDrafts((prev) => { const next = { ...prev }; delete next[type]; return next; });
      }
    }
  }

  // Stages the CURRENT live Service Zones for `type` into `zoneDrafts` so they render editable in
  // ServiceZonesEditor instead of the read-only summary — the "Edit" button's own handler. Reuses
  // seedFirstZone as a fallback for the "enabled but no zones exist yet" case (the
  // 'skipped-no-countries' result from enableFulfillmentWithZone) so the editor never opens
  // completely empty with no way to add a first zone.
  function handleEditFulfillmentZones(row, type) {
    const link = linksByLocationId.get(row.Id);
    const sloc = link && medusaStockLocationById.get(link.medusa_stock_location_id);
    if (!sloc) return;
    const fset = (sloc.fulfillment_sets || []).find((fs) => fs.type === type);
    const zones = zonesFromLiveServiceZones(fset?.service_zones, allPriceKeys);
    setZoneDrafts((prev) => ({
      ...prev,
      [type]: zones.length ? zones : [seedFirstZone(sloc.name || stockLocationNameFor(row), type, row.RegionId)],
    }));
  }

  // Per-orphan-row action status (keyed by a string label, e.g. `tcpos-${locationId}` or
  // `medusa-${stockLocationId}`) — separate from rowStatus above, which is the main table's own.
  const [orphanStatus, setOrphanStatus] = useState({});
  // Per-Medusa-orphan-row "Create in tcPOS" mini-form state (Code + Region — both mandatory on the
  // tcPOS side, with no equivalent on a bare Medusa Stock Location to derive them from), keyed by
  // the Medusa Stock Location's own id.
  const [orphanTcposForms, setOrphanTcposForms] = useState({});
  function updateOrphanTcposForm(slocId, patch) {
    setOrphanTcposForms((prev) => ({ ...prev, [slocId]: { ...(prev[slocId] || { Code: '', RegionId: '' }), ...patch } }));
  }

  // Per-row draft for the "Hapio Location sync" panel's "Create in Hapio →" action (below) — same
  // keyed-by-id-with-a-defaults-fallback shape as orphanTcposForms above, just keyed by the tcPOS
  // Location's own Id (not a Medusa id) since this orphan direction only ever runs the other way
  // (a tcPOS Location that has no Hapio Location yet).
  // TimeZoneOverride added 2026-08-27 — a real per-row choice now, but ONLY takes effect (and is only
  // shown, see the table row below) for a Region whose Country is multi-timezone (isMultiTimezoneCountry/
  // resolveHapioTimeZone) — everywhere else the Hapio time zone stays derived/read-only exactly as before.
  const DEFAULT_ORPHAN_HAPIO_FORM = { ResourceSelectionStrategy: 'randomize', TimeZoneOverride: '' };
  const [orphanHapioForms, setOrphanHapioForms] = useState({});
  function updateOrphanHapioForm(locId, patch) {
    setOrphanHapioForms((prev) => ({ ...prev, [locId]: { ...(prev[locId] || DEFAULT_ORPHAN_HAPIO_FORM), ...patch } }));
  }

  const EMPTY_ORPHAN_MEDUSA_FORM = { Shipping: false, Pickup: false, ShippingZones: [], PickupZones: [] };
  // Per-tcPOS-orphan-row "Create in Medusa" mini-form state (Shipping/Pickup + their Service Zones —
  // the Stock Location's own name is always `stockLocationNameFor(row)`, i.e. the tcPOS Description
  // itself; there's no separate name field to override, per the single-Description-field design
  // above), keyed by the tcPOS Location's own id.
  const [orphanMedusaForms, setOrphanMedusaForms] = useState({});
  function updateOrphanMedusaForm(locId, patch) {
    setOrphanMedusaForms((prev) => ({ ...prev, [locId]: { ...(prev[locId] || EMPTY_ORPHAN_MEDUSA_FORM), ...patch } }));
  }
  function orphanMedusaFormFor(row) {
    const f = orphanMedusaForms[row.Id] || EMPTY_ORPHAN_MEDUSA_FORM;
    return {
      Shipping: !!f.Shipping, Pickup: !!f.Pickup,
      ShippingZones: f.ShippingZones || [], PickupZones: f.PickupZones || [],
    };
  }

  // --- Medusa-only Stock Location fulfillment management (sync panel orphan table) -----------------
  // Sloc-keyed equivalents of fulfillmentEnabledFor/handleToggleFulfillment/
  // fulfillmentServiceZonesSummary/handleEnableFulfillmentWithZone above, for a Medusa-only Stock
  // Location's own row — there's no tcPOS `row`/`kumo_location_id` to look one up by here (the whole
  // point of "Medusa-only" is that one never exists), but the live `sloc` object from
  // medusaStockLocations already has everything enableFulfillmentType/enableFulfillmentWithZone need
  // (`.id`, `.name`, `.fulfillment_sets`) — so these take `sloc` directly instead of resolving it via
  // linksByLocationId/medusaStockLocationById. Status keyed the same as the rest of the orphan table
  // (`medusa-${sloc.id}`, via `orphanStatus`); zone drafts live in `slocZoneDrafts`, keyed
  // `${sloc.id}:${type}`.
  function slocFulfillmentEnabled(sloc, type) {
    return (sloc.fulfillment_sets || []).some((fs) => fs.type === type);
  }

  function slocFulfillmentServiceZonesSummary(sloc, type) {
    const fset = (sloc.fulfillment_sets || []).find((fs) => fs.type === type);
    const zones = fset?.service_zones || [];
    if (!zones.length) return null;
    return zones
      .map((z) => {
        const countries = (z.geo_zones || [])
          .filter((g) => g.type === 'country')
          .map((g) => countryReference.find((c) => c.Alpha2 === g.country_code)?.Name || String(g.country_code || '').toUpperCase())
          .join(', ');
        return `${z.name}${countries ? ` — ${countries}` : ' — no countries yet'}`;
      })
      .join('; ');
  }

  async function handleToggleSlocFulfillment(sloc, type, currentlyEnabled) {
    const key = `medusa-${sloc.id}`;
    const label = type === 'pickup' ? 'Pickup' : 'Shipping';
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: `${currentlyEnabled ? 'Disabling' : 'Enabling'} ${label}…`, cls: '' } }));
    const result = currentlyEnabled
      ? await disableFulfillmentType(medusaCallCtx, sloc, type)
      : await enableFulfillmentType(medusaCallCtx, sloc, type);
    if (result.ok) {
      await loadMedusaStockLocations();
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✔ ${label} ${currentlyEnabled ? 'disabled' : 'enabled'}.`, cls: 'ok' } }));
    } else {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${label}: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`, cls: 'err' } }));
    }
  }

  async function handleEnableSlocFulfillmentWithZone(sloc, type, zones) {
    const key = `medusa-${sloc.id}`;
    const draftKey = `${sloc.id}:${type}`;
    const label = type === 'pickup' ? 'Pickup' : 'Shipping';
    const wasAlreadyEnabled = slocFulfillmentEnabled(sloc, type);
    const validationError = serviceZoneValidationError(zones, label);
    if (validationError) { setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${validationError}`, cls: 'err' } })); return; }
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: `${wasAlreadyEnabled ? 'Saving' : 'Enabling'} ${label}…`, cls: '' } }));
    const result = await enableFulfillmentWithZone(medusaCallCtx, sloc, type, zones);
    if (result.ok) {
      await loadMedusaStockLocations();
      setSlocZoneDrafts((prev) => { const next = { ...prev }; delete next[draftKey]; return next; });
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✔ ${fulfillmentSaveSummary(label, wasAlreadyEnabled, result)}`, cls: 'ok' } }));
    } else {
      setOrphanStatus((prev) => ({
        ...prev,
        [key]: {
          text: result.stage === 'zone-or-options'
            ? `✘ ${label} ${wasAlreadyEnabled ? 'changes' : 'was enabled, but its Service Zone/options'} could not be fully ${wasAlreadyEnabled ? 'saved' : 'created'} (${result.status}: ${JSON.stringify(result.data).slice(0, 120)}).`
            : `✘ ${label}: ${result.status} ${JSON.stringify(result.data).slice(0, 150)}`,
          cls: 'err',
        },
      }));
      if (result.stage === 'zone-or-options') {
        await loadMedusaStockLocations();
        setSlocZoneDrafts((prev) => { const next = { ...prev }; delete next[draftKey]; return next; });
      }
    }
  }

  // Sloc-keyed equivalent of handleEditFulfillmentZones above — stages the CURRENT live Service Zones
  // for a Medusa-only Stock Location's own fulfillment type into `slocZoneDrafts`, editable via
  // ServiceZonesEditor. `sloc` already carries `.fulfillment_sets.*.service_zones.*` in full (the live
  // medusaStockLocations fetch), so no re-fetch is needed here.
  function handleEditSlocFulfillmentZones(sloc, type) {
    const draftKey = `${sloc.id}:${type}`;
    const fset = (sloc.fulfillment_sets || []).find((fs) => fs.type === type);
    const zones = zonesFromLiveServiceZones(fset?.service_zones, allPriceKeys);
    setSlocZoneDrafts((prev) => ({
      ...prev,
      [draftKey]: zones.length ? zones : [blankZone(sloc.name, type, 0)],
    }));
  }

  // Flags an existing, untracked Medusa Stock Location (one that showed up as a plain orphan — e.g.
  // created directly in Medusa Admin) as Medusa-only after the fact — the create-form checkbox
  // (handleCreateMedusaOnlyStockLocation) is the normal path, this covers the "it already existed"
  // case. Ledger-only: never touches Medusa itself.
  async function handleMarkMedusaOnly(sloc) {
    const key = `medusa-${sloc.id}`;
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Flagging Medusa-only…', cls: '' } }));
    const result = await ngcpMarkMedusaOnlyStockLocation(sloc.id);
    if (result.ok) {
      await loadMedusaOnlyStockLocations();
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: '✔ Flagged Medusa-only — no tcPOS Location will ever be expected for it.', cls: 'ok' } }));
    } else {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ Could not flag Medusa-only (${result.status}: ${JSON.stringify(result.data).slice(0, 120)}).`, cls: 'err' } }));
    }
  }

  // Undoes a Medusa-only flag (ledger-only, never touches Medusa) — the Stock Location then simply
  // reappears as a normal, actionable orphan below (with the Code/Region "Create in tcPOS" form).
  async function handleUnmarkMedusaOnly(sloc) {
    const key = `medusa-${sloc.id}`;
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Unmarking…', cls: '' } }));
    await ngcpUnmarkMedusaOnlyStockLocation(sloc.id);
    await loadMedusaOnlyStockLocations();
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: '✔ Unmarked — it will show as needing a tcPOS Location again.', cls: 'ok' } }));
  }

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedIds(new Set(result?.locations || []));
  }

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    setListStatus({ text: 'Loading Locations…', cls: '' });
    const [locResult, regResult] = await Promise.all([
      fetchKumoEntities(proxyCall, LOCATIONS_PATH),
      fetchKumoEntities(proxyCall, REGIONS_PATH),
    ]);
    if (Array.isArray(regResult?.data)) setRegions(regResult.data);
    if (locResult.ok && Array.isArray(locResult.data)) {
      setItems(locResult.data);
      setListStatus({ text: '', cls: '' });
      return locResult.data;
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Locations — see Activity log.', cls: 'err' });
      return [];
    }
  }

  useEffect(() => {
    loadArchived();
    loadItems();
    loadLocationMedusaLinks();
    loadLocationHapioLinks();
    loadLocationOdooLinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  useEffect(() => {
    loadMedusaStockLocations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  // Plain NGCP ledger data (this app's own SQLite, not Medusa or tcPOS) — loaded once, independent of
  // either sign-in state.
  useEffect(() => {
    loadMedusaOnlyStockLocations();
  }, []);

  // The Odoo Point of Sale list — only fetched once an Odoo connection exists, and re-fetched if one
  // appears later. Read-only: this page never creates or edits a pos.config, that is the POS Locations
  // tab's job.
  useEffect(() => {
    loadOdooPosConfigs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  async function handleCreate() {
    if (createForm.MedusaOnly) { await handleCreateMedusaOnlyStockLocation(); return; }
    const regionIdNum = Number(createForm.RegionId);
    if (!createForm.Description || !Number.isFinite(regionIdNum)) {
      setCreateStatus({ text: 'Description and Region are required.', cls: 'err' });
      return;
    }
    const codeError = locationCodeError(createForm.Code);
    if (codeError) { setCreateStatus({ text: codeError, cls: 'err' }); return; }
    // Validate the Shipping/Pickup Service Zones (and their Shipping/Return Option pricing) BEFORE
    // touching either system at all — same "fail fast, before any network call" spirit as the
    // Description/Region/Code checks above, so a bad zone setup never leaves a tcPOS Location created
    // with no usable Medusa counterpart behind it.
    if (createForm.Shipping) {
      const err = serviceZoneValidationError(createForm.ShippingZones, 'Shipping');
      if (err) { setCreateStatus({ text: `✘ ${err}`, cls: 'err' }); return; }
    }
    if (createForm.Pickup) {
      const err = serviceZoneValidationError(createForm.PickupZones, 'Pickup');
      if (err) { setCreateStatus({ text: `✘ ${err}`, cls: 'err' }); return; }
    }
    const body = { Code: createForm.Code, Description: createForm.Description, RegionId: regionIdNum };
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, LOCATIONS_PATH, body);
    if (!result.ok) {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
      return;
    }

    // tcPOS's create response isn't always trustworthy for the new Id — same root cause and fix as
    // handleCreateTcposForOrphan below: refresh from tcPOS itself (the authoritative source) via
    // loadItems() rather than optimistically appending `result.data` straight into `items`, and if the
    // response's own Id is missing, fall back to matching on Code (UNIQUE in tcPOS). An undefined Id
    // reaching the Medusa link upsert is exactly what silently broke this before (`JSON.stringify`
    // drops the key, the backend 400s, and nothing here used to notice).
    const freshItems = await loadItems();
    const createdId = result.data?.Id ?? freshItems.find((it) => it.Code === body.Code)?.Id;
    const created = { ...result.data, ...body, Id: createdId };

    // Capture the Medusa-side choices before resetting the form — `createForm` below is the closure's
    // own snapshot from this call, unaffected by the setCreateForm reset that follows. The Medusa
    // name is just the Description — the single field this app uses for both (see stockLocationNameFor).
    const medusaName = stockLocationNameFor(created);
    const wantShipping = createForm.Shipping;
    const wantPickup = createForm.Pickup;
    const wantShippingZones = createForm.ShippingZones;
    const wantPickupZones = createForm.PickupZones;
    // Time zone is the live Region-derived suggestion for a normal country (see suggestedHapioTimeZone's
    // own comment — authoritative, not just a default, since the 2026-08-25 "not editable" instruction),
    // OR the operator's own combobox pick for a multi-timezone country (resolveHapioTimeZone, added
    // 2026-08-27 — see that function's own comment).
    const wantHapioTimeZone = resolveHapioTimeZone(regions, body.RegionId, createForm.HapioTimeZoneOverride);
    const wantHapioResourceSelectionStrategy = createForm.HapioResourceSelectionStrategy;
    setCreateForm(EMPTY_CREATE_FORM);

    if (createdId == null) {
      setCreateStatus({
        text: `✘ Created in tcPOS, but could not determine its new Id (not in the response, and no match by Code "${body.Code}" after refresh) — refresh the list to find it; no Medusa Stock Location was created.`,
        cls: 'err',
      });
      return;
    }
    selectRow(created);

    // NGCP is the source of truth: creating a tcPOS Location here always also creates the matching
    // Medusa Stock Location (when Medusa is reachable) — this is the one place that fan-out happens,
    // not something the admin has to remember to do separately. If Medusa isn't signed in, or the
    // create fails there, the tcPOS side still stands (it's already saved above) — the sync panel
    // below will pick it up as a tcPOS-side orphan to retry later.
    const messages = [`✔ Created in tcPOS — Id ${createdId}.`];
    if (medusaSignedIn) {
      const medusaResult = await medusaCallCtx('POST', '/admin/stock-locations', { name: medusaName });
      const sloc = medusaResult.data?.stock_location;
      if (medusaResult.ok && sloc?.id) {
        const linkResult = await ngcpUpsertLocationMedusaLink({ kumo_location_id: createdId, medusa_stock_location_id: sloc.id });
        const { errors } = await applyInitialFulfillmentFlags(medusaCallCtx, sloc, {
          Shipping: wantShipping, Pickup: wantPickup, ShippingZones: wantShippingZones, PickupZones: wantPickupZones,
        });
        await Promise.all([loadLocationMedusaLinks(), loadMedusaStockLocations()]);
        if (linkResult.ok) {
          messages.push(`✔ Created matching Stock Location in Medusa ("${sloc.name}").`);
        } else {
          messages.push(`✘ Stock Location "${sloc.name}" was created in Medusa but the link was NOT saved (${linkResult.status}) — it will show as an orphan pair below; use "Link →" there to fix it.`);
        }
        if (errors.length) messages.push(`✘ ${errors.join(' ')}`);
      } else {
        messages.push(`✘ Medusa Stock Location: ${medusaResult.status} ${JSON.stringify(medusaResult.data).slice(0, 150)} — create it from the sync panel below.`);
      }
    } else {
      messages.push('ℹ Not signed in to Medusa — no Stock Location created there yet; use the sync panel below once connected.');
    }

    // Same "NGCP is the source of truth, fan out automatically" principle as the Medusa block just
    // above, added 2026-08-25 per explicit instruction ("as well as future new locations will create
    // the hapio version as well"). Hapio's own name reuses the same Description-derived value as the
    // Medusa Stock Location (medusaName) — one field for both, same philosophy as
    // stockLocationNameFor's own history.
    if (engineConfigured) {
      const hapioResult = await engineCallCtx('POST', '/lounges', {
        name: medusaName, time_zone: wantHapioTimeZone, resource_selection_strategy: wantHapioResourceSelectionStrategy,
      });
      const hapioLoc = hapioResult.data?.data || hapioResult.data;
      if (hapioResult.ok && hapioLoc?.id) {
        const hapioLinkResult = await ngcpUpsertLocationHapioLink({ kumo_location_id: createdId, hapio_location_id: hapioLoc.id });
        await loadLocationHapioLinks();
        if (hapioLinkResult.ok) {
          messages.push('✔ Created matching Location in Hapio.');
        } else {
          messages.push(`✘ Location was created in Hapio (id ${hapioLoc.id} — see Activity log) but the link was NOT saved (${hapioLinkResult.status}) — link it via the ngcp_location_link table's hapio_location_id column directly, or delete the duplicate in the Hapio Portal and retry from the sync panel below.`);
        }
      } else {
        messages.push(`✘ Hapio Location: ${hapioResult.status} ${JSON.stringify(hapioResult.data).slice(0, 150)} — create it from the "Hapio Location sync" panel below.`);
      }
    } else {
      messages.push('ℹ Hapio not configured — no Location created there yet; use the "Hapio Location sync" panel below once connected.');
    }
    setCreateStatus({ text: messages.join(' '), cls: messages.some((m) => m.startsWith('✘')) ? 'err' : 'ok' });
  }

  // Creates a Stock Location directly in Medusa with NO tcPOS Location at all, and flags it
  // Medusa-only in `ngcp_medusa_only_stock_location` right away — per explicit instruction: "I can
  // have orphan Stock location in Medusa that doesn't have a pendant location in tcPOS ... they will
  // never have a tcPOS pendant." Structurally this is handleCreateMedusaForOrphan's own Medusa-create
  // step (same bare `POST /admin/stock-locations` + applyInitialFulfillmentFlags), just with no `row`
  // to link against afterward — the mark-as-Medusa-only call takes the place of the link upsert.
  async function handleCreateMedusaOnlyStockLocation() {
    if (!createForm.Description) { setCreateStatus({ text: 'Description is required.', cls: 'err' }); return; }
    // Same "fail fast before any network call" validation as handleCreate itself — Code/Region don't
    // apply here (see EMPTY_CREATE_FORM's own comment on MedusaOnly), so nothing to check for those.
    if (createForm.Shipping) {
      const err = serviceZoneValidationError(createForm.ShippingZones, 'Shipping');
      if (err) { setCreateStatus({ text: `✘ ${err}`, cls: 'err' }); return; }
    }
    if (createForm.Pickup) {
      const err = serviceZoneValidationError(createForm.PickupZones, 'Pickup');
      if (err) { setCreateStatus({ text: `✘ ${err}`, cls: 'err' }); return; }
    }
    if (!medusaSignedIn) {
      setCreateStatus({ text: 'Sign in to Medusa (see "Connection settings" at the top of the page) to create a Medusa-only Stock Location.', cls: 'err' });
      return;
    }
    setCreateStatus({ text: 'Creating in Medusa…', cls: '' });
    const name = createForm.Description;
    const wantShipping = createForm.Shipping;
    const wantPickup = createForm.Pickup;
    const wantShippingZones = createForm.ShippingZones;
    const wantPickupZones = createForm.PickupZones;
    const result = await medusaCallCtx('POST', '/admin/stock-locations', { name });
    const sloc = result.data?.stock_location;
    if (!result.ok || !sloc?.id) {
      setCreateStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    setCreateForm(EMPTY_CREATE_FORM);
    const markResult = await ngcpMarkMedusaOnlyStockLocation(sloc.id);
    const { errors } = await applyInitialFulfillmentFlags(medusaCallCtx, sloc, {
      Shipping: wantShipping, Pickup: wantPickup, ShippingZones: wantShippingZones, PickupZones: wantPickupZones,
    });
    await Promise.all([loadMedusaOnlyStockLocations(), loadMedusaStockLocations()]);
    const messages = markResult.ok
      ? [`✔ Created "${sloc.name}" in Medusa — flagged Medusa-only (no tcPOS Location).`]
      : [`✘ Created "${sloc.name}" in Medusa, but flagging it Medusa-only failed (${markResult.status}: ${JSON.stringify(markResult.data).slice(0, 120)}) — it will show as a plain orphan below until flagged; use the panel's own "Mark Medusa-only" there.`];
    if (errors.length) messages.push(`✘ ${errors.join(' ')}`);
    setCreateStatus({ text: messages.join(' '), cls: messages.some((m) => m.startsWith('✘')) ? 'err' : 'ok' });
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      setZoneDrafts({}); // never carry a half-filled Shipping/Pickup zone draft from one row to another
      if (prev === row.Id) { setDescriptionConflict(null); return null; }
      const link = linksByLocationId.get(row.Id);
      const liveMedusaName = link ? medusaStockLocationById.get(link.medusa_stock_location_id)?.name : null;
      const tcposDescription = row.Description ?? '';
      // Only a genuine, already-linked mismatch counts as "drift" needing a resolve prompt — an
      // unlinked Location, or one whose Medusa catalog entry hasn't loaded yet, has nothing to compare.
      const drifted = !!link && liveMedusaName != null && normalizeForMatch(liveMedusaName) !== normalizeForMatch(tcposDescription);
      // Hapio resource_selection_strategy seeds with a placeholder default immediately (so the box
      // never shows a blank select), then gets overwritten below the moment the row's actual live
      // Hapio Location loads. For a normal (single-timezone) country there is still no HapioTimeZone
      // field at all (2026-08-25: "timezone IANA is also not editable, it flows automatically from the
      // region") — the edit box below displays suggestedHapioTimeZone(regions, editForm.RegionId)
      // directly, computed fresh on every render. REVISED 2026-08-27: `HapioTimeZoneOverride` seeds blank
      // here (so it defaults to the Region's own suggestion until the live fetch below resolves) and, for
      // a multi-timezone country ONLY, gets set to this row's actual current Hapio time zone the moment
      // that fetch completes — so opening a Location that already has a real per-Location override set
      // shows and preserves that value instead of silently reverting to the Region's own default on Save.
      setEditForm({
        Code: row.Code ?? '',
        Description: tcposDescription,
        RegionId: row.RegionId != null ? String(row.RegionId) : '',
        HapioTimeZoneOverride: '',
        HapioResourceSelectionStrategy: 'randomize',
      });
      setDescriptionConflict(drifted ? { tcposValue: tcposDescription, medusaValue: liveMedusaName } : null);
      setSaveStatus({ text: '', cls: '' });
      setHapioEditStatus({ text: '', cls: '' });

      // Fetch this row's REAL current Hapio Location (if one is linked) so the resource selection
      // strategy select reflects what Hapio actually has — Hapio Locations aren't otherwise loaded in
      // bulk on this page (see linksByLocationIdHapio's own comment), so this is a one-off GET fired
      // when the row opens, same pattern the medusaRegions effect elsewhere in this file uses for an
      // on-demand fetch outside of a bulk load. The response's own time_zone is used ONLY to seed
      // `HapioTimeZoneOverride` for a multi-timezone-country Region (REVISED 2026-08-27 — see
      // isMultiTimezoneCountry/resolveHapioTimeZone's own comments) — for every other (single-timezone)
      // country it's still deliberately ignored, exactly as before: this page never displays or trusts
      // Hapio's stored time_zone as anything but a mirror of the Region there, and if it has drifted
      // (e.g. from a manual edit in the Hapio Portal), the next successful Save still silently corrects
      // it back to the Region's own suggestion.
      const hapioLinkForFetch = linksByLocationIdHapio.get(row.Id);
      if (hapioLinkForFetch && engineConfigured) {
        setHapioEditStatus({ text: 'Loading current Hapio Location fields…', cls: '' });
        engineCallCtx('GET', `/lounges/${hapioLinkForFetch.hapio_location_id}`).then((hapioResult) => {
          const hapioLoc = hapioResult.data?.data || hapioResult.data;
          if (hapioResult.ok && hapioLoc) {
            const seedTimeZoneOverride = (isMultiTimezoneCountry(regions, row.RegionId) && hapioLoc.time_zone) ? hapioLoc.time_zone : '';
            setEditForm((f) => ({
              ...f,
              HapioTimeZoneOverride: seedTimeZoneOverride,
              HapioResourceSelectionStrategy: hapioLoc.resource_selection_strategy || f.HapioResourceSelectionStrategy,
            }));
            setHapioEditStatus({ text: '', cls: '' });
          } else {
            setHapioEditStatus({
              text: `✘ Could not load the current Hapio Location (${hapioResult.status}) — showing a default resource selection strategy instead; Save below will still overwrite Hapio with whatever is selected.`,
              cls: 'err',
            });
          }
        });
      }
      return row.Id;
    });
  }

  // The single Description field can only hold one value at a time, so "resolving" a conflict just
  // means choosing which side's current value goes into it — Save (below) then pushes that same
  // value to whichever side doesn't have it yet.
  function resolveDescriptionConflict(which) {
    if (!descriptionConflict) return;
    const value = which === 'tcpos' ? descriptionConflict.tcposValue : descriptionConflict.medusaValue;
    setEditForm((f) => ({ ...f, Description: value }));
    setDescriptionConflict(null);
  }

  async function handleSaveEdit(row) {
    const regionIdNum = Number(editForm.RegionId);
    if (!Number.isFinite(regionIdNum)) { setSaveStatus({ text: 'Pick a Region.', cls: 'err' }); return; }
    const codeError = locationCodeError(editForm.Code);
    if (codeError) { setSaveStatus({ text: codeError, cls: 'err' }); return; }
    const body = { Code: editForm.Code, Description: editForm.Description, RegionId: regionIdNum };
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, LOCATIONS_PATH, row.Id, body);
    if (!result.ok) {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
    const messages = ['✔ Saved in tcPOS.'];
    // NOTE: this used to cascade a changed Description down to every Shop attached to this Location
    // (see the "always synced" design from a previous round). Per explicit instruction to allow a
    // Shop's Description to intentionally differ from its Location's, that automatic overwrite was
    // removed — silently pushing this edit onto every child Shop would blow away any customization an
    // admin had just confirmed as intentional in "Manage Shops (tcPOS)". A Shop's Description only ever
    // changes there now, with its own "is this intentional?" prompt.

    // Keep the Medusa side's name matching too, if this Location is linked and the Description
    // actually changed from what Medusa currently has — per explicit instruction that Description is
    // the one field driving both. There's no link-table field to keep in sync afterward (it doesn't
    // cache a name — see medusaStockLocationLabel); this call goes straight to Medusa.
    const link = linksByLocationId.get(row.Id);
    if (link && medusaSignedIn) {
      const currentMedusaName = medusaStockLocationById.get(link.medusa_stock_location_id)?.name;
      const desiredMedusaName = (editForm.Description || '').trim();
      if (desiredMedusaName && desiredMedusaName !== currentMedusaName) {
        const medusaResult = await medusaCallCtx('POST', `/admin/stock-locations/${link.medusa_stock_location_id}`, { name: desiredMedusaName });
        if (medusaResult.ok) {
          await loadMedusaStockLocations();
          messages.push(`✔ Updated Medusa Stock Location name to "${desiredMedusaName}".`);
        } else {
          messages.push(`✘ Could not update Medusa Stock Location name (${medusaResult.status}: ${JSON.stringify(medusaResult.data).slice(0, 120)}).`);
        }
      }
    }

    // Push the edit box's Hapio fields (time zone / resource selection strategy) to the linked Hapio
    // Location too — added 2026-08-25 ("the edition box of the list of the location must support the
    // edition of the hapio fields"). Unconditional PATCH whenever a link exists and Hapio is configured
    // (not diffed against the last-loaded value first, unlike the Medusa name above) — simpler, and
    // harmless: Hapio's PATCH is a no-op if nothing actually changed. Nothing to push if this Location
    // has no Hapio Location yet — that's still created from the "Hapio Location sync" panel above, not
    // from here. Time zone is suggestedHapioTimeZone(regions, regionIdNum) — the Region this same Save
    // just set — for a normal (single-timezone) country, exactly as before (2026-08-25: "timezone IANA is
    // also not editable, it flows automatically from the region"); this still means changing a Location's
    // Region and saving here immediately re-derives and pushes the new Region's time zone to Hapio, on
    // top of RegionsManagerPage.jsx's own propagateTimezoneToHapio, which instead handles a Region's
    // Timezone itself changing. REVISED 2026-08-27: for a multi-timezone-country Region, it's instead the
    // operator's own combobox pick (editForm.HapioTimeZoneOverride) via resolveHapioTimeZone — see that
    // function's own comment.
    const hapioLink = linksByLocationIdHapio.get(row.Id);
    if (hapioLink && engineConfigured) {
      const hapioResult = await engineCallCtx('PATCH', `/lounges/${hapioLink.hapio_location_id}`, {
        time_zone: resolveHapioTimeZone(regions, regionIdNum, editForm.HapioTimeZoneOverride),
        resource_selection_strategy: editForm.HapioResourceSelectionStrategy,
      });
      messages.push(
        hapioResult.ok
          ? '✔ Updated Hapio Location.'
          : `✘ Could not update Hapio Location (${hapioResult.status}: ${JSON.stringify(hapioResult.data).slice(0, 150)}).`
      );
    }
    setSaveStatus({ text: messages.join(' '), cls: messages.some((m) => m.startsWith('✘')) ? 'err' : 'ok' });
  }

  async function handleToggleArchive(row, archived) {
    await ngcpSetArchived('location', row.Id, archived);
    setArchivedIds((prev) => {
      const next = new Set(prev);
      if (archived) next.add(row.Id); else next.delete(row.Id);
      return next;
    });
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Location ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, LOCATIONS_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}) — likely still referenced (a Shop still under it). ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' },
      }));
      return;
    }
    // Deleting the tcPOS Location now also deletes its linked Medusa Stock Location — per explicit
    // instruction ("deletion of a location actually doesn't remove the Medusa one, it removes only
    // the tcPOS one"), this used to be ledger-only (forget the link, leave the Stock Location
    // standing so it reappeared as a Medusa-side orphan). Medusa's own native
    // `DELETE /admin/stock-locations/:id` (no custom route needed — same as every other Stock
    // Location call in this page) does the real removal. The link is always forgotten afterward
    // regardless of whether the Medusa call itself succeeds (same as before) — if it fails (not
    // signed in, or Medusa rejects it), the Stock Location just reappears as a Medusa-side orphan
    // below, same fallback as always, rather than the delete failing outright.
    const link = linksByLocationId.get(row.Id);
    const messages = [`✔ Deleted Location ${row.Id} in tcPOS.`];
    if (link) {
      if (medusaSignedIn) {
        const medusaResult = await medusaCallCtx('DELETE', `/admin/stock-locations/${link.medusa_stock_location_id}`);
        messages.push(
          medusaResult.ok
            ? '✔ Deleted its Medusa Stock Location too.'
            : `✘ Could not delete its Medusa Stock Location (${medusaResult.status}: ${JSON.stringify(medusaResult.data).slice(0, 150)}) — it will show as a Medusa-side orphan below; delete it by hand in Medusa Admin if needed.`
        );
      } else {
        messages.push('ℹ Not signed in to Medusa — its Stock Location was NOT deleted; it will show as a Medusa-side orphan below until removed by hand.');
      }
    }
    // Deleting the tcPOS Location also deletes its linked Hapio Location, added 2026-08-25 per
    // explicit instruction ("Update the deletion accordingly"). Unlike the Medusa Stock Location
    // above (deliberately kept standing as an orphan since one can carry inventory/order history),
    // Hapio Locations carry no fiscal/order history at all (hapio_region_creation.md §2) — there's no
    // equivalent reason to leave one behind, so this actually calls Hapio's own
    // `DELETE /locations/{id}` rather than just forgetting the link. A failure there (not configured,
    // or Hapio rejects it) still doesn't block the tcPOS delete — same fallback as the Medusa case.
    const hapioLink = linksByLocationIdHapio.get(row.Id);
    if (hapioLink) {
      if (engineConfigured) {
        const hapioResult = await engineCallCtx('DELETE', `/lounges/${hapioLink.hapio_location_id}`);
        messages.push(
          hapioResult.ok
            ? '✔ Deleted its Hapio Location too.'
            : `✘ Could not delete its Hapio Location (${hapioResult.status}: ${JSON.stringify(hapioResult.data).slice(0, 150)}) — delete it by hand in the Hapio Portal if needed.`
        );
      } else {
        messages.push('ℹ Hapio not configured — its Hapio Location was NOT deleted; delete it by hand in the Hapio Portal if needed.');
      }
    }
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    await ngcpSetArchived('location', row.Id, false);
    setArchivedIds((prev) => { const next = new Set(prev); next.delete(row.Id); return next; });
    setSelectedId((prev) => (prev === row.Id ? null : prev));
    // Ledger-only cleanup — never touches Medusa itself (that already happened above, if it was
    // going to). Ignore a 404 here (nothing to forget if it was never linked).
    await ngcpDeleteLocationMedusaLink(row.Id);
    // Ledger-only cleanup for the Hapio link too — the live Hapio Location itself was already deleted
    // (or attempted) just above, unlike the Medusa case which never touches the live side here.
    await ngcpDeleteLocationHapioLink(row.Id);
    await Promise.all([loadLocationMedusaLinks(), loadMedusaStockLocations(), loadLocationHapioLinks()]);
    // The deleted row is gone from `items` by now, so there's no row left to show a per-row status
    // on — surface the outcome (including the Medusa-side result) on the list's own status line
    // instead, same one `loadItems()` uses for load errors.
    setListStatus({ text: messages.join(' '), cls: messages.some((m) => m.startsWith('✘')) ? 'err' : 'ok' });
  }

  // --- Orphan reconciliation (Medusa Stock Location sync panel) -----------------------------------
  const tcposOrphans = (items || []).filter((it) => !linksByLocationId.has(it.Id));
  // --- Orphan reconciliation (Hapio Location sync panel) -------------------------------------------
  // Forward direction only (a tcPOS Location with no Hapio Location yet) — unlike the Medusa panel,
  // this page doesn't also track/reconcile the reverse (a Hapio Location with no tcPOS pendant); that
  // wasn't asked for and Hapio Locations are always created FROM a tcPOS Location here, never the
  // other way around, so a reverse orphan would only ever come from something created by hand
  // directly in the Hapio Portal — out of scope for now.
  const hapioOrphans = (items || []).filter((it) => !linksByLocationIdHapio.has(it.Id));
  // Every Medusa Stock Location with no tcPOS Location linked to it — split into the two kinds this
  // page now distinguishes (2026-08-24 follow-up): a genuine cross-system orphan that's MISSING its
  // tcPOS counterpart (still needs the "Create in tcPOS" action below), vs one flagged Medusa-only in
  // `ngcp_medusa_only_stock_location` that will NEVER have one, by design (see
  // handleCreateMedusaOnlyStockLocation/handleMarkMedusaOnly). Both render in the same table — "appear
  // correctly in the list" per the explicit instruction — just with different actions per row.
  const stockLocationOrphans = (medusaStockLocations || []).filter((sl) => !linkedStockLocationIds.has(sl.id));
  const medusaOnlyOrphans = stockLocationOrphans.filter((sl) => medusaOnlyStockLocationIds.has(sl.id));
  const trueStockLocationOrphans = stockLocationOrphans.filter((sl) => !medusaOnlyStockLocationIds.has(sl.id));

  async function handleCreateMedusaForOrphan(row) {
    const key = `tcpos-${row.Id}`;
    const form = orphanMedusaFormFor(row);
    // Same "fail fast before any network call" validation as handleCreate — see that function's own
    // comment on why this needs to happen before creating anything in Medusa.
    if (form.Shipping) {
      const err = serviceZoneValidationError(form.ShippingZones, 'Shipping');
      if (err) { setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${err}`, cls: 'err' } })); return; }
    }
    if (form.Pickup) {
      const err = serviceZoneValidationError(form.PickupZones, 'Pickup');
      if (err) { setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${err}`, cls: 'err' } })); return; }
    }
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Creating in Medusa…', cls: '' } }));
    const name = stockLocationNameFor(row);
    const result = await medusaCallCtx('POST', '/admin/stock-locations', { name });
    const sloc = result.data?.stock_location;
    if (result.ok && sloc?.id) {
      const linkResult = await ngcpUpsertLocationMedusaLink({ kumo_location_id: row.Id, medusa_stock_location_id: sloc.id });
      const { errors } = await applyInitialFulfillmentFlags(medusaCallCtx, sloc, form);
      await Promise.all([loadLocationMedusaLinks(), loadMedusaStockLocations()]);
      const parts = linkResult.ok
        ? [`✔ Created "${sloc.name}" in Medusa and linked.`]
        : [`✘ Created "${sloc.name}" in Medusa, but saving the link failed (${linkResult.status}: ${JSON.stringify(linkResult.data).slice(0, 120)}) — it will still show as an orphan pair; try "Link →" above once it appears.`];
      if (errors.length) parts.push(`✘ ${errors.join(' ')}`);
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: parts.join(' '), cls: parts.some((p) => p.startsWith('✘')) ? 'err' : 'ok' } }));
    } else {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 150)}`, cls: 'err' } }));
    }
  }

  // Same shape as handleCreateMedusaForOrphan just above, for the "Hapio Location sync" panel's
  // "Create in Hapio →" action — added 2026-08-25 per explicit instruction ("Enable the creation of
  // the actual locations in hapio"). Unlike Medusa's version there's no Service Zone validation (Hapio
  // Locations have nothing analogous). Time zone is suggestedHapioTimeZone(regions, row.RegionId) for a
  // normal country (authoritative, not just a default, since the 2026-08-25 "not editable" instruction),
  // or the per-row combobox pick (form.TimeZoneOverride) for a multi-timezone-country Region — REVISED
  // 2026-08-27, via resolveHapioTimeZone (see that function's own comment).
  async function handleCreateHapioForOrphan(row) {
    const key = `hapio-${row.Id}`;
    const form = orphanHapioForms[row.Id] || DEFAULT_ORPHAN_HAPIO_FORM;
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Creating in Hapio…', cls: '' } }));
    const name = stockLocationNameFor(row);
    const result = await engineCallCtx('POST', '/lounges', {
      name, time_zone: resolveHapioTimeZone(regions, row.RegionId, form.TimeZoneOverride), resource_selection_strategy: form.ResourceSelectionStrategy,
    });
    const hapioLoc = result.data?.data || result.data;
    if (result.ok && hapioLoc?.id) {
      const linkResult = await ngcpUpsertLocationHapioLink({ kumo_location_id: row.Id, hapio_location_id: hapioLoc.id });
      await loadLocationHapioLinks();
      setOrphanStatus((prev) => ({
        ...prev,
        [key]: linkResult.ok
          ? { text: `✔ Created "${name}" in Hapio and linked.`, cls: 'ok' }
          : { text: `✘ Created "${name}" in Hapio (id ${hapioLoc.id}), but saving the link failed (${linkResult.status}) — link it via the ngcp_location_link table's hapio_location_id column directly, or delete the duplicate in the Hapio Portal and retry.`, cls: 'err' },
      }));
    } else {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 150)}`, cls: 'err' } }));
    }
  }

  async function handleCreateTcposForOrphan(sloc) {
    const key = `medusa-${sloc.id}`;
    const form = orphanTcposForms[sloc.id] || {};
    const regionIdNum = Number(form.RegionId);
    if (!Number.isFinite(regionIdNum)) {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Region is required.', cls: 'err' } }));
      return;
    }
    const codeError = locationCodeError(form.Code);
    if (codeError) { setOrphanStatus((prev) => ({ ...prev, [key]: { text: codeError, cls: 'err' } })); return; }
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Creating in tcPOS…', cls: '' } }));
    const body = { Code: form.Code, Description: sloc.name, RegionId: regionIdNum };
    const result = await createKumoEntity(proxyCall, LOCATIONS_PATH, body);
    if (!result.ok) {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' } }));
      return;
    }
    // tcPOS's create response isn't always trustworthy for the new Id — refresh from tcPOS itself
    // (the authoritative source) and, if the response's own Id is missing, fall back to matching on
    // Code, which is UNIQUE in tcPOS (confirmed on the `regions` table in the SQL Server schema dump;
    // `Locations` carries the same constraint) — this is what was silently failing before: an
    // undefined Id was passed straight into the link upsert, `JSON.stringify` dropped the key, and
    // the backend 400'd without the UI ever noticing.
    const freshItems = await loadItems();
    const createdId = result.data?.Id ?? freshItems.find((it) => it.Code === body.Code)?.Id;
    if (createdId == null) {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ Created in tcPOS, but could not determine its new Id (not in the response, and no match by Code "${body.Code}" after refresh) — refresh the list and link it manually.`, cls: 'err' } }));
      return;
    }
    const linkResult = await ngcpUpsertLocationMedusaLink({ kumo_location_id: createdId, medusa_stock_location_id: sloc.id });
    await loadLocationMedusaLinks();
    if (linkResult.ok) {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✔ Created Location "${body.Code}" in tcPOS and linked.`, cls: 'ok' } }));
    } else {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ Created Location "${body.Code}" in tcPOS, but saving the link failed (${linkResult.status}: ${JSON.stringify(linkResult.data).slice(0, 120)}) — it will still show as an orphan pair; try "Link →" below once it appears.`, cls: 'err' } }));
    }
  }

  // --- Possible-match detection ---------------------------------------------------------------
  // Suggests linking an *already-existing* orphan pair together (no entity creation on either side)
  // — for the case where the same real-world location exists on both sides already, just never got
  // recorded in the link table (e.g. both created independently before this page existed). Exact
  // normalized-name equality is claimed first (greedy) so a tcPOS orphan and a Medusa orphan are each
  // only ever offered in one suggested pair, never double-booked across two.
  const possibleMatches = useMemo(() => {
    const usedSloc = new Set();
    const pairs = [];
    // Pass 1: exact match on the normalized default Medusa name (the tcPOS Description, or Code/id
    // fallback — see stockLocationNameFor) vs. the Medusa Stock Location's actual name.
    for (const loc of tcposOrphans) {
      const locName = normalizeForMatch(stockLocationNameFor(loc));
      // Only ever matched against a TRUE orphan — one flagged Medusa-only will never have a tcPOS
      // counterpart, so it's excluded from matching entirely (see trueStockLocationOrphans above).
      const hit = trueStockLocationOrphans.find((sl) => !usedSloc.has(sl.id) && normalizeForMatch(sl.name) === locName);
      if (hit) { usedSloc.add(hit.id); pairs.push({ loc, sloc: hit, reason: 'exact name match' }); }
    }
    // Pass 2: weaker heuristic — the tcPOS Code appears inside the Medusa name (or vice versa), for
    // pairs a Medusa Stock Location was renamed after creation, or created by hand with a shorter name.
    for (const loc of tcposOrphans) {
      if (pairs.some((p) => p.loc.Id === loc.Id)) continue;
      const code = normalizeForMatch(loc.Code);
      if (!code) continue;
      const hit = trueStockLocationOrphans.find((sl) => !usedSloc.has(sl.id) && normalizeForMatch(sl.name).includes(code));
      if (hit) { usedSloc.add(hit.id); pairs.push({ loc, sloc: hit, reason: `Code "${loc.Code}" found in Medusa name` }); }
    }
    return pairs;
  }, [tcposOrphans, trueStockLocationOrphans]);

  async function handleLinkMatch(loc, sloc) {
    const key = `match-${loc.Id}-${sloc.id}`;
    setOrphanStatus((prev) => ({ ...prev, [key]: { text: 'Linking…', cls: '' } }));
    const linkResult = await ngcpUpsertLocationMedusaLink({ kumo_location_id: loc.Id, medusa_stock_location_id: sloc.id });
    if (linkResult.ok) {
      await loadLocationMedusaLinks();
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✔ Linked "${loc.Code}" ↔ "${sloc.name}".`, cls: 'ok' } }));
    } else {
      setOrphanStatus((prev) => ({ ...prev, [key]: { text: `✘ ${linkResult.status}: ${JSON.stringify(linkResult.data).slice(0, 150)}`, cls: 'err' } }));
    }
  }

  const visibleItems = (items || []).filter((it) => showArchived || !archivedIds.has(it.Id));

  return (
    <div className="card">
      <h2>Locations — manage</h2>
      <p className="desc">
        Every Location in your tcPOS deployment — create, edit, archive (hide from this app's own comboboxes
        only) or delete (a real DELETE against tcPOS; will fail if a Shop still references it). Click a row
        in the list to open it and manage its details. This is a flat list across every Region — see
        "View Hierarchy" for the Region ▸ Location ▸ Shop tree view instead.
        {' '}NGCP is the source of truth for the tcPOS↔Medusa link: creating a Location below always also
        creates its matching Medusa Stock Location.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Locations.</p>
      ) : (
        <>
          <p className="desc" style={{ marginTop: 4 }}>Create a new location:</p>
          <label className="checkbox-line" style={{ marginTop: 4 }}>
            <input
              type="checkbox" checked={createForm.MedusaOnly}
              onChange={(e) => setCreateForm((f) => ({ ...f, MedusaOnly: e.target.checked }))}
            />
            <span>Medusa-only Stock Location — no tcPOS Location (it will never have one)</span>
          </label>
          <div className="row">
            <div>
              <label>Code</label>
              <input
                type="text" maxLength={20} placeholder="ZH-01" title={LOCATION_CODE_HINT} value={createForm.Code}
                disabled={createForm.MedusaOnly}
                onChange={(e) => setCreateForm((f) => ({ ...f, Code: e.target.value }))}
              />
            </div>
            <div>
              <label>Description</label>
              <input
                type="text" maxLength={40} placeholder="Zurich Lounge" value={createForm.Description}
                onChange={(e) => setCreateForm((f) => ({ ...f, Description: e.target.value }))}
              />
            </div>
            <div>
              <label>Region</label>
              <select
                value={createForm.RegionId} disabled={createForm.MedusaOnly}
                onChange={(e) => setCreateForm((f) => ({ ...f, RegionId: e.target.value, HapioTimeZoneOverride: '' }))}
              >
                <option value="">— select —</option>
                {regionOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label>Fulfillment</label>
              <div className="btn-row" style={{ marginTop: 6 }}>
                <label className="checkbox-line" style={{ marginTop: 0 }}>
                  <input
                    type="checkbox" checked={createForm.Shipping}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setCreateForm((f) => ({
                        ...f,
                        Shipping: checked,
                        ShippingZones: checked && f.ShippingZones.length === 0
                          ? [seedFirstZone(f.Description || f.Code || 'Location', 'shipping', f.RegionId)] : f.ShippingZones,
                      }));
                    }}
                  />
                  <span>Shipping</span>
                </label>
                <label className="checkbox-line" style={{ marginTop: 0 }}>
                  <input
                    type="checkbox" checked={createForm.Pickup}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setCreateForm((f) => ({
                        ...f,
                        Pickup: checked,
                        PickupZones: checked && f.PickupZones.length === 0
                          ? [seedFirstZone(f.Description || f.Code || 'Location', 'pickup', f.RegionId)] : f.PickupZones,
                      }));
                    }}
                  />
                  <span>Pickup</span>
                </label>
              </div>
            </div>
          </div>
          <div className="row">
            <div>
              <label className="opt">Hapio time zone (IANA)</label>
              {!createForm.MedusaOnly && isMultiTimezoneCountry(regions, createForm.RegionId) ? (
                <>
                  <select
                    value={createForm.HapioTimeZoneOverride || suggestedHapioTimeZone(regions, createForm.RegionId)}
                    onChange={(e) => setCreateForm((f) => ({ ...f, HapioTimeZoneOverride: e.target.value }))}
                  >
                    {IANA_TIMEZONE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  <p className="hint" style={{ marginTop: 2 }}>
                    This Region's country spans more than one real time zone (added 2026-08-27 — a Region
                    with no Timezone set was otherwise silently defaulting to Europe/Zurich) — pick the
                    zone THIS Location actually sits in.
                  </p>
                </>
              ) : (
                <input
                  type="text" value={createForm.MedusaOnly ? '—' : suggestedHapioTimeZone(regions, createForm.RegionId)}
                  disabled title="Derived automatically from the Region above — not editable here. Change the Region's own Timezone (Manage Regions) to change this."
                />
              )}
            </div>
            <div>
              <label>Hapio resource selection strategy</label>
              <select
                value={createForm.HapioResourceSelectionStrategy} disabled={createForm.MedusaOnly}
                onChange={(e) => setCreateForm((f) => ({ ...f, HapioResourceSelectionStrategy: e.target.value }))}
              >
                <option value="randomize">randomize</option>
                <option value="prioritize">prioritize</option>
                <option value="equalize">equalize</option>
              </select>
            </div>
          </div>
          {createForm.Shipping && (
            <ServiceZonesEditor
              label="Shipping" zones={createForm.ShippingZones}
              onChange={(zones) => setCreateForm((f) => ({ ...f, ShippingZones: zones }))}
              addZone={() => setCreateForm((f) => ({
                ...f,
                ShippingZones: [...f.ShippingZones, blankZone(f.Description || f.Code || 'Location', 'shipping', f.ShippingZones.length)],
              }))}
              countryOptions={countryOptions} currencyOptions={currencyOptions} medusaRegionOptions={medusaRegionOptions}
              shippingProfileOptions={shippingProfileOptions} providerOptions={providerOptions} shippingOptionTypeOptions={shippingOptionTypeOptions}
            />
          )}
          {createForm.Pickup && (
            <ServiceZonesEditor
              label="Pickup" zones={createForm.PickupZones}
              onChange={(zones) => setCreateForm((f) => ({ ...f, PickupZones: zones }))}
              addZone={() => setCreateForm((f) => ({
                ...f,
                PickupZones: [...f.PickupZones, blankZone(f.Description || f.Code || 'Location', 'pickup', f.PickupZones.length)],
              }))}
              countryOptions={countryOptions} currencyOptions={currencyOptions} medusaRegionOptions={medusaRegionOptions}
              shippingProfileOptions={shippingProfileOptions} providerOptions={providerOptions} shippingOptionTypeOptions={shippingOptionTypeOptions}
            />
          )}
          <p className="hint" style={{ marginTop: 4 }}>
            {LOCATION_CODE_HINT} Description is the one field used for both tcPOS and the Medusa Stock
            Location's name — no separate field to keep in sync. Shipping/Pickup enable that fulfillment
            type on the Stock Location and (per its own Service Zone above) which countries it covers —
            defaulting to the selected Region's own Country, editable before you create; both only apply
            if signed in to Medusa when you create the location.
            {' '}Ticking "Medusa-only" creates the Stock Location directly in Medusa with no tcPOS
            Location at all — Code and Region don't apply (there's no tcPOS row for them to belong to),
            but Shipping/Pickup and their Service Zones/Options still work exactly the same. It's
            flagged in NGCP as intentionally tcPOS-less, so it shows up clearly (not as an unresolved
            orphan) in the "Medusa Stock Location sync" panel below.
          </p>
          <div className="btn-row">
            <button className="btn" onClick={handleCreate}>{createForm.MedusaOnly ? 'Create Stock Location in Medusa' : 'Create location'}</button>
            <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
          </div>
          <p className="hint">Click a row below to open it — its fields, and its Region.</p>

          <div className="btn-row" style={{ marginTop: 18 }}>
            <button className="btn secondary" onClick={loadItems}>Refresh list</button>
            <label className="checkbox-line" style={{ marginTop: 0 }}>
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              <span>Show archived</span>
            </label>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>

          <details className="advanced" style={{ marginTop: 14 }}>
            <summary>Medusa Stock Location sync {tcposOrphans.length + trueStockLocationOrphans.length > 0 ? `— ${tcposOrphans.length + trueStockLocationOrphans.length} orphan(s)` : '— in sync'}{medusaOnlyOrphans.length > 0 ? ` (+ ${medusaOnlyOrphans.length} Medusa-only)` : ''}</summary>
            {!medusaSignedIn ? (
              <p className="desc" style={{ marginTop: 8 }}>Sign in to Medusa (see "Connection settings" at the top of the page) to see cross-system sync status.</p>
            ) : (
              <>
                <p className="hint" style={{ marginTop: 8 }}>
                  Every tcPOS Location created above also creates its matching Medusa Stock Location automatically.
                  This panel does two things: <b>resolve drift</b> — link two records that already exist on both
                  sides but were never recorded as a pair (below, "Possible matches") — and <b>create new pairs</b> —
                  create the missing counterpart for a record that only exists on one side (the two tables further
                  down). Drift happens when a Location was created before this page tracked links, a Stock Location
                  was created directly in Medusa Admin, or a create call failed on one side after the other already
                  succeeded. A Medusa Stock Location flagged <b>Medusa-only</b> is neither — it's intentionally
                  tcPOS-less (see the create form's own checkbox above, or "Mark Medusa-only" below), so it's
                  excluded from the orphan count and never offered a "Create in tcPOS" action, but still shown in
                  the table below with its own Shipping/Pickup + Service Zone management.
                </p>
                <div className="btn-row">
                  <button className="btn secondary tiny" onClick={loadMedusaStockLocations}>Refresh Medusa Stock Locations</button>
                  <span className={`status-line ${medusaStockLocationsStatus.cls}`}>{medusaStockLocationsStatus.text}</span>
                </div>

                <h4 style={{ marginTop: 14, marginBottom: 4 }}>Possible matches ({possibleMatches.length})</h4>
                {possibleMatches.length === 0 ? (
                  <p className="hint">No likely matches found among the current orphans — use the tables below to create a missing counterpart instead.</p>
                ) : (
                  <table className="summary-table">
                    <thead><tr><th>tcPOS Location</th><th>Medusa Stock Location</th><th>Why</th><th></th></tr></thead>
                    <tbody>
                      {possibleMatches.map(({ loc, sloc, reason }) => {
                        const key = `match-${loc.Id}-${sloc.id}`;
                        const status = orphanStatus[key];
                        return (
                          <Fragment key={key}>
                            <tr>
                              <td>{loc.Code} — {loc.Description}</td>
                              <td>{sloc.name}</td>
                              <td>{reason}</td>
                              <td><button className="btn tiny" onClick={() => handleLinkMatch(loc, sloc)}>Link →</button></td>
                            </tr>
                            {status && <tr><td colSpan={4}><span className={`status-line ${status.cls}`}>{status.text}</span></td></tr>}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                )}

                <h4 style={{ marginTop: 14, marginBottom: 4 }}>tcPOS Locations without a Medusa Stock Location ({tcposOrphans.length})</h4>
                {tcposOrphans.length === 0 ? (
                  <p className="hint">None — every tcPOS Location has a matching Medusa Stock Location.</p>
                ) : (
                  <table className="summary-table">
                    <thead><tr><th>Id</th><th>Code</th><th>Description</th><th>Shipping</th><th>Pickup</th><th></th></tr></thead>
                    <tbody>
                      {tcposOrphans.map((row) => {
                        const key = `tcpos-${row.Id}`;
                        const status = orphanStatus[key];
                        const form = orphanMedusaFormFor(row);
                        return (
                          <Fragment key={row.Id}>
                            <tr>
                              <td>{row.Id}</td>
                              <td>{row.Code}</td>
                              <td>{row.Description}</td>
                              <td>
                                <input
                                  type="checkbox" checked={form.Shipping}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    updateOrphanMedusaForm(row.Id, {
                                      Shipping: checked,
                                      ShippingZones: checked && form.ShippingZones.length === 0
                                        ? [seedFirstZone(stockLocationNameFor(row), 'shipping', row.RegionId)] : form.ShippingZones,
                                    });
                                  }}
                                />
                              </td>
                              <td>
                                <input
                                  type="checkbox" checked={form.Pickup}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    updateOrphanMedusaForm(row.Id, {
                                      Pickup: checked,
                                      PickupZones: checked && form.PickupZones.length === 0
                                        ? [seedFirstZone(stockLocationNameFor(row), 'pickup', row.RegionId)] : form.PickupZones,
                                    });
                                  }}
                                />
                              </td>
                              <td><button className="btn tiny" onClick={() => handleCreateMedusaForOrphan(row)}>Create in Medusa →</button></td>
                            </tr>
                            {form.Shipping && (
                              <tr><td colSpan={6}>
                                <ServiceZonesEditor
                                  label="Shipping" zones={form.ShippingZones}
                                  onChange={(zones) => updateOrphanMedusaForm(row.Id, { ShippingZones: zones })}
                                  addZone={() => updateOrphanMedusaForm(row.Id, {
                                    ShippingZones: [...form.ShippingZones, blankZone(stockLocationNameFor(row), 'shipping', form.ShippingZones.length)],
                                  })}
                                  countryOptions={countryOptions} currencyOptions={currencyOptions} medusaRegionOptions={medusaRegionOptions}
                                  shippingProfileOptions={shippingProfileOptions} providerOptions={providerOptions} shippingOptionTypeOptions={shippingOptionTypeOptions}
                                />
                              </td></tr>
                            )}
                            {form.Pickup && (
                              <tr><td colSpan={6}>
                                <ServiceZonesEditor
                                  label="Pickup" zones={form.PickupZones}
                                  onChange={(zones) => updateOrphanMedusaForm(row.Id, { PickupZones: zones })}
                                  addZone={() => updateOrphanMedusaForm(row.Id, {
                                    PickupZones: [...form.PickupZones, blankZone(stockLocationNameFor(row), 'pickup', form.PickupZones.length)],
                                  })}
                                  countryOptions={countryOptions} currencyOptions={currencyOptions} medusaRegionOptions={medusaRegionOptions}
                                  shippingProfileOptions={shippingProfileOptions} providerOptions={providerOptions} shippingOptionTypeOptions={shippingOptionTypeOptions}
                                />
                              </td></tr>
                            )}
                            {status && <tr><td colSpan={6}><span className={`status-line ${status.cls}`}>{status.text}</span></td></tr>}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                )}

                <h4 style={{ marginTop: 14, marginBottom: 4 }}>
                  Medusa Stock Locations without a tcPOS Location ({trueStockLocationOrphans.length}
                  {medusaOnlyOrphans.length > 0 ? `, + ${medusaOnlyOrphans.length} Medusa-only` : ''})
                </h4>
                {stockLocationOrphans.length === 0 ? (
                  <p className="hint">None — every Medusa Stock Location has a matching tcPOS Location.</p>
                ) : (
                  <table className="summary-table">
                    <thead><tr><th>Medusa Id</th><th>Name</th><th>Code</th><th>Region</th><th></th></tr></thead>
                    <tbody>
                      {stockLocationOrphans.map((sloc) => {
                        const key = `medusa-${sloc.id}`;
                        const status = orphanStatus[key];
                        const isMedusaOnly = medusaOnlyStockLocationIds.has(sloc.id);

                        if (isMedusaOnly) {
                          return (
                            <Fragment key={sloc.id}>
                              <tr>
                                <td>{sloc.id}</td>
                                <td>{sloc.name}</td>
                                <td colSpan={2}><span className="hint">Medusa-only — no tcPOS Location (by design)</span></td>
                                <td><button className="btn muted tiny" onClick={() => handleUnmarkMedusaOnly(sloc)}>Unmark</button></td>
                              </tr>
                              <tr><td colSpan={5}>
                                <div className="btn-row" style={{ marginTop: 0 }}>
                                  {['shipping', 'pickup'].map((type) => {
                                    const enabled = slocFulfillmentEnabled(sloc, type);
                                    const draftKey = `${sloc.id}:${type}`;
                                    const draft = slocZoneDrafts[draftKey];
                                    const label = type === 'pickup' ? 'Pickup' : 'Shipping';
                                    return (
                                      <label key={type} className="checkbox-line" style={{ marginTop: 0 }}>
                                        <input
                                          type="checkbox" checked={enabled || !!draft}
                                          onChange={() => {
                                            if (enabled) { handleToggleSlocFulfillment(sloc, type, true); return; }
                                            if (draft) { setSlocZoneDrafts((prev) => { const next = { ...prev }; delete next[draftKey]; return next; }); return; }
                                            setSlocZoneDrafts((prev) => ({ ...prev, [draftKey]: [blankZone(sloc.name, type, 0)] }));
                                          }}
                                        />
                                        <span>{label}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                                {['shipping', 'pickup'].map((type) => {
                                  const draftKey = `${sloc.id}:${type}`;
                                  const draft = slocZoneDrafts[draftKey];
                                  if (!draft) return null;
                                  const label = type === 'pickup' ? 'Pickup' : 'Shipping';
                                  const isEdit = slocFulfillmentEnabled(sloc, type);
                                  return (
                                    <div key={type} className="field-overridden" style={{ margin: '8px 0 0 0' }}>
                                      <ServiceZonesEditor
                                        label={label} zones={draft}
                                        onChange={(zones) => setSlocZoneDrafts((prev) => ({ ...prev, [draftKey]: zones }))}
                                        addZone={() => setSlocZoneDrafts((prev) => ({
                                          ...prev,
                                          [draftKey]: [...prev[draftKey], blankZone(sloc.name, type, prev[draftKey].length)],
                                        }))}
                                        countryOptions={countryOptions} currencyOptions={currencyOptions} medusaRegionOptions={medusaRegionOptions}
                                        shippingProfileOptions={shippingProfileOptions} providerOptions={providerOptions} shippingOptionTypeOptions={shippingOptionTypeOptions}
                                      />
                                      <div className="btn-row" style={{ marginTop: 6 }}>
                                        <button className="btn tiny" onClick={() => handleEnableSlocFulfillmentWithZone(sloc, type, draft)}>
                                          {isEdit ? `Save ${label} changes` : `Enable ${label}`}
                                        </button>
                                        <button
                                          className="btn muted tiny"
                                          onClick={() => setSlocZoneDrafts((prev) => { const next = { ...prev }; delete next[draftKey]; return next; })}
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                      {/* Same fourteenth-follow-up fix as the row editor panel's own
                                          Save button above — repeat the status right here so a
                                          validation error/failure on THIS button can't scroll out of
                                          view behind the (now taller, table-based) price editor. */}
                                      <p className={`status-line ${(orphanStatus[key] || {}).cls || ''}`} style={{ margin: '4px 0 0 0' }}>
                                        {(orphanStatus[key] || {}).text || ''}
                                      </p>
                                    </div>
                                  );
                                })}
                                {['shipping', 'pickup'].map((type) => {
                                  const draftKey = `${sloc.id}:${type}`;
                                  if (slocZoneDrafts[draftKey] || !slocFulfillmentEnabled(sloc, type)) return null;
                                  const summary = slocFulfillmentServiceZonesSummary(sloc, type);
                                  const label = type === 'pickup' ? 'Pickup' : 'Shipping';
                                  return (
                                    <p key={type} className="hint" style={{ marginTop: 4 }}>
                                      {label} zone{summary ? `: ${summary}` : ': none set up yet'}
                                      {' '}
                                      <button
                                        type="button" className="btn secondary tiny"
                                        onClick={() => handleEditSlocFulfillmentZones(sloc, type)}
                                      >
                                        {summary ? 'Edit' : 'Add Service Zone'}
                                      </button>
                                    </p>
                                  );
                                })}
                              </td></tr>
                              {status && <tr><td colSpan={5}><span className={`status-line ${status.cls}`}>{status.text}</span></td></tr>}
                            </Fragment>
                          );
                        }

                        const form = orphanTcposForms[sloc.id] || { Code: '', RegionId: '' };
                        return (
                          <Fragment key={sloc.id}>
                            <tr>
                              <td>{sloc.id}</td>
                              <td>{sloc.name}</td>
                              <td>
                                <input
                                  type="text" maxLength={20} placeholder="Code" title={LOCATION_CODE_HINT} style={{ width: 90 }}
                                  value={form.Code}
                                  onChange={(e) => updateOrphanTcposForm(sloc.id, { Code: e.target.value })}
                                />
                              </td>
                              <td>
                                <select value={form.RegionId} onChange={(e) => updateOrphanTcposForm(sloc.id, { RegionId: e.target.value })}>
                                  <option value="">— select —</option>
                                  {regionOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                </select>
                              </td>
                              <td className="btn-row" style={{ marginTop: 0 }}>
                                <button className="btn tiny" onClick={() => handleCreateTcposForOrphan(sloc)}>Create in tcPOS →</button>
                                <button className="btn muted tiny" onClick={() => handleMarkMedusaOnly(sloc)}>Mark Medusa-only</button>
                              </td>
                            </tr>
                            {status && <tr><td colSpan={5}><span className={`status-line ${status.cls}`}>{status.text}</span></td></tr>}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </details>

          <details className="advanced" style={{ marginTop: 14 }}>
            <summary>Hapio Location sync {hapioOrphans.length > 0 ? `— ${hapioOrphans.length} orphan(s)` : '— in sync'}</summary>
            {!engineConfigured ? (
              <p className="desc" style={{ marginTop: 8 }}>Configure the Hapio connection (see "Connection settings" at the top of the page) to create Hapio Locations for existing tcPOS Locations.</p>
            ) : (
              <>
                <h4 style={{ marginTop: 14, marginBottom: 4 }}>tcPOS Locations without a Hapio Location ({hapioOrphans.length})</h4>
                {hapioOrphans.length === 0 ? (
                  <p className="hint">None — every tcPOS Location has a matching Hapio Location.</p>
                ) : (
                  <table className="summary-table">
                    <thead><tr><th>Id</th><th>Code</th><th>Description</th><th>Time zone (IANA)</th><th>Resource selection strategy</th><th></th></tr></thead>
                    <tbody>
                      {hapioOrphans.map((row) => {
                        const key = `hapio-${row.Id}`;
                        const status = orphanStatus[key];
                        // This row's Hapio time zone from ITS OWN Region — suggestedHapioTimeZone, the
                        // same helper the create form and edit box use. AUTHORITATIVE, not editable
                        // here (2026-08-25: "timezone IANA is also not editable, it flows automatically
                        // from the region") for a normal country. REVISED 2026-08-27: a multi-timezone-
                        // country Region instead gets a real combobox in this cell (form.TimeZoneOverride)
                        // — see isMultiTimezoneCountry/resolveHapioTimeZone's own comments.
                        const form = orphanHapioForms[row.Id] || DEFAULT_ORPHAN_HAPIO_FORM;
                        const multiZone = isMultiTimezoneCountry(regions, row.RegionId);
                        return (
                          <Fragment key={row.Id}>
                            <tr>
                              <td>{row.Id}</td>
                              <td>{row.Code}</td>
                              <td>{row.Description}</td>
                              <td>
                                {multiZone ? (
                                  <select
                                    value={form.TimeZoneOverride || suggestedHapioTimeZone(regions, row.RegionId)}
                                    onChange={(e) => updateOrphanHapioForm(row.Id, { TimeZoneOverride: e.target.value })}
                                  >
                                    {IANA_TIMEZONE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                  </select>
                                ) : suggestedHapioTimeZone(regions, row.RegionId)}
                              </td>
                              <td>
                                <select value={form.ResourceSelectionStrategy} onChange={(e) => updateOrphanHapioForm(row.Id, { ResourceSelectionStrategy: e.target.value })}>
                                  <option value="randomize">randomize</option>
                                  <option value="prioritize">prioritize</option>
                                  <option value="equalize">equalize</option>
                                </select>
                              </td>
                              <td><button className="btn tiny" onClick={() => handleCreateHapioForOrphan(row)}>Create in Hapio →</button></td>
                            </tr>
                            {status && <tr><td colSpan={6}><span className={`status-line ${status.cls}`}>{status.text}</span></td></tr>}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </details>

          <div className="split-layout">
            <div className="split-list">
              {items === null ? null : visibleItems.length === 0 ? (
                <p className="desc">No locations {showArchived ? '' : '(or all are archived — tick "Show archived" above)'}.</p>
              ) : (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>Id</th><th>Code</th><th>Description</th><th>Region</th><th>Medusa Stock Location</th>
                      <th>Hapio Location</th>
                      <th>Odoo POS</th>
                      <th>Status</th><th>Actions</th>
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
                            <td>{regionLabel(regions, row.RegionId)}</td>
                            <td>{medusaStockLocationLabel(row.Id)}</td>
                            <td>{hapioLocationLabel(row.Id)}</td>
                            <td>{odooPosLabel(row.Id)}</td>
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
                              <td colSpan={9}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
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
                <p className="placeholder">Select a location from the list to view or edit it.</p>
              ) : (() => {
                const row = visibleItems.find((it) => it.Id === selectedId);
                if (!row) return null;
                return (
                  <div className="detail-panel">
                    <h3>
                      <span>Editing {row.Code} — Id {row.Id}</span>
                      <button className="btn muted tiny" onClick={() => { setSelectedId(null); setDescriptionConflict(null); setZoneDrafts({}); }}>Close</button>
                    </h3>
                    <div className="row">
                      <div>
                        <label>Code</label>
                        <input type="text" maxLength={20} title={LOCATION_CODE_HINT} value={editForm.Code} onChange={(e) => setEditForm((f) => ({ ...f, Code: e.target.value }))} />
                      </div>
                      <div>
                        <label>Description</label>
                        <input
                          type="text" maxLength={40} value={editForm.Description}
                          onChange={(e) => setEditForm((f) => ({ ...f, Description: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label>Region</label>
                        <select value={editForm.RegionId} onChange={(e) => setEditForm((f) => ({ ...f, RegionId: e.target.value, HapioTimeZoneOverride: '' }))}>
                          <option value="">— select —</option>
                          {regionOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                    </div>

                    <details className="advanced" style={{ marginTop: 8 }}>
                      <summary>Manage this Region's fields ({regionLabel(regions, Number(editForm.RegionId) || null)})</summary>
                      <RegionFieldsEditor
                        proxyCall={proxyCall}
                        kumoSignedIn={kumoSignedIn}
                        engineCallCtx={engineCallCtx}
                        engineConfigured={engineConfigured}
                        regionId={editForm.RegionId ? Number(editForm.RegionId) : null}
                      />
                    </details>

                    {descriptionConflict ? (
                      <div className="field-overridden" style={{ margin: '8px 0 0 0' }}>
                        <p className="hint" style={{ margin: 0 }}>
                          tcPOS Description ("{descriptionConflict.tcposValue}") and the Medusa Stock Location name
                          ("{descriptionConflict.medusaValue}") don't match — pick which one Description above
                          should hold (Save then applies it to both sides), or just edit Description yourself.
                        </p>
                        <div className="btn-row" style={{ marginTop: 6 }}>
                          <button className="btn secondary tiny" onClick={() => resolveDescriptionConflict('tcpos')}>Use tcPOS Description</button>
                          <button className="btn secondary tiny" onClick={() => resolveDescriptionConflict('medusa')}>Use Medusa name</button>
                        </div>
                      </div>
                    ) : linksByLocationId.has(row.Id) ? (
                      <p className="hint" style={{ marginTop: 4 }}>
                        Description above is also this row's Medusa Stock Location name ({medusaStockLocationLabel(row.Id)}) —
                        editing it and saving renames the Stock Location in Medusa too.
                      </p>
                    ) : (
                      <p className="hint" style={{ marginTop: 4 }}>
                        Medusa Stock Location: — use the "Medusa Stock Location sync" panel above to create one.
                      </p>
                    )}

                    {(() => {
                      // Hapio fields — added 2026-08-25 ("the edition box of the list of the location
                      // must support the edition of the hapio fields"). Only shown once this row
                      // actually has a linked Hapio Location: there's nothing to edit otherwise, and
                      // creating the first one is the "Hapio Location sync" panel's job, not this box's.
                      const hapioLink = linksByLocationIdHapio.get(row.Id);
                      if (!engineConfigured) {
                        return (
                          <p className="hint" style={{ marginTop: 4 }}>
                            Hapio Location: — configure the Hapio connection ("Connection settings" at
                            the top of the page) to view or edit it.
                          </p>
                        );
                      }
                      if (!hapioLink) {
                        return (
                          <p className="hint" style={{ marginTop: 4 }}>
                            Hapio Location: — use the "Hapio Location sync" panel above to create one.
                          </p>
                        );
                      }
                      return (
                        <div className="row" style={{ marginTop: 8 }}>
                          <div>
                            <label className="opt">Hapio time zone (IANA)</label>
                            {isMultiTimezoneCountry(regions, editForm.RegionId) ? (
                              <>
                                <select
                                  value={editForm.HapioTimeZoneOverride || suggestedHapioTimeZone(regions, editForm.RegionId)}
                                  onChange={(e) => setEditForm((f) => ({ ...f, HapioTimeZoneOverride: e.target.value }))}
                                >
                                  {IANA_TIMEZONE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                </select>
                                <p className="hint" style={{ marginTop: 2 }}>
                                  This Region's country spans more than one real time zone — pick the zone
                                  THIS Location actually sits in; Save below pushes it straight to Hapio.
                                </p>
                              </>
                            ) : (
                              <input
                                type="text" value={suggestedHapioTimeZone(regions, editForm.RegionId)}
                                disabled title="Derived automatically from the Region above — not editable here. Change the Region's own Timezone (Manage Regions) to change this; Save there pushes it to every attached Hapio Location automatically."
                              />
                            )}
                          </div>
                          <div>
                            <label>Hapio resource selection strategy</label>
                            <select
                              value={editForm.HapioResourceSelectionStrategy || 'randomize'}
                              onChange={(e) => setEditForm((f) => ({ ...f, HapioResourceSelectionStrategy: e.target.value }))}
                            >
                              <option value="randomize">randomize</option>
                              <option value="prioritize">prioritize</option>
                              <option value="equalize">equalize</option>
                            </select>
                          </div>
                          <div>
                            <label className="opt">Hapio Location id</label>
                            <input type="text" value={hapioLink.hapio_location_id} disabled />
                          </div>
                        </div>
                      );
                    })()}
                    {hapioEditStatus.text && (
                      <p className={`status-line ${hapioEditStatus.cls}`} style={{ marginTop: 4 }}>{hapioEditStatus.text}</p>
                    )}

                    {/* Odoo Point of Sale match — added 2026-09-17. Read-only towards Odoo: this only
                        decides which pos.config id the NGCP hub row carries. A POS already matched to
                        another Location is not offered, so one till cannot end up on two lounges. */}
                    {(() => {
                      const odooLink = linksByLocationIdOdoo.get(row.Id);
                      const odooStatus = odooLinkStatus[`odoo-${row.Id}`];
                      if (!odooConfigured) {
                        return (
                          <p className="hint" style={{ marginTop: 6 }}>
                            Odoo Point of Sale: — configure the Odoo connection ("Connection settings" at
                            the top of the page) to match one.
                          </p>
                        );
                      }
                      const suggestion = odooLink ? null : suggestedOdooPos(row);
                      const options = odooPosConfigs.filter(
                        (p) => !linkedOdooPosIds.has(p.id) || p.id === odooLink?.odoo_pos_config_id
                      );
                      return (
                        <div style={{ marginTop: 6 }}>
                          <label>Odoo Point of Sale</label>
                          <div className="btn-row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                            <select
                              value={odooLink?.odoo_pos_config_id || ''}
                              onChange={(e) => handleLinkOdooPos(row, e.target.value)}
                              style={{ maxWidth: 320 }}
                            >
                              <option value="">— not matched —</option>
                              {options.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}{p.active === false ? ' (archived)' : ''}
                                  {Array.isArray(p.company_id) ? ` — ${p.company_id[1]}` : ''}
                                </option>
                              ))}
                            </select>
                            {suggestion && (
                              <button className="btn secondary tiny" onClick={() => handleLinkOdooPos(row, suggestion.id)}>
                                Match to "{suggestion.name}" (same name)
                              </button>
                            )}
                            {odooLink && (
                              <button className="btn muted tiny" onClick={() => handleLinkOdooPos(row, '')}>Unlink</button>
                            )}
                          </div>
                          <p className="hint" style={{ marginTop: 2 }}>
                            Stored on the same NGCP row as this Location's Medusa and BookingEngine
                            counterparts. Matching writes nothing to Odoo — edit the Point of Sale itself
                            on the "POS Locations (Odoo)" tab.
                            {odooPosConfigs.length === 0 && ' No Point of Sale was readable from Odoo.'}
                          </p>
                          {odooStatus && <p className={`status-line ${odooStatus.cls}`} style={{ marginTop: 2 }}>{odooStatus.text}</p>}
                        </div>
                      );
                    })()}

                    {fulfillmentEnabledFor(row.Id, 'shipping') != null && (() => {
                      // Ticking either checkbox ON needs a Zone name + countries first (see the module
                      // comment on enableFulfillmentWithZone) — so enabling stages a `zoneDrafts[type]`
                      // draft here rather than toggling immediately; disabling (no zone data needed,
                      // deleting the fulfillment set cascades its zones) still goes straight through
                      // handleToggleFulfillment, same as before this follow-up.
                      function fulfillmentCheckbox(type) {
                        const enabled = fulfillmentEnabledFor(row.Id, type);
                        const draft = zoneDrafts[type];
                        const label = type === 'pickup' ? 'Pickup' : 'Shipping';
                        return (
                          <label className="checkbox-line" style={{ marginTop: 0 }}>
                            <input
                              type="checkbox" checked={enabled || !!draft}
                              onChange={() => {
                                if (enabled) { handleToggleFulfillment(row, type, true); return; }
                                if (draft) { setZoneDrafts((prev) => { const next = { ...prev }; delete next[type]; return next; }); return; }
                                const link = linksByLocationId.get(row.Id);
                                const sloc = link && medusaStockLocationById.get(link.medusa_stock_location_id);
                                setZoneDrafts((prev) => ({
                                  ...prev,
                                  [type]: [seedFirstZone(sloc?.name || stockLocationNameFor(row), type, row.RegionId)],
                                }));
                              }}
                            />
                            <span>{label}</span>
                          </label>
                        );
                      }
                      return (
                        <>
                          <div className="btn-row" style={{ marginTop: 4 }}>
                            {fulfillmentCheckbox('shipping')}
                            {fulfillmentCheckbox('pickup')}
                            <span className={`status-line ${(rowStatus[`row-${row.Id}`] || {}).cls || ''}`}>{(rowStatus[`row-${row.Id}`] || {}).text || ''}</span>
                          </div>
                          {['shipping', 'pickup'].map((type) => {
                            const draft = zoneDrafts[type];
                            if (!draft) return null;
                            const label = type === 'pickup' ? 'Pickup' : 'Shipping';
                            const link = linksByLocationId.get(row.Id);
                            const sloc = link && medusaStockLocationById.get(link.medusa_stock_location_id);
                            // Decides "Enable"/"Save changes" wording only — whether this call actually
                            // enables or edits is decided the same way inside handleEnableFulfillmentWithZone
                            // itself (checked before the call mutates anything).
                            const isEdit = fulfillmentEnabledFor(row.Id, type);
                            return (
                              <div key={type} className="field-overridden" style={{ margin: '8px 0 0 0' }}>
                                {!isEdit && (
                                  <p className="hint" style={{ margin: 0 }}>
                                    {label} needs at least one Service Zone (the countries it covers) to actually be
                                    usable at checkout — set that up now, or leave the country list empty and add one
                                    later in Medusa Admin.
                                  </p>
                                )}
                                <ServiceZonesEditor
                                  label={label} zones={draft}
                                  onChange={(zones) => setZoneDrafts((prev) => ({ ...prev, [type]: zones }))}
                                  addZone={() => setZoneDrafts((prev) => ({
                                    ...prev,
                                    [type]: [...prev[type], blankZone(sloc?.name || stockLocationNameFor(row), type, prev[type].length)],
                                  }))}
                                  countryOptions={countryOptions} currencyOptions={currencyOptions} medusaRegionOptions={medusaRegionOptions}
                                  shippingProfileOptions={shippingProfileOptions} providerOptions={providerOptions} shippingOptionTypeOptions={shippingOptionTypeOptions}
                                />
                                <div className="btn-row" style={{ marginTop: 6 }}>
                                  <button className="btn tiny" onClick={() => handleEnableFulfillmentWithZone(row, type, draft)}>
                                    {isEdit ? `Save ${label} changes` : `Enable ${label}`}
                                  </button>
                                  <button
                                    className="btn muted tiny"
                                    onClick={() => setZoneDrafts((prev) => { const next = { ...prev }; delete next[type]; return next; })}
                                  >
                                    Cancel
                                  </button>
                                </div>
                                {/* Repeats the same rowStatus shown up by the checkboxes (2026-08-24,
                                    fourteenth follow-up — "pressing the save button ... is not saving")
                                    right next to THIS button: with the price table now several rows
                                    tall, the top-of-panel status (e.g. a validation error like "Enter a
                                    zone name…") could scroll out of view of the Save button that
                                    triggered it, reading as "nothing happened" even though it did. */}
                                <p className={`status-line ${(rowStatus[`row-${row.Id}`] || {}).cls || ''}`} style={{ margin: '4px 0 0 0' }}>
                                  {(rowStatus[`row-${row.Id}`] || {}).text || ''}
                                </p>
                              </div>
                            );
                          })}
                          {['shipping', 'pickup'].map((type) => {
                            if (zoneDrafts[type] || !fulfillmentEnabledFor(row.Id, type)) return null;
                            const summary = fulfillmentServiceZonesSummary(row.Id, type);
                            const label = type === 'pickup' ? 'Pickup' : 'Shipping';
                            return (
                              <p key={type} className="hint" style={{ marginTop: 4 }}>
                                {label} zone{summary ? `: ${summary}` : ': none set up yet'}
                                {' '}
                                <button
                                  type="button" className="btn secondary tiny"
                                  onClick={() => handleEditFulfillmentZones(row, type)}
                                >
                                  {summary ? 'Edit' : 'Add Service Zone'}
                                </button>
                              </p>
                            );
                          })}
                        </>
                      );
                    })()}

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
