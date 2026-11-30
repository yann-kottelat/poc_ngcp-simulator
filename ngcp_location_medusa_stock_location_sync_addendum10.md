# Addendum 10 — Manage Shipping table column + nav position (2026-08-24, twenty-first follow-up)

## Request
"replace shipping option by shopping [shipping] type in the Manage Shipping tab. Add a green flag and
move after the Location tab" — three asks against the flat Shipping Options table shown in a screenshot.

## Changes

### 1. "Kind" column → "Shipping Type"
`MedusaShippingTab.jsx`'s flat Shipping Options table had a "Kind" column showing
`isReturnOption(row.opt) ? 'Return' : 'Standard'` — a Return-vs-regular categorization that showed
"Standard" for every non-return option regardless of what type it actually was (visible in the
screenshot: both "Standard Shipping" and "Express Shipping" showed "Standard"). Replaced with a
"Shipping Type" column showing the option's real, admin-assigned Shipping Option Type label
(`row.opt.type?.label`, already fetched via `STOCK_LOCATIONS_QUERY`'s `shipping_options.type.label`) —
e.g. "Standard", "Express", whatever type was actually picked when the option was created.
`isReturnOption` itself is untouched and still used elsewhere in the file (`draftFromOption`).

### 2. Nav position + green flag
In `AppRoot.jsx`'s `ROUTES`, moved the `#/manage/medusa-shipping` ("Manage Shipping") entry from its
previous position (after Manage Subsidies, before tcPOS System Management) to directly after
`#/manage/locations` ("Manage Locations") — reflecting that it manages the same
Locations'/Zones'/Options' data, just store-wide instead of one Location at a time. Added
`completed: true`, matching Manage Countries/Currencies/Regions/Locations' own green-flag marker in the
nav strip (`TopNav`'s `⚑` badge).

## Verification
`npm run build` — clean, no errors. Both changes are small, low-risk (a column swap using already-
fetched data, and a config-array reorder/flag) — no adversarial subagent review run for this one.
