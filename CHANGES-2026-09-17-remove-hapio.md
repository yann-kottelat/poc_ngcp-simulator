# 2026-09-17 — the Hapio connector removed

Every booking path in this app now goes to **BookingEngine**, Racing Unleashed's own engine. This is
the complete project with that change applied — nothing to delete by hand, nothing to merge.

`node_modules/`, `backend/bin/`, `backend/obj/`, `backend/wwwroot/` and `frontend/dist/` are not in
the zip. Neither are `backend/ngcp-store.json`, `backend/ngcp-store.sqlite3` or
`backend/api-calls.log` — **your live connection settings and data stay exactly as they are.**

```
cd ngcp-structure-simulator\frontend
npm install
npm run build          # or: npx vite build
cd ..\backend
dotnet build --no-incremental
dotnet run
```

`--no-incremental` matters: a zip preserves each file's original timestamp, so a source file with
newer content can land older than your last `bin/` output and MSBuild will skip recompiling it. Every
file in this zip is stamped at packaging time, which avoids it, but the flag costs nothing.

---

## Gone

```
frontend/src/components/HapioConnectionPanel.jsx
frontend/src/pages/HapioTicketBookingPage.jsx                  (superseded by the BookingEngine tab)
frontend/src/pages/HapioBookingPage.jsx                        (already unrouted)
frontend/src/lib/hapioBooking.js
backend/Program.cs section 4                                   (/api/hapio/proxy, its HttpClient,
                                                                its allow-list, HapioProxyRequest)
api.js: hapioCall
```

## Renamed and retargeted

```
HapioResourcesManagerPage.jsx             -> BookingEngineResourcesManagerPage.jsx
HapioSchedulesManagerPage.jsx             -> BookingEngineSchedulesManagerPage.jsx
HapioResourceServiceLinksManagerPage.jsx  -> BookingEngineResourceProductLinksManagerPage.jsx
```

Their routes changed too — `#/manage/engine-resources`, `#/manage/engine-schedules`,
`#/manage/engine-resource-product-links`. **Old bookmarks land on a blank page.**

## The two APIs are nearly identical

Comparing every path this app called against BookingEngine's 21 routes:

| Called | BookingEngine | |
|---|---|---|
| `/resources`, `/resources/{id}` | same | identical |
| `/bookings`, `/bookings/{id}` | same | identical |
| `/resources/{id}/recurring-schedules` | same | identical |
| `/resources/{id}/recurring-schedules/{id}/schedule-blocks` | same | identical |
| `/resources/{id}/schedule-blocks` | same | identical |
| `/locations` | `/lounges` | renamed |
| `/services` | `/products` | renamed |
| `/services/{id}/resources` | `/products/{id}/resources` | renamed prefix |
| `/services/{id}/bookable-slots`, `/availability-days` | `/products/{id}/…` | renamed prefix |
| `/project` | — | **gone** |

Plus **three** other places the vocabulary changes, which is one more than it looks:

1. **Path segments** — the table above.
2. **Request body fields** — `location_id` → `lounge_id`, `service_id` → `product_id`.
3. **Query parameter names** — `?location=` → `?lounge=` on `bookable-slots` and
   `availability-days`. This one is easy to miss because it is neither a path nor a body, and a
   rewrite that only covers path literals sails straight past it. The symptom is a clean
   `422 {"lounge":["lounge is required."]}` from an otherwise perfect-looking URL.

And a bookable
slot's `resources` array holding `{id, name}` objects rather than bare id strings (mapped back to ids
in `lib/bookingEngineBooking.js`). So this was a retarget, not a rewrite.

## The one real behaviour change

**A Resource now belongs to a Lounge, and it is mandatory and immutable.** In Hapio a Resource
carried no venue at all — a flat list tied to a venue only through the schedules attached to it
later. BookingEngine makes the link explicit (`lounge_id`, `NOT NULL`, spec R3), because "which
Lounge is this rig at" is what NGCP filters on.

`BookingEngineResourcesManagerPage` therefore:

- has a **Lounge picker** in the create form and refuses to submit without one — the old body comes
  back `422 {"lounge_id":["lounge_id is required."]}`;
- shows a **Lounge column** in the list and on the detail panel, marked *fixed at creation*;
- **never sends `lounge_id` on update.** The engine refuses a change, and rightly: moving a rig
  between Lounges would silently relocate every Booking already made against it. Retire the Resource
  at the old Lounge and create one at the new one.

## Deliberately unchanged

`ngcp_location_hapio_link`, `hapio_location_id`, `hapio_service_id`, `ngcpUpsertArticleHapioLink`
and the stored `'hapio'` link-type key keep their names, as you chose. `90-migrate` renamed database
objects with `sp_rename`, which **preserves every id**, so those rows already point at the right
Lounges and Products. Renaming them would be a data migration, not a rename.

`Connections.hapio` also stays in `ngcp-store.json`. Nothing reads it. Drop it by hand when no older
build is in use.

**Cart lines booked before today** are tagged `'hapio'` and hold Hapio-era booking ids. Releasing
them through BookingEngine is *correct*, not a fallback — same ids, same rows. `useCart` no longer
branches on the tag; `cart.js` still reports it so a line's provenance is not rewritten by reading it.

## The startup self-test was kept

You asked for it in August — "I need you to use that route to actually test the connection … in the
program when I run it". It now calls `GET /lounges?per_page=1` against `Connections.bookingengine`:

```
BookingEngine connectivity: OK - GET /lounges returned 200. {"data":[{"id":"3974c47e-…
```

## A correction

I said several times that the base URL "must include the `/v1`". **That is wrong for BookingEngine.**
It applies the prefix with `app.UsePathBase("/v1")`, which routes a request whether or not the prefix
is present — I checked both directly, and `http://localhost:5099/lounges` and
`http://localhost:5099/v1/lounges` each return 200. Including `/v1` is what the spec documents and is
still the right thing to store, but a missing `/v1` was never the cause of anything. It was true of
Hapio, whose base URL genuinely had to carry it, and I carried the assumption across.

## What was verified

| Check | Result |
|---|---|
| `npx vite build` on the whole frontend | **succeeds** (resolves every import; only the pre-existing chunk-size warning) |
| `dotnet build` on the backend | 0 errors; 1 pre-existing unrelated warning |
| No file or component named Hapio* remains | confirmed |
| No live `hapioCall` / `hapioCallCtx` / `/api/hapio/proxy` reference | confirmed (only comments recording the removal) |
| `POST /api/hapio/proxy` | **404 — the route is gone** |
| `GET /lounges`, `/products`, `/resources` | 200 |
| `GET /resources/{id}/products` | 200 |
| `GET /resources/{id}/recurring-schedules`, `/schedule-blocks` | 200 |
| `GET /lounges/{id}`, `/products/{id}` | 200 |
| `POST /resources` without `lounge_id` (old body) | 422 `lounge_id is required` |
| `POST /resources` with `lounge_id` (what the page sends) | 201 |
| `PATCH /resources/{id}` without `lounge_id` (the edit form) | 200 |
| `POST …/recurring-schedules` with `location_id` (old body) | 422 |
| `POST …/recurring-schedules` with `lounge_id` (new body) | 201 |
| `POST …/schedule-blocks` with `lounge_id` | 201 |
| Startup self-test, configured / unconfigured | `OK - GET /lounges returned 200` / `SKIPPED` |

The Vite build is what caught two things an earlier parse-only check had missed: a missing
`BookingEngineConnectionPanel.jsx`, and `RegionFieldsEditor.jsx` still declaring `hapioCallCtx` while
`LocationsManagerPage` had already been switched to pass `engineCallCtx` — which would have silently
broken the Region time-zone sync. Both fixed.

**Not verified: any of it in a browser.** Everything builds and every call the pages make has been
exercised through the real proxy against a live engine, but nobody has clicked through. Start with
the Resource create form and its new Lounge picker.
