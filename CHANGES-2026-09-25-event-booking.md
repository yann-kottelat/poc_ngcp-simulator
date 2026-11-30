# 2026-09-25 — Event Booking (BookingEngine) and room set-up / clear-down

Per the request "Create a new event booking actually booking the room for a certain time.
According to the rules of the room. Enable the fact that the room can have a pre and post buffer as
well (set when creating/editing the room)".

## New tab: Event Booking (BookingEngine)

The tab is at `#/bookingengine-event-booking`, after Ticket Booking. It books a room made in "Manage Rooms (BookingEngine)", or the
whole lounge:

1. **Pick the room, day and duration.** Pick the Lounge, the room, the day and the duration. The durations offered are the room's own: minimum to maximum, in its steps.
2. **See the room's rules**, read from its hire Product:
   - what it takes (the room + n × any rig + e.g. 1 × Coaches);
   - duration range and start interval;
   - set-up and clear-down, and what they block;
   - booking window and late-cancellation threshold, when set.
3. **Pick a start time.** The start times shown are the ones the engine offers (`bookable-slots?duration=…`). At each of them, the space, the rigs and everything else are free for the whole span, set-up and clear-down included, and that span fits in the opening hours. For example, with 30 min set-up, the first start is 10:30 when the Lounge opens at 10:00.
4. **Book.** Give the event a name and, optionally, a customer reference (an NGCP id only; the engine stores no names or contact details, DI-5). **Book the room** makes one `POST /bookings`. The engine books every Resource together as one booking group, and the tab lists each one with its event time and blocked time.
5. **Upcoming events** at the Lounge: date, time, room, event name, reference, blocked span and number of Resources, with **Cancel event** (`DELETE /booking-groups/{id}`, which releases every Resource at once).

## Rooms: set-up before and clear-down after

These are set when creating a room and changed in the room's editor.

| Field | Values | Engine |
|---|---|---|
| Set-up before | none, 15, 30, 45 min, 1 h, 1 h 30, 2 h | the hire Product's `buffer_time_before` |
| Clear-down after | same | `buffer_time_after` |
| Also hold the rigs and other attached Resources | on (default) / off | off: each attached requirement gets an explicit `PT0S` override (IDesign `06` PR4), so only the space is blocked; stored as `metadata.buffer_scope` = `all` / `room` |

The rooms table shows the buffers under the duration. Changing the rigs count or attaching a group
keeps the chosen scope. Converting an old fixed room keeps its buffers. The whole lounge has no
buffers, as before.

## Files

```
frontend/src/pages/BookingEngineEventBookingPage.jsx   new — the Event Booking tab
frontend/src/pages/BookingEngineRoomsManagerPage.jsx   set-up / clear-down on create and edit
frontend/src/AppRoot.jsx                               import, tab entry, route
backend/wwwroot/index.html, assets/index-CQVQBl4K.js   rebuilt
```

## Tested

Against a real BookingEngine on SQL Server 2022, from an empty database, in a headless browser.

**Set-up in Manage Rooms:**

- Top floor: 10 rigs, 30 min set-up and 30 min clear-down that also hold the rigs.
- Bottom floor: 7 rigs, created with 1 h set-up (room only), then edited to 30 min set-up and 15 min clear-down. Its rigs requirement then carried a `PT0S` override.
- Lounge bar: no buffers.

**Bookings in Event Booking:**

| Test | Result |
|---|---|
| Room list | Bottom floor, Lounge bar, Top floor, Whole lounge |
| Durations offered | 1 h to 12 h in 30 min steps |
| Top floor, 3 h | 19 start times, 10:30–13:30 to 19:30–22:30 |
| Booked Top floor 18:00–21:00 | 11 Resources (space + 10 rigs), blocked 17:30–21:30 |
| Top floor 3 h start times after that booking | 8, the last one 14:00–17:00 (its clear-down ends at 17:30) |
| Whole lounge 2 h start times | only up to 15:30–17:30 |
| Upcoming events | shows the event with its reference and blocked span |
| Cancel | 11 Resources released; all 19 start times back |

**Scope of the buffers, checked through the engine:** Bottom floor, 8 rigs, booked 15:00–16:00.

- Buffers on the room only: Top floor can start at 16:30.
- Buffers on everything: Top floor's first start is 17:00, because Bottom floor's rigs are held until 16:15.

## Note for testing outside the simulator

The engine answers `bookable-slots` with `Cache-Control: private, max-age=15`. The simulator calls
the engine through its backend proxy (a POST), so nothing is cached. A browser calling the engine
directly with GET would reuse stale slots for up to 15 s after a booking.
