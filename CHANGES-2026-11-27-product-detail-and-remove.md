# 2026-11-27 — Product Sync: product detail and Remove

Two additions to section **5. Synced products** of the Product Sync tab.

## Click a product → whole product detail

Clicking a row opens a panel with the product seen from the three sides, read live (nothing is written):

| Column | Content |
|---|---|
| **Odoo (now)** | template (name, references, category, type, active, can be sold, sales price *for information — not synced*, company, unit, dates, sales description), attribute lines, **all** variants incl. archived ones (values, reference, barcode, active); in scope or not |
| **NGCP** | sync state, linked Medusa product, hub-row link, last sync, last Odoo change seen, last error, fingerprint, variant links (Odoo variant ↔ Medusa variant), and **what NGCP would send to Medusa now**, with "identical / different" compared with the last sync |
| **Medusa (now)** | id, title, handle, status, external id, categories, sales channels, type, collection, tags, dates, description, options, variants (SKU, barcode, Odoo variant) |
| **Change history** | the product's Odoo outbox events (type, origin, model, fields) and NGCP inbox entries (state, result, detail) |

A *Raw data (JSON)* toggle shows everything returned. Each part reports its own error, so an unreachable Odoo or
Medusa does not hide the rest. Endpoint: `GET /api/sync/odoo-medusa/products/{odooId}`.

## Remove

The **Remove** button (next to *Resync*) deletes the product **in Medusa** (Medusa soft-deletes it; order lines keep
their own copy of title and SKU) and removes it from NGCP's list: the sync-state row is deleted and the hub row's
Medusa link is cleared (the hub row itself stays). **Odoo is never changed.**

* Medusa is deleted first; if Medusa refuses, nothing is changed in NGCP and the removal can be retried.
* Guard: a product still **active and in a synced category** in Odoo would be re-created in Medusa at its next
  change or the next full reconcile. The tab then asks a second time ("Remove it anyway?"). Archived, deleted or
  out-of-scope products are removed after one confirmation and are not re-created by a reconcile.
* Endpoint: `DELETE /api/sync/odoo-medusa/products/{odooId}` (`?force=true` for the guarded case); answers 404 when
  the product is not in the list, 409 with `needs_force` for the guard, 502 when Medusa refuses.

Verified in the cloud (Odoo 19 + Medusa 2.17): detail of a 2-variant product shows all four parts, "identical";
remove of a deleted product → Medusa product gone, list empty; active product → 409, then forced → deleted, and the
next full reconcile re-created it as warned; archived product → one confirmation, removed, full reconcile skips it.

## Addendum — prices per market (pricelists)

Per "the pricelist is important in the product: it shows the price of the product in different markets (as of now
countries)": the product detail now has a **Prices per market (Odoo pricelists)** card.

* One row per Odoo pricelist (every company the API key can read), with the **countries** of its country groups and
  its currency.
* One column per variant: the price **computed by Odoo itself** for quantity 1 today, via the public method
  `product.product.get_contextual_price` with the pricelist in the context and the pricelist's company as active
  company — the same calculation as a sales order or the POS, so formulas, discounts, other-pricelist bases and
  variant extra prices are all respected.
* The pricelist rules that can apply to the product (global, its category or a parent, the template, a variant),
  with quantity and date limits.
* A pricelist with **no rule for the product** is flagged: Odoo then silently falls back to the product's sales
  price (converted into the pricelist currency).
* Display only. Prices are still **not** synced to Medusa, and a change to a pricelist rule does not produce an
  outbox event (Appendix C of the outbox design: pricelist rules are not captured).

Verified with pricelists Switzerland (CHF, fixed 35), Germany (EUR, −10 %), Spain (EUR, no rule) and a variant
extra price of +2: 35/35, 27.00/28.80, 30/32 flagged as fallback.
