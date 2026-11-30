# Addendum 14 — Manage Shops full width + blue pill sub-tabs (2026-08-24, twenty-fifth follow-up)

## Request
"make manage shops full width of the screen. apply the blue style to the sub tabs" — two screenshots
shown: the top nav strip (rounded blue pill for the active page, light-blue pill for the rest) and
Manage Shops' own "Main definitions / Shop types / Scheduled conversions / ..." sub-tab strip (the
existing plain underline-tab look, not pills).

## Changes
1. **Full width**: added `#/manage/shops` to `AppRoot.jsx`'s `FULL_WIDTH_ROUTES`, the same opt-in set
   already used by Manage Countries/Currencies/Regions/Locations/Shipping — its `.card` now stretches to
   the full page width instead of being capped by `.wrap`'s default `max-width`.
2. **Blue pill sub-tabs**: added a new opt-in CSS modifier in `styles.css`, `.tab-strip.pill`, matching
   TopNav's own route-strip look (`border-radius:6px`, light-blue `#eef2fd` background / `var(--accent)`
   text when inactive, solid `var(--accent)` background / white text when active, no border/underline) —
   deliberately a separate class rather than changing the shared `.tab-strip` rule itself, so every other
   page still using plain `.tab-strip` (Regions/Locations' zone editors, Medusa Config, Hierarchy,
   Subsidies, System Parameters) is untouched. Applied the `pill` class to ShopsManagerPage.jsx's two
   `tab-strip` divs (the "New shop" create-form tab strip and the per-Shop edit-panel tab strip) —
   the only two places this request's screenshots pointed at.

## Verification
`npm run build` — clean, no errors. Both changes are additive/config-only (a route added to an existing
opt-in Set, a new CSS class nothing else references, a className swap on two `<div>`s) — no adversarial
subagent review run, matching this session's own practice for low-risk styling/config changes.
