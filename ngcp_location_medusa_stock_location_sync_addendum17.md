# Addendum 17 — Manage Articles: full width, real Visibility Criteria list, Main definitions matched to screenshot, blue pill tabs (2026-08-25, twenty-eighth follow-up)

## Request
"Make it full screen in width. The visibility criteria don't have a 0, only the list of the visibility
criterias. This screenshot shows the main definition fields (tcPOS). Please match for now. Apply the same
new style (blue) for the sub-tabs in this page" — two screenshots of the real tcPOS "Articles definition >
Main definitions" admin screen attached, four asks:
1. Full width for `#/manage/articles`.
2. Remove the invented "0 — Default (no specific criteria)" Visibility Criteria option.
3. Match the real Main-definitions field set/layout "for now".
4. Blue pill tab-strip style, same as Manage Shops.

## What changed

### 1. Full width
`AppRoot.jsx`'s `FULL_WIDTH_ROUTES` gained `'#/manage/articles'`.

### 2. Visibility Criteria — no synthetic 0
Per the explicit correction, `visibilityCriteriaOptions` no longer injects a `['0', '0 — Default...']`
sentinel — it's now just `['', '— select —']` plus the real fetched list, exactly how `MeasureUnitId`
already behaved. The `VisibilityCriteriaId` FIELDS entry lost its `default: 0`, so an unselected Visibility
Criteria is now correctly rejected by the Create form's required-field check instead of silently
submitting `0`.

### 3. Main definitions restructured to match the screenshot
`ArticlesManagerPage.jsx`'s FIELDS array was retagged so the `'main'` tab now holds exactly what the real
screen shows: Code + Fastcode (same row), Short description, Description, Visibility criteria, Notes 1-3,
Group A/B/C/D, Subsidy group, Abc group, Printout notes, Article valid (relabeled from the old "Valid
(unticked = disabled...)" wording), and Behavior (relabeled from "Article type (raw value 1-3 —
unconfirmed)" — value `1` is now confirmed live as "Sell Article"; `2`/`3` remain unconfirmed raw values).
`MeasureUnitId`/`Tare`/`BarcodeTare` — not shown on the real Main-definitions screen — moved to the
Classification & groups tab instead.

A disabled, unwired "Extended search" checkbox was added purely for visual parity with the screenshot —
it isn't a real Article field and doesn't do anything, same precedent as this app's other disabled
parity-only controls.

`ShortDescription`, `Description`, `Notes1`, `Notes2`, `Notes3` all gained real "文A" translation buttons,
wired to the existing `TranslationsPopup` component against a new `LAN_ARTICLES_PATH =
'/api/erp/1.0/LanArticles'` constant — same pattern `PricelevelsManagerPage.jsx` already uses for its own
Description field.

Because this tab's layout (two columns, specific field order, translation buttons) no longer fits the
generic FIELDS-driven `renderFields` wrapper, a bespoke `mainDefinitionsSection` function now renders it
directly — `renderFields` is still used unchanged for VAT/Classification/Behavior flags/Validity & reference.

Deliberately **not** done this pass, since only Main definitions has been screenshot-confirmed so far: this
page's own tab names/keys weren't renamed to match the real tab names shown in the screenshot's tab strip
("Prices and units", "Vats and flags", etc.), and no pixel-perfect "lookup widget" (magnifying-glass +
id-box + label-box) was built for FK fields like Visibility criteria/Group A-D — plain `<select>`s stay for
now.

### 4. Blue pill tab-strip
`tabStrip()`'s className changed from `"tab-strip"` to `"tab-strip pill"` — the same CSS modifier already
applied to Manage Shops.

## Bug found and fixed during review
An adversarial review caught a real bug in the new translation-popup wiring: `translateOpenField` (which
field's "文A" popup is open) was never reset when switching to a different Article row or closing the edit
panel. Since the popup only keys off the field name (not which row opened it), closing or switching rows
while a popup was open would leave it "open" in state — so reopening any row, or opening a different row
right after, would immediately pop that same field's translations popup back up, sourced from the wrong
Article's `parentId`. Fixed by resetting `translateOpenField` to `null` both in `selectRow` (on every
row click, mirroring `PricelevelsManagerPage.jsx`'s own reset-on-select) and in the panel's "Close" button.

## Verification
- `npm run build` — clean, both before and after the fix above.
- Adversarial subagent review of `ArticlesManagerPage.jsx` and `AppRoot.jsx`, cross-checked against
  `PricelevelsManagerPage.jsx`'s reference translation pattern: found and fixed the `translateOpenField`
  reset bug above; confirmed no other issues — all 17 `main`-tab fields render exactly once with no drops
  or duplicates against the other tabs' generic `renderFields`, the Visibility Criteria default-removal is
  handled correctly end-to-end (`defaultFormState`/`formStateFromRow`/`parseFieldValue`/the `missing`
  required-field check), `FULL_WIDTH_ROUTES` wiring is correct, and no JSX/reference errors in the new code.
