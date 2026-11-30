# POS Locations (Odoo) tab — 2026-09-17

Per: *"create a new Tab at the end of my simulator. I should be able to manage (create, update) a POS
location. So I want to select a current company and manage POS location inside it"*, following a
conversation about pricing one shared product differently per company and per POS location.

## Scope, confirmed before any code

| Question | Answer |
|---|---|
| What is a "POS location"? | `pos.config` — Odoo's Point of Sale record |
| How far to open write access? | `pos.config` **and** the two pricelist models |
| How much of the form? | The full `pos.config` form |

## Files

- **NEW** `frontend/src/pages/OdooPosConfigsManagerPage.jsx`
- `backend/Program.cs` — `odooAllowedModelMethods` gains `create` + `write` on `pos.config`,
  `product.pricelist`, `product.pricelist.item`
- `frontend/src/AppRoot.jsx` — import, route `#/manage/odoo-pos-configs`, nav entry **last** in `ROUTES`
  (label "POS Locations (Odoo)", section `generic`), and `FULL_WIDTH_ROUTES`

## This is the first tab in the app that writes into Odoo

Everything Odoo-side until now was read-only except the booking page's `pos.session`/`pos.order` pushes.
`write` was allow-listed on **no model at all**; it is now allow-listed on exactly three, all of them
configuration rather than transactions or catalogue. `unlink` remains allow-listed nowhere, so:

- a pricelist can be **archived** (`active = false`, Odoo's own soft delete);
- a pricelist **rule cannot be removed** from this app — the UI says so rather than hiding it.

## The two things that make it work

**`allowed_company_ids` in the context, not the domain.** That is what Odoo's multi-company record rules
read. Every call the page makes sends it. Without it you read an empty list and conclude the company has
no tills, or you create a `pos.config` under the API user's own default company.

**The form is generated from `fields_get`, not hand-written.** `pos.config` has 148 fields on this
instance and which exist depends on installed apps (restaurant, IoT, German localisation…). `SECTIONS`
lists field *names* in display order; label, type, selection values, required and readonly all come from
Odoo. A field the instance lacks simply doesn't render — which is also what stops `search_read`/`create`
from 400-ing on one unknown field, the same guard the Products and Customers tabs use.

## Gotcha found while building, worth keeping

`name_search`'s second parameter is **`domain`**, not `args` — renamed in Odoo 18.0. JSON-2 passes body
keys as *named* kwargs, so `args` raises `TypeError` server-side and every relation picker on the page
would have rendered as a silently empty dropdown. Confirmed against the instance's own method catalogue:
`name_search(name='', domain=None, operator='ilike', limit=100)`.

## Layout

- **Company selector** at the top, shared by both sub-tabs.
- **Points of Sale** — list (name, default pricelist, available count, warehouse, operation type,
  restaurant, self-order, session state, active), *New Point of Sale* starting from `default_get`, and the
  full sectioned form. Required fields are named before the save is attempted rather than after Odoo
  rejects it.
- **Pricelists** — company-scoped list including shared (no-company) pricelists, create/edit, and an
  expandable rules table with a rule editor whose visible fields follow `applied_on` and `compute_price`.

A pricelist whose currency differs from the selected company's is flagged everywhere it can be picked — a
POS refuses a pricelist in another currency, and that is the most common way a per-location price setup
produces silently wrong numbers.

## Verification

Frontend bundled from the real entry point with esbuild (whole import graph resolves). `Program.cs`
brace/paren/bracket balance verified — no .NET SDK is reachable from either shell, so no real compile.
The page was reviewed for hook, payload and crash defects and the findings fixed; the `name_search`
parameter above was the most serious.

---

## Fix pass — the form rendered nothing (same day)

Reported with a screenshot: the edit panel showed only its header and the currency line.

**Root cause: `className="subpanel"`.** In this app's `styles.css`, `.subpanel{display:none}` and
`.subpanel.active{display:block}` — it is a TAB PANEL, not a generic group box. Every one of the eleven
form sections rendered correctly and was then hidden by CSS. Replaced with `.location-group`, which is
the visible bordered group box. Same mistake was in the pricelist rules area.

Two more class misuses came with it:

- **`.list-row` on a `<tr>`.** `.list-row{display:flex}` is for DIV rows; on a table row it collapses
  every cell onto one line, which is exactly how the list rendered. Rows now carry no class, archived
  ones just get `opacity: 0.65`.
- **Bare `<table>`.** This app styles `table.summary-table` / `table.mini`; an unclassed table gets
  nothing, which is why the headers overlapped. All three tables are now `summary-table`.

**And a real data bug the screenshot exposed:** the Default Pricelist column showed **"No"** for a POS
with no pricelist. `labelOf` checked `typeof value === 'boolean'` before the empty check, and Odoo sends
`false` for BOTH "boolean no" and "empty many2one". Replaced with `formatCell(meta, value)`, which reads
the field type — so an empty many2one is `—`, a many2many shows its count, and a selection shows its
label (`nothing` → `Disabled`) rather than the stored identifier.

### Now verified by actually rendering it

A headless render check (jsdom + react-dom, fake `odooCallCtx`) mounts the real component and asserts
what a user must see: 11 section headers present, inputs inside them, the list split into real table
cells, an empty many2one showing `—` and not `No`, a selection showing its label, `name_search` sending
`domain` and never `args`, every record-touching call carrying `allowed_company_ids`, no `.subpanel`
anywhere, no `.list-row` on a `<tr>`, and the pricelist rules area expanding. 28 checks, all passing.

The harness lives in the cloud workspace, not in this zip — it needs react/react-dom/jsdom as dev
dependencies that this project does not otherwise have.

---

## Section order now mirrors Odoo's own POS settings page (same day)

Per screenshots of the real Settings > Point of Sale screen for "Cham". The form's sections, their
grouping and their order now follow it exactly:

Identity · Point of Sale · Mobile self-order & Kiosk · Payment · PoS Interface · Product & PoS
categories · Accounting · Sales · Pricing · Bills & Receipts · Food Delivery Connector · Connected
Devices · Preparation · Inventory · Not in Odoo's settings page

**Parent/child nesting came with it.** A `SECTIONS` entry is now either a field name or
`{ f, under }`, where `under` names the boolean that governs it. A governed field is indented under its
parent and hidden while the parent is off — Tip Product only exists once Tips is on, the two pricelist
pickers only once Flexible Pricelists is on, Floors only on a Bar/Restaurant, and so on. This is not
cosmetic: a visible "Price Discount" box under a Fixed Price rule reads as though it applies.

An **Expand all / Collapse all** button sits next to Close/Save. Sections stay collapsible rather than
all-open like Odoo's page, because opening one is what triggers loading its relation pickers — expanding
all fourteen at once is ~30 `name_search` calls.

### Two sections that are not Odoo's

- **Identity** (name, active, currency) — Odoo has no such block; it picks the shop from the selector at
  the top of the settings page instead.
- **Not in Odoo's settings page** — real `pos.config` fields that page doesn't surface
  (`trusted_config_ids`).

### What Odoo shows there that this tab deliberately doesn't

Default Sales Tax, Default POS Receivable Account, the whole **Payment Terminals** block (Adyen, Stripe,
Six…), Barcode Nomenclature and Inventory Management are **not `pos.config` fields** — they live on
`res.company` / `res.config.settings`. A pos.config editor cannot set them, and pretending otherwise
would write nothing. They are called out in the section hints where they would have appeared.

The render check now also asserts the section order and the gating: 33 checks, all passing.

---

## Duplicate an existing POS (same day)

Per *"Allow the copy of an existing POS to create a new one. Mimic all the settings, highlighting the
fields that needs to change to create a really new one"*.

**Duplicate** sits next to Open on every row, and next to Close/Save while editing. It reads the source
record, carries **every** editable field over into a *new* (unsaved) POS, pre-fills the name as
`<source> (copy)`, forces `active` on, and pins the company to the one selected. Nothing is written
until Create is pressed.

### The point of the feature is the highlighting

Odoo will happily accept a copy in which several fields are only correct for the POS they were written
for. `COPY_FLAGS` names them, at two levels:

**Must change** — the copy is wrong, or fights with its source:

| Field | Why |
|---|---|
| Name | Two Points of Sale sharing a name are indistinguishable in every session list, receipt and report. |
| Operation Type (`picking_type_id`) | Odoo gives each POS its own. Sharing one merges both tills' stock moves, and their reference sequence, into a single picking type. |
| Payment Methods | A **cash** method is bound to one cash journal, and Odoo refuses two open sessions on the same cash journal — the two tills could never trade on the same day. Card/terminal methods are usually shareable. |
| Floors | Floors carry the tables. Two tills on the same floors show, and can seat, the same tables. |

**Worth reviewing** — usually wrong for a new location, legitimately shareable in some setups: POS
Journal, Invoice Journal, Warehouse, Default Pricelist, Available Pricelists, ePos printer IP, IoT Box
IP, Sales Team.

Everything else is copied silently and deliberately: tax display, fiscal positions, category
restrictions, every interface and receipt toggle, the employee lists. Copying those is the entire point.

### How it shows up

- A banner at the top of the form lists each flagged setting with its reason, and ticks it off (green ✔)
  the moment its value differs from the source's.
- Each flagged field gets a coloured left border, a tinted background and the reason underneath, which
  switch to "✔ changed from the copied value" once touched.
- The sections holding flagged fields are auto-expanded, so nothing needing attention is behind a
  collapsed header.
- The Create button reads **"Create anyway (N still copied)"** while must-change fields hold the
  source's value — visible, not blocking, because e.g. a new operation type may have to be created in
  Odoo first.
- The **one** hard refusal is an exact name collision with the source: that is never intentional.
- A field hidden behind an off parent toggle is not flagged (Floors is not raised on a POS that isn't a
  Bar/Restaurant).

Render check extended to cover the whole flow — copy, banner, per-field reasons, the gating exclusion,
the outstanding counter dropping when a field is changed, and the name-collision refusal sending nothing
to Odoo. **46 checks, all passing.**
