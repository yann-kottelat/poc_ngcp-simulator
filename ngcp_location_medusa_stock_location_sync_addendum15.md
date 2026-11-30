# Addendum 15 — Manage Shops: green flag + reposition after Manage Shipping (2026-08-24, twenty-sixth follow-up)

## Request
"add a green flag and move it after mange shipping" — same treatment already applied to Manage Shipping
itself a few follow-ups back (addendum 10).

## Change
`AppRoot.jsx`'s `ROUTES`: moved `#/manage/shops` ("Manage Shops (tcPOS)") from its previous position
(after Manage Price levels, before Manage Visibility Criteria) to directly after `#/manage/medusa-shipping`
("Manage Shipping (Medusa)"), and added `completed: true` so it now shows the green ⚑ flag in the nav
strip alongside Countries/Currencies/Regions/Locations/Shipping.

## Verification
`npm run build` — clean, no errors. Pure config-array reorder + one boolean flag — no adversarial
subagent review run, matching this session's practice for low-risk nav/config-only changes.
