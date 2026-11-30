# Addendum 18 — NEW: "Prices and units" tab + manual tcPOS ↔ Medusa sync panel (2026-08-25, twenty-ninth follow-up)

## Request
Two screenshots of the real tcPOS "Articles definition > Prices and units" admin screen, with: "please
create a second tab (after the main one), with these fields. Add a way to sync between tcPOS and Medusa
for the existing products in both."

Resolved via `AskUserQuestion` (two questions) before building the sync feature:
1. Scope of "a way to sync" → **"Manual pairing panel only"** — no auto-matching heuristic; the user picks
   both sides by hand.
2. What persists a confirmed pairing → **"Create a SQLite table for the matching"** — which this app
   already has: the `ngcp_article_medusa_link` table from the original Articles feature (addendum 16).

## What was built

### New "Prices and units" tab (second position, matching the real screen)
`ArticlesManagerPage.jsx`'s `TABS` gained `{ key: 'pricesunits', label: 'Prices and units' }` right after
Main definitions. Its fields, per the screenshot: Article unit (`MeasureUnitId`, relabeled from "Measure
unit"), UOM group (`UomGroupId`), Reference price + Reference formula (`ReferencePrice`/
`ReferenceFormula`) on the left; Ref. shop and Article type on the right; the per-Pricelevel Prices grid
below.

`MeasureUnitId`/`UomGroupId` moved here from the Classification & groups tab; `ReferencePrice`/
`ReferenceFormula` moved here from Validity & reference — both tabs keep their remaining fields unchanged
otherwise. The standalone "tcPOS prices" tab was removed outright — its `ArticlePricesPanel` (the
Article×Pricelevel price grid) is now embedded directly inside this new tab's own bespoke
`pricesAndUnitsSection` layout function, matching the real screen's own structure instead of living on a
separate tab.

Two things on this tab could not be mapped cleanly and are flagged rather than guessed at:
- **"Ref. shop"** has no matching field anywhere in the Kumo `Articles` schema this app was built from —
  shown as a disabled, unwired dropdown for visual parity only, same precedent as Main definitions'
  "Extended search" checkbox.
- **"Article type"** here binds the *same* underlying `ArticleType` value as "Behavior" on Main
  definitions — but the two real tcPOS screens show conflicting labels for the same value (this screen:
  "Standard"; Main definitions: "Sell Article", confirmed live in the prior screenshot). Since these can't
  both be right and there's no way to reconcile it from the schema alone, "Article type" is shown here as
  a raw number instead of either label, with an on-page note asking the user to confirm which label set is
  actually correct.

### New manual sync panel
A collapsible panel above the Create form: "Show sync panel — link existing tcPOS Articles ↔ Medusa
products". When open (and Medusa is signed in), it lists every Article with no entry in the
`ngcp_article_medusa_link` ledger and every Medusa product not referenced by that ledger (fetched via
`GET /admin/products`), lets you pick one of each, and "Link" saves the pairing into the same ledger table
the automatic pairing flow already uses — no SKU/title matching heuristic, exactly per the "manual pairing
only" answer. Once linked, both sides drop off their respective pickers and the pairing shows up
everywhere else in the page (the main list's "Medusa product" column, that Article's own "Medusa product"
tab), since it's reading the same underlying ledger.

## Bug found and fixed during review (pre-existing, not introduced by this change, but inherited by it)
The new sync panel's "Link" button reused this file's existing `ngcpUpsertArticleMedusaLink` call pattern
— which turned out to have a real, already-present bug: `ngcpUpsertArticleMedusaLink` (like every such
helper in this file) returns a `{ ok, status, data }` envelope, with the saved link row itself at
`.data` — but the three places that call it (`handleCreate`, `handleCreateMedusaProductForExisting`, and
now the new `handleManualLink`) were all checking `linkResult.kumo_article_id != null`, a property that
only exists on `.data`, never on the envelope itself. That check was therefore **always false**, so:
- Automatically creating a Medusa product on "Create article" has, since addendum 16, always reported
  "✔ Created a Medusa product, but could not save the link — see 'Medusa product' tab to retry" even when
  the link actually saved correctly server-side, and the newly created Article's "Medusa product" tab
  showed a blank price grid instead of the prices just set.
- The same false-failure message appeared from "Create Medusa product" on an existing Article's own
  "Medusa product" tab.

**Fixed** in all three places: check `linkResult.ok` instead (same pattern `LocationsManagerPage.jsx`
already uses for its own link-result checks), and refresh the ledger from the server (`await
loadArticleMedusaLinks()`) afterward instead of splicing the raw envelope into state. This was caught by
this round's adversarial review, not by the original addendum-16 review, which is why it's called out
explicitly here rather than silently folded in.

## Verification
- `npm run build` — clean, both before and after the bugfix above.
- Adversarial subagent review of the new tab/section and sync panel: confirmed all four `pricesunits`
  fields render exactly once with no drops/duplicates against the other tabs; confirmed `MeasureUnitId`'s
  required-field validation in `handleCreate` still works correctly after moving tabs (validation iterates
  `FIELDS` directly, not tab-filtered); confirmed no leftover reference to the removed standalone "tcPOS
  prices" tab anywhere in the file; found and I fixed the `linkResult.kumo_article_id` bug described above,
  which the review agent correctly flagged as the one thing standing between the new manual-link feature
  and actually working end-to-end. Re-verified by re-reading the fixed code path; rebuilt cleanly
  afterward.
- ⚠️ Not independently confirmed: whether "Article type" = 1 really means "Standard" (this screen) or
  "Sell Article" (Main definitions) — please clarify so the raw-number placeholder used here can be
  replaced with the correct label in both places.
