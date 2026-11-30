import { useCallback, useEffect, useRef, useState } from 'react';
import { ngcpGetCheckoutContext, ngcpListRegionMedusaLinks, ngcpListCountries, ngcpListCountryReference } from '../api.js';
import {
  CART_HOLD_DURATION_MS, CART_STORAGE_KEY,
  msCreateCart, msGetCart, msUpdateCartMetadata, msAddLineItem, msRemoveLineItem, msUpdateLineItem, msListRegions,
  buildLineItemMetadata, parseLineItemMetadata, cartSignature, cartExperienceDate, cartTicketQuantity,
  splitCartByFulfillment, FULFILLMENT_LOUNGE, FULFILLMENT_HOME,
  wondLogin, buildWondItemList, wondCalculateOrder, wondCreateOrder, wondConfirmOrder, buildSimulatedOnlinePayment,
  wondGetPayments, wondGetOrderTypes, WOND_ORDER_TYPE_ID,
} from './cart.js';
import { simulateFiscalization } from './fiscalSimulator.js';

// Resolves the ISO2 country code for a tcPOS Region — walking up the Region hierarchy
// (`OwnerRegionId`) when `regionId` is itself a state/province sub-region with no `Country` of its
// own (only a top-level Region carries one — same convention QuickCreatePage.jsx/RegionsManagerPage.jsx
// already use). Numeric Kumo country code -> ISO2 via the same `ngcp_country_reference` lookup table
// QuickCreatePage.jsx's own `alpha2ByNumericCode` uses. Returns null if the chain never reaches a
// Region with a Country (shouldn't happen for a real Region, but Kumo data is Kumo data) or if the
// resulting numeric code isn't in the reference table.
async function resolveIso2ForKumoRegion(proxyCall, countryReference, regionId) {
  const alpha2ByNumericCode = new Map((countryReference || []).map((c) => [String(Number(c.NumericCode)), c.Alpha2]));
  let current = regionId;
  const visited = new Set(); // guards against a corrupt OwnerRegionId cycle looping forever
  while (current != null && !visited.has(current)) {
    visited.add(current);
    // eslint-disable-next-line no-await-in-loop
    const result = await proxyCall('GET', `/api/erp/1.0/Regions/${current}`);
    if (!result.ok) return null;
    const region = result.data;
    if (region?.Country != null) return alpha2ByNumericCode.get(String(Number(region.Country))) || null;
    current = region?.OwnerRegionId ?? null;
  }
  return null;
}

function loadStoredHold() {
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.cartId || !parsed?.expiresAt) return null;
    return parsed;
  } catch {
    return null; // private browsing / storage disabled — cart just won't survive a reload, non-fatal
  }
}

function saveStoredHold(hold) {
  try {
    if (hold) window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(hold));
    else window.localStorage.removeItem(CART_STORAGE_KEY);
  } catch {
    // localStorage can throw (private browsing, storage disabled by policy) — non-fatal here, the
    // hold just won't survive a page reload.
  }
}

// The Hapio-ticket → Medusa-cart → WOND-checkout cart, as one shared hook mounted once in AppRoot.jsx
// and rendered by CartSidebar.jsx — see lib/cart.js's own header comment for the full design and its
// flagged assumptions. `medusaStoreCallCtx`/`medusaStoreConfigured`, `wondCallCtx`/`wondConfigured`,
// `bookingEngineCallCtx`, and `wondOperatorCreds` ({ username, password } or null) are passed
// in from AppRoot's own lifted connection state, exactly like every page-level Ctx prop this app
// already threads down from there. `proxyCall`/`kumoSignedIn` (also AppRoot's own existing Kumo
// connection state) are new as of the 2026-08-26 live-testing fix below — addTicket uses them to
// resolve a ticket's tcPOS Shop/Region straight from live Kumo (see addTicket's own comment for why).
// Releasing a cart line's seats. ONE call when they were held as a group, one per seat when they were
// not - a line written before 2026-09-22 has no group id, and refusing to understand those would leave
// real holds alive in a live cart until their TTL lapsed.
//
// A 404 means the engine already considers it gone, which is genuinely fine and not a stuck hold.
// Returns the ids it could not release.
async function releaseHeldSeats(engineCallCtx, { bookingGroupId, hapioBookingIds }) {
  if (!engineCallCtx) return hapioBookingIds.slice();

  if (bookingGroupId) {
    try {
      const del = await engineCallCtx('DELETE', `/booking-groups/${bookingGroupId}`);
      if (del.ok || del.status === 404) return [];
    } catch { /* fall through to the per-seat path below */ }
    return hapioBookingIds.slice();
  }

  const stuck = [];
  for (const bookingId of hapioBookingIds) {
    try {
      const del = await engineCallCtx('DELETE', `/bookings/${bookingId}`);
      if (!del.ok && del.status !== 404) stuck.push(bookingId);
    } catch {
      stuck.push(bookingId);
    }
  }
  return stuck;
}

export default function useCart({ medusaStoreCallCtx, medusaStoreConfigured, wondCallCtx, wondConfigured, bookingEngineCallCtx, wondOperatorCreds, proxyCall, kumoSignedIn, tcposLabCall, tcposLabConfigured }) {
  const [cart, setCart] = useState(null);
  const [cartError, setCartError] = useState('');
  const [msRemaining, setMsRemaining] = useState(0);
  const [expiredNotice, setExpiredNotice] = useState('');
  const [validation, setValidation] = useState({ status: 'idle' }); // idle | loading | ok | error
  const [checkout, setCheckout] = useState({ status: 'idle' }); // idle | loading | success | error
  // Added 2026-08-27 (round 12), per explicit instruction: "permit to change the ordertype before creating
  // the order." Was hardcoded to `WOND_ORDER_TYPE_ID` (TakeAway) everywhere before — now a piece of cart-
  // level state, defaulting to that same constant, read by BOTH `validate` (calculateOrder) and
  // `runCheckout` (createOrder) below so a preview and the actual order it previews always agree. Lives
  // here (not per-call args from CartSidebar.jsx) so there's exactly one source of truth for it.
  const [orderTypeId, setOrderTypeIdState] = useState(WOND_ORDER_TYPE_ID);

  // Added 2026-08-31, per the GST-vs-VAT mixed-cart root-cause fix (see wondCalculateOrder's own comment
  // in cart.js): `autoPricelevel` is resolved automatically from the cart's Shop, not typed in — per
  // explicit instruction ("it could be great to choose the right price level based on the settings").
  // Chain: this Shop's default virtual till (TcposLabTillApi — the only piece Kumo's own API can't answer,
  // same gap the Default Virtual Till feature already worked around) -> that Till's own `DefaultPricelevelId`
  // -> that Pricelevel's Code/Description/TaxMode for a readable label — the LAST TWO steps are plain Kumo
  // reads (`Tills`/`Pricelevels` are both fully GET-exposed, unlike `Shops.OndDefaultVtillId`), so no
  // TcposLabTillApi change was needed once the till id itself is known. `status`: 'idle' (no shop yet) |
  // 'loading' | 'ready' (pricelevelId resolved) | 'no-tcposlab' (TcposLabTillApi not configured) |
  // 'no-till' (shop has no default virtual till set) | 'no-pricelevel' (till has no DefaultPricelevelId
  // set) | 'error'. `pricelevelOverride` lets an operator force a different Pricelevel (e.g. to test/
  // confirm a fix) — '' means "use autoPricelevel", same override-with-auto-default pattern as nothing
  // else in this file yet, but the closest existing analogue is `orderTypeId` always being a plain value
  // (no separate auto/override split) since WOND has no server-side default to defer to there the way
  // Kumo's Till record gives one here.
  const [autoPricelevel, setAutoPricelevel] = useState({ status: 'idle' });
  const [pricelevelOverride, setPricelevelOverrideState] = useState('');
  const setPricelevelOverride = useCallback((next) => {
    setPricelevelOverrideState(next);
    setValidation({ status: 'idle' });
    setCheckout({ status: 'idle' });
  }, []);

  const expiresAtRef = useRef(0);
  const expiringRef = useRef(false); // re-entrancy guard — the 500ms poll and a manual action could
                                      // otherwise both try to expire the same cart at once
  const wondTokenRef = useRef('');
  const resumeAttemptedRef = useRef(false);
  // Bumped by expireCart (always) and read by addTicket (see below) to detect "the cart was expired/
  // cleared out from under me while I was mid-flight adding an item" — the countdown firing while
  // addTicket's own network calls are still in progress is a real, otherwise-silent race (a fresh
  // Hapio booking + Medusa line item could land in a cart that expireCart already tore down a moment
  // earlier, with nothing left tracking its countdown ever again).
  const opTokenRef = useRef(0);
  // Always holds the LATEST `cart` — `expireCart` reads this instead of closing over the `cart` state
  // variable directly, because the countdown effect below only sets up its setInterval once (empty
  // deps, so it never re-runs as cart changes) and needs a way to always call the current, freshest
  // version of expireCart/see the current cart, not whatever they were on the very first render.
  const cartRef = useRef(null);
  useEffect(() => { cartRef.current = cart; }, [cart]);

  // Resolves `autoPricelevel` (see its own declaration above) whenever the cart's Shop changes. Kept as
  // its own effect (not inline in `validate`/`runCheckout`) so the resolved Pricelevel — and any
  // "TcposLabTillApi not configured"/"this shop has no default virtual till" warning — is visible in the
  // sidebar as soon as a ticket is added, not just after the operator clicks Validate.
  const shopIdForPricelevel = cart?.metadata?.ngcp_kumo_shop_id;
  useEffect(() => {
    if (!shopIdForPricelevel) { setAutoPricelevel({ status: 'idle' }); return; }
    if (!tcposLabConfigured) { setAutoPricelevel({ status: 'no-tcposlab' }); return; }
    let cancelled = false;
    setAutoPricelevel({ status: 'loading' });
    (async () => {
      const tillResult = await tcposLabCall(`/shops/${shopIdForPricelevel}/default-virtual-till`);
      if (cancelled) return;
      const tillId = tillResult?.ok ? tillResult.data?.defaultVirtualTill?.id : null;
      if (tillId == null) { setAutoPricelevel({ status: 'no-till' }); return; }

      const tillRecord = await proxyCall('GET', `/api/erp/1.0/Tills/${tillId}`);
      if (cancelled) return;
      const pricelevelId = tillRecord?.ok ? tillRecord.data?.DefaultPricelevelId : null;
      if (pricelevelId == null) { setAutoPricelevel({ status: 'no-pricelevel', tillId }); return; }

      // Best-effort label lookup — a failure here still leaves a usable (if unlabeled) pricelevelId,
      // same "don't let a secondary lookup break the primary result" posture as everything else in this
      // file that fetches a label after resolving an id (e.g. locationLabel-style helpers elsewhere).
      const plResult = await proxyCall('GET', `/api/erp/1.0/Pricelevels/${pricelevelId}`);
      if (cancelled) return;
      const pl = plResult?.ok ? plResult.data : null;
      setAutoPricelevel({
        status: 'ready',
        pricelevelId,
        code: pl?.Code ?? null,
        description: pl?.Description ?? null,
        taxMode: pl?.TaxMode ?? null,
        tillId,
      });
    })().catch((e) => { if (!cancelled) setAutoPricelevel({ status: 'error', error: e.message || 'Could not resolve this Shop\'s Pricelevel.' }); });
    return () => { cancelled = true; };
  }, [shopIdForPricelevel, tcposLabConfigured, tcposLabCall, proxyCall]);

  // Releases every Hapio booking held by the current cart's line items, then empties the cart itself
  // (looping line-item deletes — see msRemoveLineItem's own comment for why there's no single
  // "delete the whole cart" call used here) and clears all local hold state. Used both by the
  // countdown below and by a successful "Pay at lounge" (see payAtLounge below) — `keepHapioBookings`
  // lets the pay-at-lounge path empty the Medusa cart WITHOUT also deleting the Hapio bookings it just
  // turned into a real, paid-for order. Reads `cartRef.current` (not the `cart` closure) so it's
  // always acting on whatever the cart genuinely is right now, however it's called.
  const expireCart = useCallback(async (notice, { keepHapioBookings = false } = {}) => {
    if (expiringRef.current) return;
    expiringRef.current = true;
    opTokenRef.current += 1; // supersede any addTicket/removeItem still in flight — expiry always wins
    const current = cartRef.current;
    expiresAtRef.current = 0;
    saveStoredHold(null);
    // Tracked (not just swallowed) so a REAL delete failure — as opposed to "already gone", which is
    // the expected/common case — is surfaced rather than silently reported as a clean release. This
    // matters because the requirement is specifically "the slot become available for someone else
    // again" — silently claiming that happened when a delete genuinely failed would be misleading.
    const stuckBookingIds = [];
    let stuckLineItems = 0;
    try {
      if (current && Array.isArray(current.items) && current.items.length > 0) {
        if (!keepHapioBookings) {
          for (const li of current.items) {
            const { hapioBookingIds, bookingGroupId } = parseLineItemMetadata(li);
            // One engine now: the Hapio connector was removed on 2026-09-17. Cart lines written
            // before that are tagged 'hapio', and releasing them through BookingEngine is correct,
            // not a fallback — the migration renamed objects with sp_rename, which PRESERVES every
            // id, so a booking id made under HapioEngine still identifies the same row here. The
            // engine tag is still read for old lines; nothing branches on it any more.
            const releaseCtx = bookingEngineCallCtx;
            stuckBookingIds.push(...await releaseHeldSeats(releaseCtx, { bookingGroupId, hapioBookingIds }));
          }
        }
        for (const li of current.items) {
          try { await msRemoveLineItem(medusaStoreCallCtx, current.id, li.id); }
          catch { stuckLineItems += 1; }
        }
      }
    } finally {
      setCart(null);
      cartRef.current = null;
      setValidation({ status: 'idle' });
      if (stuckBookingIds.length || stuckLineItems) {
        setExpiredNotice(
          `${notice || 'Your cart hold ended.'} ⚠ ${stuckBookingIds.length ? `${stuckBookingIds.length} booking(s) could NOT be released automatically (ids: ${stuckBookingIds.join(', ')}) — cancel them directly in the availability engine they were made in.` : ''}`.trim(),
        );
      } else if (notice) {
        setExpiredNotice(notice);
      }
      expiringRef.current = false;
    }
  }, [medusaStoreCallCtx, bookingEngineCallCtx]);

  // --- Countdown display + expiry trigger --------------------------------------------------------
  // Set up once (empty deps) — reaches expireCart/cartRef via refs (not closed-over state) precisely
  // so this doesn't need to re-run every time the cart or expireCart identity changes.
  const expireCartRef = useRef(expireCart);
  useEffect(() => { expireCartRef.current = expireCart; }, [expireCart]);
  useEffect(() => {
    const id = setInterval(() => {
      if (!expiresAtRef.current) { setMsRemaining(0); return; }
      const remaining = expiresAtRef.current - Date.now();
      setMsRemaining(Math.max(0, remaining));
      if (remaining <= 0 && !expiringRef.current) {
        expireCartRef.current('Your cart\'s 1-minute hold expired — the ticket(s) were released back to availability.');
      }
    }, 500);
    return () => clearInterval(id);
  }, []);

  // --- Resume an in-progress hold across a page reload ---------------------------------------------
  useEffect(() => {
    if (resumeAttemptedRef.current || !medusaStoreConfigured) return;
    resumeAttemptedRef.current = true;
    const stored = loadStoredHold();
    if (!stored) return;
    (async () => {
      const loaded = await msGetCart(medusaStoreCallCtx, stored.cartId);
      if (!loaded || !Array.isArray(loaded.items) || loaded.items.length === 0) {
        saveStoredHold(null); // gone, or emptied elsewhere — nothing to resume
        return;
      }
      setCart(loaded);
      cartRef.current = loaded;
      if (Date.now() >= stored.expiresAt) {
        // Already expired while this tab/app was closed — release it now rather than resuming a dead
        // hold. cartRef is set above, so expireCart (which reads cartRef.current) has something to act on.
        expiresAtRef.current = stored.expiresAt;
        await expireCartRef.current('Your cart\'s hold expired while this page was closed — the ticket(s) were released.');
        return;
      }
      expiresAtRef.current = stored.expiresAt;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaStoreConfigured]);

  // --- Add a ticket to the cart --------------------------------------------------------------------
  // `hapioBookingIds` must already be real, created Hapio bookings (the "temporary booking" hold
  // itself, per your own confirmed answer) — this function only ever adds them to the cart/countdown,
  // it never creates a Hapio booking on its own. See HapioTicketBookingPage.jsx's own handler for why
  // a failure here triggers a best-effort rollback of those bookings on ITS side, not this one.
  const addTicket = useCallback(async ({ engine, hapioLocationId, hapioServiceId, quantity, hapioBookingIds, bookingGroupId, startsAt, endsAt, kumoShopId }) => {
    setCartError('');
    setExpiredNotice('');
    const myOp = opTokenRef.current; // see opTokenRef's own comment above — expiry bumps this
    try {
      const ctxResult = await ngcpGetCheckoutContext({ hapioLocationId, hapioServiceId });
      if (!ctxResult.ok) {
        const msg = ctxResult.data?.error || 'Could not resolve this ticket to a tcPOS/Medusa checkout context.';
        setCartError(msg);
        return { ok: false, error: msg };
      }
      const ctx = ctxResult.data;

      // REVISED 2026-08-26 (again, same day, per explicit instruction: "select the shop under the
      // location if there is more than one shop (in the flow). If there is only one shop under the
      // location -> autoselect the single shop. Then use the selected shop id for the booking flow.")
      // — the tcPOS Shop is no longer resolved/auto-picked here at all. HapioTicketBookingPage.jsx now
      // resolves it explicitly, in the booking flow itself (auto-selecting the single Shop under the
      // chosen Location, or requiring the operator to pick when there's more than one) and passes it
      // straight through as `kumoShopId` — this function just uses whatever it's given. This also
      // retires the previous "pick the first match" assumption entirely (see Addendum 33) rather than
      // just moving where it happens: there's no longer any silent picking at all.
      if (!kumoShopId) {
        const msg = 'No tcPOS Shop selected for this location — pick one in step 1 of the ticket booking flow above.';
        setCartError(msg);
        return { ok: false, error: msg };
      }
      // Region resolution is unaffected by which Shop was picked (a Location has exactly one Region,
      // regardless of how many Shops sit under it) — still resolved live here from Kumo/the existing
      // region-medusa-links ledger, same as before.
      if (!kumoSignedIn || typeof proxyCall !== 'function') {
        const msg = 'Sign in to tcPOS in "Connection settings" first — the cart needs it to resolve the Medusa Region for this ticket\'s location.';
        setCartError(msg);
        return { ok: false, error: msg };
      }
      const locationResult = await proxyCall('GET', `/api/erp/1.0/Locations/${ctx.kumo_location_id}`);
      if (!locationResult.ok) {
        const msg = `Could not look up tcPOS Location ${ctx.kumo_location_id} (HTTP ${locationResult.status}).`;
        setCartError(msg);
        return { ok: false, error: msg };
      }
      const kumoRegionId = locationResult.data?.RegionId;
      let medusaRegionId = ctx.medusa_region_id;
      let iso2 = null;
      // REVISED 2026-08-26 (again, same day, per explicit correction): "you need the Medusa region,
      // not the tcPOS region. So the Medusa region is linked to the tcPOS Location. by looking at the
      // Medusa entity attached to the Medusa location, you will be in the Medusa region." Medusa's
      // Region model has no field pointing at a Stock Location, so the live, authoritative link is via
      // country: this app's own bookkeeping (the Countries ledger, and before that the dead
      // region-medusa-links table — see Addenda 36/37) kept turning out to be incomplete for one shape
      // of Region or another (sub-regions in particular). Resolving straight from both real systems —
      // this Region's country, live from Kumo (walking up to a top-level Region if this one is a
      // state/province sub-region), matched against Medusa's own Region list (which Region actually
      // contains that country, live from Medusa's Store API) — sidesteps that bookkeeping entirely, the
      // same "ask the authoritative system, not our own ledger" fix already applied to Shop resolution
      // above. The Countries-ledger lookup (and the older region-medusa-links table before it) is kept
      // as a fallback for the case this live lookup can't resolve anything (e.g. this Region's whole
      // chain has no Country at all, or Medusa genuinely doesn't have a Region for that country yet).
      if (kumoRegionId != null) {
        const countryReference = await ngcpListCountryReference();
        iso2 = await resolveIso2ForKumoRegion(proxyCall, Array.isArray(countryReference) ? countryReference : [], kumoRegionId);
        if (iso2) {
          const medusaRegions = await msListRegions(medusaStoreCallCtx);
          const regionMatch = medusaRegions.find((r) => (r.countries || []).some((c) => (c.iso_2 || '').toLowerCase() === iso2.toLowerCase()));
          if (regionMatch?.id) medusaRegionId = regionMatch.id;
        }
      }
      if (!medusaRegionId && kumoRegionId != null) {
        // Fallback — see the comment above for why this is checked second, not first, as of today.
        const countries = await ngcpListCountries();
        const list = Array.isArray(countries) ? countries : [];
        let countryMatch = list.find((c) => String(c.kumo_region_id) === String(kumoRegionId));
        if (!countryMatch) {
          countryMatch = list.find((c) => Array.isArray(c.sub_regions)
            && c.sub_regions.some((r) => String(r.kumo_region_id) === String(kumoRegionId)));
        }
        if (countryMatch?.medusa_region_id) {
          medusaRegionId = countryMatch.medusa_region_id;
        } else {
          const regionLinks = await ngcpListRegionMedusaLinks();
          const link = (Array.isArray(regionLinks) ? regionLinks : []).find((r) => String(r.kumo_region_id) === String(kumoRegionId));
          if (link?.medusa_region_id) medusaRegionId = link.medusa_region_id;
        }
      }
      if (!medusaRegionId) {
        const msg = iso2
          ? `No Medusa Region contains country "${iso2}" (tcPOS Region ${kumoRegionId}, for Location ${ctx.kumo_location_id}) — create/extend a Medusa Region for it first.`
          : `Could not resolve a country for tcPOS Region ${kumoRegionId ?? '?'} (for Location ${ctx.kumo_location_id}) — check its Country (or its parent Region's Country) on the "Manage Regions" tab.`;
        setCartError(msg);
        return { ok: false, error: msg };
      }
      ctx.kumo_shop_id = kumoShopId;
      ctx.medusa_region_id = medusaRegionId;

      let working = cart;
      // A cart already holding items is pinned to the Shop it was opened for — WOND orders (and this
      // simulator's own checkout-context lookup) are per-Shop, so mixing tickets from two different
      // Locations/Shops into one cart/order isn't supported. An EMPTY remembered cart (0 items) is
      // fine to just replace outright rather than block on.
      if (working && Array.isArray(working.items) && working.items.length > 0) {
        const existingShopId = working.metadata?.ngcp_kumo_shop_id;
        if (existingShopId && String(existingShopId) !== String(ctx.kumo_shop_id)) {
          const msg = 'Your cart already has ticket(s) for a different lounge/shop — check out or clear it before adding this one.';
          setCartError(msg);
          return { ok: false, error: msg };
        }
      } else {
        working = await msCreateCart(medusaStoreCallCtx, { regionId: ctx.medusa_region_id });
        working = await msUpdateCartMetadata(medusaStoreCallCtx, working.id, {
          ngcp_kumo_shop_id: String(ctx.kumo_shop_id),
          ngcp_kumo_location_id: String(ctx.kumo_location_id),
        });
      }

      const metadata = buildLineItemMetadata({
        engine, hapioBookingIds, bookingGroupId, hapioServiceId, hapioLocationId,
        kumoArticleId: ctx.kumo_article_id, startsAt, endsAt,
      });
      const updated = await msAddLineItem(medusaStoreCallCtx, working.id, {
        variantId: ctx.medusa_variant_id, quantity, metadata,
      });

      // The countdown (running independently the whole time this function was awaiting network calls
      // above) may have fired and torn the cart down while we were mid-flight — opTokenRef changed if
      // so. Resurrecting a line item into a cart expireCart already emptied would leave it with no
      // countdown ever tracking it again, so undo the add we just made and report failure instead —
      // the caller (HapioTicketBookingPage.jsx) then rolls back the Hapio booking(s) it created too.
      if (opTokenRef.current !== myOp) {
        const justAdded = updated?.items?.find((li) => li.metadata?.ngcp_hapio_booking_ids === metadata.ngcp_hapio_booking_ids);
        if (justAdded) {
          try { await msRemoveLineItem(medusaStoreCallCtx, updated.id, justAdded.id); } catch { /* best-effort */ }
        }
        const msg = 'Your cart\'s hold expired while this ticket was being added — try again.';
        setCartError(msg);
        return { ok: false, error: msg };
      }

      setCart(updated);
      setValidation({ status: 'idle' }); // cart contents changed — any prior Validate result is stale
      setCheckout({ status: 'idle' });
      const expiresAt = Date.now() + CART_HOLD_DURATION_MS; // "restarted when another item is added"
      expiresAtRef.current = expiresAt;
      saveStoredHold({ cartId: updated.id, expiresAt });
      return { ok: true };
    } catch (e) {
      const msg = e.message || 'Could not add this ticket to the cart.';
      setCartError(msg);
      return { ok: false, error: msg };
    }
  }, [cart, medusaStoreCallCtx, proxyCall, kumoSignedIn]);

  // --- Add a stand-alone product (not a Hapio-booked ticket) to the cart ----------------------------
  // Added 2026-08-27, per explicit instruction, for the "add another product" combobox in
  // CartSidebar.jsx — picks from tcPOS Articles already linked to a Medusa product/variant
  // (`ngcp_article_medusa_link`, the SAME ledger addTicket's checkout-context lookup uses, just without
  // requiring a Hapio Service pairing this time). Deliberately requires the cart to already hold at
  // least one real ticket: unlike addTicket, this has no Hapio Location/Service to resolve a Shop/Region
  // from, so it reuses whatever Shop/Region the cart's first ticket already established
  // (`cart.metadata.ngcp_kumo_shop_id`, `cart.region_id`) rather than re-deriving them — unlike a ticket,
  // a plain tcPOS Article isn't tied to one specific Location, so there is no independent source to
  // resolve those from if the cart is empty. `quantity` is NOT a caller-supplied parameter — per
  // explicit instruction ("Quantity is known by the number of tickets this cart line held"), it's always
  // `cartTicketQuantity(cart.items)` (see lib/cart.js), computed fresh at call time.
  const addProduct = useCallback(async ({ kumoArticleId, medusaVariantId }) => {
    setCartError('');
    setExpiredNotice('');
    const myOp = opTokenRef.current;
    if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
      const msg = 'Add a ticket first — a stand-alone product reuses the lounge/shop the cart\'s first ticket already established, so there\'s nothing to attach it to yet.';
      setCartError(msg);
      return { ok: false, error: msg };
    }
    if (!medusaVariantId) {
      const msg = 'This product has no Medusa variant recorded — link it on the Manage Articles tab first.';
      setCartError(msg);
      return { ok: false, error: msg };
    }
    try {
      const quantity = cartTicketQuantity(cart.items);
      // No booking ids on a stand-alone product line, so the engine tag is immaterial here — it is
      // passed explicitly anyway so this never silently relies on the default.
      const metadata = buildLineItemMetadata({
        engine: undefined, hapioBookingIds: [], hapioServiceId: '', hapioLocationId: '', kumoArticleId, startsAt: '', endsAt: '',
      });
      const updated = await msAddLineItem(medusaStoreCallCtx, cart.id, { variantId: medusaVariantId, quantity, metadata });

      // Same "the countdown tore the cart down while this was in flight" race addTicket guards against
      // above — see its own comment for why this can't just be left unchecked.
      if (opTokenRef.current !== myOp) {
        const justAdded = updated?.items?.find((li) => li.metadata?.ngcp_kumo_article_id === String(kumoArticleId) && !li.metadata?.ngcp_hapio_booking_ids);
        if (justAdded) {
          try { await msRemoveLineItem(medusaStoreCallCtx, updated.id, justAdded.id); } catch { /* best-effort */ }
        }
        const msg = 'Your cart\'s hold expired while this product was being added — try again.';
        setCartError(msg);
        return { ok: false, error: msg };
      }

      setCart(updated);
      setValidation({ status: 'idle' });
      setCheckout({ status: 'idle' });
      const expiresAt = Date.now() + CART_HOLD_DURATION_MS; // restarted, same as adding a ticket
      expiresAtRef.current = expiresAt;
      saveStoredHold({ cartId: updated.id, expiresAt });
      return { ok: true };
    } catch (e) {
      const msg = e.message || 'Could not add this product to the cart.';
      setCartError(msg);
      return { ok: false, error: msg };
    }
  }, [cart, medusaStoreCallCtx]);

  // --- Remove one line item — releases its Hapio booking(s) too, does NOT restart the countdown ----
  const removeItem = useCallback(async (lineItemId) => {
    if (!cart) return;
    const myOp = opTokenRef.current;
    const li = cart.items.find((i) => i.id === lineItemId);
    if (li) {
      const { hapioBookingIds, bookingGroupId } = parseLineItemMetadata(li);
      // Best-effort, same as expireCart above.
      await releaseHeldSeats(bookingEngineCallCtx, { bookingGroupId, hapioBookingIds });
    }
    // A concurrent expireCart may have already torn this whole cart down while the deletes above were
    // in flight — it already released this exact item's Hapio booking(s) itself, so there's nothing
    // left to remove here; just stop rather than operating on a cart that no longer exists.
    if (opTokenRef.current !== myOp) return;
    try {
      const updated = await msRemoveLineItem(medusaStoreCallCtx, cart.id, lineItemId);
      if (opTokenRef.current !== myOp) return; // same race, checked again after the second await
      const remainingItems = updated?.items ?? [];
      if (remainingItems.length === 0) {
        setCart(null);
        expiresAtRef.current = 0;
        saveStoredHold(null);
      } else {
        setCart(updated);
        saveStoredHold({ cartId: updated.id, expiresAt: expiresAtRef.current });
      }
      setValidation({ status: 'idle' });
      setCheckout({ status: 'idle' });
    } catch (e) {
      if (opTokenRef.current !== myOp) return; // the cart being gone here is expected, not an error
      setCartError(e.message || 'Could not remove this item.');
    }
  }, [cart, medusaStoreCallCtx, bookingEngineCallCtx]);

  // --- Mixed cart: toggle a single line item between "redeemed in lounge" (default, fiscalized via
  // WOND/tcPOS as before) and "delivered at home" (fiscalized by the local fiscalSimulator.js instead)
  // — added 2026-08-27 to test the split described in commerce_architecture.md §5d. Persists onto the
  // line item's own metadata (msUpdateLineItem, cart.js) so it survives a page reload the same way every
  // other line-item field already does. Invalidates any prior Validate (the split changed, so WOND's
  // itemList and the simulator's subtotal both need recomputing) exactly like removeItem does.
  const setItemFulfillment = useCallback(async (lineItemId, fulfillment) => {
    if (!cart) return;
    const li = cart.items.find((i) => i.id === lineItemId);
    if (!li) return;
    const nextMetadata = { ...(li.metadata || {}), ngcp_fulfillment: fulfillment === FULFILLMENT_HOME ? FULFILLMENT_HOME : FULFILLMENT_LOUNGE };
    try {
      // Medusa's line-item update endpoint requires `quantity` on every call, even a metadata-only edit
      // (confirmed live — see msUpdateLineItem's own comment in cart.js) — sent back unchanged here,
      // never derived from anything else, so this can never accidentally resize the line.
      const updated = await msUpdateLineItem(medusaStoreCallCtx, cart.id, lineItemId, { quantity: li.quantity, metadata: nextMetadata });
      if (!updated) return; // cart gone/race — nothing to update onto
      setCart(updated);
      setValidation({ status: 'idle' });
      setCheckout({ status: 'idle' });
    } catch (e) {
      setCartError(e.message || 'Could not update this item\'s delivery method.');
    }
  }, [cart, medusaStoreCallCtx]);

  // Changes the order type used by both `validate` (calculateOrder) and `runCheckout` (createOrder) below
  // — see `orderTypeId` state's own comment above. Invalidates any prior Validate/checkout result exactly
  // like `setItemFulfillment` does, since the order type can change pricing/eligibility on WOND's side
  // (pricelevelId and other behavioural flags are keyed per order type — wond_api_reference.md §7), so a
  // stale total shown against a since-changed order type would be misleading.
  const setOrderType = useCallback((nextOrderTypeId) => {
    setOrderTypeIdState(nextOrderTypeId);
    setValidation({ status: 'idle' });
    setCheckout({ status: 'idle' });
  }, []);

  // Obtains a WOND session token via `login` if operator credentials are configured and no token is
  // cached yet — see Program.cs's wondConnectionDefaults comment for why this is optional (createOrder/
  // confirmOrder are BOTH "auth token required" methods per §5.3, unlike getShops/getVersion). `force`
  // clears whatever's cached first and always re-logs in — used by withWondTokenRetry below on a WOND
  // "token expired" (errorCode 13) response.
  const ensureWondToken = useCallback(async (force = false) => {
    if (force) wondTokenRef.current = '';
    if (wondTokenRef.current) return wondTokenRef.current;
    if (!wondOperatorCreds?.username || !wondOperatorCreds?.password) return '';
    const result = await wondLogin(wondCallCtx, wondOperatorCreds);
    if (!result.ok) throw new Error(`WOND sign-in failed: ${result.error}`);
    const token = result.data?.customerProperties?.token || result.data?.token || '';
    wondTokenRef.current = token;
    return token;
  }, [wondCallCtx, wondOperatorCreds]);

  // Obtains a token (if operator credentials are configured — see ensureWondToken above) and runs
  // `action(token)`; on a WOND "token expired" response (errorCode 13 — wond_api_reference.md §4),
  // re-logs in exactly once and retries with the fresh token — never loops past that one retry, so a
  // persistently-rejected token still surfaces as a real error instead of hammering WOND's login
  // endpoint. Shared by validate/payAtLounge below (originally only used by payAtLounge — moved out
  // here 2026-08-26 once live testing showed calculateOrder needs the exact same handling: confirmed
  // live against a real deployment, `calculateOrder` came back "Token not found" with no token sent,
  // contradicting wond_api_reference.md §5.2's "no auth token" classification for it specifically).
  const withWondTokenRetry = useCallback(async (action) => {
    let token;
    try { token = await ensureWondToken(); }
    catch (e) { return { ok: false, error: e.message }; }
    let result = await action(token);
    if (!result.ok && String(result.code) === '13' && wondOperatorCreds) {
      try { token = await ensureWondToken(true); }
      catch { return result; } // re-login failed too — surface the original token-expired error
      result = await action(token);
    }
    return result;
  }, [ensureWondToken, wondOperatorCreds]);

  // --- Validate: WOND calculateOrder for the LOUNGE leg only, shows taxes/totals, nothing saved on
  // WOND's side. REVISED 2026-08-27 for the mixed-cart split (commerce_architecture.md §5d, simplified
  // per explicit instruction): a cart can now hold "redeemed in lounge" items, "delivered at home"
  // items, or both. Only the lounge items are ever sent to WOND — the home items have no external system
  // to "validate" against at all (fiscalSimulator.js's own math is pure/synchronous, nothing to preview
  // ahead of time the way a real external tax engine would need). A cart that's 100% home items
  // therefore succeeds trivially here without needing WOND configured at all; `loungeCount`/`homeCount`
  // on the result tell the sidebar which leg(s) actually ran so it doesn't say "from WOND" over an empty
  // lounge leg.
  const validate = useCallback(async () => {
    if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) return;
    const { loungeItems, homeItems } = splitCartByFulfillment(cart.items);
    if (loungeItems.length === 0) {
      setValidation({ status: 'ok', data: null, signature: cartSignature(cart), loungeCount: 0, homeCount: homeItems.length });
      return;
    }
    if (!wondConfigured) {
      setValidation({ status: 'error', error: 'WOND isn\'t configured — enter a WOND host in "Connection settings" first.' });
      return;
    }
    const shopId = cart.metadata?.ngcp_kumo_shop_id;
    if (!shopId) {
      setValidation({ status: 'error', error: 'This cart has no tcPOS Shop recorded — this should not happen; please clear the cart and add the ticket again.' });
      return;
    }
    setValidation({ status: 'loading' });
    const itemList = buildWondItemList(loungeItems);
    // The booked experience's own start time (earliest, among the LOUNGE items only) — not "now" — see
    // cartExperienceDate's own comment in lib/cart.js for why, and why Validate uses the same date
    // createOrder below does.
    const date = cartExperienceDate(loungeItems);
    // See `autoPricelevel`'s own declaration above — an explicit operator override wins, otherwise the
    // Shop's auto-resolved Pricelevel (if resolved yet); `null` when neither is available, which
    // `wondCalculateOrder` treats as "omit the field", i.e. today's pre-fix behavior.
    const pricelevelId = pricelevelOverride !== '' ? Number(pricelevelOverride) : (autoPricelevel.status === 'ready' ? autoPricelevel.pricelevelId : null);
    const result = await withWondTokenRetry((tok) => wondCalculateOrder(wondCallCtx, { shopId, itemList, token: tok, date, orderTypeId, pricelevelId }));
    if (!result.ok) {
      // A blank/failed token on a deployment that turns out to need one for calculateOrder (see
      // wondCalculateOrder's own comment) surfaces as WOND's own "Token not found" error — pointed
      // out explicitly here rather than left as a bare WOND error message, since the fix (configure
      // the operator credentials) isn't obvious from that message alone.
      const needsCreds = !wondOperatorCreds?.username || !wondOperatorCreds?.password;
      const msg = needsCreds
        ? `${result.error} — this WOND deployment appears to require a token for calculateOrder; set a WOND operator username/password in "Connection settings" first.`
        : result.error;
      setValidation({ status: 'error', error: msg });
      return;
    }
    setValidation({ status: 'ok', data: result.data, signature: cartSignature(cart), loungeCount: loungeItems.length, homeCount: homeItems.length });
  }, [cart, wondConfigured, wondCallCtx, withWondTokenRetry, wondOperatorCreds, orderTypeId, pricelevelOverride, autoPricelevel]);

  // --- Checkout: runs BOTH mixed-cart legs under one action, per explicit instruction ("Pay at
  // lounge will fiscalize that part with tcPOS and the 'at home' part will be fiscalized by a
  // fiscalization software simulator"). REVISED 2026-08-27 (again, same day) — factored out of the old
  // single `payAtLounge` into this shared `runCheckout`, parameterized by WOND's own `operation` (see
  // wondConfirmOrder's own comment in cart.js for what "S" vs "T" actually mean), per the follow-up
  // instruction: "simulate pay online -> the order must flow to the POS through WOND, but the price
  // should be shown as paid already... permit the mixed payment (online for the shipped products) and in
  // the lounge for the redeemed products." Concretely:
  //   - LOUNGE leg (if the cart has any): WOND createOrder, unchanged — then confirmOrder. REVISED
  //     2026-08-27 (again, same day) per explicit correction: "The order must stay 'not closed' so I can
  //     recall it in the POS to send to the kitchen. Even if paid already." Both checkout modes now use
  //     `operation="S"` ("Ordered" — stays open/recallable at a till, exactly what production/kitchen
  //     routing needs) — `operation="T"` ("Closed") was dropped from this feature entirely, since per
  //     wond_api_reference.md §8 a "T" order "cannot be managed on any FrontEnd" afterwards, which is
  //     exactly the opposite of what's needed here. The ONLY difference between the two modes now is
  //     whether a payment is ATTACHED to that "S" confirm: "Pay at lounge" (payAtLounge below) sends none
  //     (the till collects payment on redemption, per §8's own note that payments are optional on "S" —
  //     "if omitted, the till takes payment on pickup/delivery"); "Pay online" (payOnline below) attaches
  //     a simulated online-card payment (buildSimulatedOnlinePayment, cart.js) sized to WOND's OWN
  //     createOrder total — never a Medusa price — so the order stays "Ordered"/recallable, but already
  //     shows as paid. See the comment right above the confirmOrder call below, and wondConfirmOrder's own
  //     comment in cart.js, for the live-testing history behind exactly how that payment is sent.
  //   - HOME leg (if the cart has any): unchanged — fiscalSimulator.js's simulateFiscalization, pure
  //     local computation, always "succeeds". This leg was already conceptually "paid online" (there is
  //     no lounge/till presence for a shipped item to be paid at) for BOTH checkout modes — this is the
  //     "online for the shipped products" half of the instruction above, and it was already true before
  //     this change; nothing about the home leg itself needed to change.
  // "Only the part fulfilled in the lounge must be flowing to the POS" — also already true and unchanged:
  // buildWondItemList/cartExperienceDate below are still built from `loungeItems` only, never `cart.items`
  // — see cart.js's own PRICING SOURCE CONTRACT comment for why that must stay true regardless of which
  // operation is used to confirm it.
  // The two legs are deliberately never merged into one result or one "total" — same "two independent
  // fiscal records, correlate don't merge" reasoning as commerce_architecture.md §5d's real production
  // version, just without that doc's Adyen-split/Avalara machinery. Requires a successful Validate
  // against the CURRENT cart contents first (see cartSignature) — a deliberate UX gate, not a WOND
  // requirement, so totals shown to the operator always match what's actually submitted. On any WOND
  // failure the lounge leg leaves the cart/Hapio bookings completely untouched (same as before this
  // change) and the home leg is simply never attempted — no simulated receipt is generated for a
  // checkout that didn't actually go through.
  const runCheckout = useCallback(async ({ attachPayment, wondCustomerId, fiscalTaxPercent, paymentDetailId } = {}) => {
    if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) return;
    if (validation.status !== 'ok' || validation.signature !== cartSignature(cart)) {
      setCheckout({ status: 'error', error: 'Validate the cart again first — its contents changed since the last Validate.' });
      return;
    }
    const { loungeItems, homeItems } = splitCartByFulfillment(cart.items);
    const shopId = cart.metadata?.ngcp_kumo_shop_id;
    setCheckout({ status: 'loading' });
    try {
      let loungeResult = null;
      if (loungeItems.length > 0) {
        const itemList = buildWondItemList(loungeItems);
        // Same booked-experience date Validate used, per explicit instruction ("make sure that the
        // delivery date is set to the time of the booked experience") — see cartExperienceDate's own
        // comment in lib/cart.js. Scoped to the lounge items only, same as Validate above.
        const date = cartExperienceDate(loungeItems);
        // Same resolution `validate` just used — see its own comment above. Reusing the identical
        // expression (rather than trusting whatever `validation.data` implies) means a checkout can never
        // silently use a different Pricelevel than the one the operator's last Validate actually showed.
        const pricelevelId = pricelevelOverride !== '' ? Number(pricelevelOverride) : (autoPricelevel.status === 'ready' ? autoPricelevel.pricelevelId : null);

        // RULED OUT 2026-09-02 — `pricelevelId` was briefly removed from this call (2026-09-01) as a live
        // test after a real order came back "Unable to resume a order. Not valid format!" on the POS.
        // Root cause has since been confirmed via the POS's own FrontEnd log: a NullReferenceException
        // inside tcPOS's TransactionTaxesList.AddArticleToList while resuming/deserializing the order,
        // because that specific POS terminal's local base-data cache (Vats/Articles) was stale relative to
        // Admin — restarting the POS (forcing it to reload current config) fixed resuming, confirming this
        // was a POS-side cache-staleness issue, not anything this app's createOrder payload sent. Restored
        // `pricelevelId` here since it was never actually implicated and dropping it only made order
        // pricing less accurate in the meantime.
        const created = await withWondTokenRetry((tok) => wondCreateOrder(wondCallCtx, { shopId, itemList, customerId: wondCustomerId, token: tok, date, orderTypeId, pricelevelId }));
        if (!created.ok) { setCheckout({ status: 'error', error: created.error }); return; }
        const guid = created.data?.guid || created.data?.data?.guid;
        if (!guid) { setCheckout({ status: 'error', error: 'WOND createOrder did not return an order guid — see the Activity log below.' }); return; }

        // "Pay online" (attachPayment=true) — CONFIRMED LIVE 2026-08-27 via a direct Postman/WOND-client
        // test (full history in wondConfirmOrder's own comment in cart.js): the `payments` query param
        // must be a wrapper object holding a `payments` array, e.g. `{"payments":[{...}]}` —
        // wondConfirmOrder now builds that wrapping itself from whatever this app passes it. `amount` is
        // WOND's OWN total from the createOrder response just made (never a Medusa price — same
        // pricing-source-contract as everything else on this path). Always confirmed with `operation="S"`
        // regardless of `attachPayment` — see this function's own header comment for why "T" was dropped.
        const payments = attachPayment
          ? buildSimulatedOnlinePayment(created.data?.data?.total ?? created.data?.data?.transactionTotal, paymentDetailId)
          : undefined;
        const confirmed = await withWondTokenRetry((tok) => wondConfirmOrder(wondCallCtx, { token: tok, shopId, guid, customerId: wondCustomerId, operation: 'S', payments }));
        if (!confirmed.ok) {
          setCheckout({ status: 'error', error: `${confirmed.error} (the order was created in WOND as guid ${guid} but could not be confirmed — retry, or confirm it manually.)` });
          return;
        }
        loungeResult = { guid, paidOnline: !!attachPayment };
      }

      // The home leg has no external system to fail against — this either runs or it doesn't (there's
      // no partial-failure state to handle), unlike the lounge leg above.
      const homeResult = homeItems.length > 0 ? simulateFiscalization(homeItems, fiscalTaxPercent) : null;

      // Best-effort: flag each held Hapio booking as finally confirmed (own invented convention — see
      // lib/cart.js's header comment; Hapio itself has no native status field for this) — for EVERY item
      // in this checkout, lounge or home alike; the Hapio hold itself doesn't distinguish the two legs.
      // A failure here does NOT roll back the already-successful WOND order/simulated receipt — the
      // booking already exists and is real either way, only this app's own "was it ever paid for"
      // metadata note would be missing.
      for (const li of cart.items) {
        const { hapioBookingIds } = parseLineItemMetadata(li);
        for (const bookingId of hapioBookingIds) {
          try {
            await bookingEngineCallCtx('PATCH', `/bookings/${bookingId}`, { metadata: { ngcp_cart_hold: 'false', ngcp_booking_state: 'confirmed' } });
          } catch { /* non-fatal, see above */ }
        }
      }

      const notice = [
        loungeResult
          ? (loungeResult.paidOnline
            ? `✔ Lounge leg — WOND order ${loungeResult.guid}, confirmed as "Ordered" with an online payment attached (still recallable at a till/kitchen, already shows as paid).`
            : `✔ Lounge leg — WOND order ${loungeResult.guid}, confirmed as "Ordered" (payable at the lounge).`)
          : null,
        homeResult ? `✔ Home-delivery leg — fiscalized by the simulator (receipt ${homeResult.fiscalId}, ${homeResult.taxPercent}% tax).` : null,
      ].filter(Boolean).join(' ');
      await expireCart(notice, { keepHapioBookings: true });
      setCheckout({ status: 'success', lounge: loungeResult, home: homeResult });
    } catch (e) {
      setCheckout({ status: 'error', error: e.message || 'Checkout failed.' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, validation, wondCallCtx, withWondTokenRetry, bookingEngineCallCtx, expireCart, orderTypeId, pricelevelOverride, autoPricelevel]);

  // "Pay at lounge" — the original mode: lounge leg stays "Ordered"/unpaid until settled at a till.
  const payAtLounge = useCallback((args) => runCheckout({ ...args, attachPayment: false }), [runCheckout]);
  // "Pay online" — added 2026-08-27 per explicit instruction, REVISED same day per a follow-up correction
  // ("The order must stay 'not closed' so I can recall it in the POS to send to the kitchen. Even if paid
  // already"): the lounge leg is still confirmed as "Ordered" (operation="S", same as payAtLounge — stays
  // recallable/routable to the kitchen), just with a simulated online payment attached, so it already
  // shows as paid without needing to be closed. Same Validate gate, same home-leg simulator, same
  // lounge-only WOND routing — only whether a payment is attached differs from payAtLounge.
  const payOnline = useCallback((args) => runCheckout({ ...args, attachPayment: true }), [runCheckout]);

  // Added 2026-08-27 (round 5, live-testing follow-up) — fetches this deployment's real WOND payment-
  // method catalog (`getPayments`, a §5.1 base-data method, no auth token needed) so CartSidebar.jsx can
  // let the operator pick a real `paymentDetailId` for "Pay online" instead of this app guessing one. No
  // caching/state here deliberately — CartSidebar owns the load-once-per-mount behavior (same pattern as
  // its own linked-products effect), this is just the thin data-fetch wrapper.
  const loadWondPaymentMethods = useCallback(() => wondGetPayments(wondCallCtx), [wondCallCtx]);

  // Added 2026-08-27 (round 12) — same thin data-fetch-wrapper posture as loadWondPaymentMethods above;
  // CartSidebar.jsx owns the load-once/caching/parsing behavior for its order-type picker.
  const loadWondOrderTypes = useCallback(() => wondGetOrderTypes(wondCallCtx), [wondCallCtx]);

  return {
    cart, cartError, msRemaining, expiredNotice, validation, checkout,
    addTicket, addProduct, removeItem, setItemFulfillment, validate, payAtLounge, payOnline, loadWondPaymentMethods,
    orderTypeId, setOrderType, loadWondOrderTypes,
    autoPricelevel, pricelevelOverride, setPricelevelOverride,
    clearExpiredNotice: () => setExpiredNotice(''),
  };
}
