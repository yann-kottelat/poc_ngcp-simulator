# Addendum 22 — New "Production centers" tab (2026-08-25, thirty-third follow-up)

## Request
A screenshot of the real tcPOS "Articles definition > Production centers" admin tab, with: "please create
a tab fo[r] the production center."

## What was built
A new tab, `Production centers`, matching the screenshot's own structure top to bottom:

- **Default course** — a select at the top. This is the existing `CourseId` field (previously a raw
  numeric-Id input on Classification & groups, labeled "no dedicated manager yet"), now converted to a real
  lookup against the confirmed `Courses` Kumo entity and moved here. `Courses` doesn't have a Code/
  Description pair like most other lookups in this app — it has `IndicatorText`/`CallerText` instead — so
  its dropdown label is built from those two fields.
- **Production centers** — a grid of every Production center this Article can be routed to (the real
  `ArticlesProdCenters` join table), with a picker + Add button below it and a Remove button per row. Add
  and remove only — there's nothing else on a row to edit.
- **Production center overrides** — a grid of per-Shop routing overrides (the real `ArtProdcenterOverrides`
  join table: Shop / From production center / To production center), full add/edit/remove, same shape as
  the existing per-Region VAT overrides grid on "Vats and flags." Shop is required (matches the schema);
  From/To production center are both optional.

Both grids are "save the Article first" sub-panels, same precedent as every other Article-scoped join
entity in this app (Prices, VAT overrides): they show a plain message instead of the grid until the Article
has an Id.

Three new reference lists load alongside this page's other lookups: `Courses`, `ProductionCenters`, and
`Shops` (the last needed only for the overrides grid's Shop picker).

## Verification
- `npm run build` — clean.
- Adversarial subagent review: confirmed `CourseId`'s move from a raw number field to a `type: 'select'`
  field round-trips correctly through `parseFieldValue`/`defaultFormState`/`formStateFromRow` (an unselected
  Default course still submits as "not set", not `0`/`NaN`); confirmed the Production centers grid's
  "already assigned" exclusion actually prevents adding the same center twice, and its label lookup doesn't
  throw if a center is missing from the loaded list; confirmed the overrides grid's add/edit/clear logic
  mirrors the VAT-overrides grid's own (already-reviewed) pattern exactly, including Shop being preserved
  correctly across an edit; confirmed no leftover reference anywhere to the old raw-number `CourseId` field
  or its stale comment. No issues found.
