# BookingEngine ticket-booking tab — how to apply this

A port of the **Hapio Ticket Booking** tab in `ngcp-structure-simulator` onto **BookingEngine**,
Racing Unleashed's own engine. The Hapio tab is untouched: both run side by side, so the two engines
can be compared on the same Lounge and Product during the migration.

Extract over `ngcp-structure-simulator/` — every path below is relative to that folder.

## New files (3)

```
frontend/src/pages/BookingEngineTicketBookingPage.jsx     the tab itself
frontend/src/lib/bookingEngineBooking.js                  its availability helpers
frontend/src/components/BookingEngineConnectionPanel.jsx  base URL + token
```

## Modified files (5)

```
backend/Program.cs            + /api/bookingengine/proxy, its HttpClient,
                                connection defaults, BookingEngineProxyRequest
frontend/src/api.js           + bookingEngineCall
frontend/src/AppRoot.jsx      + import, state, call context, connection panel,
                                status line, tab entry, route
frontend/src/lib/cart.js      + per-line-item engine tag  (see "The one non-obvious change")
frontend/src/lib/useCart.js   + release each hold through its own engine
```

Each modified file is the **complete current file** with the change already applied, taken from your
working copy as of 16 September 2026. If you have edited any of them since, diff rather than
overwrite.

## Also required: the engine itself

This tab calls `GET /products/{product}/availability-days`, which **did not exist** in BookingEngine
until now — it is the endpoint HapioEngine gained on 2026-08-31 for the calendar month view, and
Hapio never had it. It is in the BookingEngine zip delivered alongside this one, together with the
`availability_days_max_days` setting (`db/03-seed-settings.sql`) and updates to `04` and `07` in the
spec folder. Deploy that build, or this tab's calendar will 404 on every month change.

## Configuring it

"Connection settings" at the top of the app now has a **BookingEngine connection** panel next to the
Hapio one. Two fields:

- **Base URL** — must include the `/v1`, e.g. `http://10.105.0.4:5080/v1`. This is the same trap the
  Hapio base URL hit on 2026-08-25: without it, every call goes to `/lounges` instead of
  `/v1/lounges` and 404s.
- **API token** — a row in BookingEngine's `dbo.api_tokens`. `db/03-seed-settings.sql` has the
  recipe. It needs at least `lounge:view`, `product:view`, `resource:view`, `resource_product:view`,
  `bookable_slot:view`, `booking:create`, `booking:view`, `booking:delete`.

"Test connection" calls `GET /lounges?per_page=1` rather than `/health`. That is deliberate:
BookingEngine's `/health` needs no token at all, so it would report a healthy connection for a wrong
or revoked one.

---

## What actually changed in the port

**Vocabulary.** `/locations` → `/lounges`, `/services` → `/products`, the `location=` query parameter
→ `lounge=`, and the booking body's `service_id`/`location_id` → `product_id`/`lounge_id`.

**Slot `resources`.** Hapio returned bare id strings; BookingEngine returns `{id, name}` objects.
Mapped back to ids in `bookingEngineBooking.js`, so every "how many are free" check on the page is
unchanged.

**Connection test.** `GET /project` does not exist in BookingEngine — see above.

### The one non-obvious change

`lib/cart.js` and `lib/useCart.js` are modified, which the phrase "same code, different base URL"
would not lead you to expect. Here is why, because it is worth knowing about rather than discovering:

`useCart` is mounted **once** in `AppRoot.jsx` and holds a single `hapioCallCtx`. When a cart hold
expires, it releases the hold by `DELETE`ing the booking ids on each line item — through that one
context. Feed the same cart from a second engine and every BookingEngine hold gets deleted **against
Hapio**, returns 404, and the Resource stays blocked until somebody cancels it by hand. That is the
exact opposite of what cart expiry is for.

So each cart line item now records which engine its bookings live in:

- `cart.js` writes `ngcp_booking_engine` into the line-item metadata and reads it back, **defaulting
  to `'hapio'` when absent** — so every cart line written before today behaves exactly as it did.
- `useCart.js` takes a `bookingEngineCallCtx` alongside `hapioCallCtx` and picks the right one per
  line item.
- The new page passes `engine: 'bookingengine'` to `onAddToCart`.

A cart can legitimately hold lines from both engines at once while the migration runs, which is why
the tag is per line item rather than per cart.

### What deliberately did *not* change

**The tcPOS Location link ledger.** Still `ngcp_location_hapio_link`, still keyed by
`hapio_location_id`. `db/90-migrate-from-hapioengine.sql` renames objects with `sp_rename`, which
**preserves every id** — a Lounge's id *is* the old Location's id, so the existing rows already point
at the right venue. Renaming the ledger would be churn.

**This is the assumption to re-check if you ever stand BookingEngine up from an empty database
instead.** In that case the ids differ and this lookup needs its own ledger. It is isolated in a
single named variable (`loungeLinks`, in the page) so that change stays contained.

**Booking groups.** BookingEngine has `POST /booking-groups`, an atomic all-or-nothing multi-Resource
create that Hapio lacked. It would be a genuine improvement over the current "N separate bookings,
sent one at a time, report how many succeeded" loop. Not taken here on purpose, so the two tabs stay
directly comparable — worth doing as a follow-up once the migration is done.

**Product filtering by Lounge.** BookingEngine knows which Lounges may offer which Product (`scope` +
entitlement, and `GET /lounges/{lounge}/products` answers it in one call). The pickers still show
every Product, exactly as the Hapio tab does. Also a good follow-up, also left alone so this port
changes nothing that is not listed here.

---

## What was verified

Not just written — run:

| Check | Result |
|---|---|
| `backend/Program.cs` compiles (.NET 10) | 0 errors; the 1 warning is pre-existing and unrelated |
| All 7 JS/JSX files parse (esbuild) | clean |
| Backend starts and serves `/api/bookingengine/proxy` | yes |
| Proxy → `GET /lounges?per_page=1` against a live BookingEngine | 200, correct envelope |
| Proxy → `GET /products/{id}/availability-days` for March 2027 | 31 days, 23 available, weekends closed |
| Proxy → `POST /bookings` with the page's exact body shape | 201, Booking created |
| Proxy → `DELETE /bookings/{id}` (the cart-release path) | 200, `is_canceled: true` |
| Path allow-list rejects a path outside it | 400 |

Not verified: the React rendering itself. The files parse and the props line up, but no browser has
opened this tab — that is your first click.
