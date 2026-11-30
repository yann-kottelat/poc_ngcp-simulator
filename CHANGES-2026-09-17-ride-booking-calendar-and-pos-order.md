# Ride Booking — the same calendar, and the same order as the old Odoo booking

Per: *"I want to use the same calendar view for the day selection as the other booking pages. As well
for pay at lounge, I would like to send the order the same way as the old odoo booking."*

## 1. The day is picked on the same month grid

The `<input type="date">` is gone. `components/BookingDayCalendar.jsx` is the month grid the two Ticket
Booking tabs use — same markup, same colours, same disabled rules, same `‹ Prev / Next ›` header — and
the Ride Booking tab now mounts it.

It asks `/products/:id/availability-days` for the visible month and greys out every day with no slot,
so a day that cannot be booked cannot be clicked. (That endpoint exists precisely so availability is
computed by ONE path: bucketing slot start times into days client-side is a second implementation of the
same question, and the two drift apart the first time either is corrected.) The `d.date` string goes
straight into the Set rather than through `new Date(...)`, which would parse a bare date as UTC midnight
and land on the wrong calendar day west of Greenwich.

The two existing pages keep their inline copies for now: they carry no render harness, and refactoring a
2000-line page nobody can test is a worse trade than one duplicated grid. Migrating them onto the
component is a small edit whenever they get one.

The calendar stays mounted even before a ride and a lounge are chosen — unmounting it would reset the
month it is showing while the selected day survives, so the grid could show September with nothing
highlighted while the slot list below belonged to November.

## 2. Pay at the lounge writes a POS order, not a sale order

It used to create a `sale.order` and rely on `pos_sale` to let a till pick it up. It now does exactly
what the Odoo Ticket Booking tab does: pushes a **draft `pos.order`** with `pos.order.sync_from_ui` into
the **open session of the Point of Sale the venue is**. The till recalls it by its order number and
tenders it there, and can add a drink to the same order first.

This is where yesterday's venue pairing pays off twice: the POS paired with the lounge on the hub row is
what makes the session — and therefore the order — addressable at all.

Rather than copy that page's payload, the shared parts moved into **`lib/odooPosOrder.js`**: the tax
summary (including the multi-company filter that once cost 8.74 CHF a line), the rounding-order rules,
the draft order payload, the `sync_from_ui` call with its dual-shape response, and session handling.
Two copies of a fiscal payload drift, and a `pos.order` stores whatever total it is handed without
rechecking it — a drift surfaces weeks later as a mismatched invoice, not as an error.

Pay online is unchanged and still writes a `sale.order`: `payment.link.wizard` needs a document to
charge against, and a draft POS order is not one Odoo will host a checkout for.

Nothing opens a session behind the operator. Opening a session is a real till event with a business date
on it, so the page reports what it found and offers an explicit button.

## Review findings fixed before delivery

A review compared the extraction against the original field by field. The arithmetic and the payload came
across faithfully; nine defects around them did not, and all are fixed and regression-tested:

1. **The order could be written into the previous venue's session.** The session effect did not clear
   `session` before re-reading, so while the new POS's lookup was in flight the old one still satisfied
   the confirm guard — a fiscal record in the wrong till for a slot held at another venue. The session
   is now cleared first, tagged with the POS it was read for, and re-checked at write time.
2. **The order uuid was never rotated for a new sale.** `sync_from_ui` rewrites a CREATE whose uuid
   already exists into an UPDATE, so after a failed or ambiguous post, the next customer's line, partner
   and session would have been written over the first customer's order. The uuid is now tied to the
   sale's identity (venue, ride, slot, customer): same sale → a retry, anything else → a new order.
3. **A dropped connection left a held slot behind a stuck button.** These calls go through a bare
   `fetch`, which *rejects* rather than returning the `{ok:false}` envelope every branch tested. Now
   wrapped, and the message names the booking id — the reload that used to follow lost exactly the id
   needed to cancel it.
4. **A typed price of `0` was silently replaced by the catalogue price** (`Number(x) || fallback`, and 0
   is falsy). A comped ride is a real thing to type.
5. **A session in `opening_control` was reported as "no session"**, and the button then created a second
   one — which real Odoo refuses while a session is unclosed. It is now finished in place via
   `set_opening_control`, and a session in `closing_control` says to close it in Odoo instead of
   offering a button that cannot work.
6. **An unreadable `pos.config` fell back to the operator's company**, filtering the product's taxes to
   a company that may not own the till — the one path where a wrong-company *rate* could reach
   `price_subtotal`. The lounge order is now blocked, with the reason.
7. **The extraction dropped the `fields_get` probe.** `read` fails the whole call with a 400 over one
   absent field (`price_include_override` only exists from 18.0), and here that happens *after* the slot
   is held — so a portability difference that degraded gracefully on the ticket page would have orphaned
   a booking on every attempt. The probe is back, cached per model.
8. **The session domain was narrowed** to `opening_control`/`opened`, hiding a session in
   `closing_control`. Back to `!= closed`, like the original.
9. **The calendar's month reset on unmount** while the selected day survived (fixed by keeping it
   mounted).

## Verification

`harness-ride.jsx` is at **116 checks** (was 66). The lounge path now asserts the fiscal shape itself:
draft state, no payment line, the paired POS's session, the variant id, one2many line commands, **only
this company's tax id**, the tax computed by Odoo rather than locally, the total and `amount_tax` to the
cent, naive-UTC `date_order`, `device_identifier`/`generate_pdf` in the context, no payment link, and the
booking stamped with the POS reference.

Each review finding has a test that fails without its fix — including mocks that **throw**, a second
paired venue with a **delayed** session read, two sales in a row **without remounting**, an
`opening_control` session, and an instance whose `fields_get` lacks `price_include_override`.

All four suites green (46 / 58 / 19 / 116), frontend bundle clean. No backend change: `pos.session`
create/`set_opening_control`, `pos.order/sync_from_ui` and `account.tax/compute_all` were already
allow-listed for the ticket booking tab, and `pos.order/create` is deliberately still not.
