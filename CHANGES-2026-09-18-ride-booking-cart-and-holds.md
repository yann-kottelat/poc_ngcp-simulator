# Ride Booking — more than one experience per order, held by the engine

Per: *"add the possibility to order more than one experience"* + *"Use the hold system in the
bookingEngine. As soon as it is in the cart it is held until the cart expires. Not available to others.
When the order is confirmed it is finally booked."*

## What it does now

The tab sells a **cart**: several rides, several days, several slots, and a quantity per line. One Odoo
document carries them all — one line per cart line.

Seats are real resources, so **two seats on one slot are two Bookings**, not a quantity on one. The page
checks the slot's free resources before it holds anything and refuses a quantity the slot cannot cover.

The holds are the engine's own, not a timer of this page's invention:

| | call | effect |
| --- | --- | --- |
| add to cart | `POST /bookings` `{is_temporary: true, hold_ttl_seconds: 900}` | the slot stops being offered to anyone else; the response carries `hold_expires_at` |
| remove a line | `DELETE /bookings/{id}` | the slot goes back on sale |
| confirm | `PATCH /bookings/{id}` `{is_temporary: false}` | finalised |

The countdown in the cart is rendered from `hold_expires_at`. An expired line is **marked and blocked**,
not cancelled behind the operator's back — the hold is worthless by then, and deleting it quietly would
hide why the sale stopped.

**Finalise first, then write the order.** The engine's `Finalize` never re-checks availability (FR-29 —
the slot was already held); it only checks the hold is still alive, answering 409 `hold_expired`
otherwise. So finalising can only fail for a reason we can see coming, and it fails *before* any money
document exists. The other order — order first, then finalise — risks an Odoo order the customer owes
money on for a slot that has just lapsed and may already belong to someone else.

A cart belongs to **one venue**: a pos.order belongs to one session, which belongs to one Point of Sale.
The venue picker locks while the cart has lines rather than silently splitting the order.

## Which date the order is *for* — Yann's question, answered in code

`date_order` is when the sale happened and the POS session carries today's business date, so neither
says "this ride is next Saturday". Checked against this instance's schema dump rather than assumed:

- **`pos.order.preset_time`** (label "Hour", datetime, stored, writable) — the scheduled time of a POS
  order. Set to the **earliest** slot on the order.
- **`pos.order.internal_note`** — the full list when the order carries several experiences
  (`2× Ride 15 — 20.09.2026 10:00`, one per line).
- **`sale.order.commitment_date`** ("Delivery Date", datetime, stored, writable) — set on the online
  path. It shows in the list view and can be filtered and grouped on, which is what makes a "what is
  booked for next Saturday" view possible in Odoo itself.

Both POS fields are **probed** with `fields_get` before they are sent: `read`/`create` fails the whole
call over one absent field, and here that would happen *after* every hold was finalised.

Each line's `full_product_name` still carries its own slot time, so the till reads the right ride and
hour per line even without those fields.

## Review findings fixed before delivery

A review of the cart found twelve; the harness could catch none of them, which says more about the
harness than the review. All are fixed and each now has a test that fails without its fix.

1. **A retry after Odoo refused the order could never work.** `runConfirm` re-finalised every booking,
   and a booking finalised by the previous attempt has no live hold — so the engine answers 409 exactly
   like an expiry. The page read that as "the holds lapsed", refused to write the order and advised
   cancelling bookings that were actually confirmed. Finalised seats are now remembered on the cart
   line, so the retry finalises only what is left.
2. **A line added during a confirm leaked its holds.** `finishSale()` empties the cart, including a line
   added while the order was being written — its holds were then alive, invisible and unreleased. Add,
   the slot buttons and Remove are all locked while a confirm is in flight.
3. **Removing a line could cancel a *confirmed* booking.** After a finalise-then-order failure the cart
   holds final bookings, and the failure message tells the operator to take a line out. `removeLine` now
   releases only bookings that are still holds and says plainly which seats are real bookings it did not
   touch.
4. **A price of `0` typed before adding to the cart** was replaced by the catalogue price (`Number(x) ||
   fallback`, and `0` is falsy) — the exact bug the confirm path already documented avoiding.
5. **A cleared price meant three different numbers**: 0 on screen, list price on the POS order, 0 on the
   sale order. A line with no price now blocks the confirm and says so.
6. **The order uuid was keyed to the pickers, not the cart.** Clicking a slot to look at availability
   rotated it — turning the promised retry into a second order — while removing a cart line did *not*,
   so a retry reused the uuid with a different set of lines. It is now derived from the cart and the
   customer, and line uuids from the cart line rather than its index.
7. **The payment link could charge a guessed amount.** If the `sale.order` read failed, the wizard was
   created for the tax-exclusive on-screen sum. No link is generated now; the message says to send it
   from Odoo, where the number is the order's own.
8. **`probeFields` ignored `allowEmpty` when the probe itself failed**, sending the optional fields the
   probe exists to avoid — after the holds were finalised.
9. **The finalise loop accepted an HTTP-200 `{success:false}`** envelope that `addToCart` rejects.
10. **A hold with no (or unparseable) `hold_expires_at` never expired on screen** and stayed
    confirmable. It now falls back to `added + TTL`, which is what was asked of the engine.
11. **A stale `loadSlots` closure could repaint the wrong day** after a hold: the refetch now runs
    through the same effect as every other one, via a refresh counter.
12. Smaller: the tax cache is dropped with the field-probe cache when the Odoo connection changes; the
    countdown starts from a fresh tick; the thrown-call message no longer claims nothing was finalised
    when it cannot know.

## Verification

`harness-ride.jsx` is at **185 checks** (was 116). The new ones cover: two seats becoming two holds on
two resources, the TTL and `is_temporary` flags, nothing finalised while a cart is only a cart, a
refused quantity holding nothing, a half-failed add releasing what it took, the venue lock, removal
releasing holds and refetching the day, every seat finalised **before** the order is written (asserted
with one sequence counter across both systems, since it is a claim about the order of calls to two
different services), one order carrying both lines with per-line quantities and a total that is the sum
of the rounded lines, `preset_time`/`internal_note`/`commitment_date`, an instance without those fields,
an expired hold stopping the sale before any order exists — and one test per review finding above.

All four suites green (46 / 58 / 19 / 185), frontend bundle clean. No backend change.
