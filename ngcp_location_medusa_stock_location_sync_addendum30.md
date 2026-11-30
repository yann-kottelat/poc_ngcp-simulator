# Addendum 30 — Two Hapio booking tabs, on this codebase's real Hapio architecture (2026-08-25)

## Request
"then take this one as a base" — after "Take this zip as a base for the project. please add the 2
hapio booking tabs to it. only that."

## Why this base, and what changed from the earlier delivery
A separate working copy of this project (used earlier in this session, before this codebase was
supplied) had grown its own Hapio integration in a vacuum: a direct browser-to-Hapio `fetch()`
approach with no backend proxy, a standalone token field on the Hapio Booking tab itself, and no
location/article linkage. That approach never knew this codebase already existed and already has a
considerably more complete Hapio integration — a dedicated **Hapio connection panel** (the "4th
connection option," alongside tcPOS/Medusa/WOND), a backend **`/api/hapio/proxy`** exactly mirroring
the Medusa proxy, three Hapio manager pages (Manage Resource / Resource↔Service / Resource Schedule),
and a **Location↔Hapio link** plus **Article↔Hapio Service link**, both consolidated onto the same
tables as their Medusa counterparts. This addendum adds the two booking tabs **onto this real base**,
reusing all of that rather than rebuilding a second, disconnected Hapio integration next to it.

## What was built
Two new tabs, both under "Generic" navigation, right after the three Hapio manager pages:

- **Hapio Booking (Hapio)** (`#/hapio-booking`) — embeds Hapio's own pre-built
  `@hapio/hapio-booking-flow-react` widget (`npm install`ed into this codebase). Since the widget
  calls Hapio's API directly from the browser rather than through this app's backend, it's given the
  same `hapioBaseUrl`/`hapioToken` already held in AppRoot.jsx's lifted state (the same pair
  `HapioConnectionPanel.jsx` collects and tests) — there's no separate token field on this tab
  anymore, and nothing here reads or writes the NGCP connections ledger directly; "Connection
  settings" at the top of the page is the one place that credential lives.
- **Hapio Ticket Booking (Hapio)** (`#/hapio-ticket-booking`) — the hand-built flow requested earlier
  this session ("select the location, then the product [Hapio Service], then the date on the
  calendar... I will be able to choose to add more than 1 booking and then the timing appear based on
  the number of resource available"): pick a Location and Service, a ticket quantity, then a date;
  only time windows with at least that many free resources for that Service are shown; "Confirm"
  creates that many separate bookings in Hapio (one per resource, since Hapio's own booking API has no
  quantity field), reporting exactly how many of the N succeeded if not all of them do. This tab now
  goes through the **existing `hapioCallCtx`/`/api/hapio/proxy` path** — the same one every Hapio
  manager page in this app already uses — instead of calling Hapio directly from the browser.

Both tabs are wired into AppRoot.jsx exactly like the three existing Hapio manager pages: receiving
`hapioCallCtx`/`hapioConfigured` (or, for the widget tab, the raw `hapioBaseUrl`/`hapioToken`) as
props from the same lifted connection state, with no separate sign-in step and no new backend
endpoints — every Hapio request either tab makes (`/locations`, `/services`, `/services/:id/resources`,
`/services/:id/bookable-slots`, `/resources`, `/resources/:id`, `/bookings`) already falls inside
`/api/hapio/proxy`'s existing path allow-list.

## A couple of things worth flagging
- "Product" here means a Hapio Service directly — like the rest of this app's Hapio integration, this
  doesn't touch tcPOS/Kumo or Medusa, and doesn't use the Article↔Hapio Service link already in this
  codebase (that link is for matching a *ride Article* to a Service on the Articles page; these two
  tabs are a plain, direct Hapio booking flow, not routed through an Article at all).
- Every request shape used here (which endpoints are paginated vs. return a bare list, the exact
  timestamp format Hapio expects) came from reading the pre-built widget's own installed code rather
  than Hapio's public docs, which weren't reachable earlier in this session. `/locations`, `/services`
  and `/resources` are fetched with `?per_page=100` on the Ticket Booking tab, matching the same
  convention the three existing Hapio manager pages already use for their own list fetches.

## Verification
- `npm run build` — clean, before and after every fix below.
- Adversarial subagent review, focused specifically on the integration risk (reusing the existing
  proxy/connection state correctly, not duplicating it, and not regressing anything already built):
  independently re-verified every Hapio API-shape assumption directly against the installed widget's
  bundled source and against `backend/Program.cs`'s actual proxy handler and path allow-list, rather
  than trusting these two pages' own comments. Confirmed one real bug — the Hapio Booking tab's
  `<Flow key={...}>` remount, meant to give a clean widget whenever the Hapio connection changes, does
  force a fresh component instance but does NOT stop the widget's own internal storage (a fixed,
  connection-agnostic `localStorage` key, independent of this app's own connection state) from
  rehydrating the *previous* connection's selections or finished-booking screen into that fresh
  instance — so switching to a different Hapio project without also clicking "Start a new booking"
  could silently carry over stale, wrong-project data. Fixed by clearing that storage key ourselves the
  moment the connection actually changes, before the freshly-keyed widget instance gets a chance to
  read it back out.
- Everything else the review checked came back clean: no raw `fetch()` calls to Hapio anywhere outside
  the existing proxy path, every path built by the Ticket Booking tab stays inside the backend's
  allow-list, the paginated bookable-slots loop and the bare-array `/services/:id/resources` handling
  both match the widget's real behavior, the guard-token pattern correctly prevents a stale in-flight
  request from clobbering a newer one, and the bulk-resource local cache can never be read
  half-populated. AppRoot.jsx's wiring (imports, routes, full-width flag, props) was confirmed complete
  and consistent with how every other Hapio page here already receives its own props.

## Follow-up (same day) — stale availability after a booking made elsewhere, and a real API simplification
A live test surfaced two things worth recording:

- **Stale-looking availability.** Re-clicking a date that was already selected didn't re-check
  anything — `selectedDateKey` doesn't change when you click the date you're already on, so the effect
  that triggers a slot check never re-ran, silently leaving whatever was on screen (possibly from
  before a booking made through the other Hapio Booking tab, a different browser tab, or directly in
  Hapio) with no sign it might be out of date. Fixed: re-clicking the current date now forces a real,
  cache-bypassing recheck, and a new "↻ Refresh availability" button next to the time list does the
  same on demand.
- **A real API simplification, confirmed live.** Live testing also showed that `GET
  /services/:id/bookable-slots?from=...&to=...&location=...` — called *without* a `resource=` filter —
  already returns a `resources` array on every slot, listing exactly which resources are still free for
  that time window, correctly excluding whichever are already booked. This page had been asking Hapio
  once *per resource* and merging the results itself, on the (reasonable at the time, but incorrect)
  assumption from the pre-built widget's own source that no such combined answer existed. Rewritten to
  make one request for the whole day instead of one per resource — faster, simpler, and removes a
  theoretical edge case where two of those per-resource calls could disagree if a booking landed on
  Hapio's side between them. The "X/N resources checked" progress indicator is gone along with it,
  since there's only one request to wait on now.
- Second adversarial review, focused on both fixes: confirmed the same-date re-click and Refresh button
  correctly force a cache bypass without double-fetching; confirmed the rewritten single-request slot
  fetch reads the response shape correctly, no longer depends on the separate resource-association
  fetch finishing first (so picking a date immediately after a service works correctly either way), and
  that `serviceResources`/`resourcesLoading` are still used (for the "N resource(s) available in total"
  line only) rather than left as dead code. `npm run build` — clean, before and after.
