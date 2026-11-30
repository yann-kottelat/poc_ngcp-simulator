# 2026-09-30 — Odoo Ticket Booking — Sales Order (BookingEngine + Odoo)

Per the request "create a new ticket booking page the same as the current one, but that will send a
sales order instead of a POS order" (in the NGCP simulator). Choices confirmed up front:

- base: **Odoo Ticket Booking (BookingEngine + Odoo)**
- Odoo call: the **standard `sale.order` create** (works on production Odoo.sh as it is, no custom module)
- payment: **at the lounge (default) or online (Odoo payment link)**

## Why

A POS order needs an **open POS session** and a draft one blocks that session from closing. NGCP must be
able to push a booking at any time. A sales order needs no session: the till loads it when the customer
arrives (**Point of Sale ▸ Quotation/Order**, from `pos_sale`), or the customer pays online.

## New tab

`#/odoo-ticket-booking-so`, label **"Odoo Ticket Booking — Sales Order (BookingEngine + Odoo)"**, right under
its POS-order twin. File `frontend/src/pages/OdooSaleOrderBookingPage.jsx`.

Steps 1–4 are the same as the POS-order page (lounge, product, calendar, slot, n tickets held as one
BookingEngine booking group; same Service → Odoo product resolution, sharing its local override map; same
Odoo tax preview). What changes:

| | Odoo Ticket Booking (POS) | … — Sales Order (new) |
|---|---|---|
| 1b | Point of Sale **+ open session** | Point of Sale only for company/currency/till — **no session** |
| Customer | optional | **required** (`partner_id`): found by the booking's e-mail, or created |
| Seats | holds are not finalised | **finalised first** (`PATCH is_temporary:false`), then the order is written |
| Document | `pos.order/sync_from_ui` | `sale.order/create`, lines as `order_line` commands, `commitment_date` = first ride |
| Pay at lounge | draft POS order in the session | sales order (confirmed by default) for the till to load |
| Pay online | — | same sales order + `payment.link.wizard` link for **Odoo's own total** |
| Retry safety | order `uuid` | `origin` = `NGCP <uuid>`; searched before create, so a retry **reuses** the order |

Other behaviour worth knowing:

- **Odoo prices a sales order itself** (customer's fiscal position, rounding). The cart total is a
  preview; step 6 shows Odoo's total and warns when it differs. The catalogue `price_unit` is sent so the
  price shown is the price ordered; taxes are not sent.
- **"Confirm it now"** (`action_confirm`): on by default at the lounge, off for online (Odoo confirms on
  payment). A failed confirm leaves a valid quotation and is reported, not treated as a lost sale.
- **Once a seat is confirmed, no timer releases anything.** If a later step fails, the 1-minute automatic
  release is switched off and leaving the page releases only still-temporary holds. Pressing the button
  again finishes the same sale (already-confirmed seats are not re-finalised); "Release & cancel the
  confirmed seats" is the explicit way out.
- Each booking is stamped with `ngcp_odoo_sale_order_id` / `_name`.
- **Step 7** lists the sales orders made from this page (Source Document starts with `NGCP `) for the
  company, with their lines, state, invoice status and a **Payment link** button per order.

## Backend

`Program.cs`: `sale.order` gains **`action_confirm`** in `odooAllowedModelMethods` (was `create` only).
Still no `write`/`unlink` on sale.order. **Restart the backend (`dotnet run` in `backend/`) after
updating**, or confirming fails with "This proxy is deliberately read-only".

## Not changed

`OdooTicketBookingPage.jsx`, `OdooRideBookingPage.jsx`, the tcPOS path, `lib/*`.

Noticed while building (not changed): the POS-order ticket page never finalises its BookingEngine holds
(`is_temporary` stays true), so those bookings lapse after the engine's hold TTL (900 s by default) even
when the POS order was created. The Ride Booking page and this new page both finalise.

## Verification

- esbuild bundle of the whole app from `frontend/src/main.jsx`: OK.
- ESLint (`no-undef`, `no-unused-vars`) on the new page: clean.
- `dotnet build` (SDK 10): 0 errors.
- jsdom harness, 50 checks over 5 scenarios: lounge path (finalise before create, payload, confirm,
  stamping, read-back, list), online path (existing customer reused, link for Odoo's total not the
  preview, no confirm, price-drift warning), create timeout that Odoo committed anyway (retry reuses the
  order, no second create, no re-finalise, same origin), a lapsed hold (no order, no timer, unmount
  releases only the temporary seat), two sales in a row (two orders, two origins).
- **Not verified against a live Odoo**: the till side (`pos_sale` Quotation/Order loading and settling
  the order) — check it on your local copy.
