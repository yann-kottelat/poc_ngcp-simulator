# NGCP Structure Simulator

Simulates NGCP (Racing Unleashed's "Commercial Platform") running its **Manage Country** use case
(`ngcp_usecase_manage_country_1.md`) end to end: it creates a country's Currency/VAT/Region chain in
**tcPOS** (via the Kumo ERP REST API), the matching Region/TaxRegion in **Medusa** (via a custom Admin
API route added to the Docker project in `Medusa.zip`), and one or more physical **lounges** — each
stamped with the own/franchisee/joint-venture ownership dimension from
`region_ownership_structure_own_franchise_jv.md`, which neither tcPOS nor Medusa has anywhere to put
natively. Since no real NGCP system exists yet, this app's own backend also plays NGCP's part: it keeps
a small ledger (`ngcp-store.json`) correlating the two systems' ids and holding the ownership metadata,
the same way `ngcp_usecase_manage_country_1.md` §7.1 describes NGCP's own master record doing.

```
Currency → VAT rate(s) → Region → RegionTaxes (link) → Sub-region(s) [optional]
                                                       → Medusa Region + TaxRegion
                                                       → Lounge(s) = Location + Shop + ownership
                                                       → Summary / NGCP ledger
```

**Stack:** React (Vite 7) frontend + C# (.NET 10, ASP.NET Core minimal API) backend.

## Why there's a backend at all

The browser page can't safely call your Kumo or Medusa hosts directly — cross-origin requests would
either be blocked, or would require putting credentials in client-side JS that talks straight to a
third-party origin. So the backend relays requests to whichever hosts you point it at, using the
host/credentials the page sends on each request, and also owns the small NGCP ledger file. **The Kumo/
Medusa host, username/email and password are stored in that ledger** (see "Connection credentials and
auto-connect at startup" below) precisely so the app can sign in on its own the next time it starts,
rather than requiring a manual sign-in every session — only the resulting access token/JWT stays
browser-tab-only, never persisted. The ledger file is the one thing besides those credentials this app
persists, by design — it's standing in for NGCP's own database, which no real system in this exercise
provides.

## Authentication

- **Kumo**: OAuth2 "password" grant, `POST /connect/token` with
  `grant_type=password&username=<operator_code>&password=<password>`. Sign in exchanges your operator
  credentials for an `access_token` (observed lifetime: 14 days), sent as `Authorization: Bearer <token>`
  on every later call. An "Advanced" disclosure under the sign-in form covers `client_id`/`client_secret`/
  `scope` for Kumo deployments that require an OAuth client.
- **Medusa**: `POST /auth/user/emailpass` with an admin user's `email`/`password` → a JWT, sent the same
  way on every `/admin/...` call.

If a call fails with an expired/invalid token, sign in again for that system — the app proactively blocks
Kumo calls once the token's known expiry has passed rather than sending a request that would just 401.

## Project layout

```
backend/                             ASP.NET Core minimal API (.NET 10)
  NgcpStructureSimulator.Api.csproj
  Program.cs                         Kumo proxy (POST /api/token, POST /api/proxy), Medusa proxy
                                      (POST /api/medusa/token, POST /api/medusa/proxy), and the NGCP
                                      ledger: GET/POST /api/ngcp/countries, /api/ngcp/lounges,
                                      GET/POST /api/ngcp/archived (Currency/VAT/Region/etc. archive
                                      bookkeeping for the #/manage/* pages — see "Archive
                                      bookkeeping" below), and GET /api/ngcp/country-reference +
                                      POST /api/ngcp/country-reference/archive +
                                      POST /api/ngcp/country-reference/available-in-medusa +
                                      POST /api/ngcp/country-reference/available-in-tcpos (the
                                      pre-populated world-country master list, plus its admin-set
                                      "Available in Medusa"/"Available in tcPOS" flags — see
                                      "Countries" below) — all backed by ngcp-store.sqlite3 (the
                                      Countries/Lounges/archive-bookkeeping ledger above stays in
                                      ngcp-store.json). Also prints a startup
                                      banner with the exact ledger path, country count, and country
                                      reference table size it's reading, to catch a stale/wrong
                                      backend process still answering the browser (see "If
                                      ngcp-store.json still looks stale" below).
frontend/                            React app (Vite 7)
  vite.config.js                     dev proxy to the backend; build output → ../backend/wwwroot
  src/
    main.jsx                         renders AppRoot (the hash router), not App directly
    AppRoot.jsx                      hash router: #/wizard (default, renders App unchanged) vs.
                                      #/quick + #/manage/* (their own shared connection state)
    App.jsx                          top-level state + wiring for the step-by-step wizard; syncs
                                      country/lounge state to the NGCP ledger whenever it changes
    api.js                           fetch wrappers for Kumo, Medusa, and the NGCP ledger endpoints,
                                      fetchAllPages() (walks $top/$skip — see "Fetching full lists"
                                      below), and the generic Kumo entity CRUD helpers
                                      (fetchKumoEntities/createKumoEntity/updateKumoEntity/
                                      deleteKumoEntity) every #/manage/* page builds on
    constants.js                     Windows timezone IDs, GST_COUNTRY_CODES (which countries'
                                      RegionTaxes "Region tax" feature actually does something),
                                      US/Spain sub-region hints, ownership types, and the ~40
                                      fixed-default Shop fields. The Country dropdown and the
                                      numeric→alpha-2 map Medusa needs used to live here too (a
                                      hardcoded 35-country COUNTRIES/NUMERIC_TO_ALPHA2 pair) — both
                                      now come from NGCP's own pre-populated Country reference table
                                      instead (api.js's ngcpListCountryReference(), backed by
                                      Program.cs's CountryReferenceSeedData) — see "Countries" below.
                                      The 43-country tcPOS-known-countries list that used to live
                                      here too (TCPOS_KNOWN_COUNTRY_CODES) was migrated the same way
                                      2026-08-21 — see "Countries" below and "tcPOS known countries"
                                      further down
    lib/
      loungeActions.js               createLounge() — the Lounge-creation flow shared by
                                      LoungesStep.jsx and QuickCreatePage.jsx (see "Sharing the
                                      Lounge-creation logic" below)
    components/
      ConnectionPanel.jsx            Kumo sign-in (also reused, auto-connect-only in practice, by
                                      #/quick and #/manage/*)
      MedusaConnectionPanel.jsx      Medusa sign-in (ditto)
      CurrencyStep.jsx               wizard step 1 — tcPOS Currency
      VatStep.jsx                    wizard step 2 — tcPOS VAT rate(s)
      RegionStep.jsx                 wizard step 3 — tcPOS country Region (auto-fills from Currency)
      SubRegionsStep.jsx             wizard step 3b — optional child Regions (US GST states, Basque
                                      territories) with quick-fill buttons
      RegionTaxesStep.jsx            wizard step 4 — links gathered VATs to the tcPOS Region
      MedusaStructureStep.jsx        wizard step 6 — one call to the custom Medusa route (Region +
                                      TaxRegion + additional TaxRates + province TaxRegions)
      LoungesStep.jsx                wizard step 7 — one Lounge (Location + Shop) at a time, plus the
                                      ownership ledger entry; delegates the actual creation to
                                      lib/loungeActions.js
      SummaryStep.jsx                wizard step 8 — tcPOS-vs-Medusa reconciliation table + raw
                                      ledger dump
      ActivityLog.jsx                running log of every Kumo/Medusa call, with response bodies on
                                      failure
    pages/
      QuickCreatePage.jsx            #/quick — the one-click, single-page Region+Currency+VAT(s)+
                                      Medusa+Lounge(s) creation flow
      CountryReferenceManagerPage.jsx  #/manage/countries — browse/archive NGCP's own pre-populated
                                      world-country master list (ISO 3166-1 numeric + alpha-2 +
                                      name, ~249 entries) — no Kumo sign-in needed anywhere on this
                                      page, no create/delete/edit, archive/unarchive only, plus two
                                      independent "Available in Medusa"/"Available in tcPOS"
                                      checkboxes per row, their own "Sync with Medusa"/"Sync with
                                      tcPOS" bulk actions ("Sync with Medusa" needs Medusa signed in;
                                      "Sync with tcPOS" doesn't need any sign-in), and an
                                      "Auto-archive" bulk action that derives Archived from those two
                                      flags (active only when both are ticked) — see "Countries"
                                      below
      (CurrenciesManagerPage.jsx removed 2026-08-23 — #/manage/currencies is gone; see
                                      CurrencyReferenceManagerPage.jsx above, which grew full parity
                                      with it, and the "Currencies" section below for what changed)
      VatsManagerPage.jsx            #/manage/vats — bespoke (not ReferenceDataManager) list-then-
                                      select page, same shape as the others below: Code/VAT%/
                                      Visibility criteria Id/Description/Notes, no join tables or
                                      hierarchy of its own — VAT was the last entity to move off the
                                      generic component, now removed — see "VATs" below
      VatOverridesManagerPage.jsx    #/manage/vat-overrides — bespoke list-then-select page for
                                      tcPOS's VatOverrides entity (Region/Country/State/Overwrite
                                      VAT%/Overwrite Description/Substitute VAT — the per-region rate
                                      override grid shown on Admin's VAT Definition screen), no
                                      archive concept — see "VAT rate overrides" below
      RegionsManagerPage.jsx         #/manage/regions — bespoke (not ReferenceDataManager) list-then-
                                      select page, same shape as the others below: Code/Description/
                                      Country/rounding options (a lighter field set than RegionStep.jsx's
                                      own form), plus a List/Tree view toggle for OwnerRegionId parent/
                                      child nesting, read-only — see "Regions" below
      VisibilityCriteriaManagerPage.jsx  #/manage/visibility-criteria — bespoke (not ReferenceDataManager)
                                      list-then-select page: Code/Description/Category plus four
                                      many-to-many association groups (Locations/Regions/Shop types/
                                      Shop owner) — see "Visibility Criteria" below
      ShopOwnersManagerPage.jsx      #/manage/shop-owners — ditto pattern, for ShopOwners: Code/
                                      Description plus a read-only "Group Usages" tab (Shops it's
                                      assigned to, Visibility Criteria that reference it) and an
                                      editable "Wond Invoices Parameters" tab — see "Shop Owners" below
      ShopTypesManagerPage.jsx       #/manage/shop-types — ditto pattern, for ShopTypes: Code/
                                      Description plus a read-only "Usages" section (Shops carrying
                                      this type, Visibility Criteria that reference it) — no second
                                      tab here, unlike Shop Owners — see "Shop Types" below
      HierarchyPage.jsx              #/hierarchy — Region ▸ Location ▸ Shop tree view, with a
                                      .split-layout side panel: right-click a Region/Location to
                                      create a child, click any row to view/edit it — see "Region ▸
                                      Location ▸ Shop hierarchy" below
medusa-custom-routes/                mirrored copies of the custom Medusa Admin API routes this app
                                      depends on — see "The Medusa side" below for where the real
                                      copies live
  admin/ngcp/countries/route.ts      POST (creates a Region + tax setup) / GET (summarizes it)
  admin/ngcp/country-reference/route.ts  GET — Medusa's own country catalog, optionally + Region
                                      assignment (`with_region=true`) — used by #/manage/countries'
                                      "Sync with Medusa" action (no `with_region`, plain catalog
                                      membership only — see "Countries" above) and still usable
                                      directly against Medusa for other purposes
```

## Running it

Requires the **.NET 10 SDK**. Node.js (**20.19+ or 22.12+**, Vite 7's minimum) is only needed if you're
going to change the frontend yourself — see below.

### Quickest path (pre-built frontend already included)

This zip ships `backend/wwwroot/` pre-built from the current `frontend/src` — no Node/npm step required:

```bash
cd backend
dotnet run
# → open http://localhost:5080 — serves the built React app AND the API
```

If a browser tab from an earlier run of this app is still open at the same address, hard-refresh it
(Ctrl/Cmd+Shift+R) rather than trusting a plain reload — the browser can otherwise keep serving an older
cached bundle even though the server now has the new one, which looks exactly like "nothing happening" when
you click something the newer version added.

Only rebuild it yourself (see "Development" and "Production" below) if you're actually editing
`frontend/src` — in that case, remember every fresh copy of this project needs its own `npm run build`
(or `npm run dev`) before the frontend reflects any source changes; `backend/wwwroot`'s pre-built files
don't update themselves.

### Development (frontend and backend as two servers, hot reload)

```bash
# terminal 1
cd backend
dotnet run
# → API listening on http://localhost:5080 (or whatever ASPNETCORE_URLS/launch profile resolves to)

# terminal 2
cd frontend
npm install
npm run dev
# → open http://localhost:5173
```

`frontend/vite.config.js` proxies any `/api/*` request from the dev server straight to the backend on
`:5080`, so the browser only ever talks to `:5173`.

### "Production" (single origin, one process)

```bash
cd frontend
npm install
npm run build          # writes straight into ../backend/wwwroot

cd ../backend
dotnet run
# → open http://localhost:5080 — serves the built React app AND the API
```

## The Medusa side — what to do with `Medusa.zip`

This app assumes the Medusa project from `Medusa.zip` already has one custom route added:
`apps/backend/src/api/admin/ngcp/countries/route.ts`, exporting `POST` (creates the commercial Region
plus its country-level TaxRegion, any additional standalone TaxRates, and any province-level child
TaxRegions, all in one call) and `GET` (summarizes the current Region/TaxRegion state for a country —
used by this app's Summary step to reconcile). A copy of that file ships alongside this app in
`medusa-custom-routes/`; drop it into the Medusa project at that same path, then bring the stack up the
normal way (`docker compose up`, per the project's own `docker-compose.yml`) and point this app's Medusa
connection panel at the `medusa` service (default `http://localhost:9000`).

A second custom route, `apps/backend/src/api/admin/ngcp/country-reference/route.ts` (`GET`, wraps the
Region Module's `listCountries()` to expose Medusa's full ISO country catalog, optionally plus each
country's current Region assignment — Medusa has no built-in route for this), is also mirrored in
`medusa-custom-routes/`. This app's `#/manage/countries` page calls it (no `with_region`) for its "Sync
with Medusa" action (see "Countries" above); it also remains a valid, general-purpose route against
Medusa for other purposes, and is kept in sync here as a standing rule whenever either custom route
changes.

The route only creates Medusa's tax side (`automatic_taxes: true` + a `TaxRegion`) when you actually ask
for it — for a Region whose carts are always finalized against tcPOS (Racing Unleashed's ride-booking
flow), leave "Automatic taxes at checkout" unchecked in step 6 so tcPOS stays the one authoritative tax
source, per `medusa_region_creation.md` §8's tcPOS-verify note.

## Using it

1. **Kumo connection** — enter your Kumo host, operator username and password, then **Sign in**.
2. **Medusa connection** — enter the Medusa backend URL, an admin user's email/password, then **Sign
   in**.
3. **Currency** (tcPOS) — create new or use existing. Its formatting fields get mirrored into the
   Region's "currency overrides" in step 3.
4. **VAT rate(s)** (tcPOS) — optional; gathered VATs get linked to the Region in step 4 and become the
   `default_tax_rate`/`additional_tax_rates` Medusa's TaxRegion uses in step 6.
5. **Region** (tcPOS) — create new or use existing; sets the "active region" the rest of the wizard
   operates on. Picking a **Country** here is also what drives the Medusa ISO2 mapping (step 6) and the
   US/Spain sub-region hints (step 3b) — the dropdown is NGCP's own pre-populated Country reference table
   (`#/manage/countries`, see "Countries" below), so a country not showing up means it's been archived
   there, not that it's missing from a hardcoded list; `SUB_REGION_HINTS` in `constants.js` covers the
   sub-region quick-fill buttons in step 3b.
6. **Sub-region(s)** (tcPOS, optional) — only needed for a US GST state (Nevada, California) or a Basque
   territory of Spain (Araba, Bizkaia, Gipuzkoa); quick-fill buttons appear automatically for those two
   countries. Skip this for everywhere else.
7. **Link VAT(s) to the region** (tcPOS) — creates `RegionTaxes` records; the step's banner tells you
   whether this is a documented, consumed feature for the region's country (USA/Canada/Singapore) or
   likely-inert elsewhere, per the TCPOS.net User Manual.
8. **Medusa structure** — one call to the custom route: creates the commercial Region and, if "Automatic
   taxes at checkout" is ticked, the matching TaxRegion (+ additional rates + province TaxRegions for any
   sub-regions from step 6 that were given a Medusa province code).
9. **Lounges** — one entry per Shop: creates a tcPOS Location + Shop, and records an ownership ledger
   entry (own / franchisee / joint venture, company name, fiscal fields, and placeholder Odoo Company /
   Adyen balance-account ids) in this app's own NGCP ledger — the Shop record itself has no ownership
   field, so two Shops at the same Location (or two lounges attached to the same Region) can have
   completely different owners. A Location can have more than one Shop under it (e.g. a duty-free Shop
   and an F&B Shop at the same physical lounge) — once a Location exists, an "Assign this shop to"
   picker lets you add another Shop to it without retyping its Code/Description; the list at the bottom
   and the Summary step both group Shops under their Location.

   Each Shop and Location can be **archived** or **deleted**:
   - **Archive** is ledger-only (`status: "archived"` on the Lounge record) — the real tcPOS Shop/Location
     is left completely alone. An archived Shop/Location is hidden from the "assign this shop to" picker
     (an archived Location won't be offered for a new Shop) but stays visible, dimmed, in the list below,
     with an "Unarchive" button to bring it back at any time.
   - **Delete** issues a real `DELETE /api/erp/1.0/{Entity}/{key}/{concurrencycode}` against tcPOS
     (fetching the current `ConcurrencyCode` via `GET` first, since Kumo's delete is optimistic-concurrency
     gated) and only removes the ledger entry once that succeeds. A Shop with real activity against it
     (transactions, tills, …) will likely refuse the delete with a constraint violation — same shape as
     the FK errors on the *create* side — in which case the ledger entry is deliberately kept, since the
     real Shop still exists. Deleting a Location cascades: it deletes every Shop under it first (stopping
     at the first one that fails — the Location itself would just hit `fk_shops_locations` if any Shop
     still references it) and only then deletes the Location. A two-click "Confirm delete" guards against
     an accidental click, since this is the one action here that isn't easily undone.
10. **Summary** — a tcPOS-vs-Medusa reconciliation table (grouping Lounges by Location), plus a button to
    reload and dump the raw NGCP ledger (`ngcp-store.json`) contents, including a `Locations` view that's
    the same Lounges ledger grouped by `kumo_location_id`. This table's Lounges row renders every Location
    group as one flat, individually-keyed list of rows rather than a nested `locations.map(loc =>
    loc.shops.map(...))` — the nested version returned an array-of-arrays as JSX children with no key on
    each inner array, which is exactly the shape React's reconciler can mis-diff across re-renders (e.g.
    after clicking "Reload from the NGCP ledger", or as a second Location gets added live): rows from one
    Location's array could end up rendered in another's slot, or a later Location's rows could fail to
    appear at all. Verified directly with two Locations (two Shops each) both showing correctly, before and
    after a genuine page reload.

An activity log at the bottom shows every Kumo/Medusa call made (method, path, status, and the response
body on failure).

## An alternate front end: Quick Create + reference-data management

The step-by-step wizard above (steps 1–10) walks through the full Manage Country flow one page at a
time, filling in and submitting each piece — Currency, then VAT, then Region, and so on — separately.
Alongside it, unchanged and still the default, there's now a second front end built for the case where
every field is already known up front: fill in Currency/VAT/Region/Lounges once, on one page, and create
the entire chain with a single click.

Both front ends are the same build, the same backend, and the same `ngcp-store.json` — switching between
them is just a hash-route change, not a different app:

- **`#/wizard`** (the default, i.e. `http://host:5080/` with no hash) — the original step-by-step flow,
  byte-for-byte unchanged. `App.jsx` and everything under `components/` keep their own independent
  `ConnectionPanel`/`MedusaConnectionPanel` instances and connection state, exactly as before.
- **`#/quick`** — the one-click **Quick Create** page (`pages/QuickCreatePage.jsx`).
- **`#/manage/countries`** — browse/archive NGCP's own pre-populated world-country reference list
  (`pages/CountryReferenceManagerPage.jsx`) — a different kind of page from the five below: no Kumo
  entity behind it, no sign-in needed, no create/edit/delete, just Archive/Unarchive over data that's
  meant to already be complete — see "Countries" below.
- **`#/manage/vat-overrides`** — create/edit/delete (no archive) management page for tcPOS's
  `VatOverrides` entity, the per-region VAT rate override/substitution grid shown on Admin's VAT
  Definition screen (`pages/VatOverridesManagerPage.jsx`) — see "VAT rate overrides" below.
- **`#/manage/currencies`**, **`#/manage/vats`**, **`#/manage/regions`**, **`#/manage/visibility-criteria`**,
  **`#/manage/shop-owners`**, **`#/manage/shop-types`** — full create/edit/archive/delete management, each
  its own bespoke page sharing a list-then-select layout (compact list on the left, one row's detail panel
  on the right — see each page's own section below). Currency and VAT have nothing extra beyond that
  layout — flat fields, no join tables or hierarchy of their own; the other four each add something a flat
  field list doesn't model: a read-only parent/child Tree view (Regions), four many-to-many association
  groups (Visibility Criteria), a read-only usage view plus an extra tab (Shop Owners), or a read-only usage
  view alone (Shop Types).
- **`#/hierarchy`** — Region ▸ Location ▸ Shop tree view (`pages/HierarchyPage.jsx`), the same
  `.split-layout` shape as the pages above: right-click a Region/Location to create a child (raw tcPOS
  record only, no NGCP ownership ledger), click any row to view/edit it; see "Region ▸ Location ▸ Shop
  hierarchy" below.

`AppRoot.jsx` (rendered by `main.jsx` in place of `App.jsx` directly) is a small hand-rolled router — no
new routing dependency — that reads/writes `window.location.hash` and a `hashchange` listener, and
decides which of the above to render. **`#/quick` and every `#/manage/*` page share one connection
state**, separate from the wizard's own — sign in once on any of them and it stays signed in switching
between them, without affecting (or being affected by) `#/wizard`'s own connection. Consistent with
"Connection credentials and auto-connect at startup" above, signing in is *not* a mandatory front-and-
center step on these pages either: both panels auto-connect at startup using whatever's in the ledger,
and live inside a `<details>` "Connection settings" disclosure that's open by default only while
something still needs attention (i.e. `open={!kumoSignedIn || !medusaSignedIn}`) — collapsing on its own
once both sides connect, next to a compact "tcPOS: ● / Medusa: ●" status line that's always visible.

### Quick Create (`#/quick`)

One page, one form, one button. Each section can point at something that already exists or create
something new:

- **Region** — "Create new" (Code/Description/Country) or "Use existing" (a combobox of every
  non-archived Region from Kumo).
- **Currency** — "Use existing" (combobox) or "Create new" (Code/Description, mirroring `CurrencyStep`'s
  field set).
- **VAT(s)** — any number of existing VATs via checkboxes, plus any number of brand-new VAT rows
  (Code/rate/description each) — both can be used together, so a country can link some already-defined
  VATs and create new ones in the same click.
- **Medusa** — a single checkbox; when ticked, creates the matching Medusa Region + TaxRegion the same
  way step 6 of the wizard does.
- **Lounges** — one or more rows (an "+ Add another lounge" button appends more), each capturing the same
  fields LoungesStep's single form does: Location Code/Description, Shop Code/Description, ownership
  type, company/fiscal fields. Two rows sharing the same Location Code reuse that Location and just add a
  second Shop under it — the same "assign this shop to an existing Location" behavior the wizard's
  Lounges step has, just expressed as "same code twice" instead of a picker, since there's no per-row
  Location list to pick from yet at the point a brand-new Region/Location is being created.

Clicking **"🚀 Create everything"** runs every step in sequence — Currency → VATs → Region → link VATs to
Region (`RegionTaxes`) → Medusa Region/TaxRegion (if ticked) → the NGCP ledger Country record → each
Lounge row in turn — with a live, per-step checklist (`✔`/`✘` lines) so a failure partway through (e.g. a
duplicate Currency code, or a Lounge's Location already existing under a different owner) is clear about
exactly which step it was and what already succeeded before it, rather than one opaque "something failed"
message. The Lounge-creation logic itself (dup-key reuse, the "FK not yet visible" retry, trusting the
confirmed `GET` over a `POST` response's `Id`) is the exact same code LoungesStep uses — both now call a
shared `createLounge()` in `lib/loungeActions.js` (see "Sharing the Lounge-creation logic" below) rather
than keeping two independent copies of the same tricky retry logic.

Sub-regions (state/province-level child Regions) are intentionally **not** part of Quick Create's
one-click flow for now — still only available via the wizard's own Sub-regions step (3b). A country that
needs one can still be built via Quick Create and then have a sub-region added afterward through the
wizard, using "Use existing" for everything already created.

### Countries (`#/manage/countries`)

`CountryReferenceManagerPage.jsx` is a different kind of page from every other `#/manage/*` one: there's
no Kumo entity behind it at all, and nothing on it ever proxies anything to tcPOS (Kumo sign-in is never
needed here) — it's purely NGCP's own backend (`ngcp-store.sqlite3`'s `ngcp_country_reference` table),
seeded once at startup from a
hardcoded ISO 3166-1 table (`Program.cs`'s `CountryReferenceSeedData`, 249 entries: numeric code,
lower-case alpha-2, English short name — a handful use a shorter common name in place of the formal ISO
long form, e.g. "United States" not "United States of America", "Russia" not "Russian Federation",
"Turkey" not "Türkiye", flagged in that file's own comment).

This replaces what used to be a hardcoded 35-country `COUNTRIES` array (plus a matching
`NUMERIC_TO_ALPHA2` lookup for Medusa) in `constants.js`, grown ad hoc, one country at a time, wherever the
wizard happened to need one next — "add more via the custom field" its own comment said. Every place that
used to import `COUNTRIES`/`NUMERIC_TO_ALPHA2` now fetches from this table instead
(`api.js`'s `ngcpListCountryReference()`): the wizard's `RegionStep.jsx` and `RegionTaxesStep.jsx`, `App.jsx`
(for the ISO2 derivation the NGCP ledger sync and Medusa step both key off), `QuickCreatePage.jsx`, and
`RegionsManagerPage.jsx`. All of them normalize the numeric code to its unpadded string form
(`String(Number(entry.NumericCode))`) before comparing against a tcPOS Region's `Country` field, since Kumo
returns that as a plain int (e.g. `40`, not `"040"`) while the seed table's `NumericCode` is the standard's
own zero-padded 3-digit string.

Deliberately **archive/unarchive only** — no create, no delete, no editable fields. The list is meant to
already be complete against the ISO 3166-1 standard, so an admin's only real lever is hiding entries Racing
Unleashed will never use (same "hide from pickers, never touch the record" idea as Currency/VAT/Region
archiving elsewhere in this app), via a dedicated `POST /api/ngcp/country-reference/archive` rather than
the int-keyed `/api/ngcp/archived` endpoint everything else uses — this table's natural key is the
3-digit numeric code string, not a Kumo-assigned int `Id`, so it gets its own `Archived` bool per entry
instead. A search box filters the ~249-row list by name, numeric code, or alpha-2 (case-insensitive) since
a plain unfiltered list that long is unwieldy to scan.

Two independent booleans, `AvailableInMedusa`/`AvailableInTcpos` (`available_in_medusa`/
`available_in_tcpos` columns), sit alongside `Archived` on every row — a checkbox each in the table and
in the row's detail panel, toggled by hand at any time via
`POST /api/ngcp/country-reference/available-in-medusa`/`available-in-tcpos`. Archiving is a fully
separate lever; neither of these two flags nor the two bulk "Sync with …" actions below ever touch
`Archived`, and archiving never touches either flag.

**"Sync with tcPOS"** is a bulk action on the same page: Racing Unleashed's actual tcPOS deployment only
ever uses a fixed set of 43 countries — originally a hardcoded `TCPOS_KNOWN_COUNTRY_CODES` array in
`constants.js`, migrated 2026-08-21 into its own backend table, `ngcp_tcpos_known_countries`, seeded
from `Program.cs`'s `TcposKnownCountriesSeedData` and served at `GET /api/ngcp/tcpos-known-countries`
(see "tcPOS known countries" further below for the full story, including the open question to
tcPOS/Zucchetti support this table is standing in for). This action fetches that list — a call to this
app's own backend, no Kumo/Medusa sign-in needed — and compares it against the 249-row reference table
via a two-step preview/confirm flow (like the rest of this page's bulk-ish actions) since it can touch
most of the table at once: "Check against tcPOS's known country list" computes and shows how many rows
would have `AvailableInTcpos` ticked (on that list but not yet ticked) and unticked (ticked but no
longer on the list) before anything changes, and a separate "Confirm sync"/"Cancel" step commits or
discards it. Both sides normalize the numeric code the same way as everywhere else in this app
(`String(Number(...))`), since the two tables don't zero-pad it the same way.

**"Sync with Medusa"** is the equivalent bulk action for the other flag: Medusa has no built-in route for
its own country list, so this app calls its own custom route,
`GET /admin/ngcp/country-reference?limit=300` (no `with_region` — see
`medusa-custom-routes/admin/ngcp/country-reference/route.ts`, which wraps the Region Module's
`listCountries()`), through the generic Medusa proxy. It compares the returned catalog's `iso_2` values
against this table's `Alpha2` column and previews/commits ticking `AvailableInMedusa` for every alpha-2
Medusa's Country model actually has and unticking it for every one it doesn't — same two-step
preview/confirm shape, needs Medusa signed in (the button is hidden with a prompt otherwise). This is
plain catalog membership ("does Medusa know this country at all"), not "is this country assigned to a
Region" — a country can be in Medusa's seeded catalog with no Region ever built for it, and this action
doesn't distinguish that from one that does.

**"Auto-archive"** is a third bulk action that runs in the opposite direction from the two above: instead
of deriving one of the two flags from a system's own data, it derives `Archived` from the two flags
already sitting on each row — no network call, just a local comparison. It archives every row that is
*not* both `AvailableInMedusa` and `AvailableInTcpos`, and unarchives every row that *is* both — so after
running "Sync with tcPOS", "Sync with Medusa", and then "Auto-archive" in that order, only countries
usable in both systems stay active, and everything else (available in only one, or neither) ends up
archived and hidden from the wizard's dropdowns. Same two-step preview/confirm shape as the other two.
Ticking "Show archived" always reveals the complete ~249-row table (archived and active together, same
columns and actions) rather than an archived-only view — useful for reviewing what "Auto-archive" just
did in one place, since it can touch most of the table at once.

One easy-to-hit gotcha during development: `CountryRefEntry`'s properties are PascalCase (`NumericCode`,
`Alpha2`, `Name`, `Archived`), matching every other entity's fields on the frontend (`row.Code`,
`row.Description`, ...) — but ASP.NET Core's minimal APIs camelCase plain POCOs by default
(`JsonSerializerDefaults.Web`) when handed to `Results.Ok(...)`, unlike the `JsonObject`/`JsonElement`
data (Kumo/Medusa passthrough, the `Countries` ledger) this app hands back everywhere else, whose casing is
whatever was already in the JSON and is untouched by any naming policy. Without `[JsonPropertyName(...)]`
attributes pinning each property, this table's fields would have silently come back as
`numericCode`/`alpha2`/`name`/`archived` instead — caught during Playwright verification below, not before.

A second bug, this one user-reported rather than caught in-house: `api.js`'s `ngcpListCountryReference()`
originally had no `try`/`catch` around its `fetch`, unlike this file's header comment's claim that its
wrappers "always resolve." A failed request (a stale backend process from before this endpoint existed,
answering with a 404 whose body isn't valid JSON — see "If ngcp-store.json still looks stale" below; or
just a genuine network error) made `resp.json()` throw, which this page's own `loadItems()` had no
`try`/`catch` for either — so the exception silently aborted the function partway through, before ever
reaching the branch that would flip "Loading country reference table…" to an error message. The page then
sat on "Loading…" forever with 0 of 249 shown, no matter how long you waited, which is exactly what it
looks like when nothing is actually happening. Fixed by making `ngcpListCountryReference()` (and
`ngcpSetCountryReferenceArchived()`, same reasoning) genuinely never throw — they now resolve to `null`/an
`{ error }` object on any failure, which this page's existing `Array.isArray(result)` check already knew
how to turn into a proper "Could not load…" message; it just never got the chance to run before.

Verified end to end with Playwright (an earlier pass, before `AvailableInMedusa`/`AvailableInTcpos`
existed): page loads with all 249 seeded entries and no Kumo sign-in in sight → no "Create country" or
"Delete" button exists anywhere on the page → search narrows the list (e.g. "Germany" → exactly one row)
→ clicking a row opens a read-only detail panel showing its numeric code/alpha-2/name → Archive hides it
from the default view → "Show archived" reveals it, pill reads "archived" → Unarchive restores it, pill
reads "active" again → separately, on the wizard's own Region step, the Country dropdown now has all
~251 options (249 countries + the "None"/"Default (-1)" placeholders), including countries that were
never in the old hardcoded 35-country list (e.g. Nauru) — confirming the dropdown is actually reading
from this table now, not a leftover cached version of the old one. Separately, the hang-forever bug fix
above is verified by forcing every `/api/ngcp/country-reference` request to fail (Playwright's
`page.route(...).abort()`) and confirming the page shows the error message within 2 seconds instead of
sitting on "Loading…" indefinitely.

The two "Available in …" flags and their "Sync with tcPOS"/"Sync with Medusa" bulk actions came later and
have not been re-verified with Playwright in this environment (no browser test runner available here) —
please exercise both "Check against tcPOS's known country list" and "Check against Medusa's country
catalog" (the latter needs Medusa signed in) after pulling this build, and report back if either preview
count or the resulting ticked/unticked state looks wrong.

### tcPOS known countries (`ngcp_tcpos_known_countries`)

The 43-country list of "which countries tcPOS actually uses" — consumed by `#/manage/countries`'s "Sync
with tcPOS" action (above) and by `#/manage/system-parameters`'s "Main parameters" tab (its Country
dropdown) — used to be a hardcoded array in the frontend (`constants.js`'s `TCPOS_KNOWN_COUNTRY_CODES`).
Migrated 2026-08-21 into its own SQLite table, `ngcp_tcpos_known_countries` (`numeric_code TEXT PRIMARY
KEY`, `name TEXT`, `created_at`/`updated_at`), seeded from `Program.cs`'s `TcposKnownCountriesSeedData`
(the same 43 `(numericCode, name)` pairs, zero-padded to match the ISO numeric-code convention every
other reference table in this app uses) via `ImportOrSeedTcposKnownCountriesAsync` — same "add whatever
the seed has that the table doesn't yet, never touch an existing row" idempotent shape as
`ImportOrSeedCountryReferenceAsync`, called once at startup from `EnsureSqliteReferenceDataAsync`. Served
read-only at `GET /api/ngcp/tcpos-known-countries` (`TcposKnownCountryEntry`, PascalCase-pinned same as
`CountryRefEntry`/`CurrencyRefEntry`) — `api.js`'s `ngcpListTcposKnownCountries()` is the frontend
wrapper, same "never throw, resolve to `null` on failure" shape as `ngcpListCountryReference()`.

**This table is currently populated entirely by hand, and that's a deliberate, flagged gap, not an
oversight.** There is no known way to read "the countries tcPOS actually supports" from a live Kumo/tcPOS
API call — the swagger has no such entity, and the only place a country appears in tcPOS at all is a
Region's numeric `Country` field, which only tells you what's already been *used*, not what's
*available*. The 43-entry seed data was transcribed by hand from a screenshot of the real tcPOS Admin
"Main parameters" Country dropdown (Admin > System > System parameters), the same treatment
`SystemParametersPage.jsx`'s own `DIETARY_LIST_OPTIONS` comment describes for a similar no-live-source
case. Two questions are open for tcPOS/Zucchetti support and unresolved as of this writing: (1) is there
any API, export, or admin screen that returns this list programmatically instead of a manually
transcribed screenshot, and (2) if Racing Unleashed needs a country added to tcPOS that isn't on this
list yet, what's the actual process on tcPOS's side to do that, and would this table then need a manual
update to match, or could that be kept in sync automatically? Both are written out in full next to the
seed data itself (`TcposKnownCountriesSeedData`'s own comment in `Program.cs`) so they travel with the
code, not just this file. No archive/edit endpoints exist for this table yet — the migration only moves
the data server-side; a management UI is future work if it's ever needed.

Not independently verified with Playwright in this environment — the same caveat as the "Available in
…" flags just above applies here too.

### VAT rate overrides (`#/manage/vat-overrides`)

`VatOverridesManagerPage.jsx` manages tcPOS's `VatOverrides` entity — the per-region rate-override/
substitution grid Admin shows directly on **VAT › Definition**, right under a VAT's own Code/Description/
VAT%/Notes fields: **Region / Country / State / Overwrite VAT% / Overwrite Description / Substitute VAT**
(built directly from a screenshot of that screen). Since this page lists overrides across every VAT rather
than nesting under one VAT's own record the way Admin does, `VAT` is an explicit required dropdown here
instead of being implicit from context; `Region`, `Country` (this app's own Country reference table, same
as everywhere else), and `Substitute VAT` are each optional dropdowns too, with `State` and `Overwrite
VAT%`/`Overwrite Description` as plain fields. Same list-then-select `.split-layout` shape as Regions/
Visibility Criteria/Shop Owners/Shop Types.

**No archive here**, unlike Currency/VAT/Region/Visibility Criteria: nothing else in this app reads
`VatOverrides` to populate a combobox or checkbox list, so there's no "hide from a picker" concept that
applies — just a real create/edit/delete against tcPOS (same `GET`-merge-`PUT` and `GET`-for-
`ConcurrencyCode`-then-`DELETE` patterns used everywhere else), with no separate archive-bookkeeping key
in `/api/ngcp/archived`.

**A naming ambiguity worth flagging:** tcPOS also has a *separate*, near-identically-shaped entity,
`VatModifications` — same six override fields, plus a required `ModificationDate` — behind what Admin
calls the neighbouring "VAT Modifications" tab, for time-based rate changes over time. The screenshot this
page was built from showed the override grid with none of those six columns missing and no date field
visible, which is an exact field-for-field match to `VatOverrides` and not to `VatModifications` (which
would need that extra required date), so that's the entity this page targets. `tcpos_vat_creation.md`'s own
open questions already flag that the relationship between `Vats`, `VatModifications`, and `VatOverrides`
for time-based rate changes isn't nailed down in the swagger — if a real deployment turns out to actually
key off `VatModifications` instead, confirm with Zucchetti/tcPOS support; that entity isn't covered by this
page.

Verified end to end with Playwright: seed a VAT and a Region → create an override linking them with a
Country, State, overwrite VAT%, overwrite description, and a substitute VAT → row appears in the list and
opens a detail panel automatically → edit the overwrite VAT% and save → the list row reflects the new value
→ delete (two-click confirm) → row disappears and the empty-state message appears.

### Reference-data management (`#/manage/currencies`, `#/manage/vats`, `#/manage/regions`, `#/manage/visibility-criteria`, `#/manage/shop-owners`, `#/manage/shop-types`)

Every one of these six pages is its own bespoke component sharing the same list-then-select layout
(`.split-layout` — compact list on the left, one row's detail panel on the right). None of them use a
generic config-driven component any more — there used to be one, `components/ReferenceDataManager.jsx`
(in-place edit per row, no separate detail panel), but VAT was the last entity still on it, and moving VAT
onto the same bespoke `.split-layout` shape as the other five (per explicit instruction, to stop it being
the odd one out) left nothing importing `ReferenceDataManager.jsx` any more, so it's been deleted rather
than kept around as dead code. Currency and VAT have nothing extra beyond that shared layout — flat fields,
no join tables or hierarchy of their own, so their detail panels are just the same flat field set as
before, laid out over a few rows instead of one row's worth of table cells. The remaining four (Region,
Visibility Criteria, Shop Owner, Shop Type) each add something a flat field list doesn't model (see their
own sections below for what). All six pages offer the same underlying four operations:

- **Create** — the same field set the corresponding wizard step or Quick Create section uses.
- **Edit** — `PUT`s the full merged record (current record from a `GET`, with the edited fields overlaid),
  not just the edited fields, so a partial edit form can never silently null out fields it doesn't expose —
  in the right-hand detail panel once a row (or, for Region, a tree node) is selected. *(Like the delete
  flow already documented above, this is Kumo's standard optimistic-concurrency-gated update — fetch
  current state, merge, PUT back — but unlike delete, this specific `GET`-merge-`PUT` sequence for a full
  edit hasn't yet been confirmed against a real Kumo deployment the way the delete path has; if a real
  deployment expects something different for `PUT`, this is the code to revisit.)*
- **Archive / Unarchive** — purely this app's own ledger bookkeeping (`GET`/`POST /api/ngcp/archived`, see
  below) — Kumo has no active/inactive flag on any of these six entities, so archiving never touches the
  real record, only hides its id from this app's own comboboxes and (by default) from the manager's own
  list. A "Show archived" checkbox reveals archived rows again, dimmed, with an "Unarchive" button.
- **Delete** — a real `DELETE` against tcPOS (same `GET`-for-`ConcurrencyCode`-then-`DELETE` pattern used
  throughout this app), two-click confirmed, since it's the one action here that isn't easily undone. A
  Region that's still referenced by a Location or a child Region will refuse the delete the same way a
  referenced Currency or a Location with active Shops does elsewhere in this app.

An archived Currency/VAT/Region disappears from Quick Create's comboboxes/checkboxes immediately (both
pages read the same `/api/ngcp/archived` bookkeeping), without needing a page reload — verified end to end
with Playwright: create → archive → confirm gone from both the manager's default list and Quick Create's
picker → toggle "Show archived" to bring it back → unarchive → edit → delete, for all three entities.
Visibility Criteria, Shop Owners, and Shop Types don't feed any Quick Create picker (nothing there needs to
reference one), but their manager pages run the exact same create/archive/unarchive/edit/delete lifecycle,
verified the same way.

### Currencies (`#/manage/currencies`) — REMOVED 2026-08-23

**This page and route no longer exist.** Per explicit instruction, `CurrenciesManagerPage.jsx` was
removed once `CurrencyReferenceManagerPage.jsx` ("Currencies — reference list", `#/manage/currency-
reference` — see its own section further down) reached full feature parity with it: every field this
page's create/edit form covered, full create/edit/delete against tcPOS, and its Currency↔Medusa mapping
plus Store default/tax-inclusive workflow (now the reference page's own "Assign currencies to the Medusa
Store" section). Two things were deliberately NOT carried over, per explicit instruction at removal time:
archiving (hiding a currency from this app's own pickers — nothing depends on it) and full edit/delete
for tcPOS currencies with no ISO 4217 match (still view-only in the reference page's own info table).
`RegionsManagerPage.jsx`'s "Create in Medusa" Currency picker, which used to read this page's
`ngcp_currency_medusa_link` ledger, was switched to read the same tcPOS-Currency-Id ↔ Medusa-code
correlation from `ngcp_currency_reference` instead (see that page's own comment). The
`ngcp_currency_medusa_link` table and its three `/api/ngcp/currency-medusa-links` endpoints were left in
the backend, unused, rather than removed (see Program.cs's own NOTE there). The history below is kept
for context on what this page used to do and how it was verified, since none of that work is undone —
it's just superseded.

`CurrenciesManagerPage.jsx` moved off `ReferenceDataManager` to the same list-then-select layout as the
other bespoke pages (compact list on the left, one row's detail panel on the right), replacing the old
generic component's in-place-per-row editing. Unlike Region/Visibility Criteria/Shop Owner/Shop Type,
Currency has no join tables and no self-referencing hierarchy of its own, so there was no extra behavior to
add — this page is functionally identical to the old `ReferenceDataManager`-configured one, just laid out
differently. The field set is unchanged: all 20 fields `CurrencyStep.jsx`'s own wizard step already writes
(Code/Description/Symbol, decimal/grouping separators, rounding method, till/keypad amount and prepay
presets), with the same required fields (Code, Description) and defaults as before.

Verified end to end with Playwright: all 20 field labels render in both the create form and an opened
detail panel → create → confirm the detail panel auto-opens → edit the description and Save → confirm the
edit reflected in the list row → click the row again to confirm the toggle closes the panel, click again to
confirm it reopens → archive → confirm hidden from the default list → "Show archived" reveals it, pill
reads "archived" → unarchive, pill reads "active" again → delete → confirm gone.

### VATs (`#/manage/vats`)

`VatsManagerPage.jsx` was the **last** entity on `ReferenceDataManager` (Currency moved off it first,
purely to match the layout the bespoke pages already used) — per explicit instruction that VAT was the odd
one out, not following the same list-then-select principle every other manager page did, it's now the same
`.split-layout` shape as the rest, replacing the old generic component's in-place-per-row editing. With
nothing left importing `ReferenceDataManager.jsx`, that file has been deleted rather than kept as dead
code. Like Currency, VAT has no join tables or self-referencing hierarchy of its own, so there was no extra
behavior to add — same flat 5-field set as before (Code/VAT%/Visibility criteria/Description/Notes,
mirroring `VatStep.jsx`), just laid out over the detail panel instead of in-place table cells.

**Visibility criteria is a clear-name combobox, not a raw Id.** Both here and in the step-by-step wizard's
`VatStep.jsx`, the "Visibility criteria" field used to be a bare `VisibilityCriteriaId` number input — per
explicit instruction it's now a `<select>` fetched from the real `VisibilityCriteria` entity (`GET
/api/erp/1.0/VisibilityCriteria`), showing each option as `"Code — Description"` (`vcLabel()`, same
fallback-to-`#Id`-if-both-are-blank convention `VisibilityCriteriaManagerPage.jsx`'s own `labelFor` already
uses), instead of asking the user to already know or go look up a numeric Id. `0` — the sentinel value both
forms have always defaulted new VATs to (tcPOS's "no specific criteria" convention) — always stays
selectable even when the fetched list has no real Id-0 row of its own, via a synthetic `"0 — Default (no
specific criteria)"` option prepended only when needed. `VatsManagerPage.jsx`'s generic `FIELDS`/`FieldInput`
plumbing gained a `type: 'select'` case (alongside its existing plain-text/number cases) so this is just a
field-config change (`type: 'select'`, an `options` prop threaded in), not a bespoke rewrite. `VatStep.jsx`
fetches its own copy of the list gated on a `kumoSignedIn` prop newly threaded in from `App.jsx` (mirroring
every manager page's own `useEffect(..., [kumoSignedIn])` convention) — fetching unconditionally on mount
was tried first and immediately reverted, since this step renders well before the user necessarily signs
in, and `proxyCall` itself throws (after alerting the user) when called pre-sign-in; gating on
`kumoSignedIn` avoids popping that alert on page load and re-fetches automatically once sign-in completes.

Verified end to end with Playwright: all 5 field labels render in both the create form and an opened detail
panel → create → confirm the detail panel auto-opens, and the new VAT appears as a checkbox in Quick
Create → edit the description and Save → confirm the edit reflected in the list row → click the row again
to confirm the toggle closes the panel, click again to confirm it reopens → archive → confirm hidden from
both the manager's default list and Quick Create's checkbox list (cross-checked from a second, independent
tab) → "Show archived" reveals it, pill reads "archived" → unarchive, pill reads "active" again → delete →
confirm gone. `test-vat-visibility-criteria-combobox.js` covers the Visibility criteria combobox
specifically, in both places it appears: seed two `VisibilityCriteria` rows → in the wizard's `VatStep`,
confirm the field is now a `<select>` with the default plus both seeded rows, and that a seeded row's option
shows its clear name (not a bare Id) → in `VatsManagerPage.jsx`, confirm both the create form's and an
opened row's edit-panel field are `<select>`s, that picking one at create time carries through to the
opened detail panel pre-selected, and that its option also shows the clear name. All 8 checks pass.

### Regions (`#/manage/regions`)

`RegionsManagerPage.jsx` was the first of these pages to move off `ReferenceDataManager` — same
list-then-select layout as Visibility Criteria/Shop Owners/Shop Types (compact list on the left, one row's
detail panel on the right), replacing the old generic component's in-place-per-row editing. The field set
itself is unchanged from before: Code/Description/Country/rounding options, still a lighter set than
RegionStep.jsx's own wizard form (Currency linking still only happens through the wizard/Quick Create).

New here: Kumo's `Regions` record has a self-referencing `OwnerRegionId` FK (nullable, "FK → Regions" in
`kumo_api_reference_full.md`) that lets one Region nest under another — the same field RegionStep.jsx's own
"Belongs to region (parent)" dropdown already writes to. This page surfaces that hierarchy two ways:

- The detail panel shows the selected Region's resolved parent as a read-only line ("Parent region:
  `DE — Germany`" or "— top level, no parent —") — no dropdown to change it; reassigning a parent is still
  out of scope of this page, the same way Currency linking is.
- A **List / Tree** toggle above the list itself. List is the familiar flat table. Tree renders every
  visible Region nested under its `OwnerRegionId`, computed client-side by grouping the currently-loaded
  (and archived-filtered) list by parent id — a Region whose parent got hidden by the "Show archived" filter
  becomes a root in the tree rather than silently vanishing. Tree is explicitly **read-only**: no
  Archive/Delete controls on its nodes (switch to List view for those) — clicking a node only opens that
  Region in the same detail panel a list row would, so Code/Description/Country/rounding options are still
  editable from there, just not the nesting itself.

Verified end to end with Playwright: create a Region → confirm its detail panel auto-opens showing "top
level, no parent" → edit/archive/unarchive/delete, same lifecycle as every other manager page → separately,
seed a parent Region and a child Region pointing at it (`OwnerRegionId`) directly against Kumo → switch to
Tree view → confirm both nodes render with the child visibly indented deeper than the parent, no
Archive/Delete buttons anywhere in the tree → click the child node → confirm the detail panel opens and
resolves its parent to the parent's own Code/Description, not just a bare id.

### Locations (`#/manage/locations`)

`LocationsManagerPage.jsx` is a new tab, added per explicit instruction to mirror `RegionsManagerPage.jsx`'s
own conditions — same create-form-above-a-list layout, same `.split-layout` list-then-select shape, same
Archive/Unarchive + Delete (with inline confirm, no native `window.confirm()`) row actions, same
NGCP-ledger-backed `/api/ngcp/archived` mechanism (a new `location` entity key, `ArchivedLocationIds` in
`NgcpStore` — Program.cs's switch/JSON payload extended alongside the five existing entity types) — but with
the field set a Location actually has: **Code, Description, Region** only, matching the real tcPOS admin's
own "Locations definition" screen (a Location carries no rounding/VAT/currency fields of its own; those
belong to its Region). The Region field is an editable `<select>` built the same way every other Region
picker in this app already is (`Code — Description`, sourced from a plain `GET /api/erp/1.0/Regions`
alongside the Locations fetch itself). Before this page, a Location could only ever be created via the
wizard's Lounges step, Quick Create, or the Hierarchy page's side panel (right-click a Region → "New location
here") — this is the first flat, list-based place to manage every Location in one screen regardless of which
Region it belongs to (see "Region ▸ Location ▸ Shop hierarchy" below for the tree view instead, which groups
by Region/sub-region).

Delete follows the exact same live-FK-check pattern as Regions/`fk_shops_locations`: a real `DELETE` against
tcPOS, which fails (surfaced inline, not a native alert) if any Shop still references the Location — same
"Confirm delete"/"Cancel" inline pattern, same success cleanup (removed from the list, un-archived in the
NGCP ledger too, since a hard-deleted id has nothing left to archive). Archive/Unarchive is purely this app's
own NGCP-side bookkeeping exactly as it already is for Regions/Currencies/Vats/etc. — the real tcPOS record
is never touched either way, "archived" only hides a Location from *this page's own* "Show archived" filter.
It's deliberately not yet threaded into any other page's Location picker (e.g. the Hierarchy page's own
"Show archived regions" toggle only ever covered Regions) — a natural follow-up, but out of scope of "add a
tab to manage Locations" itself.

Verified end to end with Playwright (`test-locations-manager.js`): nav tab and heading present → create a
Location against a seeded Region → confirm it appears in the list showing that Region's `Code — Description`
→ open its auto-selected detail panel → confirm the Region dropdown pre-selects the Region it was created
against → edit the Description and reassign it to a different Region → Save → confirm both changes reflect
in the list row → Archive → confirm it disappears from the default (non-archived) view → tick "Show
archived" → confirm it reappears with an "archived" pill → Unarchive → confirm the pill flips back to
"active" → seed a Shop against that Location directly in Kumo → attempt Delete → confirm it's blocked with an
inline error message (not a native alert) and the row stays in the list. All 14 checks pass.

Visibility Criteria itself (`Code`, `Description`, `VisibilityCategoryId`) is Kumo's header record for the
complete-management / read-only / invisible comparison described in `TCPOS_Visibility_Criteria_EN_1.0.pdf`.
Roughly 37 other entities (Articles, Subsidies, Pricelevels, Discounts, `Abc`, and more) reference it via
their own `VisibilityCriteriaId`, the same way this app's own VAT form already exposes a bare
`VisibilityCriteriaId` number field. `VisibilityCategoryId` here is a proper `<select>`, sourced from
`GET /api/erp/1.0/VisibilityCategories` (with a "None" option, since the field is nullable) rather than a
bare number input, since that lookup list is cheap to fetch and makes the field self-explanatory.

**The header alone isn't the whole picture** — confirmed against a live TCPOS.net Admin screenshot of the
real "Visibility criteria definition" screen (Environment tab → Visibility group → Visibility criteria).
That screen compares an operator's own criteria against an object's at four sections — Locations, Regions,
Shop types, Shop owner — each a genuine many-to-many join table in Kumo, not a field on the header record:

- `LocationCriteria` — `{ VisibilityCriteriaId, LocationId }`
- `RegionCriteria` — `{ VisibilityCriteriaId, RegionId }`
- `ShopTypeCriteria` — `{ VisibilityCriteriaId, ShopTypeId }`
- `ShopOwnerCriteria` — `{ VisibilityCriteriaId, ShopOwnerId }`

`VisibilityCriteriaManagerPage.jsx` is therefore its own bespoke page rather than another
`ReferenceDataManager` instance — the generic component has no notion of a nested many-to-many association,
and this page also uses a list-then-select layout the generic component doesn't have.

**List-then-select, side by side.** The page is a two-column layout (`.split-layout` in `styles.css`): a
compact list on the left — Id/Code/Description/Category/Status/Actions only, no edit fields, no association
panels, so it reads as a plain list even with many criteria — and a detail panel on the right for whichever
one criteria is currently selected. Clicking anywhere on a row (other than its Archive/Delete buttons) opens
that row in the right-hand panel: an editable Code/Description/Category form plus the four association
panels (one per join table, matching the real screen's four grids), each showing what's currently assigned
(with a one-click "×" to remove) plus a dropdown of everything *not yet* assigned, to add more. Clicking the
same row again, or the panel's own "Close" button, collapses it (the right column then shows a "Select a
criteria…" placeholder); clicking a different row swaps the panel to that row instead — only one criteria's
detail is ever open at a time. Creating a new criteria auto-opens its detail panel immediately, since
attaching associations is the very next thing you'd do. This two-column layout needed the page's overall
width bumped from 920px to 1180px (`.wrap` in `styles.css`, shared by every tab) so the list column doesn't
squeeze Code/Description into awkward mid-word wraps — the other manager tabs just get a little extra
breathing room from the wider page, nothing else about them changed. After every add/remove, that group's
junction list is re-fetched directly from Kumo (`GET` on its join-table path) rather than patched
optimistically in local state, so what's on screen always reflects the server's current truth — and
reopening a previously-closed panel still shows it correctly, since that refetched state lives in the page,
not the panel. **Creating** a Location/Region/Shop type/Shop owner itself is deliberately out of scope of
this page, exactly as instructed when this was built — only *selecting from
what already exists* in tcPOS, multiple per group, per criteria. Because a join row needs a real
`VisibilityCriteriaId` to point at, associations can only be attached to a criteria that's already been
created (save Code/Description first, then attach — or just let the auto-open after create carry you
straight into it). Verified end to end with Playwright: create a criteria → confirm its detail panel
auto-opens → add one Location/Region/Shop type/Shop owner (picked from lookup data seeded directly in the
mock, since creating those is out of scope) → confirm each appears in its assigned list (via the
server-refetched list) and disappears from its own "add" dropdown → remove one → confirm it reappears in
the "add" dropdown and is gone from the assigned list → close the panel by clicking the row again → confirm
it's gone → reopen it → confirm the remaining associations are still shown correctly.

### Shops (`#/manage/shops`)

`ShopsManagerPage.jsx` is the third and last of the "flat list across every parent" managers, added right
after Locations per the same explicit instruction to mirror the same conditions again. Same layout, same
Archive/Unarchive + Delete row actions, same `/api/ngcp/archived` mechanism (a new `shop` entity key,
`ArchivedShopIds` in `NgcpStore`). Field set is deliberately the one HierarchyPage.jsx's own `ShopPanel`
already settled on — Code, Description, Location, an Open/Closed checkbox, plus the genuinely-optional
fiscal/contact fields (Company name, VAT/fiscal number, IBAN, Address, City, Zip code, Country free text,
Country ISO code, Phone) — not the real tcPOS "Shops definition" screen's full ~25-tab surface (Abc items
overrides, Order & Delivery, Drawer counts and services, Pricelevel fallback chain, and many more): every
other required-but-uninteresting field is till/drawer/network operational config this app already silently
supplies via the same `SHOP_FIXED_DEFAULTS` constant every other Shop-creation path uses, so this page asks
about identity + location + the fiscal fields only, exactly like the wizard/Hierarchy-page Shop forms
already do.

Create reuses the exact same live-confirmed FK-race fix as `HierarchyPage.jsx`'s own `createShop` and
`loungeActions.js`'s `createLounge` (imported, not duplicated): if a Location was itself created moments
earlier and its POST response `Id` turns out to be provisional, a `fk_shops_locations` 400 on the Shop create
triggers a `findLocationByCode` lookup (by Code, not a guess) and a retry with whatever Id that GET confirms,
with a short backoff as a second safety net. Delete is a real `DELETE` against tcPOS — Shops are always
leaves (nothing else has a Shop as its own parent FK), so unlike Region/Location delete there's no FK
constraint that can block it here, but the same inline "Confirm delete"/"Cancel" pattern (no native
`window.confirm()`) and error surfacing apply regardless.

Verified end to end with Playwright (`test-shops-manager.js`): nav tab and heading present → create a Shop
against a seeded Location with a Company name filled in → confirm it appears in the list showing that
Location's `Code — Description` and an "open" pill → confirm its auto-opened detail panel pre-selects the
Location and pre-fills the Company name from create → reassign it to a different Location, untick Open, Save
→ confirm both the reassigned Location and a "closed" pill show in the list row → Archive → confirm it
disappears from the default view → tick "Show archived" → confirm its archived pill appears → Unarchive →
Delete → confirm it's gone from the list entirely (no FK to block it, unlike Region/Location). All 12 checks
pass.

Both the create form and the edit detail panel present this same field set behind a `.tab-strip` labeled
"Main definitions" — visually matching how the real tcPOS "Shops definition" screen splits its record-edit
area into named tabs (Main definitions, Address, Shop types, ...), even though this page only has fields for
the one tab. No new fields or state were added for this — it's a presentational wrapper around the exact
same Code/Description/Location/Open/fiscal-and-contact fields described above.

A second real tab, "Shop types" (matching the real screen's own sub-tab of the same name, which shows a
Shop types grid and a Shop owners grid), was added next to "Main definitions" — both here and in
`HierarchyPage.jsx`'s own `ShopPanel` (see below), via one shared component,
`components/ShopTypesOwnersTab.jsx`. Kumo's `ShopTypes`/`ShopOwners` are their own top-level Code+
Description entities (the same ones "Manage Shop Types"/"Manage Shop Owners" manage), linked to a Shop
through a plain many-to-many join table (`ShopsShopTypes` / `ShopsShopOwners`, each just
`{ Id, ShopId, ShopTypeId }` / `{ Id, ShopId, ShopOwnerId }`) rather than a direct FK column on Shops
itself — so a Shop can carry any number of each. This tab shows two "assign existing, or create new inline"
groups, one per join table: an assigned-list with a `×` to unassign, an "Add existing…" dropdown of
whatever Shop types/owners aren't already assigned, and (per explicit instruction, "Enable inline creation
of shop owner and shop types") a small "+ New shop type"/"+ New shop owner" mini Code/Description form
whose "Create & assign" button creates the record in tcPOS and immediately joins it to this Shop in one
action — no need to leave this tab to create one that doesn't exist yet. Editing an existing Shop
type/owner's own Code/Description (or archiving/deleting it) is deliberately NOT done here — per explicit
instruction ("Edition to be done in the 2 manage") that stays "Manage Shop Types"/"Manage Shop Owners"'s
job, the same boundary `VisibilityCriteriaManagerPage.jsx`'s own four association groups already draw. A
brand-new Shop has no Id yet, so — same limitation as Visibility Criteria's own associations — this tab
just explains "save the shop first" until it's been created; reopening the saved Shop then shows the two
groups for real. Verified end to end with Playwright (`test-shop-types-owners-tab.js`): both the create
form and the edit panel show two tab-strip buttons; the create-mode "Shop types" tab shows the save-first
message; opening an existing Shop, assigning an already-existing Shop type via the dropdown, inline-
creating a brand-new Shop owner and having it auto-assign, and then removing the Shop type assignment all
work; and the exact same assignment (read from the same join tables) shows up identically in
`HierarchyPage.jsx`'s own Shop panel. All 9 checks pass.

### Shop Owners (`#/manage/shop-owners`)

`ShopOwnersManagerPage.jsx` reuses the same list-then-select layout as Visibility Criteria (`.split-layout`
— compact list on the left, one row's detail panel on the right), for the same reason: this record has
more going on than Code/Description alone. Kumo's own `ShopOwners` schema
(`kumo_api_reference_full.md`) documents just **4 fields** — `Id`, `ConcurrencyCode`, `Code`, `Description`
— but the real TCPOS.net Admin "Shop owners definition" screen (Environment tab) shows two more tabs on
every record:

- **Group Usages** — read-only. Which Shops this owner is assigned to (`ShopsShopOwners`, a
  `{ ShopId, ShopOwnerId }` join table) and which Visibility Criteria reference it (`ShopOwnerCriteria`,
  `{ VisibilityCriteriaId, ShopOwnerId }` — the same join table the Visibility Criteria page's own "Shop
  owner" association group writes to, viewed here from the other side). Per explicit instruction, this tab
  is intentionally **display-only** — no add/remove controls — since creating or reassigning Shops and
  Visibility Criteria belongs on their own screens, not here. Both lists are computed client-side by
  filtering the full `ShopsShopOwners`/`ShopOwnerCriteria`/`Shops`/`VisibilityCriteria` lists fetched on
  page load against the selected owner's `Id`.
- **Wond Invoices Parameters** — editable: Invoice counter, Invoice serial, Invoice reset date, Invoice
  email, Invoice info (a multi-line address block). **None of these five fields appear anywhere in
  `kumo_api_reference_full.md`'s `ShopOwners` entry** — same gap Visibility Criteria's four join tables hit,
  just worse, since there's no join table to discover this time, only the live screenshot. This page sends
  them as `WondInvoiceCounter` / `WondInvoiceSerial` / `WondInvoiceResetDate` / `WondInvoiceEmail` /
  `WondInvoiceInfo` — a reasonable guess at Kumo's naming convention (matching the PascalCase, no-separator
  style every other confirmed field uses), **not a confirmed contract**. Unlike Code/Description (confirmed
  live, same as every other entity's header fields), or even Visibility Criteria's join tables (confirmed by
  grepping the schema dump once the screenshot pointed at them), these five field names are pure inference
  and MUST be checked against a real Kumo deployment's actual `ShopOwners` response before anyone trusts
  them — if the real field names differ, the `PUT` will either silently drop them or 400, depending on how
  strict that deployment's model binding is.

Both tabs live under one edit panel and one "Save" button — switching tabs doesn't lose whatever's typed
into the other one, since both live in the same `editForm` state; Save always sends the full merged record
(all seven editable fields at once), the same `GET`-merge-`PUT` pattern every other Edit in this app uses.
Verified end to end with Playwright: create an owner → confirm its detail panel auto-opens on the (default)
Group Usages tab, showing "Not used anywhere yet" for both lists → seed one `ShopsShopOwners` and one
`ShopOwnerCriteria` row directly against it → refresh → confirm both now show the seeded Shop/Visibility
Criteria by label → switch to Wond Invoices Parameters, fill in all five fields, Save → close the panel,
reopen it, switch tabs again → confirm the saved values round-tripped through Kumo (a server refetch, not
leftover local state) → archive/unarchive/edit/delete, same lifecycle as every other manager page.

### Shop Types (`#/manage/shop-types`)

`ShopTypesManagerPage.jsx` is the same list-then-select shape as Shop Owners, one notch simpler: Kumo's
`ShopTypes` record is `{ Id, ConcurrencyCode, Code, Description }` (4 fields, fully documented — no
undocumented-fields gap here, unlike both Visibility Criteria's join tables and Shop Owners' invoice
fields), and the real "Shop types definition" screen has no second tab — just Code/Description and one
always-visible, read-only "Usages" section underneath, so that's what this page does too. Usages shows
which Shops carry this type (`ShopsShopTypes`, `{ ShopId, ShopTypeId }`) and which Visibility Criteria
reference it (`ShopTypeCriteria`, `{ VisibilityCriteriaId, ShopTypeId }` — the other side of the Visibility
Criteria page's own "Shop types" association group), computed the same way as Shop Owners' Group Usages:
filter the full join-table + lookup lists fetched on page load against the selected type's `Id`. Read-only
for the same reason — creating/reassigning Shops and Visibility Criteria belongs on their own screens.
Verified end to end with Playwright: create a type → confirm its detail panel auto-opens showing "Not used
anywhere yet" for both lists → seed one `ShopsShopTypes` and one `ShopTypeCriteria` row directly against it
→ refresh → confirm both now show the seeded Shop/Visibility Criteria by label → edit Code/Description,
Save → archive/unarchive/delete, same lifecycle as every other manager page.

### Region ▸ Location ▸ Shop hierarchy (`#/hierarchy`)

`HierarchyPage.jsx` started as a plain read-only browse page; per explicit instruction it's now interactive
too, using the same `.split-layout` (tree on the left, side detail panel on the right) shape as every other
manager page. Right-clicking a Region row opens a small context menu with **"New sub-region here"** and
**"New location here"**; right-clicking a Location row offers **"New shop here"** (a Shop is always a leaf,
so it has no context menu of its own). Either action opens the side panel in create mode, pre-filled with
the right parent context (`OwnerRegionId` for a sub-region, `RegionId` for a location, `LocationId` for a
shop) — the parent itself is highlighted in the tree the same way a selected row is, so it's obvious which
node a create action is about to attach under. Left-clicking any *existing* Region/Location/Shop row opens
the same panel in view/edit mode, populated with its current fields and a Save button (click the same row
again to close the panel, same toggle-on-reclick convention every other manager page's list/detail split
already uses).

Deliberately narrower than the wizard's Lounges step: this tab only ever writes the raw tcPOS
Region/Location/Shop record via the same `createKumoEntity`/`updateKumoEntity` helpers every other manager
page uses — no forced Company name, no NGCP ownership-ledger entry (`ngcpUpsertLounge`), no Medusa sync.
Per instruction ("for now only create tcPOS version"), that whole ownership-aware flow is left to
`LoungesStep.jsx`/`loungeActions.js`'s `createLounge()`; the fields live in tcPOS itself, and NGCP only
ever keeps its own bookkeeping *references* about them (e.g. the archived-region-ids list below), the same
boundary every reference-data page in this app already draws. Unlike `RegionsManagerPage.jsx`'s own
narrower create form (Code, Description, Country, the three rounding/VAT enums only), this page's Region
form is the fullest one in the app — see "Region form field set and currency overrides" just below — with
a real editable **"Belongs to region"** dropdown for the parent `OwnerRegionId` (see "Belongs to region
field and the tree-position-after-save fix" further below — this is the one place in the app a Region's
parent can actually be reassigned; `RegionsManagerPage.jsx` still shows it read-only); the Location form asks for Code,
Description, and an editable Region dropdown (there's no other page to reassign a Location's Region, and
per instruction "changing parameters in the side panel is allowed"); the Shop form asks for Code,
Description, an editable Location dropdown, an Open/Closed checkbox, and a set of genuinely-optional
fiscal/contact fields (Company name, VAT number, IBAN, Address, City, Zip, Country, Country ISO code,
Phone) — confirmed against the real Kumo `Shops` schema (94 fields, only ~40 required) that none of those
optional fields are actually required by tcPOS itself, unlike this app's own stricter Lounges-flow
validation. Every other required-but-uninteresting Shop field (till/drawer/network operational config) is
silently supplied from the same `SHOP_FIXED_DEFAULTS` constant `loungeActions.js` already uses, so a create
here succeeds against a real deployment without asking pointless questions. Creating a Shop reuses the same
live-confirmed fix `loungeActions.js`'s `createLounge` needed: if the Location was itself created moments
earlier and its POST response `Id` turns out to be provisional, a `fk_shops_locations` failure on the Shop
create triggers a `findLocationByCode` lookup (by Code, not a guess) and a retry with whatever Id that GET
confirms, with a short backoff as a second safety net — the same helper, imported from `loungeActions.js`
rather than duplicated.

`ShopPanel`'s fields (both create and edit) are wrapped behind the same `.tab-strip` labeled "Main
definitions" as `ShopsManagerPage.jsx`'s create form/detail panel — the Region and Location panels here are
unchanged (no tab strip), since only the Shop side was asked for.

`ShopPanel` also gets the same second "Shop types" tab as `ShopsManagerPage.jsx` — the exact same shared
`components/ShopTypesOwnersTab.jsx` component (assign existing Shop types/owners, or create a new one
inline and have it auto-assign; editing an existing one is still "Manage Shop Types"/"Manage Shop Owners"'s
job), passed `shopId={existing ? existing.Id : null}` so a not-yet-saved new Shop shows the same
"save first" message. `proxyCall` had to be threaded one level further down for this — `HierarchyPage`'s
own render now passes it to `DetailPanel`, which passes it on to `ShopPanel` alone (`RegionPanel`/
`LocationPanel` don't need it). Verified together with `ShopsManagerPage.jsx`'s own version in
`test-shop-types-owners-tab.js`: an assignment made from "Manage Shops" is confirmed to show up identically
here, since both read the exact same `ShopsShopTypes`/`ShopsShopOwners` join tables.

Regions, Locations, and Shops chain through two plain FKs, not one combined entity: `Locations.RegionId → Regions.Id` and
`Shops.LocationId → Locations.Id` (the same two FKs `loungeActions.js`'s `createLounge` writes when
building a Lounge). Regions can additionally nest under each other via `OwnerRegionId` — this page folds
that in too, reusing the same `groupByParent`-style grouping `RegionsManagerPage.jsx`'s own Tree view uses,
so a Location renders under whichever Region or sub-region it actually belongs to, not just the top-level
country. All three lists (`Regions`, `Locations`, `Shops`) are fetched once on load; everything below that
is a pure client-side grouping, so opening the page is one round trip regardless of how deep the tree ends
up.

A "Show archived regions" checkbox controls whether archived Regions (this app's own `/api/ngcp/archived`
bookkeeping, same as every manager page) appear in the tree — off by default, matching every other manager
page's convention. Locations and Shops have no archive concept of their own (there's no dedicated
Locations/Shops manager page in this app at all — they're only ever created via the wizard's Lounges step
or Quick Create), so a Location whose Region is currently hidden (archived-and-not-shown, or genuinely
absent) instead falls into a separate "Locations with no visible Region above" bucket rather than silently
disappearing — the same "don't lose data, just relocate it" principle `RegionsManagerPage.jsx`'s tree
already applies to a Region whose own parent isn't visible. A parallel "Shops with no matching Location at
all" bucket exists for the same reason, though it's a defensive fallback more than something reachable in
practice — this app's own Shop-creation path (and, per `fk_shops_locations` elsewhere in this app, tcPOS's
own API) requires a valid `LocationId`, so an orphaned Shop can really only happen if a Location were
deleted out from under it, and there's no Location-delete anywhere in this app either.

Each Shop row also shows an open/closed pill from its `IsOpen` field, and each top-level Region shows its
Country (via NGCP's own Country reference table, same lookup convention as every other page that resolves
a numeric Country code) next to its Description — a sub-region inherits its country from its parent rather
than carrying one of its own, so only Regions without an `OwnerRegionId` get that label.

**Collapsible at every level that actually has children** (Region and Location — a Shop is always a leaf),
per explicit instruction, the same "click a row's ▾/▸ chevron to fold its children away" interaction as a
Windows Explorer folder tree. Collapsing a Region hides its Locations *and* any nested sub-regions,
collapsing a Location hides its Shops, and the node's own row always stays visible either way, so collapsing
never loses your place in the tree. A leaf row (a Shop, or a Location with zero Shops) renders **no chevron
glyph at all** and has nothing to toggle, matching a real folder tree where an empty/leaf node has no
expand arrow — and, per explicit instruction, that empty case renders *nothing* underneath it either (no
"no shops yet" filler line the way an earlier version of this page had); a Location or Region with zero
children just has zero rows below it. "Expand all" / "Collapse all" buttons sit next to "Refresh" for the
two all-at-once cases. Expand/collapse state is tracked as a *collapsed* set (which node keys are currently
folded), not an *expanded* one — the default, empty set, renders fully expanded.

**Every row is also independently selectable** (click to highlight it, click again to deselect), per
explicit instruction, plumbed through now for a future feature to build on — nothing reads the selection
yet, it's purely a visual highlight (the same `.tree-row.selected` style `RegionsManagerPage.jsx`'s own tree
already uses). Selecting and expanding are deliberately separate gestures on the same row so they don't
fight each other: clicking a row's ▾/▸ chevron *only* toggles expand/collapse (the click never bubbles up to
also select the row); clicking anywhere else on the row *only* selects it, leaving its expand/collapse
state untouched. A leaf Shop row has no chevron at all, so its whole row is just the select target.

#### Region form field set and currency overrides

The Region panel's field set was expanded (per screenshot of the real tcPOS admin app's own Region edit
screen) to also cover: Date format / Date separator, Time format / Time separator, Time zone, Rounding
method / Payment rounding / VAT Free Article (already present), a **Region currency** dropdown (`CurrencyId`,
fetched from `/api/erp/1.0/Currencies` the same way every other dropdown's reference list is fetched), a
collapsible **Currency overrides** section (Round factor, Decimal digits, Optional decimals, Decimal
symbol, Digit grouping symbol, Currency symbol, Display currency, plus a Main currency ratio
numerator/denominator) — its own `<details className="advanced" open>`, same collapsible shape as the
Keyboard layout section below it, but rendered `open` by default since these fields are common enough to
want visible immediately, not tucked away like the rarely-touched Keyboard layout. Deliberately left out
(per the same screenshot): the other five tabs
(Payment rounding detail, Currency rates, Regional payments override, Log and Central DB Settings,
Currencies Payments) and the Note-amounts grid, since that grid belongs to the `Currencies` entity itself,
not `Regions`. Every field option set (`DATE_FORMAT_OPTIONS`, `TIME_FORMAT_OPTIONS`,
`DISPLAY_CURRENCY_OPTIONS`) is copied verbatim from `RegionStep.jsx`'s wizard step rather than re-guessed —
that form already worked these mappings out once, since Kumo's own reference doc types both `DateFormat`
and `TimeFormat` as a bare `double` with no documented enum (unlike `RoundingMethod`'s documented
`enum(1,2,3)`).

**Time zone** lists every Windows time zone (138 of them) rather than a hand-picked EU/US subset — the
`TIMEZONES` constant in `constants.js` was regenerated from .NET's own ICU-backed CLDR `windowsZones`
mapping (`TimeZoneInfo.GetSystemTimeZones()` converted through `TryConvertIanaIdToWindowsId()`, sorted by
UTC offset), rather than hand-transcribed from a docs page, so both the Id strings this field actually
stores (what a real Windows tcPOS server's own `TimeZoneInfo.FindSystemTimeZoneById()` expects) and the UTC
offsets shown next to each city name are exactly what .NET/Windows itself reports. Each option's *label*
leads with that literal Windows Id (e.g. `"W. Europe Standard Time — Amsterdam, Andorra, Berlin, Busingen
(UTC+01:00)"`), not just the city names, since the Id is exactly what this field stores/sends and the app
shouldn't hide that behind a friendlier-looking name — the option's underlying `value` is unchanged, still
the bare Windows Id. If this ever needs regenerating (e.g. after a Windows tz-database update adds/renames
a zone), the same one-off dump — a tiny `dotnet run` console app that calls
`TimeZoneInfo.GetSystemTimeZones()` and prints the distinct Windows Ids — reproduces it in under a minute;
no need to hand-edit or re-transcribe from a web page.

**Keyboard layout** (tucked into the same collapsible as before) is now a dropdown fetched from Kumo's real
`KeyboardLayouts2` entity (`GET /api/erp/1.0/KeyboardLayouts2`, `Code` + `Description`) instead of a bare
`Keyboardlayout2Id` number input — the Kumo reference doc doesn't itself annotate that field as an FK, but
the naming makes the relationship unambiguous, and showing "DE — German (QWERTZ)" instead of a raw Id
number is far more usable. Fetched in the same `Promise.all` as Regions/Locations/Shops/Currencies in
`loadAll()`, so opening the Hierarchy page is still one round trip regardless of how many reference lists
back its dropdowns.

Selecting a Currency auto-fills every Currency-overrides field (and `RoundingMethod`) from that currency's
own values — `RoundFactor`, `Decimals`→`NumDecimals`, `OptionalDecimals`, `DecimalSeparator`,
`ThousandSeparator`, `CurrencySymbol`→`LocalCurrencySymbol`, `DisplayCurrencySymbol` — the same auto-fill
`RegionStep.jsx`'s own wizard step already does via its `DEFAULT_OVERRIDES`/`useEffect` pattern, ported
here as `currencyOverrideSnapshot()` + `applyCurrencyChange()`. Re-picking a different Currency re-fills
from scratch (overwriting anything typed); a Region is still free to diverge from its currency's values
afterwards — the overrides stay fully editable, they're just seeded from the currency as a starting point.
Any override field whose current value no longer matches the selected currency's own value is highlighted
amber (`isOverridden()`/`overrideCls()`, a `.field-overridden` CSS class reusing the existing `--warn`
color), with a one-line note above the group explaining what the highlight means — this is a pure client-
side comparison against a `currencySnapshot` state snapshot taken whenever the Currency selection changes
(or, when first opening an existing Region, taken from its already-saved `CurrencyId`), so it costs nothing
beyond a string comparison per field on every render.

Because re-picking a Currency silently overwrites whatever's been typed into the override fields, two
safeguards sit on top of the auto-fill, both behind the same inline confirm/cancel pattern
`RegionsManagerPage.jsx`'s own Delete button already uses (a plain state flag swaps the trigger button for
"Confirm ___" / "Cancel" buttons in place — no native `window.confirm()`/`alert()` anywhere in this app).
First, a **"Reset changes"** button appears next to the Currency-overrides description text whenever
`anyOverridden()` is true (i.e. at least one override field has diverged from the selected currency); it
only takes effect after "Confirm reset" — `handleResetOverrides()` then snaps every override field straight
back to the currency's own values from `currencySnapshot`, leaving `RoundingMethod` and everything else
alone. Second, picking a *different* Currency from the dropdown while anything is diverged doesn't apply
immediately — `handleCurrencySelect()` holds the new Id in a separate `pendingCurrencyId` state (the
`<select>` itself stays showing the currently-applied Currency throughout) and renders a "Switching currency
will overwrite the override field(s) you've changed… Switch and overwrite / Cancel" banner beneath it;
only "Switch and overwrite" calls `applyCurrencyChange()` to actually run the auto-fill. Picking "None", or
picking any Currency while nothing is diverged, needs no confirmation at all — there's nothing to lose in
either case, so those apply straight away exactly like before this round.

Verified end to end with Playwright across four files. `test-hierarchy.js` covers the browsing half: seed a
country Region (Germany) with a nested sub-region (Bavaria), one Location directly under Germany with two
Shops (one open, one closed), one Location under Bavaria with one Shop, one Location directly under Germany
with **zero** Shops, and one Location with no Region at all (with its own Shop) → confirm the tree renders
all of it correctly nested (Bavaria indented deeper than Germany), the country label appears next to
Germany, the open/closed pills render correctly, the unassigned-Location bucket appears with its Shop still
shown underneath it, the zero-Shop Location has no chevron and no filler text anywhere in the tree, and no
edit/create/delete button exists inline in the tree list itself (those controls live in the side panel now,
covered separately). Collapsing (via each row's chevron only): the Germany row's chevron hides its Location
*and* the nested Bavaria sub-region while Germany's own row stays visible → re-expanding brings both back →
a Location row's chevron (Berlin) hides just its own Shops → re-expanding brings them back → "Collapse all"
hides every Location and Shop while every Region row stays visible → "Expand all" restores everything → a
leaf Shop row's chevron renders empty. Row-click behavior (still exercised here as a plain `.selected`
CSS-class toggle, independent of the chevron): clicking the Germany row's body selects it without collapsing
it → clicking it again deselects it → a Shop (leaf) row is selectable the same way → clicking *only* a
Location's chevron never selects that row, and still correctly toggles its collapsed state.

`test-hierarchy-crud.js` covers the interactive half, against a mock Kumo extended with full GET-by-id/PUT
support on Regions/Locations/Shops (needed for the Save/edit path, not just create): seed a Germany Region
with one Location (Berlin) and one Shop under it → left-click Germany opens the side panel pre-filled with
its Code/Description → edit the Description and Save → confirm the tree row updates → click the same row
again and confirm the panel closes (toggle) → right-click Germany and confirm the context menu offers
exactly "New sub-region here" / "New location here" → create a Bavaria sub-region → confirm it appears
nested deeper than Germany and the panel auto-switches to viewing it → right-click Germany again → "New
location here" → confirm the create panel pre-selects Germany as the parent Region → create a Munich
location → confirm it appears under Germany → right-click Munich → confirm its context menu offers only
"New shop here" → create a shop under it (with an optional Company name) → confirm it appears nested under
Munich → left-click the original Berlin shop → confirm its panel shows the correct heading and its `IsOpen`
checkbox is pre-filled true → untick it and Save → confirm the tree's pill flips to "closed" → right-click
that same Shop row and confirm no context menu appears (a Shop is always a leaf) → left-click the Berlin
Location and confirm its panel pre-selects its actual current Region in the dropdown. All 23 checks pass.

`test-region-currency-override.js` covers the currency-overrides feature specifically: seed two Currencies
(EUR and USD, each with distinct `RoundFactor`/`Decimals`/separators/symbol/`DisplayCurrencySymbol`) and a
France Region already pointing at EUR with matching override values → open it and confirm the Region
currency dropdown and every override field are pre-filled correctly from the saved record, with nothing
highlighted (the saved values already match EUR's own) → manually edit the Currency symbol field away from
EUR's value → confirm exactly one field gets the `.field-overridden` highlight and the explanatory note
renders → revert it → confirm the highlight clears → switch the Region currency dropdown to USD → confirm
every override field re-fills from USD's own values (not EUR's) and nothing is highlighted right after a
clean switch → confirm the new Date format / Time format / Time zone fields are present → Save → close and
reopen the panel → confirm the USD selection and its currency symbol both persisted through the GET-then-
merge-then-PUT round trip. All 17 checks pass.

`test-region-override-reset-confirm.js` covers the "Reset changes" button and the currency-switch
confirmation specifically, including that neither ever raises a native browser dialog (a `page.on('dialog',
…)` listener fails the run loudly if one ever appears): seed EUR/USD Currencies and a France Region on EUR
→ confirm no "Reset changes" button exists before anything is diverged → diverge the Currency symbol field
→ confirm the button appears → click it → confirm "Confirm reset"/"Cancel" appear inline and the field is
*not* touched yet → Cancel → confirm the field is still diverged and the confirm buttons are gone → click
"Reset changes" again → "Confirm reset" → confirm the field is back to EUR's own value and the button
disappears (nothing left to reset) → diverge the field again and pick USD from the Region-currency dropdown
→ confirm the dropdown visually stays on EUR and a "Switch and overwrite"/"Cancel" banner appears, with the
diverged field still untouched, until a choice is made → Cancel → confirm the dropdown is still EUR →
pick USD again and this time click "Switch and overwrite" → confirm the dropdown now shows USD and the
diverged field was overwritten with USD's own value → finally, switch back to EUR with nothing diverged and
confirm that applies immediately with no confirmation banner at all. All 17 checks pass.

`test-region-timezone-keyboard.js` covers the Time zone and Keyboard layout fields specifically: seed two
`KeyboardLayouts2` entries and a France Region already pointing at one of them plus a saved `Timezone` →
confirm the Time zone dropdown lists all 138 zones (spot-checked against a handful that were never in the
old hand-picked 9, e.g. Tokyo/New Zealand/India/SA Eastern) and pre-selects the Region's saved value →
confirm the Keyboard layout field is now a `<select>` showing "Code — Description" (not a bare number
input) with both seeded layouts as options and the Region's saved one pre-selected → switch both fields,
Save, close and reopen the panel → confirm both persisted through the GET-then-merge-then-PUT round trip.
All 12 checks pass. `test-timezone-id-label.js` follows up specifically on the option *label* leading with
the literal Windows Id: confirms a couple of spot-checked options' visible text starts with their own Id
(e.g. `"W. Europe Standard Time — "`, `"Tokyo Standard Time — "`) and that picking one still stores/selects
the bare Id itself, not the label text. All 3 checks pass.

#### Belongs to region field and the tree-position-after-save fix

Two related fixes, both reported together: the Region panel's parent (`OwnerRegionId`) was shown as inert
text only ("Parent region: X (read-only — reassign from the wizard's Region step, not this page)"), with no
way to actually change it from this page — and separately, creating (or saving) a Region/Location/Shop via
the right-click flow didn't render in its correct nested tree position until the page was fully reloaded,
even though the record itself was created correctly server-side.

**"Belongs to region" field.** The read-only hint is gone; `RegionPanel` now has a real `<select>` labeled
"Belongs to region", built the same way `LocationPanel`'s "Region" dropdown and `ShopPanel`'s "Location"
dropdown already work — pre-filled from context and fully editable. On create (via right-click "New
sub-region here"), it's pre-filled from the Region that was right-clicked, exactly as before, but now shown
as an actual field instead of implied text — and it can be changed before submitting if the right-clicked
parent wasn't actually the one wanted. On edit, it shows the Region's current `OwnerRegionId` and can be
reassigned to any other Region, including detaching it to "— top level, no parent —". The option list
(`regionParentOptions()`) excludes the Region being edited itself and every one of its own descendants (walked
via `OwnerRegionId` chains) — picking a descendant as the new parent would create a cycle the tree can't
render, so it's simply not offered. `createRegion`'s body already sent `OwnerRegionId`; `saveRegion`'s body
gained it (previously entirely absent, since Save had no way to change it before this).

**Tree-position-after-save.** Root cause: `createRegion`/`createLocation`/`createShop`'s success handlers
pushed the raw Kumo POST response (`result.data`) straight into React state — trusting that the response
echoes back every field exactly as submitted, including the parent FK (`OwnerRegionId`/`RegionId`/
`LocationId`). The mock server used for most of this app's testing happens to do that (its POST handlers
spread the parsed request body straight into the stored/returned record), so the bug never showed up against
it — but there's no guarantee a real tcPOS Kumo server's create response echoes every submitted field back
verbatim, and evidently the live deployment this was reported against doesn't for this field. When the FK
comes back missing (or wrongly typed), `groupRegionsByParent`/`groupBy` can't place the new node under its
real parent, so it renders as a root (or in the "unassigned" bucket) — until a full reload re-fetches the
authoritative record via `GET`, which does return every field correctly. Fix: each of the three create
handlers now merges the *submitted* body over the POST response before pushing into state
(`{ ...result.data, ...body }`, and for Shops, also folding in whatever `LocationId` the FK-race retry logic
ultimately succeeded with) — the locally-known-correct value the app itself just sent is trusted for the one
field that matters for tree placement, regardless of what the server's response happens to include. `saveRegion`/`saveLocation`/`saveShop` were never affected by this — their state updates already merged the
locally-built `body` (never the server's response) into the existing row.

Verified with `test-belongs-to-region-and-tree-position.js` against the app's normal (permissive) mock: the
"Belongs to region" field exists and pre-fills correctly from a right-click, a newly-created sub-region
renders nested under its parent immediately with no reload, stays correct after a reload, and the edit panel
correctly shows/offers reassignment. Root-cause-proof came from a second mock,
`mock-kumo-hierarchy-strict.js` (port 5556), purpose-built to strip the parent FK out of its POST responses —
the exact real-world shape the bug depended on — verified via `test-tree-position-strict-api.js`: Region,
Location, and Shop each render in their correct nested position immediately after creation with no reload.
This test file was confirmed to actually fail against the pre-fix code (temporarily reverted, re-run, put
back) before being accepted as a real regression guard, not just a test that happened to always pass.

### Archive bookkeeping (`/api/ngcp/archived`)

`Program.cs` tracks six plain `List<int>` fields on the same `NgcpStore` this app already keeps
(`ArchivedCurrencyIds`, `ArchivedVatIds`, `ArchivedRegionIds`, `ArchivedVisibilityCriteriaIds`,
`ArchivedShopOwnerIds`, `ArchivedShopTypeIds`) — `GET /api/ngcp/archived` returns all six;
`POST /api/ngcp/archived` with
`{ entity: "currency"|"vat"|"region"|"visibilityCriteria"|"shopOwner"|"shopType", id, archived }` adds or
removes that id from the matching list and persists. This is deliberately separate from the Lounges
ledger's own `status: "archived"` field (used by step 9's Location/Shop archiving) — Currencies/VATs/
Regions/Visibility Criteria/Shop Owners/Shop Types aren't records this app's ledger otherwise tracks at all
(it only ever stored a *reference* to whichever Currency/VAT/Region a Country used), so there's no existing
per-record place to hang a status flag; a flat id list is enough since all any of these needs from this app
is "hidden from my own pickers or not."

The Country reference table (`#/manage/countries`, see "Countries" above) archives differently and isn't
part of this mechanism: its natural key is a 3-digit ISO 3166-1 numeric-code *string*, not a Kumo-assigned
int `Id`, so each `CountryRefEntry` carries its own `Archived` bool instead of a separate id list, toggled
via `POST /api/ngcp/country-reference/archive` (`{ numericCode, archived }`).

`CountryRefEntry` also carries `AvailableInMedusa`/`AvailableInTcpos` (both plain bools,
`ngcp_country_reference`'s own `available_in_medusa`/`available_in_tcpos` columns, independent of each
other and of `Archived`) — each can be ticked/unticked by hand per country on `#/manage/countries` (a
checkbox in the table, mirrored in the row's detail panel), via
`POST /api/ngcp/country-reference/available-in-medusa` (`{ numericCode, availableInMedusa }`) and
`POST /api/ngcp/country-reference/available-in-tcpos` (`{ numericCode, availableInTcpos }`) respectively
— or set in bulk by the page's own "Sync with Medusa"/"Sync with tcPOS" actions (see "Countries" above),
which call these same two endpoints under the hood. "Sync with Medusa" fetches Medusa's own
country-reference custom route (`GET /admin/ngcp/country-reference?limit=300`, no `with_region` — see
`medusa-custom-routes/admin/ngcp/country-reference/route.ts`) and matches its `iso_2` catalog back to
rows here by alpha-2 — plain catalog membership, not Region assignment. An earlier build instead tried
using the *same* route with `with_region=true` to auto-link rows to a specific Medusa Region
(`MedusaCountryId`/`MedusaRegionId`/`MedusaRegionName` columns); that design was retired in favor of the
plain boolean, alongside a brief in-between attempt that dropped the "Sync with Medusa" action entirely
(a cross-edit conflict between this file and a hand-edited `api.js` surfaced that gap before it was
restored). Note the two ISO keys still point in different directions: the ISO 3166-1 **numeric code is tcPOS's own key** for a Region's Country
field, while **Medusa keys a country by its lower-case alpha-2** — this table's Numeric column is what
resolves one to the other.

### Sharing the Lounge-creation logic

`LoungesStep.jsx`'s Lounge-creation code — duplicate-key detection and reuse, the retry loop for a
newly-created Location's FK not being immediately visible to the Shop create, and trusting a follow-up
`GET`'s confirmed `Id` over the `POST` response's — used to live only inside that one component. Quick
Create's multi-row Lounge section needs the exact same logic, so it's now factored out into
`lib/loungeActions.js` as a single `createLounge(proxyCall, input, onStatus)` function; `LoungesStep.jsx`
calls it too; instead of keeping its own copy. Verified behavior-preserving via Playwright regression runs
against the wizard's Lounges step (multi-Location/multi-Shop restore, auto-select-region) before and after
the extraction — same outcomes either way.

## The NGCP ledger (`ngcp-store.json`)

Neither Kumo nor Medusa can hold (a) the cross-system id correlation between a tcPOS Region and a Medusa
Region/TaxRegion (they're only matched by `country_code` value, never a foreign key — see
`medusa_region_creation.md` §8), or (b) Racing Unleashed's own ownership metadata (own/franchisee/JV, the
Odoo Company placeholder, the Adyen balance-account placeholder) — so this app's backend keeps its own
small JSON-file store, upserting by natural key (`iso2` for countries, a generated id for lounges) and
merging rather than overwriting fields, mirroring `ngcp_usecase_manage_country_1.md` §7.1's "every id
gets stored, nothing re-derived" principle. It lives next to the running backend (`AppContext.BaseDirectory`,
i.e. `backend/bin/Debug/net10.0/ngcp-store.json` for a `dotnet run` dev build) and is the one piece of
state this app persists across sessions — delete the file to start over.

`GET`/`POST /api/ngcp/lounges` are the only Lounge endpoints that ever existed before — `POST` upserts by
`id` and merges onto the existing record, which is also how archiving works (`POST { id, status:
"archived" }` touches nothing else on the record). `DELETE /api/ngcp/lounges/{id}` is new: it actually
removes a Lounge/Shop entry from the store, used once the corresponding real tcPOS Shop delete has
succeeded (see step 9 above). `GET /api/ngcp/locations` (the Lounges ledger grouped by
`kumo_location_id`) also reports each Shop's `status` and a derived per-Location `status` — a Location
reads as `"archived"` once every Shop under it is archived, since a Location isn't its own ledger record.

Every field the wizard captures onto a Country record is stored specifically because the app needs it
back: the tcPOS Region's `Code`/`Country` (alongside its `Description`), the full Currency record, each
gathered VAT (with its `linked` flag), each sub-region's `Description`, and the Medusa Region's `name` /
`currency_code` / `countries` — none of that was previously persisted, so refreshing the browser silently
lost it even though the real Kumo/Medusa records still existed.

**The app restores this automatically at startup.** On mount, it fetches the ledger's Country records,
picks the most recently updated one, and reconstructs the Currency/VATs/Region/sub-regions/Medusa
structure/Lounges session state from it — a green banner at the top confirms what was restored, with a
"Start a new country instead" button to clear it and begin fresh. This is why the Summary step no longer
shows blank/"none yet" after a page reload: the whole wizard's state comes back, not just the raw ledger
dumps at the bottom of the Summary step (which still require clicking "Reload from the NGCP ledger").
Restore is verified end-to-end for the multi-Location/multi-Shop case too — two Locations, each carrying
two Shops, both come back correctly after a genuine page reload.

### One consolidated persist effect, not several

Earlier, the Country record was written by three independent `useEffect`s — one each for the Region, the
VATs, and the Medusa structure — every one of them only aware of its own slice of state. Because
`POST /api/ngcp/countries` merges whatever keys are in the body onto the existing record (or creates a new
one from just those keys if nothing matches yet), whichever effect happened to fire and succeed *first*
for a brand-new country could create the ledger record with only its own fields — e.g. a country whose
Medusa structure got created before its tcPOS Region did would get a ledger record with `medusa_region_id`
etc. but no `kumo_region_id` at all. Once that happened, the Lounges step had nothing to target: it needs
a Region id to create a Kumo Location/Shop against, so those records couldn't be created for that country
until the gap was noticed and fixed by hand.

The fix: there is now a single persist effect, keyed on
`[region, iso2, currency, subRegions, vats, medusaRegion]`, that always posts the *complete* current
snapshot — Region, Currency, VATs, sub-regions, and Medusa fields together — on every relevant change.
Whichever piece of state changes, the write always carries everything else already known, so the ledger
record can no longer end up with only a partial slice of fields from a race between effects.

### Restoring an old/incomplete ledger record

Old records written before this fix (or any future record that's incomplete for some other reason) are
still handled gracefully rather than being an all-or-nothing restore. The startup-restore effect no longer
requires `kumo_region_id` to be present before it will restore anything: Currency, VATs, the Medusa
structure, and Lounges each restore independently of whether Region info is on the record. Only the Region
itself (and its sub-regions) stays unset if `kumo_region_id` is missing. When that happens, the restore
banner switches to an amber "missing Region info" variant, explaining that the Region step needs to be
re-run (create the Region again, or select it via "Use existing") — doing so backfills `kumo_region_id`
onto the *same* ledger record via the consolidated effect above, without touching or losing any of the
Medusa/Lounges data that had already restored. This self-heal path (seed an incomplete record → restore
shows the warning, nothing crashes, everything else still populates → re-create the Region → ledger record
gets `kumo_region_id` backfilled, Medusa/Lounges fields untouched) has been verified directly against the
backend.

## Connection credentials and auto-connect at startup

The Kumo and Medusa sign-in forms used to hold nothing but in-memory state — entered fresh every session,
lost on refresh. Both are now backed by a `connections` section of the same ledger file
(`GET`/`POST /api/ngcp/connections` in `Program.cs`), storing the Kumo host/username/password
(+ optional `client_id`/`client_secret`/`scope`) and the Medusa host/email/password:

```json
"Connections": {
  "kumo":   { "base_url": "...", "username": "...", "password": "...", "client_id": "", "client_secret": "", "scope": "" },
  "medusa": { "base_url": "...", "email": "...", "password": "..." }
}
```

**A brand-new store (or one that predates this feature) gets this section filled with obvious
placeholder values automatically** (`REPLACE_WITH_KUMO_USERNAME`, etc.) — the same "backfill only what's
missing, never touch a real value that's already there" migration already used for old Country records.
This happens right at backend startup (`dotnet run`), not lazily on the first request: `ngcp-store.json`
gets created (or migrated) with these placeholders the moment the backend comes up, so they're there to
edit even before the frontend has loaded a single page. Edit `ngcp-store.json` directly once you have the
real values, or just sign in through the UI — either panel persists whatever was entered back onto this
record on every
sign-in attempt (successful or not), so the ledger always reflects the credentials currently in use.

**Both Connection panels auto-connect at startup**: on mount, each fetches its half of this record,
prefills its form, and attempts to sign in immediately — no button click needed. Against placeholder
values this just fails gracefully (a network/DNS error in the status line, exactly like a manual attempt
with a bad host would); once real credentials are in the ledger, this is what makes the app connect to
Kumo and Medusa on its own every time it starts.

### Auto-healing missing fields at startup

Once a backend is actually connected — via the auto-connect above, or a manual sign-in — a restored
Country record that's missing a piece doesn't just sit behind the "missing Region info" warning banner
waiting for a manual fix. `App.jsx` attempts to backfill the gap directly from the real API, the moment
its backend is ready:

- **Missing tcPOS Region** (the `kumo_region_id` gap described above): fetches all Regions from Kumo and
  looks for one whose `Code` matches the country's ISO2 (falling back to matching `Description` against
  the stored name) — the same lookup "Use existing" in step 3 already does by hand. A match backfills
  `region` (and any child Regions found via `OwnerRegionId`, as `subRegions`), which then flows back into
  the ledger through the consolidated persist effect, same as if the user had re-created the Region
  themselves.
- **Missing Medusa Region/TaxRegion**: once a Region, Currency and at least one VAT are known (from the
  ledger, or just backfilled by the point above), re-calls the exact same `POST /admin/ngcp/countries`
  route the "Create Medusa Region + Tax Region" button uses. That route is idempotent by country, so
  calling it again for a country that already has a Region/TaxRegion just returns and reuses those
  instead of creating duplicates.

Each of these two attempts is independently gated (its own "already tried this country" guard) rather
than sharing one, specifically because Kumo and Medusa connect on their own separate timelines — an
earlier version shared a single guard and could end up marking the whole attempt "done" the moment
whichever backend happened to connect first, even when the *other* backend's data was the piece actually
missing, permanently blocking that backend's heal for the rest of the session. Both the Kumo-missing and
Medusa-missing cases (and the case where a Region is found but sub-Regions/tax data still needs a manual
touch) have been verified directly against mock Kumo/Medusa servers.

### If `ngcp-store.json` still looks stale/missing new fields after a restart

If placeholders, new Countries, or the `Connections` section itself don't appear even after stopping and
re-running the backend, the most likely cause isn't this app's code — it's that the process actually
answering your browser is an **older build**, not the one you think you just started:

- `dotnet run`'s incremental build can reuse a previously-compiled `.dll` from `bin`/`obj` even after the
  `.cs` source on disk has changed (e.g. after re-extracting an updated zip over an existing folder without
  clearing those two directories first). Delete `backend/bin` and `backend/obj` before `dotnet run` if
  you've replaced the source files in place, so the build is guaranteed fresh.
- A previous `dotnet run` can keep a process alive on port 5080 in the background even after you believe
  you've stopped it (closing the terminal window doesn't always kill it) — a new `dotnet run` will then
  either fail to bind (a clear error) or, if it bound a different way, leave the *old* process still
  answering the browser while the new one sits unused. On Windows, `netstat -ano | findstr :5080` shows
  the PID bound to the port; `taskkill /PID <pid> /F` stops it for certain before starting a fresh
  `dotnet run`.
- The actual `ngcp-store.json` this app is reading/writing lives next to the built backend
  (`backend/bin/Debug/net10.0/ngcp-store.json` in a dev run, or alongside the published executable) — not
  necessarily `backend/ngcp-store.json` in the source tree. If in doubt about which file is live, check
  that path's modification time right after a restart.
- **Specific symptom**: the "Manage Countries" page (`#/manage/countries`) hangs forever on "Loading
  country reference table…" and never shows any rows. That endpoint (`GET /api/ngcp/country-reference`)
  didn't exist before this page was added — a stale backend process from an older build 404s on it, which
  is exactly the kind of failure this section describes. Confirm which backend is actually answering by
  checking its startup banner: a build with this page includes a `Country reference table: 249 entries
  (N archived)` line right after the Countries count — if that line is missing, you're looking at an old
  process's console, not the one serving your browser. (Any other fetch failure here — network hiccup,
  genuine 500 — now shows a "Could not load the country reference table" message instead of hanging, per
  a fix described in that page's own section above; but a stale backend is still the most likely cause if
  you see it.)

## Fetching full lists (pagination) — Kumo only

Every "Fetch existing…" button (Currency, VAT, Region) goes through `fetchAllPages()` in `api.js` instead
of a single GET — the Kumo API reference doc confirms a **server default of 20 records per page** with no
documented way to raise that in the swagger. `fetchAllPages()` walks pages using the standard OData query
options (`$top`/`$skip`):

- **uses a page size of 100, clamped to [10, 100]** — confirmed live against a real Kumo deployment that
  `$top` outside that range 500s with `"Page size must be between 10 and 100"` (from Kumo's Dia layer).
- advances by however many records the server actually returned on each call, not by what was requested.
- only stops on a genuinely empty page.
- detects a repeated first record across pages and stops there, in case a deployment ignores `$skip`.
- if fetching a later page fails, keeps whatever was already gathered instead of discarding it.
- has a hard iteration cap as a last-resort backstop.

## A `RegionId: null` 500 from a real Kumo deployment

Hit live: creating a Location/Shop in the Lounges step 500'd with a Kumo-side
`System.Text.Json.JsonException` — `"The JSON value could not be converted to System.Int32. Path:
$.RegionId"` — meaning the POST body this app sent genuinely had `"RegionId": null` in it. Root cause:
the Region picker's options are built from `region.id`/each sub-region's `.id`; if one of those objects
is ever missing its `id` (e.g. a Region/sub-region object that came back short a field from some restore
or lookup path), React renders that `<option>` with no `value` attribute at all — and per plain HTML/DOM
behavior, a `<select>`'s change event on an `<option>` with no `value` attribute reports the option's
*label text* as `e.target.value`, not its (missing) id. That flows into `Number(targetRegionId)`, which
turns a text label into `NaN`, which `JSON.stringify` then silently serializes as a bare `null` — no
error anywhere on this side, just a broken request sent as if it were fine, only caught when the real
Kumo deployment tried to parse it. Fixed two ways in `LoungesStep.jsx`: `regionOptions` now filters out
any Region/sub-region without a real numeric `id`, so a broken one can never be selected in the first
place; and `handleCreate` separately checks `Number.isFinite(...)` on the selected id before ever
building the request body, so if one somehow still gets through, it fails with a clear inline message
instead of a cryptic 500 from the far end.

That fixed the crash, but the underlying picker was still only as good as this session's own
`region`/`subRegions` state — scoped to whichever ONE country the wizard currently has active, even
though Kumo itself may already have Regions for other countries created earlier (in this session or a
previous one). The picker now goes further on both counts: the moment Kumo is signed in, the Lounges
step fetches the *entire* live Region list from Kumo (`GET /api/erp/1.0/Regions` — the same call "Fetch
existing regions" in step 3 already makes) and offers **every** Region it returns, from any country, not
just the current session's — each labeled `CODE — Description (country)` or `CODE — Description
(sub-region)` and sorted alphabetically so a longer list stays easy to scan. Ids come straight from tcPOS
itself, not from whatever this session happens to be holding. It still auto-selects the current session's
own country Region as soon as it's found in that live list, so the common case (create a Region, then
immediately add a Lounge to it) doesn't require a manual click — the rest of the list is still there for
picking a *different* country's Region (e.g. adding a Lounge under a country set up earlier). A manual
**"⟳ Refresh"** button next to the dropdown re-runs the same fetch on demand, for the one case the
automatic re-fetch (triggered by the current session's own Region changing) can't catch: a Region created
by some other means — another browser tab, another user, directly against Kumo — while this step stays
mounted with the current session's Region unchanged. If the live fetch fails (not signed in yet, a
network hiccup), it falls back to the previous `region`/`subRegions`-based options — filtered the same
defensive way — so the step still works, just scoped back to one country until the fetch succeeds.
Verified end to end with Playwright: create a Region and a Lounge without ever touching the dropdown
(auto-select still works and the Location/Shop creates successfully), and separately, create two
Regions for two different countries (clicking "Start a new country instead" between them) and confirm
both show up in the dropdown at the same time and survive a page reload.

## The Summary step shows every country, not just the current session's

The Summary step used to have exactly one "Country region" row, built from this wizard session's own
`region`/`medusaRegion` state — which meant it could only ever show ONE country, no matter how many were
actually in the ledger. A ledger with five countries in it looked, on this page, identical to one with
just the current session's — the fuller picture (every `Countries` record) technically existed, but only
as a raw JSON dump, and only after clicking "Reload from the NGCP ledger" by hand. In practice that read
exactly like a bug ("the Summary only shows one region") even when the ledger had several.

Fixed two ways:

- A new table — **"Every country in the NGCP ledger"** — sits at the top of the step, one row per
  `Countries` record: ISO2/name, tcPOS Region (code + Id), currency, VATs, Medusa Region, a
  Location/Shop count (cross-referenced from the ledger's `Lounges` records by `country_iso2`, not the
  in-session `lounges` prop, so a country other than the current one still shows an accurate count), status,
  and last-updated time. This is the actual "every region, not just one" view.
- It **loads automatically the moment the step mounts** (`useEffect` on mount), not only after a manual
  button click — the previous single-row table was the only thing visible by default, so even a ledger
  with several countries in it looked empty-but-for-one until you clicked "Reload." The button is still
  there, now explicitly described as being for picking up a change made some other way (another tab,
  another user) without leaving the page — the initial view no longer depends on it.

The original single-row table is still there, now labeled "This wizard session's currently active
country" so it's clear it's intentionally scoped to one — that's the country the rest of the wizard
(Currency/VAT/Region/Lounges steps above) is actively working on, not a claim that it's the only one that
exists. The raw JSON dumps (`Countries`/`Locations`/`Lounges`) are still available too, now tucked under a
collapsed "Raw ledger JSON (advanced)" section since the new table covers the common case.

Verified with Playwright: create two countries' Regions in sequence (Start a new country between them),
reload the page fresh, and confirm — with **no** click on "Reload from the NGCP ledger" — that both
countries' ISO2 codes and names already appear in the Summary step's all-countries table.

If the all-countries table itself ever shows fewer countries than expected, that now genuinely points at
the *ledger file* only having that many records — see "Connection credentials and auto-connect at
startup" above for the most common reason a running backend can end up serving a stale, out-of-date
`ngcp-store.json` (and the startup banner described there for confirming which file/countries a given
backend process actually has).

## Deliberately left out of the tcPOS Region form

To keep the Region form to the required + commonly-set fields, the following are omitted and simply left
unset (which means "inherit the HQ system-parameter default" per tcPOS's own override model):
difference-handling FKs (`PayDifferenceArticleId`, `CashDifferenceArticleId`, etc.), cashback payment
fields, and the data-retention fields (`JournalDays`, `TransactionDays`, `TraceDays`, `PrintoutDataDays`).

## Known open questions (per tcPOS/Medusa, unconfirmed)

- Whether `RegionTaxes` compound down the tcPOS region tree (state + locality rates add up) or must be
  restated in full on each node — until confirmed, put the full combined rate on the most specific
  (city/locality) region and leave parent regions without `RegionTaxes`. Medusa answers the equivalent
  question explicitly via `is_combinable` on its `TaxRate`s (`medusa_taxregion_creation.md` §4) — this
  app doesn't yet expose that toggle in the UI.
- The exact field/mechanism to archive (soft-deactivate) a tcPOS Region — there's no hard `DELETE` since
  shops/transactions reference it. Medusa's commercial Region has no soft-disable field at all
  (`medusa_region_creation.md` §7) — only its `TaxRegion` supports a real `deleted_at`.
- Whether a real NGCP would drive the Medusa custom route and the Kumo calls transactionally, or
  independently with per-system sync status the way `ngcp_usecase_manage_country_1.md` §4 describes —
  this app fires them from the same wizard session but does not roll one back if the other fails.
- The five `ShopOwners` "Wond Invoices Parameters" field names (`WondInvoiceCounter`/`WondInvoiceSerial`/
  `WondInvoiceResetDate`/`WondInvoiceEmail`/`WondInvoiceInfo`) — inferred from the real Admin screen plus
  Kumo's naming convention, since none of the five appear in `kumo_api_reference_full.md`'s `ShopOwners`
  entry at all. Confirm the actual field names (and whether `WondInvoiceResetDate` is a plain date or a
  date-time) against a real deployment before trusting this tab's `PUT` the way Code/Description already
  are — see "Shop Owners" above.
