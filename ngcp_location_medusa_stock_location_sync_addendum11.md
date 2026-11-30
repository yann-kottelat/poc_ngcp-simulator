# Addendum 11 — Manage Shipping: Options section replaced by Types section; nav labels annotated with backend (2026-08-24, twenty-first/twenty-second follow-up)

## Part 1 — "Add a shipping type section and remove the shipping option section"
Following on from addendum 9 ("Please only create the shipping option type in that tab") and addendum
10 ("replace shipping option by shipping type" — clarified via AskUserQuestion), rebuilt
`MedusaShippingTab.jsx`'s second section entirely:

- REMOVED: the flat, store-wide "Shipping Options" table (every individual Shipping/Return Option
  across every Location, with its own create/edit/delete flow) and everything that only existed to
  support it — `createShippingOption`/`updateShippingOption`/`deleteShippingOption`,
  `ensureProviderLinked`, `buildOptionRules`, the price-payload helpers
  (`filledPriceEntries`/`validPriceValue`/`isRegionPriceKey`/`pricesPayload`/`priceKeyFor`/`pricesToObject`),
  `optionFieldsEditor`, `draftFromOption`/`draftValidationError`, `emptyNewOptionForm`,
  `isReturnOption`/`enabledFromRules`, `MANUAL_PROVIDER_ID`, the `fulfillmentProviders`/`providerOptions`
  state, and the `currencyReference`/`currencyOptions`/`medusaRegionOptions`/`allPriceKeys` fetching
  (`ngcpListCurrencyReference` import removed too). Individual Shipping/Return Options are now editable
  ONLY in `LocationsManagerPage.jsx`'s own Service Zone editor ("Manage Locations") — this page no
  longer touches them directly.
- ADDED: a "Shipping Option Types" section with the exact same list + create + rename + delete shape as
  the existing "Shipping Profiles" section right above it — table columns Label/Code/Description/Options
  using it, inline rename, delete-with-confirm, and a standalone "Create Shipping Option Type" form
  below (same generous Label/Code/Description layout from addendum 7/8's screenshot-matched panel, now
  its own section instead of buried inside an option's create/edit form). Backed by three new module
  functions: `createShippingOptionType` (already existed), plus new `updateShippingOptionType`
  (`POST /admin/shipping-option-types/:id`) and `deleteShippingOptionType`
  (`DELETE /admin/shipping-option-types/:id`) — both verified real via `@medusajs/medusa@2.19.0`'s
  `api/admin/shipping-option-types/[id]/route.js` (`@since 2.10.0`).
- KEPT (trimmed): the Stock Location tree fetch, needed only to COUNT how many options use each
  Profile/Type for their "Options using it" columns — `STOCK_LOCATIONS_QUERY` was cut down to just
  `id`/`shipping_profile_id`/`shipping_option_type_id` per option (dropped prices/rules/provider/
  type-label, all now unused), and `flattenOptions` replaces the old `flattenStockLocations` (options
  only, no more per-zone rows since there's no zone picker left to feed).
- Caught and fixed during the rewrite: `AdminUpdateShippingOptionType`'s zod schema types
  `description` as `z.string().optional()` — NOT `.nullable()` — so `handleSaveType` sends `undefined`
  (never `null`) when the field is left blank; sending `null` would have failed Medusa's own validation.

## Part 2 — nav tab labels annotated with backend
Per explicit instruction, renamed 5 `AppRoot.jsx` `ROUTES` labels to show which backend(s) each page
talks to:
- "Manage Countries" → "Manage Countries (tcPOS + Medusa)"
- "Currencies — reference list" → "Manage Currencies (tcPOS + Medusa)"
- "Manage Regions" → "Manage Regions (tcPOS)"
- "Manage Locations" → "Manage Locations (tcPOS + Medusa)"
- "Manage Shipping" → "Manage Shipping (Medusa)"

Only the nav-strip labels changed — each page's own in-content `<h2>` heading (e.g. "Currencies —
reference list", "Regions — manage") is left as-is, matching this app's existing convention of the nav
label and the page's own heading being independently worded (true even before this change, e.g. nav
"Manage Regions" vs. page heading "Regions — manage").

## Verification
- `npm run build` — clean, no errors; bundle shrank (~773KB → ~762KB minified JS), consistent with the
  amount of dead code removed.
- Adversarial subagent review of the MedusaShippingTab.jsx rewrite: verified the trimmed query's field
  paths are a strict subset of LocationsManagerPage.jsx's own known-working query (same nesting shape);
  `flattenOptions` correctly walks that shape; both count maps key correctly; grepped for every removed
  identifier across the whole file — zero remaining references; new Type CRUD's `CodeTouched` state
  resets correctly after a successful create so auto-slugify works for the next new type;
  `startEditType` clears `confirmDeleteTypeId` the same way `startEditProfile` does; description-null
  fix confirmed. No bugs found.
