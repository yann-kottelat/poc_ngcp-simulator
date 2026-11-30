# Addendum 9 — Type creation restricted to Manage Shipping only (2026-08-24, twentieth follow-up)

## Request
"Please only create the shipping option type in that tab" — after restyling the "Create Shipping
Option Type" panel in both the Location tab and Manage Shipping (addendum 5/7), remove that
creation flow from the Location tab entirely: type creation should only be possible from "Manage
Shipping".

## Change
`LocationsManagerPage.jsx`'s `ServiceZonesEditor`:
- Removed the inline "Create Shipping Option Type" panel from `optionBlock` entirely — replaced with a
  one-line hint pointing the admin to the "Manage Shipping" tab when no type is picked yet.
- Removed `handleCreateType`, the module-level `createShippingOptionType` and `slugifyTypeCode`
  functions, and the `medusaCallCtx`/`onTypeCreated` props `ServiceZonesEditor` only needed for that
  flow (removed from its signature and all 6 `<ServiceZonesEditor>` call sites).
- The Shipping-option-type `<select>` no longer offers "+ Create new type…" — just "— pick a type —"
  plus every existing type. `serviceZoneValidationError`'s message for a missing `TypeId` now reads
  "...create one from the 'Manage Shipping' tab first if it doesn't exist yet" instead of implying it
  could be done in place.
- `loadShippingOptionTypes` (the type-list fetch, extracted in addendum 5 so the removed panel could
  refresh it after creating a type) is kept as a plain local function called only by the mount effect —
  no longer needs to be exposed as a prop.

`MedusaShippingTab.jsx` (Manage Shipping) is untouched — its own "Create Shipping Option Type" panel
(same `createShippingOptionType`/`handleCreateType`, duplicated per this codebase's self-contained-file
convention) remains the only place a new Shipping Option Type can be created.

## Verification
`npm run build` — clean, no errors. Grepped for any remaining reference to `handleCreateType`/`NewType*`
fields/`createShippingOptionType` in LocationsManagerPage.jsx — only two historical comments remain
(accurately describing past behavior, no dangling code references). Confirmed all 6
`<ServiceZonesEditor>` call sites still parse correctly (sed-deleted the two now-removed prop lines;
build succeeding confirms no broken JSX).
