# 2026-10-05 — Sales Order ticket tab: online card payment (simulated) booked as a down payment

Per: *"When paying online, I want to push a sales order with an actual paid voucher … The goal is to
redeem the voucher at checkout on the day the service is given … Simulate that the payment is taken
online by credit card (and not by a payment link) … Keep the payment link option as well"*, clarified as
*"a prepaid voucher attached to the sales order. Like it is done in other tabs already. When taking the
payment, it will be shown as a downpayment."*

## What changed on "Odoo Ticket Booking — Sales Order"

Step 5 now has three payment choices:

| | writes in Odoo | settles |
|---|---|---|
| At the lounge (unchanged) | sales order | at the till, full amount |
| **Online — credit card (simulated)** (new) | sales order, **confirmed** + **down-payment invoice (posted)** + **registered card payment** | at the till: the down payment comes off, only the rest is charged |
| Online — Odoo payment link (unchanged) | sales order + payment link | customer pays the link |

The new mode reproduces what Odoo itself does when a card payment arrives on a sales order
(`payment.transaction._invoice_sale_orders` → `_generate_downpayment_invoices`), through public methods
only:

1. `sale.order/action_confirm` (always, in this mode)
2. `sale.advance.payment.inv` `create` + `create_invoices` — *Down payment (fixed amount)*, the amount
   **tax included** (Odoo's own total for "Paid in full", or the deposit typed in)
3. `account.move/action_post` — posts the down-payment invoice
4. `account.payment.register` `create` + `action_create_payments` — the card payment on the journal you
   pick (a "Stripe"-like bank journal is preselected), memo
   `pi_sim_… · VISA **** 4242 · SIMULATED online card payment — no acquirer contacted · S000xx`

The order then shows a **Down Payments** section with the down-payment line — the "prepaid voucher". The
same `pi_sim_…` reference is the order's **Customer Reference** (so the invoice carries it too) and is
stamped on each booking (`ngcp_payment_reference`, `ngcp_odoo_paid: true`,
`ngcp_odoo_downpayment_invoice`).

**On the service day:** Point of Sale ▸ **Quotation/Order** ▸ pick the order ▸ **Settle the order**. pos_sale
copies the down-payment line as a **negative** line, so the prepaid amount is redeemed and only what is
left (0.00 when fully prepaid) is charged. Extras can be added on the same ticket.

**Prerequisite at the till:** the Point of Sale needs a **Down Payment Product** (Point of Sale ▸ Settings ▸
Sales). Step 1b now shows it, and flags a till that has none.

### Retry safety

If a payment step fails, the seats and the confirmed order stand, and step 6 offers **Retry the card
payment** with the **same** reference: a draft invoice already made is posted (not duplicated), a posted one
is paid for its residual only, and a payment already carrying the reference is never paid again.

### Step 7 (orders from this page)

New **Paid online** and **Due** columns, the order's invoices (number, state, payment state, ref), and a
**Card payment** button that books what is still due as a down payment (new reference each time — e.g. the
rest of a deposit). The **Payment link** is now for what is **left**, not the full total, so a prepaid
order can't be charged twice.

## Backend (`Program.cs`) — restart the backend after updating

Allow-listed: `sale.advance.payment.inv` (`create`, `create_invoices`), `account.move` (`action_post`),
`account.payment.register` (`create`, `action_create_payments`). Still no `write`/`unlink`/`button_draft`
on `account.move` and no entry for `account.payment`.

## Files

- `frontend/src/lib/odooSaleOrderPrepayment.js` — new, the payment chain (idempotent)
- `frontend/src/pages/OdooSaleOrderBookingPage.jsx` — new pay mode, card settings, step 6/7
- `backend/Program.cs` — allow-list

## Accounting — for your accountant

This writes **real accounting** in the connected database: a **posted** customer invoice and a payment. A
posted invoice is undone with a credit note, not deleted — use a test database for trials. The
down-payment invoice books to the company's **Down Payment account** if set (Accounting ▸ Settings; shown on
the page), otherwise to the product's down-payment/income account, carrying the order's taxes in
proportion; it is reversed when the till settles the order and books the rides. Whether that account should
be a liability is the accountant's call.

## Verification

- Lib harness: 50 checks (order of calls, tax-included fixed amount, wizard/payment contexts, deposit,
  overpayment refused, retry after a failed post / failed payment / lost read-back, memo search failure
  stops before any write, second payment for the rest, Odoo without `amount_unpaid`).
- Page harness (jsdom, full booking flow): 64 checks over 7 scenarios — paid in full, deposit + link for the
  rest + card payment from the list, failed payment then retry, payment link mode unchanged, lounge mode
  unchanged, no journal (nothing finalised), till without a down payment product flagged. Mutation-checked:
  reverting the link amount or the Customer Reference makes it fail.
- esbuild bundle of the whole app, ESLint (`no-undef`) clean, `dotnet build` 0 errors, allow-list checked
  against a running backend (`account.move/write` still refused).
- Verified against Odoo 19.0 source: `sale/wizard/sale_make_invoice_advance.py`,
  `sale/models/payment_transaction.py`, `account/wizard/account_payment_register.py`,
  `pos_sale/static/src/app/services/pos_store.js` (`settleSO`), `pos_sale/models/sale_order.py`
  (`amount_unpaid`).
- **Not verified against a live Odoo**: run one booking on the test database and settle it at the till.

---

# Addendum (same day) — the NGCP prepaid flag

Per *"I want only the sales order pushed by the NGCP simulator to follow that route. Other sales orders
must follow the same route as of now"* and *"adding the flag is better"*.

When the connected Odoo has the RU module **`ru_ngcp_prepaid`** (detected with `fields_get`), every sales
order this tab creates — whatever the payment choice — is created with **`ru_ngcp_prepaid: true`**. The
module then:

- books that order's down-payment invoice on the company's **NGCP Prepaid Account** (Accounting ▸
  Settings ▸ NGCP Prepaid Bookings; 2141024 Deferred income Prepaid Rides at Cham) instead of revenue;
- releases it from there when the till settles the order: one journal line per order, labelled
  "NGCP prepayment released — S0xxxx", in the session closing entry — or at validation, through the
  till's invoice, when the company has **Invoice NGCP Orders at the Till** switched on.

Orders created anywhere else keep Odoo's standard accounting. Without the module, nothing is sent and the
page says so; with the module but no account set, the page warns that the down payment still books to
revenue. Step 6 shows whether the flag was set.

Verification: page harness 74 checks (was 64; flag sent only when the field exists, on every pay mode,
read back, the account/timing wording, both warnings); lib harness unchanged at 50.
