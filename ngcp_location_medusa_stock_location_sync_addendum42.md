# Addendum 42 — Manage a Region's own fields right from the Manage Locations tab (2026-08-26)

## What you asked for
"Enable to manage all the tcPOS region fields in the Manage location tab."

## What changed
Opening a Location in Manage Locations (click a row to expand its detail panel) now has a new
collapsible section right under the Region picker: **"Manage this Region's fields (…)"**. Expanding it
shows the exact same field set the Manage Regions page's own edit panel exposes for that Location's
Region — Code, Description, Country, State (for the closed France/USA/Canada/Brazil list), Rounding
method, Payment rounding, VAT Free Article mode, Date/Time format + separators, Time zone, the full
Currency + "Currency overrides" block, and (tucked into Advanced) Keyboard layout — with its own
"Save region" button, right there, without leaving the Locations tab.

It's the SAME component and field-mapping logic as Manage Regions — not a second, hand-copied form that
could quietly drift out of sync with it over time. Three shared pieces were factored out of
`RegionsManagerPage.jsx` (2026-08-26) so both places stay identical:
- `lib/regionFields.js` — the option lists (rounding/date/time/VAT/display-currency choices), and the
  Region-row ↔ edit-form-shape / edit-form ↔ save-body mappings.
- `components/RegionCurrencyFields.jsx` — the Currency picker + lockable "Currency overrides" block,
  moved out verbatim (byte-for-byte identical behavior, just relocated).
- `components/RegionFieldsEditor.jsx` — new: the embeddable form itself, self-contained (fetches its own
  Region row + reference lists by id) so it can be dropped into the Location detail panel with just a
  `regionId` prop.

Saving a Region's Timezone from here triggers the exact same guarantee Manage Regions' own Save does:
if that Region has any tcPOS Location with a linked Hapio Location, the new time zone is pushed straight
to Hapio, so a Location's Hapio availability never falls out of sync with a Region time-zone change made
from either page.

`RegionsManagerPage.jsx`'s own edit form and save logic were **not** touched beyond the import switch —
its `handleSaveEdit`/`selectRow` still build their shapes inline exactly as before, so nothing about how
that page already works could regress from this change.

## Verification
- `npm run build` — clean, both before and after the refactor of `RegionsManagerPage.jsx`'s shared
  pieces (built twice to isolate that step from the new `RegionFieldsEditor.jsx` addition).
- Please retest: open a Location in Manage Locations, expand "Manage this Region's fields", confirm it
  shows the Region's real current values, change something small (e.g. a rounding option) and Save,
  then reopen Manage Regions and confirm that same Region shows the new value there too.
