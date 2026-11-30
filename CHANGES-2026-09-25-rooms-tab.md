# 2026-09-25 — Manage Rooms (BookingEngine)

New tab **Manage Rooms (BookingEngine)** (`#/manage/engine-rooms`, under the other BookingEngine
tabs), per the request "Create a new tab in the simulator to manage the room and their attached
other resources". Revised the same day on feedback:

- the room set-up has no hire duration: the customer chooses it when booking;
- rigs are not assigned to anything: every rig of the Lounge counts;
- "2 rigs" means any 2 free rigs; the engine picks which.

## What you do in the tab

- **Create a room:** give it a name, the number of rigs (any free ones; 0 for a bar), and two options: "part of the whole lounge" and "open when the rigs are open".
- **Edit a room:**
  - rename it;
  - change how many rigs it takes;
  - also take other Resources (e.g. 1 × Coaches);
  - copy opening hours;
  - disable or enable it.
- **Delete a room:** refused with a message if its Product has bookings; disable it instead.
- **Whole lounge:** create it once; after that it always requires every space and every rig.

The duration is chosen by the customer: from 1 h to 12 h in 30-minute steps, starting on any half hour. NGCP sends
it with `bookable-slots?duration=PT3H` and with the booking's start and end.

## What the engine needs behind it (built and kept in step by the tab)

The engine has no room entity. A room is built from ordinary pieces (IDesign DI-7, `24` §4a,
engine test `db/12-event-rooms.sql`):

| Piece | What it is |
|---|---|
| Space | One capacity-1 fixture Resource per room (a floor, a bar). Stops the room being hired twice |
| Room group | A one-member group holding the space |
| Spaces group | Every space of the Lounge; the whole lounge requires all of them |
| Rigs group | Every fixture at the Lounge that is not a space. It exists only because the engine says "n of any rig" as a requirement on a group. The tab keeps it in step; nobody manages it by hand |
| Hire Product | `Event - <room>`, **flexible** (min 1 h, max 12 h, step 30 min, default 2 h, `bookable_interval` 30 min), restricted to the Lounge: 1 × room group + n × Rigs (+ e.g. 1 × Coaches) |
| Whole lounge | `Event - whole lounge (<Lounge>)`, flexible: every space + every rig |

Before every change, the tab brings the Lounge's pieces up to date:

- It creates or tags the Spaces and Rigs groups.
- It adds new rigs to the Rigs group and removes anything that is no longer a rig.
- It associates new rigs with every room that takes rigs.
- It updates the whole lounge's counts.

When something changed outside the tab (for example a rig was added in "Manage Resources"), a
banner offers **Bring up to date**. The counts are kept by the tab until the engine resolves "all
members" itself (`count_all`, spec 027).

**Rooms made by the first version of the tab** had a fixed duration. They show "fixed duration" and a
**Let the customer choose the duration** button. A Product's type cannot be changed in the engine, so
the button does this:

1. It creates a flexible copy with the same requirements, entitlement and associations.
2. It deletes the old Product. If the old Product has bookings, it is disabled and renamed "(fixed, retired)" instead, and its bookings stay valid.

**Warnings shown:**

- a fixed duration;
- a space with no opening hours (the room is never available);
- a rig with no opening hours (the whole lounge is never available);
- more rigs than the Lounge has;
- a disabled room.

What the tab creates is tagged in `metadata.ngcp_role` (`spaces`, `rigs`, `space`, `room`,
`room_hire`, `whole_lounge`, `retired_hire`), so it can find its pieces again. Resource groups have no Lounge of their own.

## Files

```
frontend/src/pages/BookingEngineRoomsManagerPage.jsx   the tab
frontend/src/AppRoot.jsx                               import, tab entry, route
backend/wwwroot/index.html, assets/index-CUBGJjzd.js   rebuilt (older index-*.js files are no longer referenced)
```

## Tested

Against a real BookingEngine on SQL Server 2022, from an empty database, in a headless browser:

1. **Lounge set-up.** The Lounge has 17 rigs. Created the whole lounge; the Spaces and Rigs groups were created by the tab.
2. **Rooms.** Created Top floor (10 rigs), Bottom floor (7) and Lounge bar (0). Attached 1 × Coaches to Top floor. Changed Bottom floor to 6 rigs.
3. **New rig added outside the tab.** The banner appeared. "Bring up to date" added the rig to the Rigs group, associated it with both rooms, and set the whole lounge to 18 rigs.
4. **Old fixed room.** It was converted to flexible, and the old Product was deleted.
5. **Deleting rooms.** Deleted the bar and the old room; the whole lounge's space count followed.

Then through the engine:

| Test | Result |
|---|---|
| Top floor slots with the default duration | 23 |
| Top floor slots with `duration=PT3H` | 21 |
| Top floor slots with `duration=PT5H` | 17 |
| Top floor slots with `duration=PT13H` | `422` (over the maximum) |
| Top floor booked 14:00–18:30 | `201`, 12 Bookings (space + 10 rigs + 1 coach) |
| Top floor, overlapping span | `409` |
| Whole lounge, overlapping span | `409` |
| Bottom floor booked 1 h in the same afternoon | `201`, 7 Bookings (6 of the 7 remaining rigs) |
| Bottom floor, 45 min or 1 h 15 | `422` |
| Whole lounge 19:00–22:30 on a free day | `201`, 19 Bookings (2 spaces + 17 rigs) |
| Top floor during that whole-lounge booking | `409` |

## Engine fix found while testing

Creating a recurring schedule or block answered **500** on every call. The engine's database
context retries on failure, and its retry strategy refuses a hand-opened transaction
(`LoungePresence.SaveAndCheckAsync`). Fixed in the BookingEngine repo by running that transaction
inside the execution strategy. The "Manage Resource Schedule" tab needs this fix too.
