import { useEffect, useMemo, useRef, useState } from 'react';
import { ngcpListLocationHapioLinks, fetchKumoEntities } from '../api.js';
import {
  WEEKDAY_LABELS,
  formatForEngine,
  dateKey,
  dateKeyFromDate,
  errorMessage,
  fetchList,
  fetchAvailabilityDays,
  holdMultiPlayerRideBooking,
  fetchAllBookableSlots,
  dayRangeForKey,
  mapAndSortSlots,
} from '../lib/bookingEngineBooking.js';

// The BookingEngine ticket-booking tab — a port of HapioTicketBookingPage.jsx onto Racing Unleashed's
// own engine (see the BookingEngine repo and its `Hapio re-design/` spec folder).
//
// Deliberately a SECOND page rather than a rewrite of the first: the Hapio tab keeps working against
// the old HapioEngine, this one runs against BookingEngine, and the two can be compared side by side
// during the migration. Everything about the FLOW is unchanged — pick a Lounge, then a Product, then
// a date; slots appear; choosing more than one ticket hides any slot with fewer free Resources than
// tickets requested; adding to the cart creates the real Bookings up front so the hold is genuine.
//
// WHAT ACTUALLY CHANGED, and nothing else:
//
//  1. Vocabulary. Location -> Lounge, Service -> Product, everywhere: `/locations` -> `/lounges`,
//     `/services` -> `/products`, the `location=` query parameter -> `lounge=`, and the booking body's
//     `service_id`/`location_id` -> `product_id`/`lounge_id`.
//
//  2. Slot `resources`. Hapio returned an array of bare resource-id strings; BookingEngine returns
//     `{id, name}` objects (04 §5.4). Mapped back to ids in lib/bookingEngineBooking.js, so every
//     "how many are free" check on this page is unchanged.
//
//  3. Connection test. Hapio had `GET /project`; BookingEngine does not. See
//     BookingEngineConnectionPanel.jsx for why `/lounges?per_page=1` is used instead of `/health`.
//
//  4. The cart hand-off carries `engine: 'bookingengine'`. This is the one genuinely NEW piece of
//     wiring, and it is not cosmetic: lib/useCart.js releases a cart's holds by DELETEing the booking
//     ids when the countdown expires, and it must call the engine those ids actually came from. See
//     the comment at the onAddToCart call below.
//
// WHAT DID NOT CHANGE, despite looking like it should:
//
//  - The tcPOS Location link ledger. Still `ngcp_location_hapio_link`, still keyed by
//    `hapio_location_id`. The BookingEngine database is produced by the rename migration, which uses
//    sp_rename and preserves every id, so a Lounge's id IS the old Location's id. Renaming the ledger
//    would be churn; standing BookingEngine up from an empty database instead is what would actually
//    break it. Flagged at the `loungeLinks` state below.
//
//  - Timestamp format. `Y-m-d\TH:i:sP` local-wall-clock-plus-offset either way. BookingEngine requires
//    the explicit numeric offset (04 §1.1) rather than merely accepting it.
//
//  - Pagination envelope. `{data:[...], links, meta}` in both (04 §2.2).
//
// The original page's own design notes still apply and are worth keeping in mind:
//  - "Product" here is an engine Product, not a tcPOS Article — this page doesn't touch tcPOS/Kumo or
//    Medusa for the booking itself, only for the shop resolution below.
//  - Lounges and Products are NOT filtered against each other in the pickers. BookingEngine does have
//    a notion of which Lounges may offer which Product (`scope` + entitlement), and a future revision
//    could narrow the Product list with `GET /lounges/{lounge}/products`. Left as-is for now so this
//    port changes behaviour in no way that isn't listed above.
//  - "More than 1 ticket" creates that many SEPARATE Bookings, one per Resource, all at the identical
//    time, sent one at a time. BookingEngine does have an atomic all-or-nothing alternative that Hapio
//    lacked (`POST /booking-groups`, 04 §5.6) which would be a genuine improvement here — again, not
//    taken in this port, deliberately, so the two tabs stay comparable.

export default function BookingEngineTicketBookingPage({ engineCallCtx, engineConfigured, onAddToCart, cartConfigured, proxyCall, kumoSignedIn }) {
  const [lounges, setLounges] = useState([]);
  const [loungesLoading, setLoungesLoading] = useState(false);
  const [loungesError, setLoungesError] = useState('');
  const [products, setProducts] = useState([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState('');

  const [selectedLoungeId, setSelectedLoungeId] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [quantity, setQuantity] = useState(1);

  // --- tcPOS Shop under the selected Location — only relevant when the cart is configured (the
  // plain-Hapio-booking fallback below never touches tcPOS/WOND at all). See this file's own header
  // comment for the full design. `allKumoShops` is fetched once (like `allResourcesById` above) and
  // filtered client-side per Location, rather than re-fetched on every Location change. -----------
  // The tcPOS Location <-> engine-venue ledger. REUSED AS-IS from the Hapio tab, on purpose: the
  // BookingEngine database is produced by db/90-migrate-from-hapioengine.sql, which renames objects
  // with sp_rename and therefore PRESERVES every id — a Lounge's id is the old Location's id, so the
  // rows already in ngcp_location_hapio_link still point at the right venue. If BookingEngine is ever
  // stood up from an EMPTY database instead, this assumption breaks and this is the one lookup that
  // needs its own ledger; it is kept in a single named variable for exactly that reason.
  const [loungeLinks, setLoungeLinks] = useState([]);
  const [allKumoShops, setAllKumoShops] = useState([]);
  const [kumoShopsLoading, setKumoShopsLoading] = useState(false);
  const [kumoShopsError, setKumoShopsError] = useState('');
  const [selectedShopId, setSelectedShopId] = useState('');

  // Every Resource in the account, fetched once and kept for lookup — see the "Locations + Services
  // + Resources" effect below for why this replaced N individual GET /resources/:id calls.
  const [allResourcesById, setAllResourcesById] = useState(new Map());
  const allResourcesByIdRef = useRef(new Map());
  useEffect(() => { allResourcesByIdRef.current = allResourcesById; }, [allResourcesById]);

  const [productResources, setProductResources] = useState([]);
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
  // parallel. Resources being fetched here too (not just lounges/products) is a performance win:
  // this would otherwise mean one GET /resources/:id per resource EVERY time a Service is selected (a
  // service with, say, 15 resources meaning 15 extra round trips before you could even see
  // availability). Fetching the whole account's Resources once up front instead means the per-service
  // step below only ever has to resolve names from this local list, no network calls at all in the
  // common case. ---
  useEffect(() => {
    if (!engineConfigured) return;
    setLoungesLoading(true);
    setLoungesError('');
    fetchList(engineCallCtx, '/lounges?per_page=100')
      .then((list) => setLounges(list))
      .catch((e) => setLoungesError(e.message))
      .finally(() => setLoungesLoading(false));
    setProductsLoading(true);
    setProductsError('');
    fetchList(engineCallCtx, '/products?per_page=100')
      .then((list) => setProducts(list))
      .catch((e) => setProductsError(e.message))
      .finally(() => setProductsLoading(false));
    fetchList(engineCallCtx, '/resources?per_page=100')
      .then((list) => setAllResourcesById(new Map(list.map((r) => [String(r.id), r]))))
      .catch(() => { /* non-fatal — the per-service lookup below falls back to individual GETs */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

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
        setLoungeLinks(Array.isArray(links) ? links : []);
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
    const link = loungeLinks.find((l) => String(l.hapio_location_id) === String(selectedLoungeId));
    return link ? link.kumo_location_id : null;
  }, [loungeLinks, selectedLoungeId]);

  const shopsForLounge = useMemo(() => {
    if (kumoLocationId == null) return [];
    return allKumoShops.filter((s) => String(s.LocationId) === String(kumoLocationId));
  }, [allKumoShops, kumoLocationId]);

  // "If there is only one shop under the location -> autoselect the single shop" — anything else (0
  // or >1) clears the selection and requires an explicit pick (or blocks with an error, for 0) via
  // the "1b. tcPOS Shop" card below.
  useEffect(() => {
    if (shopsForLounge.length === 1) {
      setSelectedShopId(String(shopsForLounge[0].Id));
    } else {
      setSelectedShopId('');
    }
  }, [shopsForLounge]);

  function resetDownstreamOfProductOrLounge() {
    setSelectedDateKey('');
    setRawSlots([]);
    setSelectedSlot(null);
    setMonthAvailableDays(new Set());
    setBookingStatus({ text: '', cls: '' });
  }

  function handleSelectLounge(id) {
    setSelectedLoungeId(id);
    setSelectedShopId(''); // re-resolved by the effect above once shopsForLounge recomputes
    resetDownstreamOfProductOrLounge();
  }

  function handleSelectProduct(id) {
    setSelectedProductId(id);
    setProductResources([]);
    setResourcesError('');
    resetDownstreamOfProductOrLounge();
  }

  // --- Resources attached to the selected Product (the Resource<->Product association) — needed both to
  // show "how many resources exist at all" and to know which resource ids to check per time slot. ---
  useEffect(() => {
    if (!engineConfigured || !selectedProductId) return;
    let cancelled = false;
    setResourcesLoading(true);
    setResourcesError('');
    (async () => {
      try {
        // Bare array, no {data:[...]} envelope — confirmed from the booking-flow widget's own
        // bundled source; this join-listing endpoint isn't paginated like the flat entity lists are.
        const result = await engineCallCtx('GET', `/products/${selectedProductId}/resources`);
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
          const r = await engineCallCtx('GET', `/resources/${a.resource_id}`);
          return r.ok && r.data ? r.data : { id: a.resource_id, name: `Id ${a.resource_id}` };
        }));
        if (!cancelled) setProductResources(resources);
      } catch (e) {
        if (!cancelled) setResourcesError(e.message);
      } finally {
        if (!cancelled) setResourcesLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured, selectedProductId]);

  // --- Calendar month view: which days have ANY bookable slot at all (any resource) — just for the
  // day-grid's highlighting. The real per-quantity filtering only happens once a day is picked.
  //
  // REVISED 2026-08-31: now calls the Custom Hapio Engine's `/products/:id/availability-days` directly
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
  // UTC-offset suffix (see formatForEngine), but this response's `date` field is offset-free by design. ---
  useEffect(() => {
    // Bump the guard token even on the early-return path — otherwise a request already in flight
    // from a since-abandoned selection could still pass the "am I the newest?" check later, since
    // nothing here would have moved the goalposts.
    const myToken = ++monthFetchTokenRef.current;
    if (!engineConfigured || !selectedLoungeId || !selectedProductId) {
      setMonthAvailableDays(new Set());
      return;
    }
    setMonthLoading(true);
    setMonthError('');
    const from = formatForEngine(new Date(viewYear, viewMonth, 1, 0, 0, 0));
    const to = formatForEngine(new Date(viewYear, viewMonth + 1, 0, 23, 59, 59));
    fetchAvailabilityDays(engineCallCtx, selectedProductId, { from, to, lounge: selectedLoungeId })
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
  }, [engineConfigured, selectedLoungeId, selectedProductId, viewYear, viewMonth]);

  // --- The actual per-day slot fetch everything above was leading up to. Also called directly (not
  // just from the effect below) right after a booking, and from "Refresh availability"/re-selecting
  // the current date.
  //
  // ONE request (well — one paginated *series* of requests, via fetchAllBookableSlots) for the whole
  // day: `GET /products/:id/bookable-slots?from=...&to=...&location=...`, deliberately with NO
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
    if (!engineConfigured || !selectedLoungeId || !selectedProductId || !selectedDateKey) {
      setRawSlots([]);
      return;
    }
    setSlotsLoading(true);
    setSlotsError('');
    setRawSlots([]); // clear the previous date's results while this one loads, rather than leaving
                      // them on screen looking like they still apply
    const { from, to } = dayRangeForKey(selectedDateKey);

    fetchAllBookableSlots(engineCallCtx, selectedProductId, { from, to, lounge: selectedLoungeId })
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
  }, [engineConfigured, selectedLoungeId, selectedProductId, selectedDateKey]);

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
      const freshRaw = await fetchAllBookableSlots(engineCallCtx, selectedProductId, { from, to, lounge: selectedLoungeId });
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

    // ONE ATOMIC GROUP, not one POST per seat. Each of these is a named capacity-1 Resource, so the
    // tickets really are several Bookings - but `POST /booking-groups` places them all inside one
    // transaction under a fixed lock order, so either every ticket is held or none is.
    //
    // The loop this replaced could half-succeed, and its partial result was then carried all the way
    // into the cart: three tickets asked for, two booked, a line added for two and a message about the
    // third. That is a worse outcome than a clean refusal, because the customer asked for three and
    // the two that "worked" are now a sale nobody chose. Two operators selling the last seats of a
    // slot at the same moment hit it routinely.
    let held;
    try {
      held = await holdMultiPlayerRideBooking(engineCallCtx, {
        count: resourceIdsToUse.length, // multi-player ride booking: the engine chooses the rigs
        productId: selectedProductId,
        loungeId: selectedLoungeId,
        startsAt: selectedSlot.startsAt,
        endsAt: selectedSlot.endsAt,
        holdTtlSeconds: undefined,
        metadata: {
          name: customerName.trim(), email: customerEmail.trim(), phone: customerPhone.trim(),
          ngcp_cart_hold: 'true',
        },
      });
    } catch (e) {
      // Nothing was persisted - not the members, not the group row - so there is nothing to roll back
      // and nothing left blocking the slot. The selection is dropped either way: the free-resource
      // list it was drawn from is stale the moment anyone else books.
      const which = Number.isInteger(e.failedIndex)
        ? ` Ticket ${e.failedIndex + 1} of ${quantity} was the one refused.` : '';
      setSelectedSlot(null);
      setBookingStatus({
        text: `✘ Booking failed: ${e.message}.${which} Nothing was reserved — pick a time again below to retry.`,
        cls: 'err',
      });
      loadDaySlots();
      setBookingInProgress(false);
      return;
    }

    const results = held.bookings.map((b) => ({ resourceId: b.resourceId, ok: true, bookingId: b.id }));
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
      setBookingStatus({ text: `✔ Booked ${succeeded} of ${resourceIdsToUse.length} ticket(s) directly in BookingEngine (no cart configured).${failedNote}`, cls: succeeded === resourceIdsToUse.length ? 'ok' : 'warn' });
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
        // The cart API's parameter names still say "hapio" — they are the shared contract with
        // lib/useCart.js, which both booking tabs feed. `engine` is what tells the cart WHICH engine
        // these booking ids belong to, so that releasing a hold on expiry calls BookingEngine and not
        // Hapio. Without it the cart would DELETE these ids against Hapio, get a 404, and leave the
        // Resources blocked here forever.
        engine: 'bookingengine',
        hapioLocationId: selectedLoungeId, hapioServiceId: selectedProductId, quantity: succeeded,
        hapioBookingIds: bookingIds, bookingGroupId: held.groupId,
        startsAt: selectedSlot.startsAt, endsAt: selectedSlot.endsAt,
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
          const del = await engineCallCtx('DELETE', `/bookings/${bookingId}`);
          if (!del.ok) rollbackFailures.push(bookingId);
        } catch {
          rollbackFailures.push(bookingId);
        }
      }
      if (rollbackFailures.length === 0) {
        setBookingStatus({ text: `✘ Could not add to cart (${cartOutcome.error}) — the ${succeeded} booking(s) just made were rolled back, nothing is held. Pick a time again to retry.`, cls: 'err' });
      } else {
        setBookingStatus({
          text: `✘ Could not add to cart (${cartOutcome.error}) — and ${rollbackFailures.length} of the ${succeeded} booking(s) just made could NOT be rolled back (ids: ${rollbackFailures.join(', ')}). These are real Bookings in BookingEngine — cancel them there if you need to undo them.`,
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
        <h2>BookingEngine ticket booking</h2>
        <p className="desc">
          A hand-built booking flow against BookingEngine's own API (via this app's{' '}
          <code>/api/bookingengine/proxy</code> backend) — pick a Lounge, then a Product, then a date; the
          number of tickets you ask for only shows time windows with at least that many resources still
          free. Uses the BookingEngine connection configured in "Connection settings" at the top of the page.
        </p>
        {!engineConfigured && (
          <div className="status-line err">✘ BookingEngine isn't configured yet — enter a base URL and API token in "Connection settings" at the top of the page.</div>
        )}
      </div>

      {engineConfigured && (
        <>
          <div className="card">
            <h2>1. Lounge &amp; product</h2>
            <div className="conn-grid">
              <div style={{ flex: '1 1 240px' }}>
                <label>Lounge</label>
                <select value={selectedLoungeId} onChange={(e) => handleSelectLounge(e.target.value)}>
                  <option value="">{loungesLoading ? 'Loading…' : '— Select a lounge —'}</option>
                  {lounges.map((l) => <option key={l.id} value={l.id}>{l.name || `Id ${l.id}`}</option>)}
                </select>
                {loungesError && <div className="status-line err">✘ {loungesError}</div>}
              </div>
              <div style={{ flex: '1 1 240px' }}>
                <label>Product</label>
                <select value={selectedProductId} onChange={(e) => handleSelectProduct(e.target.value)}>
                  <option value="">{productsLoading ? 'Loading…' : '— Select a product —'}</option>
                  {products.map((s) => <option key={s.id} value={s.id}>{s.name || `Id ${s.id}`}</option>)}
                </select>
                {productsError && <div className="status-line err">✘ {productsError}</div>}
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
            {selectedProductId && (
              <p className="desc" style={{ marginTop: 10 }}>
                {resourcesLoading
                  ? 'Loading resources for this service…'
                  : resourcesError
                    ? `✘ ${resourcesError}`
                    : `${productResources.length} resource(s) available for this service in total.`}
                {!resourcesLoading && !resourcesError && productResources.length > 0 && quantity > productResources.length && (
                  <span style={{ color: 'var(--err)' }}> {quantity} tickets requested — no time can ever fit that many; lower the quantity or pick another service.</span>
                )}
              </p>
            )}
          </div>

          {selectedLoungeId && cartConfigured && (
            <div className="card">
              <h2>1b. tcPOS Shop</h2>
              {!kumoSignedIn ? (
                <div className="status-line err">✘ Sign in to tcPOS in "Connection settings" first — required to look up the Shop for this location before adding tickets to the cart.</div>
              ) : kumoShopsLoading ? (
                <div className="status-line">Loading tcPOS Shops…</div>
              ) : kumoShopsError ? (
                <div className="status-line err">✘ {kumoShopsError}</div>
              ) : kumoLocationId == null ? (
                <div className="status-line err">✘ This Lounge isn't linked to a tcPOS Location yet — link it on the "Manage Locations" tab first.</div>
              ) : shopsForLounge.length === 0 ? (
                <div className="status-line err">✘ No Shop found under tcPOS Location {kumoLocationId} — create one on the "Manage Shops (tcPOS)" tab first.</div>
              ) : shopsForLounge.length === 1 ? (
                <p className="desc" style={{ margin: 0 }}>
                  ✔ Shop: <strong>{shopsForLounge[0].Description || shopsForLounge[0].Code || `Id ${shopsForLounge[0].Id}`}</strong>{' '}
                  (auto-selected — the only Shop under this Location).
                </p>
              ) : (
                <div style={{ maxWidth: 320 }}>
                  <label>More than one Shop under this Lounge's tcPOS Location — pick one</label>
                  <select value={selectedShopId} onChange={(e) => setSelectedShopId(e.target.value)}>
                    <option value="">— Select a shop —</option>
                    {shopsForLounge.map((s) => (
                      <option key={s.Id} value={s.Id}>{s.Description || s.Code || `Id ${s.Id}`}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {selectedLoungeId && selectedProductId && (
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
                Availability shown here always comes straight from BookingEngine — so a Booking made
                moments ago elsewhere (the Hapio tab against the old engine, another browser tab, or
                directly against the API) is already reflected. The engine does send
                <code>Cache-Control: private, max-age=15</code> on computed reads, so a refresh within
                15 seconds may be served from the browser cache. "Refresh availability" is only useful if you're staring at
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
                  tickets will be booked in BookingEngine directly (no temporary hold/countdown, no cart, no WOND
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
