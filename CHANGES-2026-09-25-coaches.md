# 2026-09-25 — Manage Coaches and Coach Booking (BookingEngine)

This change adds two tabs, per the request "implement a coach management screen in the NGCP simulator as well as a coach booking page. A coach can be booked independently (add-on) to a ride or together with a ride (special coached ride product)".

## Manage Coaches (BookingEngine) — `#/manage/engine-coaches`

- **Coaches:** create, edit, disable and delete coaches. A coach is a `staff` Resource of capacity 1.
  - A coach can work at **several Lounges**; tick them, and choose the home Lounge.
  - A coach can have an optional travel time of their own, which replaces the Lounge-pair times.
- **Weekly hours per Lounge:** set per weekday and saved per Lounge. When you create a coach, the tab can copy the rigs' hours at the home Lounge.
  - *(Replaced the same day — see "Coach hours" below.)*
- **Travel time between Lounges:** per direction, for the Lounges that share a coach. Leave a pair empty to use the engine's default.
- **How coaches are booked:**
  - *Coach set-up before / clear-down after* (default 10 / 5 min): the coach is held for this time around every lesson. Two buffers may overlap (DI-11).
  - *Coaching (add-on)*: one Product for every Lounge, 5 min to 4 h in 5-minute steps. It is booked for the exact time of a ride already booked.
  - *Coached ride*: one Product per Lounge and length, for example "Coached ride 30 min – Zurich City". It needs 1 × any coach (with the coach's set-up and clear-down) plus 1 × any rig of that Lounge. It has network scope, so a coach who also works elsewhere can be linked to it; it can only be booked at its own Lounge because only that Lounge's rigs qualify.
  - You can change the length, disable it, or delete it (refused if it has bookings).
- **Bring up to date:** a banner offers this when something changed outside the tab. It keeps the Coaches group, the Lounge's Rigs group (shared with Manage Rooms), the links, and the coach set-up and clear-down on every coached ride in step.

## Coach Booking (BookingEngine) — `#/bookingengine-coach-booking`

- **Coached ride:** pick the Lounge, the coached ride, the day and a coach (or *any coach*).
  - The start times come from the engine.
  - For a named coach, the list only shows the times that coach is free.
  - One booking holds the coach and a rig together; with a named coach it sends `resources: {Coaches group: coach}`.
- **Coach add-on to a booked ride:** the tab lists the rides booked at the Lounge that day. Pick one and the tab shows the coaches free for exactly that ride, set-up and clear-down included.
  - The coach booking joins the ride's booking group, so cancelling the ride's group cancels the coach too. Cancelling the add-on alone keeps the ride.
  - A ride still on hold in a cart is shown but cannot take a coach until checkout.
- **Coach diary:** every coach's lessons that day at **every** Lounge, with the time they are held.
  - A lesson at another Lounge is marked "plus travel".
  - Each lesson at this Lounge has a Cancel button. For a coached ride it cancels the coach and the rig; for an add-on, the coach only.
- The engine stores no customer identity (DI-5): only an optional customer reference.

## Engine fix found while testing

Switching a Product from `restricted` to `network` answered **500** when a Resource offered the Product, and the new scope was committed anyway. There were two causes:

- The trigger `trg_product_lounge_in_use` refused to remove entitlement rows even for a network Product.
- The scope change and the removal were two separate commits.

The fix:

- `db/01-schema.sql`: the trigger applies to restricted Products only. It is now `CREATE OR ALTER`, so a re-run applies it.
- `db/99-verify.sql`: new test V10a.
- `ProductsController.cs`: the scope change and the removal now run in one transaction.
- The dossier is updated: `05` FR-6d and `18` §V10a.

## Tested

Against a real BookingEngine on SQL Server 2022, from an empty database, in a headless browser. The setup was Zurich City (4 rigs) and Zurich Airport (3 rigs), with 60 minutes of travel each way.

**Manage Coaches:**

1. Created Anna (City) and Ben (City + Airport). Set Ben's hours to City 09:00–13:00 and Airport 14:00–22:00.
2. Set Airport on Monday to open at 13:30. The engine refused it (only 30 min after City closes, with 60 min of travel), and the old hours were kept.
3. Created the add-on and three coached rides, then changed the coach buffers to 15 / 10. Every product followed and there was no drift.

**Coach Booking:**

1. Coached ride at City with any coach: 49 start times. With Ben only: 09:15 to 12:15.
2. Booked Ben 11:00 (Ben + a rig). Ben's times then skipped 10:30–11:30 but kept 10:15 and 11:45, because their buffers only overlap his buffers.
3. At the Airport, Ben's first start is 14:15.
4. Added Ben as coach to a 12:00 ride. He joined the ride's group, which then had 2 members.
5. The ride on hold could not be picked.
6. Cancelled the add-on: the ride stayed. Cancelled the coached ride: the coach and the rig were released.

## Files

```
frontend/src/pages/BookingEngineCoachesManagerPage.jsx   new
frontend/src/pages/BookingEngineCoachBookingPage.jsx     new
frontend/src/AppRoot.jsx                                 imports, two tab entries, two routes
backend/wwwroot/index.html, assets/index-D-MQQKC0.js     rebuilt
```

## Coach hours: the Lounge's hours or the coach's own (DI-12, later on 2026-09-25)

The request: *"the coach can be synched to the opening hours of a lounge or it can have his own schedule independent of the lounge opening. To be able to book a coach at a certain lounge, we must be sure that the coach and the lounge is open."* You chose personal hours.

- **The engine has no Lounge opening hours.** A Lounge's rigs carry them; the tab reads "the Lounge's hours" as the pattern most of its rigs share.
- **Each coach has one of two hours settings:**
  - **The Lounge's hours:** at every Lounge the coach works at, that Lounge's hours. They are kept in step: when the rigs' hours change, a banner offers "Bring up to date".
  - **Own hours:** one weekly pattern, written at every Lounge the coach works at.
- **Hours at two Lounges may overlap.** The coach is available at either, and the first booking decides where they are; the engine keeps their bookings a travel time apart. RS6 is retired in the engine and in the dossier (DI-12).
- **Coach and Lounge open.** A coach is always booked with a rig of the Lounge (coached ride) or on a ride booked there (add-on), so the Lounge must be open too. Where own hours go beyond a Lounge's hours, the tab says the coach is bookable there only while the Lounge is open.
- **Editor:** the per-Lounge hour editors are replaced by one "Hours" choice, saved with the coach. The create form offers the same choice.
- **Fix:** the Coach Booking page asked for a whole day of 5-minute add-on slots in one page of 100, so a named coach showed no times after about 17:30. It now asks for up to 500 per page, and only around the ride for an add-on.

**Tested** against a real engine without RS6:

1. Ben (Lounge's hours, City + Airport) got 09:00–22:00 at both Lounges; the overlap was accepted.
2. Carla (own hours, Mon–Fri 08:00–20:00) got the same hours at both Lounges, with the "outside the Lounge's hours" note.
3. When the Airport rigs changed to 10:00–21:00, Ben followed after "Bring up to date"; Carla did not change.
4. **Coach Booking at City:** Carla's first coached ride is 09:00, because the Lounge opens at 09:00 and her set-up at 08:50 is inside her own hours. Ben's first is 09:15.
5. **Cross-Lounge:** after Ben's 10:00–10:30 City lesson (held until 10:35), his first Airport start is 11:45 (10:35 + 60 min travel, on a 15-minute grid).
