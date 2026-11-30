# Ride Booking (Odoo + BookingEngine) — 2026-09-17

Per: *"build a new tab, booking a ride from odoo products. Currently only propose Odoo products that are
linked to Hapio products. Then propose me to pay at the lounge or pay online. When paying online, use
Odoo payment"* — with *"Odoo payment engine is the one to use"* confirming the online path.

Route `#/odoo-ride-booking`, label "Ride Booking (Odoo + BookingEngine)", directly after the Odoo Ticket
Booking tab: same journey, settled a different way. Two scope choices confirmed first — a **sale.order on
both payment paths**, and the tab **books the real slot**, not just the document.

## Which products appear

Only hub rows (`ngcp_article_medusa_link`) carrying **both** `odoo_product_tmpl_id` **and**
`hapio_service_id`. An Odoo product with no bookable counterpart has no slot to sell; a bookable product
with no Odoo counterpart has no price to charge. (`hapio_service_id` is the historical column name — it
holds BookingEngine product ids since the connector was replaced.)

`sale.order.line.product_id` is a **product.product**, and the hub row stores a **template**, so the
variant is resolved before an order line can name it.

## How money actually works

**Pay at the lounge** — the sale.order is created and left open. `pos_sale` is installed on this
instance, so the till loads that order and settles it at the counter. Nothing is paid here.

**Pay online — Odoo's payment engine.** Odoo's checkout lives in **web controllers** (`/payment/...`),
not in the ORM, so a JSON-2 proxy cannot run a payment and no widening of the allow-list would change
that. What it can do is exactly what Odoo's own back office does: create a **`payment.link.wizard`**
against the sale.order and read back its computed **`link`** — a hosted Odoo checkout URL. The customer
opens it, Odoo takes the money through whichever **`payment.provider`** is enabled, and this app never
sees a card number. The page checks for an enabled provider (`state != 'disabled'`) up front and says so
rather than handing over a URL that can charge nothing.

## Backend

`odooAllowedModelMethods` gains **create only** on:

- `sale.order` — lines travel in the same call as `order_line` one2many commands, so `sale.order.line`
  needs no entry of its own.
- `payment.link.wizard` — created, then `read` for its computed `link`.

`res.partner/create` was already allow-listed, which is what lets the tab add a customer inline; a
sale.order cannot exist without one.

## Order of operations, and the one failure that needs a human

The slot is booked **first**, then the order is created — a slot must never be sold twice while the money
document is being written. The cost is the opposite failure: if Odoo refuses the order, the slot is
already held. The page does **not** silently retry or silently cancel. It shows the booking id and says
it needs cancelling in BookingEngine, because guessing wrong in either direction is worse than saying so.

## One deliberate limitation

The unit price is prefilled from the product's **catalogue price** and left editable. It is not
pricelist-resolved: Odoo's own price computation is not reachable through this proxy, so the number is
shown for what it is rather than dressed up as a zone price.

## Verification

New `harness-ride.jsx`, **31 checks**: only the doubly-linked product offered, slots fetched, confirm
gated on ride+slot+customer, the lounge path creating a sale.order with `order_line` commands and the
**variant** id and **no** payment link, the online path creating the wizard against the order and reading
the URL back, a refused order surfacing the held booking id with no link attempted, and the
missing-provider warning. Also asserts nothing ever calls `payment.transaction` — payments are Odoo's
job, not this app's. The other three suites re-run green: 46 / 58 / 19.
