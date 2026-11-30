import { useEffect, useMemo, useRef, useState } from 'react';
import { ngcpListLocationHapioLinks, fetchKumoEntities } from '../api.js';
import {
  WEEKDAY_LABELS,
  formatForHapio,
  dateKey,
  dateKeyFromDate,
  errorMessage,
  fetchList,
  fetchAvailabilityDays,
  fetchAllBookableSlots,
  dayRangeForKey,
  mapAndSortSlots,
} from '../lib/hapioBooking.js';

// New tab, per explicit instruction: "Now I want to create a parallel page. I want first to
// select the location, then the product (Hapio Service), then the date on the calendar, the
// available timing will show. I will be able to choose to add more than 1 booking and then the
// timing appear based on the number of resource available. If the number of resource is lower than
// the number of tickets, the time window will not appear."
//
// This is a hand-built booking flow that goes through this app's existing `/api/hapio/proxy`
// backend — exactly like the three Hapio manager pages
// (HapioResourcesManagerPage.jsx etc.) already do, via the `hapioCallCtx`/`hapioConfigured` props
// lifted in AppRoot.jsx. Every request shape below — which endpoints exist, which are paginated/
// enveloped in `{data:[...], meta:{...}}` vs. returned as a bare array/object, and the exact
// `Y-m-d\THH:mm:ssP` timestamp format the API expects — was taken from reading the booking-flow
// widget's own installed, bundled source (the same calls it makes internally), since Hapio's public
// docs weren't reachable during earlier research building this page.
//
// Design choices worth flagging plainly (say if any of these don't match what you had in mind):
//  - "Product" = a Hapio Service directly, not a tcPOS Article — this page doesn't touch tcPOS/Kumo
//    or Medusa at all.
//  - Locations and Services are NOT filtered against each other — Hapio has no direct link between
//    them — so every Location and every Service is always selectable; whether a given combination
//    actually has any bookable time is only known once a date is picked.
//  - "The number of resource available" for a given time slot comes straight from that slot's own
//    `resources` array in Hapio's response to a single, *unfiltered* `GET /services/:id/bookable-
//    slots?from=...&to=...&location=...` call (no `resource=` param) — confirmed live, 2026-08-26,
//    against a real Hapio instance's response: each slot object carries its own `resources` array,
//    already excluding whichever resources are booked for that exact window (a slot with 2 of its 3
//    normally-free resources already booked showed up with `resources` holding only the 1 that was
//    still free). An earlier version of this page didn't know that field existed and instead asked
//    Hapio once *per resource* (passing `resource=<id>`) and merged the results itself — that was
//    unnecessary, slower (one request per resource instead of one for the whole day), and, in the
//    rare case bookings landed on Hapio's side between two of those per-resource calls, could in
//    theory disagree with itself; a slot is now shown once its own `resources.length` is at least the
//    requested ticket quantity, using exactly the ids Hapio itself already returns.
//  - "More than 1 booking" creates that many SEPARATE bookings in Hapio — one per resource, all at
//    the identical time — since Hapio's own Booking API has no quantity/multi-seat field (confirmed:
//    a booking is always exactly one resource + one service + one location + one time). These are
//    sent one at a time, not as a single all-or-nothing transaction (Hapio's API has no such thing
//    either), so the confirmation step always reports exactly how many of the N succeeded — see
//    handleConfirmBooking.
//  - `/locations`, `/services` and `/resources` are fetched with `?per_page=100`, matching the same
//    convention the three Hapio manager pages already use for their own list fetches, so an account
//    with more than Hapio's own (lower) default page size doesn't silently lose entries off a second
//    page.
//  - Added 2026-08-26, per explicit instruction: "in the hapio ticket booking, select the shop under
//    the location if there is more than one shop (in the flow). If there is only one shop under the
//    location -> autoselect the single shop. Then use the selected shop id for the booking flow." —
//    once a Hapio Location is picked (and the cart is configured — this only matters for the cart/WOND
//    checkout path, not the plain-Hapio-booking fallback), its linked tcPOS Location (via the existing
//    `ngcp_location_link` table's Hapio side, `ngcpListLocationHapioLinks`) is used to filter the
//    account's tcPOS Shops (`GET /api/erp/1.0/Shops`, fetched once via `proxyCall`/`fetchKumoEntities`
//    exactly like every other Kumo-backed page here) down to the ones under that Location. Zero
//    matches or more than one both block the "Add to cart" step until resolved (see the "1b. tcPOS
//    Shop" card below) — one match is auto-selected. The chosen Shop id is then passed straight
//    through to `onAddToCart` as `kumoShopId`; `useCart.js`'s `addTicket` no longer does any Shop
//    resolution or picking of its own (see Addendum 33/34) — it just uses whatever it's handed.
// Every Hapio availability helper this page used to declare here (WEEKDAY_LABELS, formatForHapio,
// dateKey/dateKeyFromDate, buildQuery, errorMessage, fetchList, fetchAvailabilityDays,
// fetchAllBookableSlots, dayRangeForKey, mapAndSortSlots) moved to lib/hapioBooking.js on 2026-09-15,
// unchanged, when the Odoo-fiscalized booking page (OdooTicketBookingPage.jsx) needed the identical
// plumbing. The reasoning behind each of them — Hapio's local-wall-clock-plus-offset timestamp format,
// the pagination envelope, why a slot's own `resources` array is taken as-is — now lives in that file's
// comments. This page's behaviour is unchanged by the move.

export default function HapioTicketBookingPage({ hapioCallCtx, hapioConfigured, onAddToCart, cartConfigured, proxyCall, kumoSignedIn }) {
  const [locations, setLocations] = useState([]);
  const [locationsLoading, setLocationsLoading] = useState(false);
  const [locationsError, setLocationsError] = useState('');
  const [services, setServices] = useState([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesError, setServicesError] = useState('');

  const [selectedLocationId, setSelectedLocationId] = useState('');
  const [selectedServiceId, setSelectedServiceId] = useState('');
  const [quantity, setQuantity] = useState(1);

  // --- tcPOS Shop under the selected Location — only relevant when the cart is configured (the
  // plain-Hapio-booking fallback below never touches tcPOS/WOND at all). See this file's own header
  // comment for the full design. `allKumoShops` is fetched once (like `allResourcesById` above) and
  // filtered client-side per Location, rather than re-fetched on every Location change. -----------
  const [locationHapioLinks, setLocationHapioLinks] = useState([]);
  const [allKumoShops, setAllKumoShops] = useState([]);
  const [kumoShopsLoading, setKumoShopsLoading] = useState(false);
  const [kumoShopsError, setKumoShopsError] = useState('');
  const [selectedShopId, setSelectedShopId] = useState('');

  // Every Resource in the account, fetched once and kept for lookup — see the "Locations + Services
  // + Resources" effect below for why this replaced N individual GET /resources/:id calls.
  const [allResourcesById, setAllResourcesById] = useState(new Map());
  const allResourcesByIdRef = useRef(new Map());
  useEffect(() => { allResourcesByIdRef.current = allResourcesById; }, [allResourcesById]);

  const [serviceResources, setServiceResources] = useState([]);
  const [resourcesLoading, setResourcesLoading] = useState(false);
  const [resourcesError, setResourcesError] = useState('');

  // REMOVED 2026-08-31 (was a per-(location,service,date) short-lived cache of the day's slot result):
  // per explicit instruction ("on every day change, do not use the cache, but request the current
  // state again"), every date selection now always hits Hapio fresh — see `loadDaySlots`/
  // `handleSelectDate` below. A booking made moments earlier elsewhere (the other Hapio Booking tab,
  // another browser tab, directly in Hapio) is now reflected the instant a date is picked, with no
  // "was this within the last 45s" caveat to reason about.

  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());
  const [monthAvailableDays, setMonthAvailableDays] = useState(new Set());
  const [monthLoading, setMonthLoading] = useState(false);
  const [monthError, setMonthError] = useState('');
  const monthFetchTokenRef = useRef(0);

  const [selectedDateKey, setSelectedDateKey] = useState('');
  const [rawSlots, setRawSlots] = useState([]); // [{ startsAt, endsAt, freeResourceIds: [] }]
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const slotsFetchTokenRef = useRef(0);

  const [selectedSlot, setSelectedSlot] = useState(null);
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [bookingInProgress, setBookingInProgress] = useState(false);
  const [bookingStatus, setBookingStatus] = useState({ text: '', cls: '' });

  // --- Locations + Services + Resources: three independent flat lists, all fetched once Hapio is
  // configured (same "Connection settings" state every other Hapio page here already uses), all in
  // parallel. Resources being fetched here too (not just locations/services) is a performance win:
  // this would otherwise mean one GET /resources/:id per resource EVERY time a Service is selected (a
  // service with, say, 15 resources meaning 15 extra round trips before you could even see
  // availability). Fetching the whole account's Resources once up front instead means the per-service
  // step below only ever has to resolve names from this local list, no network calls at all in the
  // common case. ---
  useEffect(() => {
    if (!hapioConfigured) return;
    setLocationsLoading(true);
    setLocationsError('');
    fetchList(hapioCallCtx, '/locations?per_page=100')
      .then((list) => setLocations(list))
      .catch((e) => setLocationsError(e.message))
      .finally(() => setLocationsLoading(false));
    setServicesLoading(true);
    setServicesError('');
    fetchList(hapioCallCtx, '/services?per_page=100')
      .then((list) => setServices(list))
      .catch((e) => setServicesError(e.message))
      .finally(() => setServicesLoading(false));
    fetchList(hapioCallCtx, '/resources?per_page=100')
      .then((list) => setAllResourcesById(new Map(list.map((r) => [String(r.id), r]))))
      .catch(() => { /* non-fatal — the per-service lookup below falls back to individual GETs */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hapioConfigured]);

  // --- tcPOS Shops + the Location↔Hapio link table, fetched once — only needed at all when the cart
  // is configured (see this file's header comment). Not gated on a Location being selected first,
  // same "fetch the whole account once, filter locally" reasoning as the Resources fetch above. ---
  useEffect(() => {
    if (!cartConfigured || !kumoSignedIn || typeof proxyCall !== 'function') return;
    setKumoShopsLoading(true);
    setKumoShopsError('');
    Promise.all([
      ngcpListLocationHapioLinks(),
      fetchKumoEntities(proxyCall, '/api/erp/1.0/Shops'),
    ])
      .then(([links, shopsResult]) => {
        setLocationHapioLinks(Array.isArray(links) ? links : []);
        // fetchKumoEntities/fetchAllPages returns a proxyCall-shaped `{ok, status, data}` result, NOT
        // a bare array (ShopsManagerPage.jsx's own loadItems reads it the same way, via
        // `shopResult.ok`/`shopResult.data`) — an earlier version of this effect treated the whole
        // result object as if it were the array itself (`Array.isArray(shops)` on the wrapper object
        // is always false), so every Shop lookup silently came back empty regardless of what actually
        // existed in Kumo. That's the exact bug behind a real live report: Location 3 (Manno) had two
        // real Shops, but this card still said "No Shop found" for it.
        if (!shopsResult.ok) {
          throw new Error(shopsResult.statusText || `Could not load tcPOS Shops (HTTP ${shopsResult.status}).`);
        }
        setAllKumoShops(Array.isArray(shopsResult.data) ? shopsResult.data : []);
      })
      .catch((e) => setKumoShopsError(e.message || 'Could not load tcPOS Shops.'))
      .finally(() => setKumoShopsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartConfigured, kumoSignedIn]);

  // The tcPOS Location linked to the currently-selected Hapio Location (via ngcp_location_link's
  // Hapio side) and the Shop(s) under it — recomputed locally from the two lists above, no extra
  // requests per Location change.
  const kumoLocationId = useMemo(() => {
    const link = locationHapioLinks.find((l) => String(l.hapio_location_id) === String(selectedLocationId));
    return link ? link.kumo_location_id : null;
  }, [locationHapioLinks, selectedLocationId]);

  const shopsForLocation = useMemo(() => {
    if (kumoLocationId == null) return [];
    return allKumoShops.filter((s) => String(s.LocationId) === String(kumoLocationId));
  }, [allKumoShops, kumoLocationId]);

  // "If there is only one shop under the location -> autoselect the single shop" — anything else (0
  // or >1) clears the selection and requires an explicit pick (or blocks with an error, for 0) via
  // the "1b. tcPOS Shop" card below.
  useEffect(() => {
    if (shopsForLocation.length === 1) {
      setSelectedShopId(String(shopsForLocation[0].Id));
    } else {
      setSelectedShopId('');
    }
  }, [shopsForLocation]);

  function resetDownstreamOfServiceOrLocation() {
    setSelectedDateKey('');
    setRawSlots([]);
    setSelectedSlot(null);
    setMonthAvailableDays(new Set());
    setBookingStatus({ text: '', cls: '' });
  }

  function handleSelectLocation(id) {
    setSelectedLocationId(id);
    setSelectedShopId(''); // re-resolved by the effect above once shopsForLocation recomputes
    resetDownstreamOfServiceOrLocation();
  }

  function handleSelectService(id) {
    setSelectedServiceId(id);
    setServiceResources([]);
    setResourcesError('');
    resetDownstreamOfServiceOrLocation();
  }

  // --- Resources attached to the selected Service (the Resource<->Service join) — needed both to
  // show "how many resources exist at all" and to know which resource ids to check per time slot. ---
  useEffect(() => {
    if (!hapioConfigured || !selectedServiceId) return;
    let cancelled = false;
    setResourcesLoading(true);
    setResourcesError('');
    (async () => {
      try {
        // Bare array, no {data:[...]} envelope — confirmed from the booking-flow widget's own
        // bundled source; this join-listing endpoint isn't paginated like the flat entity lists are.
        const result = await hapioCallCtx('GET', `/services/${selectedServiceId}/resources`);
        if (!result.ok) throw new Error(errorMessage(result));
        const assocs = Array.isArray(result.data) ? result.data : [];
        // Resolve each association's name from the bulk /resources fetch made on mount (see that
        // effect's comment) instead of one individual GET /resources/:id per resource — only falls
        // back to an individual GET for a resource that bulk list didn't have (rare: either it
        // genuinely raced ahead of that fetch, or the account has enough resources to spill onto a
        // second page that fetch's per_page=100 doesn't cover).
        const resources = await Promise.all(assocs.map(async (a) => {
          const cached = allResourcesByIdRef.current.get(String(a.resource_id));
          if (cached) return cached;
          const r = await hapioCallCtx('GET', `/resources/${a.resource_id}`);
          return r.ok && r.data ? r.data : { id: a.resource_id, name: `Id ${a.resource_id}` };
        }));
        if (!cancelled) setServiceResources(resources);
      } catch (e) {
        if (!cancelled) setResourcesError(e.message);
      } finally {
        if (!cancelled) setResourcesLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hapioConfigured, selectedServiceId]);

  // --- Calendar month view: which days have ANY bookable slot at all (any resource) — just for the
  // day-grid's highlighting. The real per-quantity filtering only happens once a day is picked.
  //
  // REVISED 2026-08-31: now calls the Custom Hapio Engine's `/services/:id/availability-days` directly
  // instead of fetching every slot in the month (`fetchAllBookableSlots`) and bucketing start times by
  // calendar day here — see that function's own comment above for the full reasoning. `from`/`to` still
  // span local midnight-to-midnight for the visible month, same as before; the endpoint's own "a `to` on
  // the next local midnight excludes that day" note doesn't apply here since this sends the LAST day's
  // own 23:59:59, not the following month's day-1 midnight, so the last day of the month was never at
  // risk of being cut off. Reads `d.date` (already a plain "YYYY-MM-DD" string) directly into the Set —
  // deliberately NOT round-tripped through `new Date(d.date)` first, since a bare date-only string parses
  // as UTC midnight and re-reading it with local getters can land on the WRONG calendar day in a
  // negative-UTC-offset timezone (exactly the class of bug this endpoint's own day-bucketing was built to
  // avoid) — the old slot-based version was safe from this because `s.starts_at` always carried a real
  // UTC-offset suffix (see formatForHapio), but this response's `date` field is offset-free by design. ---
  useEffect(() => {
    // Bump the guard token even on the early-return path — otherwise a request already in flight
    // from a since-abandoned selection could still pass the "am I the newest?" check later, since
    // nothing here would have moved the goalposts.
    const myToken = ++monthFetchTokenRef.current;
    if (!hapioConfigured || !selectedLocationId || !selectedServiceId) {
      setMonthAvailableDays(new Set());
      return;
    }
    setMonthLoading(true);
    setMonthError('');
    const from = formatForHapio(new Date(viewYear, viewMonth, 1, 0, 0, 0));
    const to = formatForHapio(new Date(viewYear, viewMonth + 1, 0, 23, 59, 59));
    fetchAvailabilityDays(hapioCallCtx, selectedServiceId, { from, to, location: selectedLocationId })
      .then((days) => {
        if (myToken !== monthFetchTokenRef.current) return; // a newer request has since started
        const available = new Set(days.filter((d) => d && d.available).map((d) => d.date));
        setMonthAvailableDays(available);
      })
      .catch((e) => {
        if (myToken !== monthFetchTokenRef.current) return;
        setMonthError(e.message);
      })
      .finally(() => {
        if (myToken === monthFetchTokenRef.current) setMonthLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hapioConfigured, selectedLocationId, selectedServiceId, viewYear, viewMonth]);

  // --- The actual per-day slot fetch everything above was leading up to. Also called directly (not
  // just from the effect below) right after a booking, and from "Refresh availability"/re-selecting
  // the current date.
  //
  // ONE request (well — one paginated *series* of requests, via fetchAllBookableSlots) for the whole
  // day: `GET /services/:id/bookable-slots?from=...&to=...&location=...`, deliberately with NO
  // `resource=` filter. Each slot Hapio returns already carries its own `resources` array — exactly
  // which resources are still free for that specific time window, live-accounting for bookings that
  // already exist — so there's nothing left for this app to compute or merge itself; `freeResourceIds`
  // is just that array, taken as-is.
  //
  // REVISED 2026-08-31 — per explicit instruction ("on every day change, do not use the cache, but
  // request the current state again"): this used to check a short-lived cache first and only skip it on
  // request (`forceRefresh`). That cache is gone entirely now — every call, from every caller, always
  // hits Hapio fresh. No more "is this within the last 45s" judgment call for the operator to reason
  // about, at the cost of one real request per date click (Hapio's own bookable-slots call is already
  // itself the live source of truth server-side, so this trades a little latency for zero staleness). ---
  function loadDaySlots() {
    // Bump the guard token even on the early-return path — see the identical comment on the month-
    // availability effect above for why.
    const myToken = ++slotsFetchTokenRef.current;
    if (!hapioConfigured || !selectedLocationId || !selectedServiceId || !selectedDateKey) {
      setRawSlots([]);
      return;
    }
    setSlotsLoading(true);
    setSlotsError('');
    setRawSlots([]); // clear the previous date's results while this one loads, rather than leaving
                      // them on screen looking like they still apply
    const { from, to } = dayRangeForKey(selectedDateKey);

    fetchAllBookableSlots(hapioCallCtx, selectedServiceId, { from, to, location: selectedLocationId })
      .then((slots) => {
        if (myToken !== slotsFetchTokenRef.current) return; // a newer request has since started
        setRawSlots(mapAndSortSlots(slots));
        setSlotsError('');
      })
      .catch((e) => {
        if (myToken !== slotsFetchTokenRef.current) return;
        setSlotsError(e.message);
      })
      .finally(() => {
        if (myToken !== slotsFetchTokenRef.current) return;
        setSlotsLoading(false);
      });
  }

  useEffect(() => {
    loadDaySlots();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hapioConfigured, selectedLocationId, selectedServiceId, selectedDateKey]);

  // If quantity goes up (or a refresh shrinks a slot's free-resource count) past what the
  // currently-selected slot can actually offer, drop the selection rather than silently keep it.
  useEffect(() => {
    if (selectedSlot && selectedSlot.freeResourceIds.length < quantity) {
      setSelectedSlot(null);
    }
  }, [quantity, selectedSlot]);

  const filteredSlots = useMemo(
    () => rawSlots.filter((s) => s.freeResourceIds.length >= quantity),
    [rawSlots, quantity]
  );

  function handleSelectDate(key) {
    const reselectingSameDate = key === selectedDateKey;
    setSelectedDateKey(key);
    setSelectedSlot(null);
    setBookingStatus({ text: '', cls: '' });
    // Picking a genuinely different date changes `selectedDateKey`, which the effect below already
    // reacts to. Clicking the date that's ALREADY selected doesn't change that value at all, so that
    // effect would never re-run on its own — call `loadDaySlots` directly in that one case (it's always
    // a fresh fetch now, no cache to bypass — see that function's own comment).
    if (reselectingSameDate) loadDaySlots();
  }

  // "Confirm" now means "add to cart" rather than a final booking, per explicit instruction (2026-08-26):
  // "At the end of the hapio ticket booking, I would like to add the ticket in a Medusa cart... The slot
  // will be set as temporary as soon as it is moving to the cart." Each resource still gets a real Hapio
  // booking (there is still no Hapio concept of "temporary" — see lib/cart.js's header comment for why
  // that's the deliberate, invented meaning of "temporary" this app uses), tagged `ngcp_cart_hold: 'true'`
  // in its own metadata for traceability; what changed is what happens right after: instead of a final
  // "booked" screen, the successfully-created booking ids are handed to the cart sidebar (onAddToCart,
  // from AppRoot's useCart hook) to start/restart its 1-minute countdown. If THAT step fails (e.g. this
  // Service isn't matched to a tcPOS Article yet, or the Medusa cart couldn't be reached), the just-
  // created Hapio bookings are rolled back (deleted) here — best-effort — rather than leaving them as
  // real, untracked, un-timed holds that nothing would ever release; if even the rollback delete fails,
  // this says so plainly (matching the existing partial-failure honesty pattern below) rather than
  // pretending everything is fine.
  async function handleConfirmBooking() {
    if (bookingInProgress || !selectedSlot) return;
    if (!customerName.trim() || !customerEmail.trim() || !customerPhone.trim()) {
      setBookingStatus({ text: '✘ Fill in name, email and phone first.', cls: 'err' });
      return;
    }
    // Checked here too (not just via the button's own `disabled`) so this can't be raced past — the
    // cart step below needs a Shop id and would otherwise fail only AFTER real Hapio bookings already
    // exist, requiring a rollback for something this can catch up front instead.
    if (cartConfigured && !selectedShopId) {
      setBookingStatus({ text: '✘ Select a tcPOS Shop for this location first (see step 1b above).', cls: 'err' });
      return;
    }
    setBookingInProgress(true);
    setBookingStatus({ text: 'Confirming this time is still available…', cls: '' });

    // Fresh recheck right before creating any booking — per explicit instruction ("Validate the
    // availability for a selected slot before putting it in the cart"). `selectedSlot` can be stale by
    // now (the customer may have spent real time filling in name/email/phone since picking it, or
    // another booking — this tab, another tab, another customer entirely — could have landed on it
    // since it was last fetched). Re-fetches this exact day fresh (same helpers `loadDaySlots` itself
    // uses — `dayRangeForKey`/`mapAndSortSlots`/`fetchAllBookableSlots` — so this can never compute a
    // different window or shape than what the on-screen list itself would show) and matches the slot by
    // its exact start/end, rather than trusting the possibly-stale `freeResourceIds` already in state.
    let freshFreeResourceIds;
    try {
      const { from, to } = dayRangeForKey(selectedDateKey);
      const freshRaw = await fetchAllBookableSlots(hapioCallCtx, selectedServiceId, { from, to, location: selectedLocationId });
      const freshSlots = mapAndSortSlots(freshRaw);
      const freshMatch = freshSlots.find((s) => s.startsAt === selectedSlot.startsAt && s.endsAt === selectedSlot.endsAt);
      freshFreeResourceIds = freshMatch ? freshMatch.freeResourceIds : [];
    } catch (e) {
      setBookingStatus({ text: `✘ Could not confirm this time is still available (${e.message}) — try again.`, cls: 'err' });
      setBookingInProgress(false);
      return;
    }
    if (freshFreeResourceIds.length < quantity) {
      // The on-screen slot is stale — someone else (or another tab/device) took some or all of it since
      // it was last fetched. Refuse to even attempt bookings against a count already known to be wrong,
      // rather than let the loop below discover it one partial failure at a time.
      setSelectedSlot(null);
      setBookingStatus({
        text: freshFreeResourceIds.length === 0
          ? '✘ This time is no longer available — it was just taken. Pick another time below.'
          : `✘ Only ${freshFreeResourceIds.length} of the ${quantity} requested spot(s) are still free for this time — pick another time, or lower the quantity.`,
        cls: 'err',
      });
      loadDaySlots();
      setBookingInProgress(false);
      return;
    }

    // Validated. Block these resources for this slot IMMEDIATELY — no further awaits/delays between
    // the check above and the real Hapio bookings below — per explicit instruction ("after reaching the
    // cart, immediately block the slot / number of ticket"): these bookings ARE the block (Hapio itself
    // excludes a booked resource from bookable-slots the instant the booking exists), created here
    // before the cart step even runs, so the hold is already real by the time onAddToCart is reached
    // below — never deferred until after.
    setBookingStatus({ text: `Booking ${quantity} ticket(s)…`, cls: '' });
    const resourceIdsToUse = freshFreeResourceIds.slice(0, quantity);
    const results = [];
    for (const resourceId of resourceIdsToUse) {
      try {
        const result = await hapioCallCtx('POST', '/bookings', {
          resource_id: resourceId,
          service_id: selectedServiceId,
          location_id: selectedLocationId,
          starts_at: selectedSlot.startsAt,
          ends_at: selectedSlot.endsAt,
          metadata: {
            name: customerName.trim(), email: customerEmail.trim(), phone: customerPhone.trim(),
            ngcp_cart_hold: 'true',
          },
        });
        if (result.ok && (!result.data || result.data.success !== false)) {
          // Fixed 2026-08-26 (live-testing follow-up): every OTHER single-entity read of a Hapio POST
          // response in this app (HapioResourcesManagerPage.jsx, HapioSchedulesManagerPage.jsx,
          // HapioConnectionPanel.jsx, ...) falls back to the bare `result.data` when it isn't
          // double-nested under `data.data` — this one didn't, so a Hapio deployment/version that
          // returns the created booking un-enveloped (`{id: ...}` instead of `{data: {id: ...}}`)
          // silently produced `bookingId: undefined` for every booking, even though `ok: true` still
          // reported it as a success. That undefined then got dropped by bookingIds' own
          // `.filter(Boolean)` below, so `onAddToCart` was called with an EMPTY `hapioBookingIds` —
          // confirmed live (an Activity-log entry showed `"ngcp_hapio_booking_ids":""` on the Medusa
          // line-item add). That silently breaks the whole point of tracking it: the cart's countdown
          // expiry has nothing to delete, so a released hold would never actually free the Hapio
          // booking back to availability. Same defensive fallback as everywhere else now.
          const bookingId = result.data?.data?.id ?? result.data?.id;
          results.push({ resourceId, ok: true, bookingId });
        } else {
          results.push({ resourceId, ok: false, error: errorMessage(result) });
        }
      } catch (e) {
        results.push({ resourceId, ok: false, error: e.message });
      }
    }
    const succeededResults = results.filter((r) => r.ok);
    const succeeded = succeededResults.length;
    const failedResults = results.filter((r) => !r.ok);
    const bookingIds = succeededResults.map((r) => r.bookingId).filter(Boolean);

    if (succeeded === 0) {
      // Total failure — the selected resources may or may not still be genuinely free (the failure
      // could be "no longer available" just as easily as a transient network error), so don't leave a
      // possibly-stale selection sitting there either; force a fresh look either way.
      setSelectedSlot(null);
      setBookingStatus({ text: `✘ Booking failed: ${failedResults.map((r) => r.error).join('; ')} — pick a time again below to retry.`, cls: 'err' });
      loadDaySlots();
      setBookingInProgress(false);
      return;
    }

    // At least one real Hapio booking now exists. Drop the selection either way (partial or full
    // success both make `selectedSlot.freeResourceIds` stale) before trying the cart-add step.
    setSelectedSlot(null);

    if (!cartConfigured || typeof onAddToCart !== 'function') {
      // No cart configured (see the "⚠" notice above the Confirm button) — fall back to the original
      // behavior: the Hapio booking(s) themselves ARE the final result, no cart/countdown/WOND involved.
      const failedNote = failedResults.length ? ` (${failedResults.length} failed: ${failedResults.map((r) => r.error).join('; ')})` : '';
      setBookingStatus({ text: `✔ Booked ${succeeded} of ${resourceIdsToUse.length} ticket(s) directly in Hapio (no cart configured).${failedNote}`, cls: succeeded === resourceIdsToUse.length ? 'ok' : 'warn' });
      setCustomerName('');
      setCustomerEmail('');
      setCustomerPhone('');
      loadDaySlots();
      setBookingInProgress(false);
      return;
    }

    setBookingStatus({ text: 'Adding to cart…', cls: '' });
    // onAddToCart (useCart.js's addTicket) already catches everything internally and always resolves
    // to { ok, error } — this try/catch is defense-in-depth only, so a truly unexpected throw here
    // still falls through to the rollback branch below instead of leaving bookingInProgress stuck and
    // these just-created Hapio bookings silently untracked.
    let cartOutcome;
    try {
      cartOutcome = await onAddToCart({
        hapioLocationId: selectedLocationId, hapioServiceId: selectedServiceId, quantity: succeeded,
        hapioBookingIds: bookingIds, startsAt: selectedSlot.startsAt, endsAt: selectedSlot.endsAt,
        kumoShopId: selectedShopId,
      });
    } catch (e) {
      cartOutcome = { ok: false, error: e.message || 'Unexpected error adding to cart.' };
    }

    if (cartOutcome.ok) {
      const failedNote = failedResults.length
        ? ` (${failedResults.length} of the ${resourceIdsToUse.length} requested ticket(s) could not be booked at all: ${failedResults.map((r) => r.error).join('; ')} — try the rest again with a new selection.)`
        : '';
      setBookingStatus({ text: `✔ Added ${succeeded} ticket(s) to your cart — see the cart on the right, you have 1 minute to check out.${failedNote}`, cls: 'ok' });
      setCustomerName('');
      setCustomerEmail('');
      setCustomerPhone('');
    } else {
      // The cart-add failed — roll back the just-created Hapio bookings rather than leave them as
      // real, un-timed holds nothing will ever release.
      const rollbackFailures = [];
      for (const bookingId of bookingIds) {
        try {
          const del = await hapioCallCtx('DELETE', `/bookings/${bookingId}`);
          if (!del.ok) rollbackFailures.push(bookingId);
        } catch {
          rollbackFailures.push(bookingId);
        }
      }
      if (rollbackFailures.length === 0) {
        setBookingStatus({ text: `✘ Could not add to cart (${cartOutcome.error}) — the ${succeeded} booking(s) just made were rolled back, nothing is held. Pick a time again to retry.`, cls: 'err' });
      } else {
        setBookingStatus({
          text: `✘ Could not add to cart (${cartOutcome.error}) — and ${rollbackFailures.length} of the ${succeeded} booking(s) just made could NOT be rolled back (ids: ${rollbackFailures.join(', ')}). These are real bookings in Hapio — cancel them there if you need to undo them.`,
          cls: 'err',
        });
      }
    }
    loadDaySlots(); // the server-side picture changed either way — refetch fresh
    setBookingInProgress(false);
  }

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const todayK = dateKeyFromDate(new Date());
  const calendarCells = [];
  for (let i = 0; i < firstWeekday; i++) calendarCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) calendarCells.push(d);

  return (
    <div className="page">
      <div className="card">
        <h2>Hapio ticket booking</h2>
        <p className="desc">
          A hand-built booking flow against Hapio's own API (via this app's <code>/api/hapio/proxy</code>{' '}
          backend, same as the Hapio manager pages) — pick a Location, then a Service, then a date; the
          number of tickets you ask for only shows time windows with at least that many resources still
          free. Uses the same Hapio connection configured in "Connection settings" at the top of the page.
        </p>
        {!hapioConfigured && (
          <div className="status-line err">✘ Hapio isn't configured yet — enter a base URL and API token in "Connection settings" at the top of the page.</div>
        )}
      </div>

      {hapioConfigured && (
        <>
          <div className="card">
            <h2>1. Location &amp; service</h2>
            <div className="conn-grid">
              <div style={{ flex: '1 1 240px' }}>
                <label>Location</label>
                <select value={selectedLocationId} onChange={(e) => handleSelectLocation(e.target.value)}>
                  <option value="">{locationsLoading ? 'Loading…' : '— Select a location —'}</option>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name || `Id ${l.id}`}</option>)}
                </select>
                {locationsError && <div className="status-line err">✘ {locationsError}</div>}
              </div>
              <div style={{ flex: '1 1 240px' }}>
                <label>Service</label>
                <select value={selectedServiceId} onChange={(e) => handleSelectService(e.target.value)}>
                  <option value="">{servicesLoading ? 'Loading…' : '— Select a service —'}</option>
                  {services.map((s) => <option key={s.id} value={s.id}>{s.name || `Id ${s.id}`}</option>)}
                </select>
                {servicesError && <div className="status-line err">✘ {servicesError}</div>}
              </div>
              <div style={{ flex: '0 0 auto' }}>
                <label>Tickets</label>
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  style={{ width: 80 }}
                />
              </div>
            </div>
            {selectedServiceId && (
              <p className="desc" style={{ marginTop: 10 }}>
                {resourcesLoading
                  ? 'Loading resources for this service…'
                  : resourcesError
                    ? `✘ ${resourcesError}`
                    : `${serviceResources.length} resource(s) available for this service in total.`}
                {!resourcesLoading && !resourcesError && serviceResources.length > 0 && quantity > serviceResources.length && (
                  <span style={{ color: 'var(--err)' }}> {quantity} tickets requested — no time can ever fit that many; lower the quantity or pick another service.</span>
                )}
              </p>
            )}
          </div>

          {selectedLocationId && cartConfigured && (
            <div className="card">
              <h2>1b. tcPOS Shop</h2>
              {!kumoSignedIn ? (
                <div className="status-line err">✘ Sign in to tcPOS in "Connection settings" first — required to look up the Shop for this location before adding tickets to the cart.</div>
              ) : kumoShopsLoading ? (
                <div className="status-line">Loading tcPOS Shops…</div>
              ) : kumoShopsError ? (
                <div className="status-line err">✘ {kumoShopsError}</div>
              ) : kumoLocationId == null ? (
                <div className="status-line err">✘ This Hapio location isn't linked to a tcPOS Location yet — link it on the "Manage Locations" tab first.</div>
              ) : shopsForLocation.length === 0 ? (
                <div className="status-line err">✘ No Shop found under tcPOS Location {kumoLocationId} — create one on the "Manage Shops (tcPOS)" tab first.</div>
              ) : shopsForLocation.length === 1 ? (
                <p className="desc" style={{ margin: 0 }}>
                  ✔ Shop: <strong>{shopsForLocation[0].Description || shopsForLocation[0].Code || `Id ${shopsForLocation[0].Id}`}</strong>{' '}
                  (auto-selected — the only Shop under this Location).
                </p>
              ) : (
                <div style={{ maxWidth: 320 }}>
                  <label>More than one Shop under this Location — pick one</label>
                  <select value={selectedShopId} onChange={(e) => setSelectedShopId(e.target.value)}>
                    <option value="">— Select a shop —</option>
                    {shopsForLocation.map((s) => (
                      <option key={s.Id} value={s.Id}>{s.Description || s.Code || `Id ${s.Id}`}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {selectedLocationId && selectedServiceId && (
            <div className="card">
              <h2>2. Date</h2>
              <div className="btn-row" style={{ marginTop: 0 }}>
                <button className="btn tiny" onClick={() => {
                  const d = new Date(viewYear, viewMonth - 1, 1);
                  setViewYear(d.getFullYear()); setViewMonth(d.getMonth());
                }}>‹ Prev</button>
                <strong>{monthLabel}</strong>
                <button className="btn tiny" onClick={() => {
                  const d = new Date(viewYear, viewMonth + 1, 1);
                  setViewYear(d.getFullYear()); setViewMonth(d.getMonth());
                }}>Next ›</button>
                {monthLoading && <span className="status-line">Loading availability…</span>}
                {monthError && <span className="status-line err">✘ {monthError}</span>}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, maxWidth: 420, marginTop: 10 }}>
                {WEEKDAY_LABELS.map((w) => (
                  <div key={w} style={{ textAlign: 'center', fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>{w}</div>
                ))}
                {calendarCells.map((d, i) => {
                  if (d === null) return <div key={`blank${i}`} />;
                  const key = dateKey(viewYear, viewMonth, d);
                  const available = monthAvailableDays.has(key);
                  const isPast = key < todayK;
                  const isSelected = key === selectedDateKey;
                  return (
                    <button
                      key={key}
                      className="btn tiny"
                      disabled={isPast || !available}
                      onClick={() => handleSelectDate(key)}
                      style={{
                        opacity: isPast ? 0.35 : (available ? 1 : 0.4),
                        background: isSelected ? 'var(--accent)' : (available && !isPast ? '#fff' : '#f2f2f2'),
                        // `.btn`'s own CSS sets a white `color` unconditionally (it's meant for
                        // solid-accent-background buttons) and `border: none` — this overrides both
                        // explicitly for every branch rather than leaving them to fall through to
                        // that base rule, which would otherwise leave available days showing white
                        // text on the white background set just above.
                        color: isSelected ? '#fff' : (available && !isPast ? 'var(--accent)' : 'var(--muted)'),
                        border: `1px solid ${available && !isPast ? 'var(--accent)' : 'var(--border)'}`,
                      }}
                      title={available ? 'Has availability' : 'No availability'}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedDateKey && (
            <div className="card">
              <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>3. Available times ({quantity} ticket{quantity === 1 ? '' : 's'})</h2>
                <button className="btn tiny secondary" disabled={slotsLoading} onClick={() => loadDaySlots()}>
                  ↻ Refresh availability
                </button>
              </div>
              <p className="desc" style={{ marginTop: 0 }}>
                Availability shown here always comes straight from Hapio — no caching — so a booking made
                moments ago elsewhere (the other Hapio Booking tab, another browser tab, or directly in
                Hapio) is already reflected. "Refresh availability" is only useful if you're staring at
                this screen and want to recheck without picking a slot (which itself also validates
                freshly right before booking).
              </p>
              {slotsLoading && <div className="status-line">Checking availability for this date…</div>}
              {slotsError && <div className="status-line warn">⚠ {slotsError}</div>}
              {!slotsLoading && filteredSlots.length === 0 && (
                <p className="desc">
                  {rawSlots.length === 0
                    ? 'No availability at all on this date.'
                    : `This date has availability, but not for ${quantity} ticket(s) at once at any time — try a lower quantity or a different date.`}
                </p>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {filteredSlots.map((s) => {
                  const start = new Date(s.startsAt);
                  const end = new Date(s.endsAt);
                  const label = `${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – ${end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
                  const isSelected = selectedSlot && selectedSlot.startsAt === s.startsAt;
                  return (
                    <button
                      key={s.startsAt}
                      className={`btn ${isSelected ? '' : 'secondary'}`}
                      onClick={() => setSelectedSlot(s)}
                      title={`${s.freeResourceIds.length} resource(s) free`}
                    >
                      {label} ({s.freeResourceIds.length} free)
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedSlot && (
            <div className="card">
              <h2>4. Confirm {quantity} booking{quantity === 1 ? '' : 's'}</h2>
              <p className="desc">
                {new Date(selectedSlot.startsAt).toLocaleString()} – {new Date(selectedSlot.endsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })},
                {' '}using {quantity} of the {selectedSlot.freeResourceIds.length} free resource(s) for this time.
              </p>
              <div className="conn-grid">
                <div><label>Name</label><input value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></div>
                <div><label>Email</label><input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} /></div>
                <div><label>Phone</label><input type="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} /></div>
              </div>
              {!cartConfigured && (
                <p className="desc" style={{ color: 'var(--warn)' }}>
                  ⚠ The Medusa Store publishable API key isn't configured in "Connection settings" —
                  tickets will be booked in Hapio directly (no temporary hold/countdown, no cart, no WOND
                  checkout) rather than added to the cart.
                </p>
              )}
              {cartConfigured && !selectedShopId && (
                <p className="desc" style={{ color: 'var(--err)' }}>
                  ✘ No tcPOS Shop selected yet — see "1b. tcPOS Shop" above.
                </p>
              )}
              <div className="btn-row">
                <button className="btn" disabled={bookingInProgress || (cartConfigured && !selectedShopId)} onClick={handleConfirmBooking}>
                  {bookingInProgress ? 'Booking…' : `Add ${quantity} ticket${quantity === 1 ? '' : 's'} to cart`}
                </button>
              </div>
              <div className={`status-line ${bookingStatus.cls}`}>{bookingStatus.text}</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
