# Addendum 43 — WOND order date now reflects the booked experience, not "now" (2026-08-26)

## What you asked for
"When pushing the order to WOND, make sure that the delivery date is set to the time of the booked
experience."

## What changed
Until now, both `calculateOrder` (Validate) and `createOrder` (Pay at lounge) sent WOND's `date` field
as `wondDateNow()` — literally the moment the button was clicked, unrelated to what time slot the
ticket was actually booked for.

`lib/cart.js` has a new `cartExperienceDate(cart)` helper: it reads each cart line item's own booked
start time (`ngcp_starts_at` in its metadata — set from the Hapio slot the customer actually picked) and
uses the **earliest** one as the order's date. (WOND's `date` is a single order-level field, not
per-item — if a cart ever holds tickets for more than one time slot, the earliest is treated as the one
that determines which slot/promotion window the whole visit falls under.) Falls back to "now" only if a
cart line item somehow has no parseable start time at all — shouldn't happen given every ticket is added
through the booking flow, but this can never throw and block checkout.

This is now used for **both** `calculateOrder` and `createOrder` — not just the create call you
specifically mentioned. Reasoning: if Validate priced the order against "now" while the actual
`createOrder` submission used the real booked time, a date-dependent promotion or pricing rule could
show one total on Validate and charge a different one at checkout. Using the same resolved date for both
keeps what's shown and what's submitted in agreement. (Flagging this plainly since it's slightly broader
than the literal ask — say if you'd rather Validate keep using "now" and only the actual order submission
use the booked time.)

## One simplification worth knowing about (unchanged, not new)
WOND's own docs describe `date` as timezone-aware ("order timestamps use the shop's timezone, not the
dispatcher server's"), but this app has never done any shop-timezone conversion — `date` has always been
formatted from the browser's own local clock. That was already true for `wondDateNow()` before this
change, and it carries over unchanged: the booked experience's time is now used instead of "now", but
still formatted in the browser's local timezone, not necessarily the shop's. Worth watching if you ever
test from a browser in a different timezone than the shop itself.

## Verification
- `npm run build` — clean.
- Please retest: book a ticket for a specific future time slot, Validate, then check (via the "Full WOND
  response" raw dump, or your own WOND-side order view after Pay at lounge) that the order's date now
  matches the slot you actually booked rather than the click time.
