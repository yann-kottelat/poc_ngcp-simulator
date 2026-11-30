# Addendum 16 — NEW: Manage Articles (tcPOS + Medusa), with automatic paired Medusa products (2026-08-24, twenty-seventh follow-up)

## Request
"create a NEW tab to create a tcPOS article and manage them. it must create a parallel Medusa product."
Resolved via `AskUserQuestion` (three questions) before any code was written:
1. How much of the real ~53-field tcPOS `Articles` schema to expose → **"expose the 53 fields, but
   organized in sub-tabs."**
2. Pricing model, given Medusa prices per currency but tcPOS prices an Article per Pricelevel (a
   separate `Prices` join table, not fields on Articles) → **"Both, independently"** — a tcPOS
   Pricelevel-price panel AND a separate Medusa currency-price panel, unrelated to each other.
3. When the paired Medusa product gets created → **"Automatically on tcPOS create"**, same flow as
   Location → Stock Location.

## What was built

### New page: `frontend/src/pages/ArticlesManagerPage.jsx`
Same generic FIELDS-driven list+detail shape as VatsManagerPage.jsx/PricelevelsManagerPage.jsx
(`.split-layout`: list left, one row's detail panel right, archive/unarchive + delete-with-confirm per
row), but the 53-field `Articles` schema (from `kumo_api_reference_full_v2.md`, since no screenshot of
the real Admin "Articles definition" screen was available — flagged explicitly in the file's own header
comment) is grouped into a `.tab-strip` with 5 field-tabs (Main definitions / VAT / Classification &
groups / Behavior flags / Validity & reference) plus two non-field tabs:

- **"tcPOS prices"** — the Article×Pricelevel `Prices` join table, a "save the Article first" sub-panel
  (`ArticlePricesPanel`, modeled on `ShopTypesOwnersTab.jsx`'s own assign-group pattern): add/edit/remove
  one price row per Pricelevel.
- **"Medusa product"** — link status (linked/not linked), a currency-price grid (the same
  `currencyOptions` pattern LocationsManagerPage.jsx already uses for Shipping Option prices, minus the
  Region-price complication a Product variant doesn't need — restricted to currencies that are both in
  Medusa's catalog and currently assigned to the Store), and action buttons: create the Medusa product
  (if not yet linked), save prices to the live variant, refresh from Medusa, or "Forget link (ledger
  only)" — never deletes the Medusa product itself.

Six fields with no confirmed real-world enum decode (`ArticleType`, `DiscountSupplementBehaviour`,
`PromotionsBehaviour`, `PrintBehavior`, `PrepayMode`, `ImagePosition`) are rendered as plain numeric-range
selects labelled "(raw value — unconfirmed)" rather than invented dropdown labels — the same "flag it and
move on" choice this app already made for Shop's closing-type fields. Five optional FKs with no dedicated
manager anywhere in this app (`GroupAId..GroupDId`, `SubsidyGroupId`, `UomGroupId`, `AbcGroupId`,
`CourseId`) are raw numeric-Id inputs for the same reason. `VisibilityCriteriaId`/`MeasureUnitId`/
`Vat1-4Id` all get real `<select>`s backed by their own already-fetchable Kumo lists (Groups/Vats/etc. —
no dedicated manager needed to just list them for a picker, same pattern `PricelevelsManagerPage.jsx`
already uses for its own `GroupId`).

### Automatic Medusa product creation
On "Create article": the tcPOS Article is created first; only then, if Medusa is signed in,
`createMedusaProductForArticle` posts to `/admin/products` with one default variant (a throwaway
"Default" option/value pair, since Medusa v2 still requires a variant to reference some product-level
option even with no real variants) priced from the "Medusa product" tab's currency grid. On success, the
pairing is persisted via a new `ngcp_article_medusa_link` table/route trio (see below) — on failure (or
if Medusa isn't signed in), the Article still stands in tcPOS, just unlinked, retryable any time from its
own "Medusa product" tab. Deleting an Article only forgets the NGCP-side link — the Medusa product itself
is left alone, same "ledger cleanup only" philosophy as every other link table in this app.

### Backend (`backend/Program.cs`) — new territory for this project
This is the **first backend/C# change made in this whole session** (every prior follow-up was
frontend-only). Three additions, each a close structural mirror of the pre-existing, already-working
`ngcp_location_medusa_link` block:
- New SQLite table `ngcp_article_medusa_link` (`kumo_article_id` PK, `medusa_product_id`,
  `medusa_variant_id` nullable, `created_at`, `updated_at`) in `EnsureSqliteSchemaAsync`'s CREATE TABLE
  block.
- Three new minimal-API routes: `GET/POST /api/ngcp/article-medusa-links`,
  `DELETE /api/ngcp/article-medusa-links/{kumoArticleId}` — same upsert-then-fetch/select-then-delete
  shape as the Location routes, with the nullable `medusa_variant_id` handled via the same
  `IsDBNull`/`(object?)x ?? DBNull.Value` pattern already used elsewhere in this file (e.g. Currency
  reference's `medusaCode`/`tcposCurrencyId`).
- `ArchivedArticleIds` added to the `Store` class, and a new `"article"` case wired into both
  `/api/ngcp/archived` GET and POST handlers — so Articles get the same archive/unarchive mechanism
  every other reference-data manager already has.
- `frontend/src/api.js`: three new matching helpers, `ngcpListArticleMedusaLinks`/
  `ngcpUpsertArticleMedusaLink`/`ngcpDeleteArticleMedusaLink`, mirroring the Location ones exactly.

### Nav
`AppRoot.jsx`: new route `#/manage/articles` → "Manage Articles (tcPOS + Medusa)", placed right after
Manage Shops (tcPOS) in the Generic section. No green flag (not marked `completed`).

## ⚠️ Important caveat: the backend change could not be compiled
This sandbox has no .NET SDK installed, and no network access to install one (apt's `dotnet-sdk-8.0`
candidate 404'd, and Microsoft's own install script is unreachable through this environment's egress
allowlist) — so unlike every frontend change in this project (verified via `npm run build` every time),
**the three `Program.cs` additions were never actually compiled.** They were written as a close,
mechanical structural copy of the already-working `ngcp_location_medusa_link` block (same table shape,
same upsert/select/delete pattern, same nullable-column handling already used elsewhere in this exact
file) and then independently reviewed by an adversarial subagent for C# correctness (naming collisions,
column-index/nullability consistency, route/body-shape agreement with the new `api.js` helpers) — nothing
was flagged. Still, please build the backend (`dotnet build` in `backend/`) once you have it in a real
.NET environment before relying on this in anything but a throwaway test — this is the one part of this
delivery that hasn't been proven to actually run.

## Verification
- `npm run build` (frontend) — clean, no errors, both before and after the bugfix below.
- Adversarial subagent review across all three changed/added files (Program.cs, api.js,
  ArticlesManagerPage.jsx) plus AppRoot.jsx's wiring — found and I fixed **one real bug**: `handleCreate`
  was calling `selectRow(newArticle)` at the end, which looks up the just-created Article↔Medusa link
  through `linksByArticleId` — a `useMemo` derived from `articleMedusaLinks` state that the preceding
  `setArticleMedusaLinks(...)` call hadn't flushed into within that same closure yet. That meant right
  after creating an Article with a paired Medusa product and real starting prices, the "Medusa product"
  tab would show a blank price grid, and clicking "Save Medusa prices" would send an empty price array
  and wipe what had just been saved to Medusa. **Fixed**: `handleCreate` now sets `selectedId`/`editForm`/
  `editMedusaPrices` directly from the locally-known `newArticle`/`medusaResult` data instead of routing
  through `selectRow`'s state-derived lookup. Re-verified by re-reading the fixed code path; rebuilt
  cleanly afterward.
- Everything else the review agent was asked to check (FIELDS-driven form covering every field type with
  no `undefined` reaching a controlled input; dedup-by-id on the links array; guards against an
  `undefined` variant id in a Medusa URL; the GET-by-id vs POST-create Medusa response shape assumption;
  consistent naming throughout the new 600-line file; prop wiring in AppRoot.jsx) checked out with no
  issues found.
