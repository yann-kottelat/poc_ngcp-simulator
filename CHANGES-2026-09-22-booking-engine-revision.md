# 2026-09-22 — NGCP Structure Simulator against the revised BookingEngine

The engine gained memberships, the business day, Resource groups and Product requirements, unit
capacity, capacity overrides and inter-Lounge transfer times. This is the **NGCP Structure
Simulator** brought up to that revision.

A note on one word, because it is overloaded here and being sloppy about it costs real
understanding. **Simulator** on its own means this app. The machines customers ride are **rigs** —
each one a BookingEngine Resource of capacity 1. Where the two meet below, the word is spelled
out.

## The decision that shapes all of it

**Twenty rigs are twenty Resources of capacity 1, not one Resource of capacity 20.** Unit
capacity was added to the engine alongside the named-Resource model, not in place of it, and Racing
Unleashed keeps named rigs. Nothing in this change moves towards a pool, and
`db/11-named-seats.sql` in the engine now asserts the capacity-1 path on every run so nothing drifts
that way by accident.

That is why `units` appears nowhere in this diff. A seat is a Resource, so two seats are two
Bookings — the quantity lives in how many members a group has, never in a member's `units`. Sending
`units: 2` against a capacity-1 machine means "two rides on this rig at once" and is correctly
refused.

## Multiple seats are now held as ONE transaction

Every multi-seat path looped `POST /bookings`, once per seat. That loop can half-succeed, and its
failure is neither rare nor theoretical: two operators selling the last two seats of a slot at the
same moment each win one call and lose the next, and each is left holding a seat the customer did
not ask for, invisible until the TTL lapses.

All three now send one `POST /booking-groups` with a member per named seat. The engine places them
inside one transaction under a fixed lock order, so either the whole line is held or nothing is —
with nothing persisted in between, not even the group row.

| | before | now |
| --- | --- | --- |
| hold | `POST /bookings` × n | `POST /booking-groups` once |
| release | `DELETE /bookings/{id}` × n | `DELETE /booking-groups/{id}` once |
| partial failure | unwind by hand, which could itself fail | cannot happen |

Changed: `OdooRideBookingPage`, `BookingEngineTicketBookingPage`, `OdooTicketBookingPage`, with
`holdMultiPlayerRideBooking` (formerly `holdSeatsAsGroup`) / `releaseGroup` shared in
`lib/bookingEngineBooking.js`.

**What this deletes is as important as what it adds.** The old code carried partial results forward:
the Odoo ticket tab re-priced the order for however many seats actually worked and sold that. A
customer who asked for four and is charged for three has a problem the engine can now refuse
outright.

### Lines already in a live cart still release

A Medusa line item written before today has no group id. `parseLineItemMetadata` returns `''` for
those and every release path falls back to the per-seat loop, so holds taken this morning are not
stranded until their TTL by a release path that only understands groups. New lines carry
`ngcp_booking_group_id` alongside the member ids.

## Resources have two Lounge fields now, not one

```
home_lounge_id   WHOSE RECORD THIS IS. Ownership. NGCP filters edit access on it.
lounge_ids       WHERE IT MAY BE BOOKED. One row per Lounge in resource_lounge.
```

For a rig both are the same single Lounge, and that is precisely why confusing them is
dangerous: for a Resource at one venue both questions have the same answer, so the mistake is
invisible until a travelling instructor's calendar silently empties at every venue but one.

`BookingEngineResourcesManagerPage` sent `lounge_id`, which no longer exists. It now sends
`home_lounge_id` **and** `lounge_ids` on create — the home Lounge alone would leave a Resource owned
by a venue it cannot be booked at, an empty calendar everywhere with no error — and never sends
`lounge_ids` on update, because the membership set is edited one Lounge at a time through
`/resources/{id}/lounges`.

The page also gained `kind`. A `fixture` may belong to exactly one Lounge (R5), which is right for
something bolted to a floor. A `staff` Resource has capacity exactly 1 and the field is fixed at 1
in the form: the engine now enforces that rather than warning about it, **including against an
omitted capacity**, because NULL there means UNLIMITED — a coach created without one used to be
bookable into any number of simultaneous lessons.

## Cancelling is no longer refusable

`DELETE` inside the Product's cancellation threshold used to answer `409 cancelation_too_late`. It
now always succeeds, records the fact on the row, and reports it with
`x-warning: inside_cancelation_threshold`. Whether a late cancellation is charged is a commercial
decision the engine has no standing to make. There is no "too late to release a hold" branch to
write, and the comments that described one are gone.

## The proxy could not reach two of the new families

```
+ "/resource-groups", "/lounge-transfer-times"
```

Both are top-level and sat under no existing prefix, so `POST /api/bookingengine/proxy` refused them
with a 400 while every screen that would need them looked correct.

## Housekeeping

The unpacked folder was about six hours behind `ngcp-structure-simulator.zip`: it still held the six
files the 2026-09-17 Hapio removal deleted, plus a `_to_delete/`, and was missing
`CHANGES-2026-09-18-simulated-online-payment.md`. The zip was taken as the baseline. The six stale
files are in `_superseded-hapio/` rather than deleted — nothing imports them, and they are yours to
remove.

`backend/ngcp-store.json`, `backend/ngcp-store.sqlite3` and `backend/api-calls.log` were not touched:
your live connection settings and data are exactly as they were.

## Verified

- `npx vite build` — clean, 122 modules.
- `dotnet build` on net10.0 — clean (one pre-existing unused-local-function warning).
- The engine's own suite: 288 unit tests, and `db/07-run-all-against-a-real-server.sh` all clean
  including the new `11-named-seats.sql`.

Not verified: nothing here has been run against a live engine and a live Odoo. The build is a
compile, not a booking.

```
cd ngcp-structure-simulator\frontend
npm install
npm run build
cd ..\backend
dotnet build --no-incremental
dotnet run
```

## Later the same day: the engine chooses the rigs

Two booking terms are used from now on: a **single ride booking** (one player, one rig) and a
**multi-player ride booking** (n players at the same time, n rigs, all or nothing). In **both** the
Booking Engine chooses the rigs, using the Lounge's selection strategy.

The three booking pages used to take the first n free rigs from the slot list and name them in the
group. That bypassed the strategy - `equalize` would have seen the same first-listed rigs chosen every
time. `holdMultiPlayerRideBooking` now sends a player `count` and members **without** `resource_id`;
the engine places each on a distinct free rig and returns which. The free-rig count from the slot list
is still checked first, so the "only n free" message is unchanged.

Verified: `npx vite build` clean; engine `db/11-named-seats.sql` V35a (four players, four distinct
rigs chosen by the engine).
