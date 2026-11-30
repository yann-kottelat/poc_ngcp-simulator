# Ride Booking — the lounge list, and the slot panel that never stopped loading

Reported from the live tab: the **Lounge** picker read "No lounge readable" and section **2. The slot**
sat on "Loading…" forever. Two separate defects, both in `frontend/src/pages/OdooRideBookingPage.jsx`.

## 1. The lounge list was fetched unpaged, and its failure was swallowed

```js
fetchList(engineCallCtx, '/lounges')
  .catch(() => setLounges([]));
```

Two things wrong with that line.

**Unpaged.** Every other BookingEngine list in this app asks for `?per_page=100`
(`BookingEngineTicketBookingPage`, `OdooTicketBookingPage`, `RegionsManagerPage`); the connection panel
deliberately asks for `?per_page=1`. A bare `/lounges` takes whatever the deployment's default page
size is, which is not guaranteed to be large — and a silently truncated list is worse than a slow one.
Now `/lounges?per_page=100`, same as everywhere else. `/products` in the catalogue load got the same
treatment.

**Swallowed.** The `.catch` turned every failure — bad token, engine down, 502 from the connector —
into an empty array, which rendered exactly like an account that genuinely has no lounge. One dead-end
message, two completely different fixes behind it. The three states are now kept apart:

| state | picker says | panel says |
| --- | --- | --- |
| in flight | `Loading lounges…` | — |
| call failed | `Lounges unavailable` | ✘ the engine's own message, plus a **Retry** button |
| account empty | `No lounge exists yet` | where to create one, and why booking needs it |

The loader moved into a `loadLounges` `useCallback` so Retry has something to call.

## 2. `slots === null` was doing two jobs

`null` meant both "nothing has been asked for yet" and "in flight", and the render keyed its spinner
off it:

```jsx
{selectedLink && slots === null && <p className="hint">Loading…</p>}
```

With a ride picked but no lounge, `loadSlots` early-returns after `setSlots(null)` — so the panel said
"Loading…" for a request that was never going to be made. That is what the screenshot caught: it was
not slow, it was never loading at all.

There is now an explicit `slotsLoading` flag for the in-flight case, and the two waits are named:

- no ride → *"Pick a ride first."*
- ride but no lounge → *"Pick a lounge first — BookingEngine computes free slots per lounge, so there
  is nothing to ask for until one is chosen."*

The stale `slotStatus` is also cleared on the early return, so a previous day's "3 slots free" can't
linger under a panel that is showing nothing.

## Verification

`harness-ride.jsx` grew a `[lounges]` block driving the mock engine through all three states and
asserting, for each, what is actually on screen — including that a failure does **not** claim the
account is empty, that no `bookable-slots` request is made without a lounge, and that the slot panel
never says "Loading" while it is waiting for a lounge. The mock previously matched the path `/lounges`
exactly, which is why it stayed green through a bug a user could see: it now matches by prefix, so the
paging is asserted rather than assumed.

All four suites green (46 / 58 / 19 / 45), frontend bundle clean.

## Follow-up — what the visible error then revealed

With the failure on screen instead of swallowed, the cause showed up immediately in
`backend/api-calls.log`: **every** BookingEngine list endpoint was returning 500, including
`/lounges?per_page=1` (the connection panel's own test) and `/products?per_page=100`, each after ~7
seconds. Not a Ride Booking problem at all.

```
[BookingEngine] GET http://localhost:5099/v1/lounges?per_page=1
--- response (FAILED, status 500) ---
{"message":"An unexpected error occurred.","code":"internal_error"}
```

The engine's `BOOKING_DB_CONNECTION` points at `Server=10.105.0.4,1433` — the same host WOND failed to
reach in the same log (`A connection attempt failed ... (10.105.0.4:9191)`). The engine is up and
answering on localhost:5099; it simply cannot reach its database, so every request that touches SQL
times out and its global handler returns the deliberately blind 500 (NFR-20 — a 500 never leaks SQL or a
stack trace). Fix is on the network side, not in the code.

That blindness is exactly why `errorMessage` in `lib/bookingEngineBooking.js` now always appends the
status code — `An unexpected error occurred. (HTTP 500)` vs `... (HTTP 401)` is the difference between
"the engine is broken" and "this app's token is". It applies to every BookingEngine page, not just this
one.
