# Companies (Odoo) tab — 2026-09-17

Per: *"Add a new tab just before to manage (edit and create companies)"* — "just before" meaning
immediately ahead of **POS Locations**, which is where it belongs: a `pos.config` must belong to a
company, and that tab's company selector reads exactly this model.

Route `#/manage/odoo-companies`, label "Companies (Odoo)", section `generic`, in `FULL_WIDTH_ROUTES`.

## Files

- **NEW** `frontend/src/pages/OdooCompaniesManagerPage.jsx`
- **NEW** `frontend/src/lib/odooForm.js` — shared value marshalling (see the refactor note below)
- **NEW** `frontend/src/components/OdooFieldInput.jsx` — the shared `FieldInput` / `RelationMulti`
- `backend/Program.cs` — `res.company` gains `create` + `write`
- `frontend/src/pages/OdooPosConfigsManagerPage.jsx` — now imports the shared module instead of
  carrying its own copy
- `frontend/src/AppRoot.jsx` — import, route, nav entry before POS Locations, `FULL_WIDTH_ROUTES`

## Refactor: one form renderer, two tabs

The POS tab's `FieldInput`, `RelationMulti` and ~150 lines of ORM↔form value marshalling moved to
`lib/odooForm.js` + `components/OdooFieldInput.jsx` rather than being copied. Both tabs now share the
normalisation (`normalizeIn`/`normalizeOut`/`sameValue`), the `formatCell` type-aware list formatter,
and the module-scope input components. The POS tab's 46 render checks still pass unchanged, which is
what made the refactor safe to do at all.

`FieldInput` gained an `optionWarning(meta, id)` prop so a page can mark individual relation options as
suspect; the POS tab uses it for the currency-mismatched pricelists that used to be hardcoded, and it
also now renders `html` fields as a textarea (res.company has four).

## The thing this tab is blunt about

**`res.company/create` makes the company and its partner and nothing else.** No chart of accounts, no
taxes, no journals — and with no journals it cannot post an invoice, open a POS session, or be given a
Point of Sale. Installing the fiscal localisation runs a server-side loader (Settings → Accounting →
Fiscal Localization), not a field write, so no amount of widening the proxy allow-list would reach it.
A banner says this on every create, and the success message repeats it.

`chart_template` is a writable selection, which is misleading: it records which template the company is
*meant* to use, it does not load it. Flagged as such on the field.

## partner_id

`required` on the model — which would make the required-field check refuse every create — but
`res.company.create` builds the partner itself when none is passed. So it is excluded from the form
outright (`AUTO_FIELDS`), and never sent. The Address fields *are* the partner's: related, writable,
**unstored**, which is why the list can't sort or search on them.

## Fields flagged as consequential

Rendered with an amber border and a warning underneath, same idea as the POS tab's copy flags:

| Field | Why |
|---|---|
| `hard_lock_date` | Odoo treats it as irreversible — once set it cannot be moved back or cleared by anyone. |
| `currency_id` | Changing it on a company with journal entries doesn't convert them; the figures keep their numbers and change meaning. |
| `parent_id` | Makes the company a **branch**, which changes how its accounting consolidates. Not a label. |
| `chart_template` | Records, does not install. |
| `fiscalyear_lock_date` | Blocks posting and editing on or before the date for non-advisers. |
| `active` | Archiving hides the company everywhere, including the POS Locations selector. |

## Form sections

Identity · Address · Accounting · Lock dates · Invoicing & documents · Branding · Email & social ·
Operations. Generated from `fields_get` like the POS form — `res.company` has **314** fields on this
instance, the great majority localisation-specific, so the page curates rather than dumps.

No delete: `unlink` remains allow-listed nowhere. Archiving (Active off) is Odoo's own retirement path.

## Verification

Its own headless render check (`harness-companies.jsx`): list cells separate, an empty parent showing
`—` not `No`, the no-accounting banner and the fiscal-localisation wording, `partner_id` neither
rendered nor blocking nor sent, all eight sections, the three consequential-field warnings, an empty
name blocking the create with nothing sent, and `create` using `vals_list`. **26 checks.** The POS tab's
**46** re-run green after the refactor. `Program.cs` verified by brace/paren balance only, as ever.

---

## Readiness panel + warehouse/journal creation (same day)

Per *"what else needs to be added so that the company is ready?"* → *"both"* (the read-only panel **and**
the warehouse/journal creates).

### Readiness

A **Readiness** toggle on every company row expands a live checklist. Ten checks, each a `search_count`
against the instance — all read-only methods that were already allow-listed, so the panel needs no new
permissions — plus one `search_read` for the journal breakdown by type.

| Check | Blocking | Note |
|---|---|---|
| Chart of accounts | yes | **`account.account` is keyed by `company_ids` (many2many) in Odoo 19**, not `company_id`. Querying company_id errors rather than returning empty. |
| Taxes | yes | |
| Fiscal positions | no | Only needed if taxes are mapped per situation |
| Warehouse | yes | Odoo does not create one for a company added after initial setup |
| Operation types | yes | A `pos.config` requires a `picking_type_id`; these come with the warehouse |
| Journals | yes | Broken down Sales / Cash / Bank / Misc |
| Bank accounts | no | |
| POS payment methods | yes | A cash method needs its own journal — two POS can't share one |
| Users with access | yes | Until a user has the company in `company_ids`, nobody can see it, including this app's API key |
| Points of Sale | no | |

Each row carries *why it matters* and *how to get it* rather than a bare cross, and the panel's verdict
line names the blockers. Every call is scoped with `allowed_company_ids`.

### The two gaps this app can fill itself

**Create a warehouse** (name + short name) and **Create a journal** (name + sequence prefix + type, the
type list read from `fields_get` rather than hardcoded). `account.journal` and `stock.warehouse` were
added to `odooAllowedModelMethods` with **`create` only** — no `write`: filling a gap is a different job
from editing a live journal.

**`company_id` is readonly on both models**, so it cannot be sent in the values. The company is assigned
through `default_company_id` in the request context, with `allowed_company_ids` alongside so the record
rules accept it. Creating the warehouse is also what produces the operation types a POS needs, which is
why two checks go green at once.

Everything else on the list stays manual on purpose: the chart of accounts is a server-side loader the
proxy cannot reach, and user access is a permission change.

Companies render check now at **45**; POS tab still **46**.

### Every readiness count now opens

Per *"in the readiness, please allow to list each of the items that are existing"*. The number in the
**Found** column is a button: click it and the row expands into the actual records behind the count.

Columns per model, all intersected with `fields_get` first so a field this instance lacks disappears
instead of 400-ing the call, and labelled with Odoo's own field strings:

| Check | Shows |
|---|---|
| Chart of accounts | code, name, type, internal group, reconcilable |
| Taxes | name, amount, computation, scope, price included, tax group |
| Fiscal positions | name, country, country group, auto-apply, foreign VAT |
| Warehouse | name, short name, stock location, partner, active |
| Operation types | name, operation, sequence prefix, warehouse, active |
| Journals | name, prefix, type, currency, default account, active |
| Bank accounts | account number, bank, partner, currency |
| POS payment methods | name, journal, is cash, integration, split journal item |
| Users with access | name, login, default company, portal, active |
| Points of Sale | name, active, pricelist, warehouse, operation type, journal |

Values go through the shared `formatCell`, so a selection shows its label rather than its stored value
(`sale` → *Sales*) and an empty many2one shows `—` rather than `No`.

**No `order` is sent.** Several of these columns are unstored — `account.account.code` most importantly,
since an account's code is per company now and computed from `code_store` — and ordering on an unstored
field raises. Odoo's own `_order` is already sensible for every one of these models.

One list is open at a time, capped at 200 rows with "showing N of M" when the total is larger, and every
call carries `allowed_company_ids`. Companies render check now at **58**.
