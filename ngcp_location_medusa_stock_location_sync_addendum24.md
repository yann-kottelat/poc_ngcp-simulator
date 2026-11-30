# Addendum 24 — VAT overrides auto-fill Country/State, new "Dietary" tab (2026-08-25, thirty-fifth follow-up)

## Request
"in VAT and fields, selecting a region will fill automatically Country and State. So those 2 fields are
not editable" — then, mid-turn, with a screenshot of the real "Dietary" admin tab: "Add the dietary tab
after production center", plus "look at the KUMO and WOND to see if there is anything anywhere" (checking
whether Dietary maps to a real Kumo entity before building it from scratch).

## VAT overrides: Region now drives Country/State
On the per-Region VAT overrides grid (Vats and flags tab), picking a Region now auto-fills Country and
State from that Region's own Country/State values (the real `Regions` entity has these same two fields),
and both are disabled — no longer manually typed, on add or on edit. Since Region itself was never editable
once a row exists (only Vat 1-4 ever were), editing a row now only ever touches Vat 1-4 — Country/State
just display whatever was captured when the row was created.

## New "Dietary" tab
Added right after "Production centers", per the screenshot: four grouped sections — Properties (checkboxes:
Dairy-free, Gluten-free, etc.), Other Information (free text: Ingredients, Long Description, Recipe),
Nutritional Values (numbers: Calcium, Energy, etc.), Allergens (checkboxes: Celery, Gluten, Milk, etc.).

Before building anything, I checked whether this maps to a real Kumo entity rather than inventing a local
table — searching the tcPOS manual and the full schema dump turned up a real answer: "Dietary" isn't its
own entity at all. tcPOS's own manual (chapter "Workability - Dietary Info") states it directly — "The
Dietary info concept is used to manage allergens, properties, nutritional values and other information...
as custom attributes categories." It's the same generic Custom Attributes framework the real tab strip's
own "Custom attributes" tab uses (`CustomAttrCategories`/`CustomAttributes`/`CustomAttrData`), just
pre-seeded by tcPOS with four specific categories.

So this tab is built entirely off those three real Kumo entities: it looks up whichever live
`CustomAttrCategories` rows are named Properties/Other Information/Nutritional Values/Allergens, lists
whatever `CustomAttributes` exist under each, and reads/writes each one's per-Article value via
`CustomAttrData`. Nothing about the specific attributes (Dairy-free, Calcium, etc.) is hardcoded — whatever
tcPOS already has configured for these four categories is what shows up here; a category that hasn't been
set up yet shows an explanatory message instead of an empty table. Checkbox fields (Properties/Allergens)
save the moment you click them; number/text fields (Nutritional Values/Other Information) save when you
click away, not on every keystroke.

One thing flagged rather than guessed at: `CustomAttributes` has its own `AttributeType` field (an enum
with 8 possible values) that in principle should decide whether an attribute is a checkbox, a number, free
text, a date, etc. — but the tcPOS manual only names 7 type labels for those 8 values and never confirms
which number means which, so this tab doesn't rely on it at all. Instead, the checkbox-vs-number-vs-text
choice is inferred directly from which of the four confirmed categories an attribute belongs to (matching
exactly what the screenshot shows), which is the one part of this actually confirmed against a real screen.

## Verification
- `npm run build` — clean, before and after the fix below.
- Adversarial subagent review: confirmed the VAT overrides Region→Country/State auto-fill correctly
  compares string Ids, correctly omits Country/State from the save when the Region itself has neither set
  (rather than sending 0), and left no dangling reference to the old editable Region/Country/State fields
  anywhere; confirmed the Dietary tab's per-field autosave can't create a duplicate row from a fast
  double-click (the busy flag is set synchronously before the request goes out) and that two different
  attributes saving at the same time can't corrupt each other's state. It found one real gap: when only
  SOME of the four Dietary categories are missing in tcPOS (not all four), the missing ones rendered
  nothing instead of an explanatory message — fixed so each missing category now shows its own "not set up
  yet" note. Also tidied a comment left stale by the VAT-overrides simplification. Rebuilt clean after both
  fixes.
