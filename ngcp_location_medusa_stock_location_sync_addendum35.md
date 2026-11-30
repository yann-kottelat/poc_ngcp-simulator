# Addendum 35 — Fixed: "No Shop found" for Location 3 despite 2 real Shops existing (2026-08-26)

## What you reported
Screenshots: Location 3 (Manno, code 100) genuinely has 2 Shops in tcPOS (Id 10 "Manno's Restaurant",
Id 11 "Manno's Cafe" — both correctly showing under "Shops at 100 — Manno" on the Manage Shops tab), but
the brand-new "1b. tcPOS Shop" step from Addendum 34 still said "No Shop found under tcPOS Location 3."

## Root cause
A real bug in Addendum 34's new code, not a data problem — `fetchKumoEntities` (the shared helper every
Kumo-backed page uses to page through a full entity list) returns a `{ok, status, data}` result object,
the same shape every single `proxyCall` returns — it does **not** return the array directly. Every other
page that calls it (`ShopsManagerPage.jsx` itself included) reads `result.data` out of that object.
Addendum 34's new effect treated the whole result object as if it *were* the array (`Array.isArray(shops)`
on the wrapper object is always `false`), so `allKumoShops` silently ended up `[]` every time, regardless
of how many Shops actually existed — hence "No Shop found" even for a Location with two real, correctly
attached Shops.

## The fix
`HapioTicketBookingPage.jsx`'s Shop-fetching effect now reads `shopsResult.data` (checking
`shopsResult.ok` first, surfacing a real error via `kumoShopsError` if the fetch itself failed) instead of
treating the whole result as the array. No other logic changed — the auto-select-when-one /
pick-when-more-than-one / block-when-none behavior from Addendum 34 is otherwise exactly as described
there, it just now actually sees the real Shop list.

## Verification
- `npm run build` — clean.
- Confirmed by re-reading `ShopsManagerPage.jsx`'s own `loadItems()` (`fetchKumoEntities(proxyCall,
  SHOPS_PATH)` → `shopResult.ok`/`shopResult.data`) and `api.js`'s `fetchAllPages` (returns
  `{ ...firstResult, data: all }`) — both confirm the `{ok, data}` wrapper shape directly from source,
  not by inference.
- Please retest Location 3/Manno again — it should now show the 2-Shop dropdown ("Manno's Restaurant" /
  "Manno's Cafe") instead of the false "No Shop found" error.
