import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BookingDayCalendar from '../components/BookingDayCalendar.jsx';
import OdooEmergencyOrderRemoval from '../components/OdooEmergencyOrderRemoval.jsx';
import {
  ngcpListArticleMedusaLinks, ngcpListLocationOdooLinks, ngcpListLocationHapioLinks,
} from '../api.js';
import { odooError } from '../lib/odooForm.js';
import {
  resolvePosProduct, priceLine, findOpenSession, ensureOpenSession, buildDraftPosOrder, postPosOrder,
  probeFields, resetFieldProbeCache, odooDatetime, newUuid, listPosPaymentMethods,
} from '../lib/odooPosOrder.js';
import {
  fetchList, fetchAllBookableSlots, dayRangeForKey, mapAndSortSlots, dateKeyFromDate, errorMessage,
  holdMultiPlayerRideBooking,
  releaseGroup,
} from '../lib/bookingEngineBooking.js';

// Ride Booking (Odoo products + BookingEngine) — added 2026-09-17, per explicit instruction:
// "build a new tab, booking a ride from odoo products. Currently only propose Odoo products that are
// linked to Hapio products. Then propose me to pay at the lounge or pay online. When paying online, use
// Odoo payment." Two scope choices confirmed before any code: the booking produces a **sale.order** on
// BOTH payment paths, and the tab **books the real slot** in BookingEngine as well.
//
// ── WHICH PRODUCTS APPEAR, AND WHY IT IS THE HUB ROW THAT DECIDES ───────────────
//
// "Odoo products linked to Hapio products" is a question only NGCP can answer: the pairing lives in
// `ngcp_article_medusa_link`, the hub row keyed by tcPOS Article that carries every system's id for one
// real-world product. A product is offered here only when that row has BOTH `odoo_product_tmpl_id` AND
// `hapio_service_id` — an Odoo product with no bookable counterpart has no slot to sell, and a
// BookingEngine product with no Odoo counterpart has no price to charge. ("Hapio" is the historical
// column name; it holds BookingEngine product ids since the connector was replaced.)
//
// ── HOW MONEY ACTUALLY WORKS HERE ───────────────────────────────────────────────
//
// **Pay at the lounge** — REVISED 2026-09-17 per "for pay at lounge, I would like to send the order the
// same way as the old odoo booking": this no longer writes a sale.order. It pushes a **draft pos.order**
// with `pos.order.sync_from_ui` into the open session of the Point of Sale the venue IS — the same call,
// the same payload shape and the same tax handling as the Odoo Ticket Booking tab, shared through
// `lib/odooPosOrder.js` rather than copied, because two copies of a fiscal payload drift and a pos.order
// stores whatever total it is handed without rechecking it. The till recalls the order by its order
// number and tenders it there, and can add to it first. Nothing is paid here.
//
// That is also why the venue picker matters beyond naming: the POS paired with the lounge on the hub
// row is what makes the session — and therefore the order — addressable at all.
//
// **Pay online** — Odoo's checkout is a set of WEB CONTROLLERS (`/payment/...`), not ORM methods, so a
// JSON-2 proxy cannot run a payment, and no amount of widening the allow-list would change that. What
// it can do is exactly what Odoo's own back office does: create a `payment.link.wizard` against the
// sale.order and read back its computed `link`. That URL is a hosted Odoo checkout page. The customer
// opens it, Odoo takes the money through whichever `payment.provider` is enabled, and this app never
// touches a card number. That is the honest meaning of "use Odoo payment" from here.
//
// If no payment provider is enabled in Odoo, the link is generated but nothing can be paid on it — so
// the page checks for an enabled provider up front and says so rather than handing over a dead URL.
//
// ── MORE THAN ONE EXPERIENCE PER ORDER, AND THE ENGINE'S OWN HOLDS ──────────────
//
// REVISED 2026-09-18 per "add the possibility to order more than one experience" + "Use the hold system
// in the bookingEngine. As soon as it is in the cart it is held until the cart expires. Not available to
// others. When the order is confirmed it is finally booked."
//
// The page now sells a CART: several rides, several days, several slots, and a quantity per line (two
// seats on one slot is two resources on that slot, so it is two Bookings). One Odoo document with one
// line per cart line.
//
// The holds are the engine's, not a timer of this page's own invention:
//
//   add to cart   POST /booking-groups { bookings: [one per seat] }        → every seat in the line
//                 is held in ONE transaction, and the response carries each member's
//                 `hold_expires_at`
//   remove/expiry DELETE /booking-groups/{id}                              → the whole line comes
//                 back on sale in one call
//   confirm       PATCH /bookings/{id} { is_temporary: false } per member   → finalised
//
// ONE GROUP PER CART LINE, not one Booking per seat placed in a loop. Twenty rigs are twenty
// Resources of capacity 1, so two seats really are two Bookings - but placing them one after another
// is not the same as placing them together. Two operators selling the last two seats of a slot at the
// same moment each win one call and lose the next, and each is left holding a seat the customer never
// asked for, invisible until the TTL lapses. `POST /booking-groups` places every member inside one
// transaction under a fixed lock order: either the line is held or nothing is, with nothing persisted
// in between - not even the group row - and so nothing to unwind by hand afterwards.
//
// `Finalize` in the engine (BookingsController) never re-checks availability — FR-29, the slot was
// already held — it only checks that the hold is still alive, answering 409 `hold_expired` otherwise.
// That single fact is what makes the order of operations at confirm different from the old one-slot
// version, and better:
//
//   FINALISE FIRST, THEN WRITE THE ORDER. Finalising can only fail for a reason we can see coming (the
//   hold ran out), and it fails before any money document exists. The other order — order first, then
//   finalise — risks an Odoo order that the customer owes money on for a slot that has just expired and
//   may already belong to someone else. If Odoo then refuses the order, the bookings are final and the
//   page says so plainly with their ids: the customer is standing there, so keeping their slots and
//   retrying is right, and guessing at a rollback is not.
//
// A cart belongs to ONE venue: a pos.order belongs to one session, which belongs to one Point of Sale.
// The venue picker locks while the cart has lines in it rather than silently splitting the order.
//
// Nothing here polls. The countdown is rendered from `hold_expires_at` against a 1-second tick, and an
// expired line is marked and blocked rather than being cancelled behind the operator's back — the hold
// is already worthless at that point, and deleting it silently would hide why the sale stopped.

const HUB_TMPL_FIELD = 'odoo_product_tmpl_id';
const HUB_SERVICE_FIELD = 'hapio_service_id';

function money(n, currency) {
  const value = Number.isFinite(Number(n)) ? Number(n) : 0;
  return `${currency || ''} ${value.toFixed(2)}`.trim();
}

export default function OdooRideBookingPage({ engineCallCtx, engineConfigured, odooCallCtx, odooConfigured }) {
  // --- catalogue ---------------------------------------------------------------
  const [hubLinks, setHubLinks] = useState(null);
  const [odooProducts, setOdooProducts] = useState([]);       // product.template rows
  const [odooVariantByTmpl, setOdooVariantByTmpl] = useState(new Map());
  const [engineProducts, setEngineProducts] = useState([]);   // BookingEngine products (services)
  const [catalogueStatus, setCatalogueStatus] = useState({ text: '', cls: '' });

  const [companies, setCompanies] = useState([]);
  const [companiesLoaded, setCompaniesLoaded] = useState(false);
  const [companiesError, setCompaniesError] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [providerOk, setProviderOk] = useState(null);         // null = unknown, false = none enabled

  // --- selection ---------------------------------------------------------------
  const [selectedTmplId, setSelectedTmplId] = useState('');
  // The venue is picked as an NGCP **hub row**, never as a raw BookingEngine lounge — see the
  // loadVenues comment below. `venueKey` is the tcPOS Location id; the BookingEngine lounge id that
  // actually goes on the wire is derived from it.
  // `null` until the first load resolves — "not looked yet" must not render as "nothing is paired",
  // which is advice to go and create pairings that may already exist.
  const [venues, setVenues] = useState(null);
  const [posNamesError, setPosNamesError] = useState('');
  // Monotonic run token: a slow earlier load must never overwrite a newer one's result, nor clear a
  // venueKey that is valid in the newer data (reachable when the Odoo credentials change mid-flight).
  const venueRunRef = useRef(0);
  const slotRunRef = useRef(0);
  const [venueKey, setVenueKey] = useState('');
  const [venuesLoading, setVenuesLoading] = useState(false);
  const [venuesError, setVenuesError] = useState('');
  const [lounges, setLounges] = useState([]);           // names only, for the label
  const [loungesLoading, setLoungesLoading] = useState(false);
  const [loungesError, setLoungesError] = useState('');
  const [dayKey, setDayKey] = useState(() => dateKeyFromDate(new Date()));
  const [slots, setSlots] = useState(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotStatus, setSlotStatus] = useState({ text: '', cls: '' });
  const [selectedSlot, setSelectedSlot] = useState(null);

  // --- customer ----------------------------------------------------------------
  const [partnerQuery, setPartnerQuery] = useState('');
  const [partnerResults, setPartnerResults] = useState([]);
  const [partner, setPartner] = useState(null);               // {id, name}
  const [newPartnerName, setNewPartnerName] = useState('');
  const [newPartnerEmail, setNewPartnerEmail] = useState('');
  const [partnerStatus, setPartnerStatus] = useState({ text: '', cls: '' });

  // --- the cart ----------------------------------------------------------------
  // One entry per line the customer is buying: a ride, a slot, a quantity, and the engine Bookings
  // that hold it. `bookings` is one held Booking per seat — the engine books a RESOURCE, so two seats
  // on one slot are two Bookings, not a quantity on one.
  const [cart, setCart] = useState([]);
  const [qty, setQty] = useState(1);
  const [addStatus, setAddStatus] = useState({ text: '', cls: '' });
  const [adding, setAdding] = useState(false);
  // Ticks once a second, only so the countdown re-renders. Nothing is fetched on it.
  const [nowTick, setNowTick] = useState(() => Date.now());
  // Bumped after a hold changes the day's picture. The slot effect depends on it, so the refetch runs
  // through the SAME effect as every other one — calling a captured `loadSlots` after an await would
  // let a stale closure (old dayKey) take the newest token and repaint the wrong day.
  const [slotRefresh, setSlotRefresh] = useState(0);

  // --- money -------------------------------------------------------------------
  const [unitPrice, setUnitPrice] = useState('');
  // 'lounge'  — draft pos.order, tendered at the till
  // 'online'  — sale.order + a hosted Odoo checkout link the customer opens
  // 'prepaid' — SIMULATES a completed online (Stripe) payment: a PAID pos.order carrying a pos.payment
  //             row. This is the shape proven against the live database on 2026-09-18; see the comment
  //             above buildDraftPosOrder for why it is a payment row and not a gift-card reward line.
  const [payMode, setPayMode] = useState('lounge');
  // The till's own payment methods, with the account each one parks money on. Loaded per Point of Sale
  // because the list is per-config and the accounts are the whole point of choosing one.
  const [payMethods, setPayMethods] = useState(null);         // null = not loaded yet
  const [payMethodsStatus, setPayMethodsStatus] = useState({ text: '', cls: '' });
  const [payMethodId, setPayMethodId] = useState('');
  // The reference the simulated acquirer "returns". Regenerated per sale alongside the order uuid, so
  // a retry reuses it and a new sale gets a new one — the same idempotency rule as the order itself.
  const simRefRef = useRef(`pi_sim_${newUuid().replace(/-/g, '').slice(0, 24)}`);
  // Pay-at-the-lounge writes a DRAFT pos.order, exactly as the Odoo Ticket Booking tab does, so it
  // needs the same thing that page needs: an OPEN session on the Point of Sale being sold from.
  const [session, setSession] = useState(null);
  const [sessionStatus, setSessionStatus] = useState({ text: '', cls: '' });
  const [sessionBusy, setSessionBusy] = useState(false);
  // Idempotency keys (rule 4 in lib/odooPosOrder.js): stable across retries, rotated only after an
  // order is successfully posted, so pressing the button twice cannot write two orders.
  const orderUuidRef = useRef(newUuid());
  const lineUuidRef = useRef(newUuid());
  const saleIdentityRef = useRef('');
  const taxCacheRef = useRef(new Map());
  const [booking, setBooking] = useState(null);               // the result panel
  const [confirmStatus, setConfirmStatus] = useState({ text: '', cls: '' });
  const [busy, setBusy] = useState(false);
  // 'book' | 'remove'. The removal tab is deliberately a sibling of the booking flow rather than a
  // button inside it: it is the thing you reach for when something has already gone wrong, and it
  // should not be one mis-click away from an operator building a cart.
  const [tab, setTab] = useState('book');

  const configured = engineConfigured && odooConfigured;

  // --- bookable products = hub rows carrying BOTH ids --------------------------
  const bookableLinks = useMemo(
    () => (hubLinks || []).filter((l) => l[HUB_TMPL_FIELD] && l[HUB_SERVICE_FIELD]),
    [hubLinks]
  );

  // The field probe in lib/odooPosOrder.js caches a model's field list for the life of the tab. That is
  // right for one instance and wrong if the Odoo connection is repointed at another, so the cache is
  // dropped whenever the call context changes.
  useEffect(() => { resetFieldProbeCache(); taxCacheRef.current = new Map(); }, [odooCallCtx]);

  const loadCatalogue = useCallback(async () => {
    if (!configured) return;
    setCatalogueStatus({ text: 'Loading bookable products…', cls: '' });
    let links;
    try {
      links = await ngcpListArticleMedusaLinks();
    } catch (e) {
      // Without this the promise rejects unhandled and the status line sits on "Loading…" for ever.
      setHubLinks([]);
      setCatalogueStatus({ text: `✘ NGCP did not return the hub rows: ${e.message || e}`, cls: 'err' });
      return;
    }
    // A failed NGCP call must NOT read as "nothing is paired yet" — that sends the operator off to
    // create pairings that already exist. The helper returns rows on success and an error envelope
    // otherwise, so anything that is not an array is a failure, not an empty list.
    if (!Array.isArray(links)) {
      setHubLinks([]);
      setCatalogueStatus({
        text: `✘ NGCP did not return the hub rows${links && links.status ? ` (HTTP ${links.status})` : ''}. This is not the same as having none — nothing has been checked.`,
        cls: 'err',
      });
      return;
    }
    const rows = links;
    setHubLinks(rows);

    const pairs = rows.filter((l) => l[HUB_TMPL_FIELD] && l[HUB_SERVICE_FIELD]);
    if (pairs.length === 0) {
      setOdooProducts([]); setEngineProducts([]);
      setCatalogueStatus({
        text: 'No product is linked to both Odoo and BookingEngine yet. Pair them on the Manage Articles tab — the "Odoo product" and "BookingEngine" sub-tabs of the same hub row.',
        cls: 'warn',
      });
      return;
    }

    const tmplIds = Array.from(new Set(pairs.map((l) => Number(l[HUB_TMPL_FIELD]))));
    const [tmplResult, variantResult, engineList] = await Promise.all([
      odooCallCtx('product.template', 'read', { ids: tmplIds, fields: ['name', 'default_code', 'list_price', 'currency_id', 'active'] }),
      // sale.order.line.product_id is a product.product, NOT a template — the hub row stores the
      // template, so the variant has to be resolved before an order line can name it.
      odooCallCtx('product.product', 'search_read', {
        domain: [['product_tmpl_id', 'in', tmplIds]], fields: ['product_tmpl_id'], limit: 1000,
      }),
      // Names only — the ride list still works without them, so a failure here is not fatal. Paged the
      // same way as every other BookingEngine list in this app.
      fetchList(engineCallCtx, '/products?per_page=100').catch(() => []),
    ]);

    setOdooProducts(tmplResult.ok && Array.isArray(tmplResult.data) ? tmplResult.data : []);
    const variantMap = new Map();
    if (variantResult.ok && Array.isArray(variantResult.data)) {
      variantResult.data.forEach((v) => {
        const tmpl = Array.isArray(v.product_tmpl_id) ? v.product_tmpl_id[0] : v.product_tmpl_id;
        if (!variantMap.has(tmpl)) variantMap.set(tmpl, v.id);
      });
    }
    setOdooVariantByTmpl(variantMap);
    setEngineProducts(Array.isArray(engineList) ? engineList : []);
    setCatalogueStatus({ text: `${pairs.length} bookable product${pairs.length === 1 ? '' : 's'}.`, cls: 'ok' });
  }, [configured, odooCallCtx, engineCallCtx]);

  useEffect(() => { loadCatalogue(); }, [loadCatalogue]);

  // Companies, lounges, and whether Odoo can actually take an online payment at all.
  useEffect(() => {
    if (!odooConfigured) return;
    let cancelled = false;
    (async () => {
      const [companyResult, providerResult] = await Promise.all([
        odooCallCtx('res.company', 'search_read', { domain: [], fields: ['name', 'currency_id'], order: 'name asc', limit: 100 }),
        // `state` is 'disabled' | 'test' | 'enabled'. Anything other than disabled can take a payment
        // (test mode included, which is exactly what a simulator wants to be able to try).
        odooCallCtx('payment.provider', 'search_count', { domain: [['state', '!=', 'disabled']] }),
      ]);
      if (cancelled) return;
      const list = companyResult.ok && Array.isArray(companyResult.data) ? companyResult.data : [];
      setCompanies(list);
      // Separate from `companies.length` on purpose: "not loaded yet" and "loaded, and Odoo returned
      // none" are different states, and anything that waits on companies must not wait for ever on
      // the second one.
      setCompaniesLoaded(true);
      setCompaniesError(companyResult.ok ? '' : odooError(companyResult));
      setCompanyId((prev) => prev || (list[0] ? String(list[0].id) : ''));
      setProviderOk(providerResult.ok && typeof providerResult.data === 'number' ? providerResult.data > 0 : null);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // Lounges. `?per_page=100` matches every other BookingEngine list in this app — the default page
  // size is 1 on some deployments, and a silently truncated list is worse than a slow one.
  //
  // A failed call and an account with no Lounge at all used to look identical here: both ended as an
  // empty array behind a single "No lounge readable" option, which is a dead end for whoever is
  // standing in front of the screen. The three states are now kept apart — loading, failed (with the
  // reason and a retry), and genuinely empty (with where to go and create one) — because the fix is
  // different in each case.
  const loadLounges = useCallback(async () => {
    if (!engineConfigured) return;
    setLoungesLoading(true);
    setLoungesError('');
    try {
      setLounges(await fetchList(engineCallCtx, '/lounges?per_page=100'));
    } catch (e) {
      setLounges([]);
      setLoungesError(e.message || String(e));
    } finally {
      setLoungesLoading(false);
    }
  }, [engineConfigured, engineCallCtx]);

  useEffect(() => { loadLounges(); }, [loadLounges]);

  // =============================================================================================
  // THE VENUE IS A HUB ROW, NOT A BOOKINGENGINE LOUNGE
  // =============================================================================================
  //
  // Per "here we should see the lounges (Odoo POS) that are linked to a BookingEngine lounge. Then the
  // request to the booking engine will be done to the BookingEngine Lounge."
  //
  // A bare list of BookingEngine lounges is the wrong thing to choose from on this page. The sale
  // happens in Odoo, so the venue the operator recognises is the **Point of Sale** — and a lounge that
  // no POS points at cannot take the money for the ride it would hold. The pairing already exists and
  // is NGCP's to answer: `ngcp_location_link`, one row per tcPOS Location, carrying
  // `odoo_pos_config_id` and `hapio_location_id` side by side (the standing hub-row rule — the Odoo
  // link lives in the same row as Medusa's and BookingEngine's, never in a table of its own).
  //
  // So: the picker offers **rows that carry BOTH ids**, labelled by the Odoo POS, and the slot and
  // booking calls send that row's `hapio_location_id`. What is on screen and what goes on the wire are
  // deliberately different things.
  //
  // The two endpoints each return only their own column (that is how they were built for the Locations
  // page), so the join happens here on `kumo_location_id`. Note the useful consequence: the picker is
  // built from NGCP + Odoo alone, so it still works when the engine's `/lounges` list is down — only
  // the lounge's display NAME falls back to its id.
  const loadVenues = useCallback(async () => {
    // Gated on companiesLoaded, NOT on companies.length: an Odoo that returns no company at all would
    // otherwise leave this picker disabled for ever, blaming a missing pairing for a missing company.
    if (!odooConfigured || !companiesLoaded) return;
    const token = ++venueRunRef.current;
    const live = () => venueRunRef.current === token;
    setVenuesLoading(true);
    setVenuesError('');
    setPosNamesError('');
    try {
      const [odooRaw, hapioRaw] = await Promise.all([
        ngcpListLocationOdooLinks(),
        ngcpListLocationHapioLinks(),
      ]);
      // Neither helper throws on an HTTP error — one returns an envelope, the other hands back
      // whatever JSON came with the error — so "not an array" is the only honest failure test. Reading
      // it as an empty list is the bug this page already fixed once for /lounges.
      if (!Array.isArray(odooRaw) || !Array.isArray(hapioRaw)) {
        const status = (odooRaw && odooRaw.status) || (hapioRaw && hapioRaw.status);
        throw new Error(`NGCP did not return the location links${status ? ` (HTTP ${status})` : ''}`);
      }
      const odooRows = odooRaw;
      const hapioRows = hapioRaw;
      const loungeByLocation = new Map(hapioRows.map((r) => [String(r.kumo_location_id), r.hapio_location_id]));

      const paired = odooRows
        .filter((r) => loungeByLocation.get(String(r.kumo_location_id)))
        .map((r) => ({
          locationId: String(r.kumo_location_id),
          posConfigId: Number(r.odoo_pos_config_id),
          engineLoungeId: loungeByLocation.get(String(r.kumo_location_id)),
          posName: '',
          posCompanyId: null,
          posCompanyName: '',
        }));

      if (paired.length > 0) {
        // Every company at once — a POS belonging to a company other than the one selected must still
        // be nameable, precisely so the mismatch can be pointed out rather than hidden.
        const posResult = await odooCallCtx('pos.config', 'read', {
          ids: paired.map((p) => p.posConfigId),
          fields: ['name', 'company_id'],
          ...(companies.length > 0 ? { context: { allowed_company_ids: companies.map((c) => c.id) } } : {}),
        });
        if (posResult.ok && Array.isArray(posResult.data)) {
          const byId = new Map(posResult.data.map((c) => [c.id, c]));
          paired.forEach((p) => {
            const cfg = byId.get(p.posConfigId);
            if (!cfg) return;
            p.posName = cfg.name || '';
            p.posCompanyId = Array.isArray(cfg.company_id) ? cfg.company_id[0] : null;
            p.posCompanyName = Array.isArray(cfg.company_id) ? cfg.company_id[1] : '';
          });
        } else if (live()) {
          // Without a company per POS the mismatch warning below cannot fire — and it would be
          // silenced by exactly the failure that makes it most likely. Say so instead.
          setPosNamesError(odooError(posResult));
        }
      }

      if (!live()) return;
      setVenues(paired);
      setVenueKey((prev) => (prev && paired.some((p) => p.locationId === prev) ? prev : ''));
    } catch (e) {
      if (!live()) return;
      setVenues([]);
      setVenueKey('');   // a key kept against an empty list renders a blank, unchangeable select
      setVenuesError(e.message || String(e));
    } finally {
      if (live()) setVenuesLoading(false);
    }
  }, [odooConfigured, companiesLoaded, companies, odooCallCtx]);

  useEffect(() => { loadVenues(); }, [loadVenues]);

  const venueList = venues || [];
  const loungeNameById = useMemo(
    () => new Map((lounges || []).map((l) => [String(l.id), l.name || ''])),
    [lounges]
  );
  const selectedVenue = useMemo(
    () => (venues || []).find((v) => v.locationId === String(venueKey)) || null,
    [venues, venueKey]
  );
  // What actually goes to BookingEngine. Everything downstream — slots, the booking POST — uses this,
  // never the id of the thing the operator clicked.
  const loungeId = selectedVenue ? selectedVenue.engineLoungeId : '';
  // A POS in another company would put the ride's money in a different company from the venue selling
  // it. Not blocked (the simulator is allowed to try it), but never silent.
  const companyMismatch = !!(selectedVenue && selectedVenue.posCompanyId
    && companyId && String(selectedVenue.posCompanyId) !== String(companyId));

  const selectedLink = useMemo(
    () => bookableLinks.find((l) => String(l[HUB_TMPL_FIELD]) === String(selectedTmplId)) || null,
    [bookableLinks, selectedTmplId]
  );
  const selectedProduct = useMemo(
    () => odooProducts.find((p) => String(p.id) === String(selectedTmplId)) || null,
    [odooProducts, selectedTmplId]
  );
  const company = useMemo(
    () => companies.find((c) => String(c.id) === String(companyId)) || null,
    [companies, companyId]
  );
  const currency = Array.isArray(company?.currency_id) ? company.currency_id[1] : '';

  // Catalogue price prefills the line, and stays editable: resolving a pricelist properly needs Odoo's
  // own price computation, which is not reachable through this proxy — so the number is shown for what
  // it is rather than dressed up as a pricelist result.
  useEffect(() => {
    if (selectedProduct) setUnitPrice(String(selectedProduct.list_price ?? ''));
  }, [selectedProduct]);

  // --- slots -------------------------------------------------------------------
  // `slots === null` means "nothing has been asked for yet", NOT "in flight" — with a ride picked but
  // no Lounge, the early return below leaves it null forever, and a panel that keys its spinner off
  // null then says "Loading…" until the end of time. `slotsLoading` is the in-flight flag, and the
  // render distinguishes the two waits (no ride / no lounge) by name.
  // The run token is not hygiene here, it is correctness: switch venue while a slot fetch is in
  // flight and a late response would repaint the OLD lounge's slots under the NEW lounge id. Clicking
  // one then POSTs a resource from lounge A with `lounge_id` B — and because this page holds the slot
  // BEFORE writing the sale order, that wrong hold is real and needs a human to undo it.
  const loadSlots = useCallback(async () => {
    const token = ++slotRunRef.current;
    const live = () => slotRunRef.current === token;
    setSelectedSlot(null);
    if (!selectedLink || !loungeId || !dayKey) {
      setSlots(null);
      setSlotsLoading(false);
      setSlotStatus({ text: '', cls: '' });
      return;
    }
    setSlots(null);
    setSlotsLoading(true);
    setSlotStatus({ text: 'Loading slots…', cls: '' });
    try {
      const { from, to } = dayRangeForKey(dayKey);
      const raw = await fetchAllBookableSlots(engineCallCtx, selectedLink[HUB_SERVICE_FIELD], { from, to, lounge: loungeId });
      if (!live()) return;
      const mapped = mapAndSortSlots(raw);
      setSlots(mapped);
      setSlotStatus(mapped.length === 0
        ? { text: 'No free slot that day.', cls: 'warn' }
        : { text: `${mapped.length} slot${mapped.length === 1 ? '' : 's'} free.`, cls: 'ok' });
    } catch (e) {
      if (!live()) return;
      setSlots([]);
      setSlotStatus({ text: `✘ ${e.message}`, cls: 'err' });
    } finally {
      if (live()) setSlotsLoading(false);
    }
  }, [selectedLink, loungeId, dayKey, engineCallCtx, slotRefresh]);

  useEffect(() => { loadSlots(); }, [loadSlots]);

  // --- the cart: holding, releasing, expiry ------------------------------------
  //
  // HOLD_TTL_SECONDS is the engine's own default (EngineSettings.DefaultHoldTtlSeconds = 900); its
  // maximum is 3600, and sending more than that is a 422. Sent explicitly rather than relied upon,
  // because the number is shown to the operator as a countdown and the two must agree.
  const HOLD_TTL_SECONDS = 900;

  useEffect(() => {
    if (cart.length === 0) return undefined;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [cart.length]);

  // An engine that does not echo `hold_expires_at`, or echoes something unparseable, must not produce a
  // line that never expires: the hold lapses regardless, and a line that looks alive for ever is how a
  // sale reaches the till for a slot that went back on sale twenty minutes ago. `addedAt + TTL` is what
  // we asked the engine for, so it is the honest fallback.
  const holdExpiryMs = (line) => {
    const stamps = line.bookings
      .map((b) => (b.holdExpiresAt ? new Date(b.holdExpiresAt).getTime() : NaN))
      .filter((t) => Number.isFinite(t));
    if (stamps.length === line.bookings.length && stamps.length > 0) return Math.min(...stamps);
    return line.addedAt + HOLD_TTL_SECONDS * 1000;
  };
  // A finalised line is a real booking, not a hold: it has no countdown and cannot expire.
  const lineFinalised = (line) => line.bookings.every((b) => b.finalised);
  const secondsLeft = (line) => (lineFinalised(line) ? null : Math.floor((holdExpiryMs(line) - nowTick) / 1000));
  const lineExpired = (line) => { const left = secondsLeft(line); return left !== null && left <= 0; };
  const anyExpired = cart.some(lineExpired);
  // A line whose price was cleared is not a free ride — it is a line nobody has priced. The screen, the
  // POS order and the sale order would each substitute a different number for '', so it is refused.
  const linePriceMissing = (line) => line.priceUnit === '' || line.priceUnit === null
    || !Number.isFinite(Number(line.priceUnit));
  const anyPriceMissing = cart.some(linePriceMissing);
  const cartTotal = cart.reduce((sum, l) => sum + (linePriceMissing(l) ? 0 : Number(l.priceUnit)) * l.qty, 0);
  // A pos.order belongs to one session, which belongs to one Point of Sale — so a cart belongs to one
  // venue. Locking the picker is the honest version of that; silently splitting the order into two
  // documents, or booking at one venue and billing at another, is not.
  const venueLocked = cart.length > 0;

  // Releasing a line is ONE call on its group, not one per seat. Best effort, and the caller says so:
  // a hold that cannot be cancelled simply expires on its own within the TTL, and reporting a fake
  // failure for that would be worse than letting it lapse.
  //
  // Cancelling is idempotent and, since the engine's 2026-09-22 revision, always succeeds - a
  // cancellation inside the Product's threshold is recorded on the row and reported with
  // `x-warning: inside_cancelation_threshold` rather than refused with 409 `cancelation_too_late`.
  // There is no "too late to release a hold" branch to write.
  async function releaseLineHolds(line) {
    if (!line?.groupId) return true;
    return releaseGroup(engineCallCtx, line.groupId);
  }

  async function addToCart() {
    // `busy` as well as `adding`: a line added while a confirm is in flight would be wiped by the
    // finishSale() that ends it, leaving its holds alive, invisible and unreleased.
    if (adding || busy || !selectedLink || !loungeId || !selectedSlot || !selectedProduct) return;
    const wanted = Math.max(1, Number(qty) || 1);
    const free = selectedSlot.freeResourceIds || [];
    if (free.length < wanted) {
      setAddStatus({ text: `✘ That slot has ${free.length} free resource${free.length === 1 ? '' : 's'}, so ${wanted} seat${wanted === 1 ? '' : 's'} cannot be held. Reduce the quantity or pick another slot.`, cls: 'err' });
      return;
    }
    setAdding(true);
    setAddStatus({ text: `Holding ${wanted} seat${wanted === 1 ? '' : 's'} in BookingEngine…`, cls: '' });

    // ONE ATOMIC GROUP for the whole line. Each member names its own seat - these are capacity-1
    // Resources, so `units` stays at its default of 1 and the quantity lives in how many members
    // there are, not in a member's units.
    //
    // On failure there is nothing to unwind and nothing to apologise for: the engine persisted
    // neither the members nor the group row. The old loop had to release what it had already placed,
    // and that unwinding was itself a call that could fail - which is why its error message had a
    // branch about holds it could not release.
    let held;
    try {
      held = await holdMultiPlayerRideBooking(engineCallCtx, {
        count: wanted, // multi-player ride booking: the engine chooses the rigs
        productId: selectedLink[HUB_SERVICE_FIELD],
        loungeId,
        startsAt: selectedSlot.startsAt,
        endsAt: selectedSlot.endsAt,
        holdTtlSeconds: HOLD_TTL_SECONDS,
        metadata: { ngcp_source: 'odoo-ride-booking', ngcp_stage: 'cart-hold' },
      });
    } catch (e) {
      setAdding(false);
      // `failed_index` names which seat the engine refused, so the message can point at the machine
      // rather than at the request. Someone else took it between the slot list being drawn and this
      // click, which is exactly what a 15-minute-old slot list is expected to be wrong about.
      const which = Number.isInteger(e.failedIndex)
        ? ` Seat ${e.failedIndex + 1} of ${wanted} was the one refused${e.failedResourceId ? ` (resource ${e.failedResourceId})` : ''}.`
        : '';
      setAddStatus({
        text: `✘ The line could not be held: ${e.message}.${which} Nothing was reserved —`
          + ' the group is placed as one transaction, so a refusal leaves no half-held line behind.'
          + ' Refresh the slot and try again.',
        cls: 'err',
      });
      setSlotRefresh((n) => n + 1);
      return;
    }

    const made = held.bookings;

    setCart((prev) => [...prev, {
      key: `${selectedTmplId}|${selectedSlot.startsAt}|${Date.now()}`,
      tmplId: String(selectedTmplId),
      serviceId: selectedLink[HUB_SERVICE_FIELD],
      productName: selectedProduct.name || `Odoo #${selectedTmplId}`,
      startsAt: selectedSlot.startsAt,
      endsAt: selectedSlot.endsAt,
      qty: wanted,
      // `Number(x) || fallback` would be wrong here for the same reason it is wrong at confirm time:
      // 0 is falsy, and a comped ride is a real thing to type.
      priceUnit: (unitPrice === '' || !Number.isFinite(Number(unitPrice)))
        ? (Number(selectedProduct.list_price) || 0) : Number(unitPrice),
      addedAt: Date.now(),
      // A REAL uuid per line, generated ONCE here so it is stable across confirm retries. It used to be
      // derived from the order uuid and the cart key — unique, but not a uuid, and the POS indexes
      // pos.order.line by this field and uses it as the preparation key.
      lineUuid: newUuid(),
      // The group is what the line IS, to the engine. Releasing, and knowing which seats belong
      // together, both go through it rather than through the member ids.
      groupId: held.groupId,
      bookings: made,
    }]);
    setAdding(false);
    setSelectedSlot(null);
    setQty(1);
    setNowTick(Date.now());   // the interval starts on the next second; the first render must be right
    setAddStatus({
      text: `✔ ${wanted} seat${wanted === 1 ? '' : 's'} held for ${Math.round(HOLD_TTL_SECONDS / 60)} minutes — that slot is off sale for everyone else until the hold lapses or the order is confirmed.`,
      cls: 'ok',
    });
    // The day's picture changed: the seats just held are no longer free.
    setSlotRefresh((n) => n + 1);
  }

  async function removeLine(key) {
    const line = cart.find((l) => l.key === key);
    if (!line || busy) return;
    // A FINALISED booking is a real, confirmed booking — DELETE would cancel a customer's ride. This
    // is reachable: a confirm that finalises the holds and is then refused by Odoo leaves final
    // bookings sitting in the cart, and the message on that branch tells the operator to take a line
    // out. Removing the line from the screen is fine; cancelling those bookings is not, and is left to
    // a human with the ids in front of them.
    const stillHolds = line.bookings.filter((b) => !b.finalised).map((b) => b.id);
    const alreadyFinal = line.bookings.filter((b) => b.finalised).map((b) => b.id);
    setCart((prev) => prev.filter((l) => l.key !== key));

    // Cancelling the GROUP cancels every member, including any that were already finalised - which is
    // why this only runs when none of them was. A group whose seats are half-finalised is left alone
    // and handed to a human with the ids, exactly as before.
    const released = alreadyFinal.length ? true : await releaseLineHolds(line);
    const failed = released ? [] : stillHolds;
    if (alreadyFinal.length) {
      setAddStatus({
        text: `⚠ Line removed from the cart, but ${alreadyFinal.length} of its seat(s) were already FINALISED (${alreadyFinal.join(', ')}) and have NOT been cancelled — those are real bookings. Cancel them in BookingEngine if the customer is not coming.`,
        cls: 'warn',
      });
      setSlotRefresh((n) => n + 1);
      return;
    }
    setAddStatus(failed.length
      ? { text: `⚠ Line removed, but ${failed.length} hold(s) could not be cancelled (${failed.join(', ')}). They lapse on their own within ${Math.round(HOLD_TTL_SECONDS / 60)} minutes.`, cls: 'warn' }
      : { text: '✔ Line removed and its holds released.', cls: 'ok' });
    setSlotRefresh((n) => n + 1);
  }

  function setLinePrice(key, value) {
    setCart((prev) => prev.map((l) => (l.key === key ? { ...l, priceUnit: value } : l)));
  }

  // --- customer ----------------------------------------------------------------
  async function searchPartners() {
    const term = partnerQuery.trim();
    if (!term) { setPartnerResults([]); return; }
    const result = await odooCallCtx('res.partner', 'name_search', {
      name: term, domain: [], operator: 'ilike', limit: 20,
    });
    setPartnerResults(result.ok && Array.isArray(result.data)
      ? result.data.map((pair) => ({ id: pair[0], name: pair[1] }))
      : []);
  }

  async function createPartner() {
    const name = newPartnerName.trim();
    if (!name) { setPartnerStatus({ text: '✘ A name is required.', cls: 'err' }); return; }
    const vals = { name };
    if (newPartnerEmail.trim()) vals.email = newPartnerEmail.trim();
    const result = await odooCallCtx('res.partner', 'create', { vals_list: [vals] });
    if (!result.ok) {
      setPartnerStatus({ text: `✘ Could not create the customer (${result.status}): ${odooError(result)}`, cls: 'err' });
      return;
    }
    const id = Array.isArray(result.data) ? result.data[0] : result.data;
    setPartner({ id, name });
    setPartnerStatus({ text: `✔ Customer created (id ${id}).`, cls: 'ok' });
    setNewPartnerName(''); setNewPartnerEmail('');
  }

  // --- the POS session the lounge order will belong to ---------------------------
  // Looked up per Point of Sale, never opened behind the operator's back: opening a session is a real
  // till event with a business date on it, and this page is not the right place to do that silently.
  const posConfigId = selectedVenue ? selectedVenue.posConfigId : null;
  // DELIBERATELY NOT `|| companyId`. When pos.config could not be read, the POS's company is unknown —
  // and quietly substituting the operator's selection would filter the product's taxes to a company
  // that may not own this till. That is the one path where a wrong-company RATE can reach
  // price_subtotal, so the lounge order is blocked instead (see canConfirm).
  const posCompanyId = selectedVenue ? selectedVenue.posCompanyId : null;

  // CLEAR FIRST, UNCONDITIONALLY. The old session must not survive into the window where the new POS's
  // read is still in flight: an operator switching from a POS with an open session to one without would
  // otherwise still satisfy `canConfirm`, and the order would be posted into the PREVIOUS till's
  // session while the slot is held at the new venue. The session is also tagged with the POS it was
  // read for, so confirmBooking can refuse a pair that does not match rather than trusting a flag.
  useEffect(() => {
    setSession(null);
    if (!odooConfigured || !posConfigId) { setSessionStatus({ text: '', cls: '' }); return; }
    let cancelled = false;
    setSessionStatus({ text: 'Checking the POS session…', cls: '' });
    findOpenSession(odooCallCtx, posConfigId).then((r) => {
      if (cancelled) return;
      if (r.error) { setSession(null); setSessionStatus({ text: `✘ Could not read the POS session: ${r.error}`, cls: 'err' }); return; }
      const found = r.session ? { ...r.session, posConfigId } : null;
      setSession(found);
      if (found && found.state === 'opened') {
        setSessionStatus({ text: `Session ${found.name || found.id} is open — a lounge order can be recalled at this till.`, cls: 'ok' });
      } else if (found && found.state === 'opening_control') {
        setSessionStatus({ text: `Session ${found.name || found.id} exists but is still in opening control. It has to be opened before it can take an order.`, cls: 'warn' });
      } else if (found && found.state === 'closing_control') {
        // Odoo refuses to create a session while one is unclosed, so offering "Open a session" here
        // would be a button that cannot work. Say what actually has to happen instead.
        setSessionStatus({ text: `Session ${found.name || found.id} is being closed. Finish closing it in Odoo, then open a new one — a new session cannot be created while this one is unclosed.`, cls: 'warn' });
      } else {
        setSessionStatus({ text: 'No open session on this Point of Sale. An order cannot be created until one is open.', cls: 'warn' });
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured, posConfigId]);

  async function handleOpenSession() {
    if (!posConfigId || sessionBusy) return;
    setSessionBusy(true);
    setSessionStatus({ text: 'Opening a session…', cls: '' });
    // ensureOpenSession, not openSession: a session already sitting in `opening_control` is FINISHED
    // rather than duplicated. Creating a second one there fails in real Odoo (a session must be closed
    // first), which would leave the operator at a dead end with the one-click fix unused.
    const r = await ensureOpenSession(odooCallCtx, posConfigId, {
      openIfMissing: true, note: 'Opened from the NGCP Structure Simulator (ride booking).',
    });
    setSessionBusy(false);
    if (r.error) { setSessionStatus({ text: `✘ ${r.error}`, cls: 'err' }); return; }
    if (!r.session) { setSessionStatus({ text: '✘ No session could be opened on this Point of Sale.', cls: 'err' }); return; }
    setSession({ ...r.session, posConfigId });
    setSessionStatus({ text: `✔ Session ${r.session.name || r.session.id} is open.`, cls: 'ok' });
  }

  const sessionOpen = !!(session && session.state === 'opened' && session.posConfigId === posConfigId);

  // THE UUID IDENTIFIES THE SALE, NOT THE TAB. Keeping one uuid until a post succeeds makes a retry a
  // retry — but it also means that after a failed or ambiguous post, serving the NEXT customer would
  // reuse it, and sync_from_ui rewrites a CREATE whose uuid already exists into an UPDATE: the second
  // customer's line, partner and session written over the first customer's order. So the keys are tied
  // to what makes this sale this sale. Same venue, slot, product and customer → same uuid → a retry.
  // Anything else → a new uuid → a new order.
  // THE IDENTITY IS THE CART, NOT THE PICKERS. It was the pickers, which made it both too volatile and
  // too coarse: clicking a slot button to look at availability rotated the uuid and turned the promised
  // retry into a SECOND order, while removing a cart line did not rotate it, so a retry reused the
  // order uuid with a different set of lines. The seats being sold and the customer buying them are
  // what make this sale this sale.
  //
  // The partner's NAME is in it as well as its id: `res.partner/create` returning an unexpected shape
  // leaves `partner.id` undefined, and two different customers would then look like one sale.
  const saleIdentity = [
    venueKey,
    cart.map((l) => `${l.tmplId}@${l.startsAt}×${l.qty}`).join(','),
    partner?.id ?? '', partner?.name || '',
  ].join('|');
  useEffect(() => {
    if (saleIdentityRef.current === saleIdentity) return;
    saleIdentityRef.current = saleIdentity;
    orderUuidRef.current = newUuid();
    lineUuidRef.current = newUuid();
    simRefRef.current = `pi_sim_${newUuid().replace(/-/g, '').slice(0, 24)}`;
  }, [saleIdentity]);

  // The till's payment methods, reloaded whenever the Point of Sale changes. A method chosen for one
  // till is not valid on another, so the selection is dropped with the list rather than carried over —
  // Odoo would refuse the order, but only after the seats were already finalised.
  useEffect(() => {
    let cancelled = false;
    setPayMethods(null);
    setPayMethodId('');
    if (!odooConfigured || !posConfigId) { setPayMethodsStatus({ text: '', cls: '' }); return undefined; }
    setPayMethodsStatus({ text: 'Reading this till’s payment methods…', cls: '' });
    listPosPaymentMethods(odooCallCtx, posConfigId).then((r) => {
      if (cancelled) return;
      if (r.error) { setPayMethods([]); setPayMethodsStatus({ text: `✘ ${r.error}`, cls: 'err' }); return; }
      const methods = r.methods || [];
      setPayMethods(methods);
      setPayMethodsStatus(methods.length ? { text: '', cls: '' }
        : { text: '⚠ This Point of Sale has no payment methods enabled, so a paid order cannot be written to it.', cls: 'warn' });
      // Preselect the one that looks like a prepayment slot rather than picking arbitrarily. Cash is
      // never a candidate: money taken online did not arrive in a drawer.
      const nonCash = methods.filter((m) => m.type !== 'cash');
      const prepaid = nonCash.find((m) => /prepaid|online|stripe/i.test(m.name));
      if (prepaid) setPayMethodId(String(prepaid.id));
    });
    return () => { cancelled = true; };
  }, [odooConfigured, posConfigId, odooCallCtx]);

  const selectedPayMethod = useMemo(
    () => (payMethods || []).find((m) => String(m.id) === String(payMethodId)) || null,
    [payMethods, payMethodId]
  );

  // --- confirm -----------------------------------------------------------------
  // Pay at the lounge needs an open session as much as it needs a cart: a draft pos.order has to
  // belong to the session the till will recall it from. So does a prepaid order — it is the same
  // document, just already settled — and that one additionally needs a payment method to settle it on.
  const needsSession = payMode === 'lounge' || payMode === 'prepaid';
  const canConfirm = !!(cart.length > 0 && !anyExpired && !anyPriceMissing && partner && companyId && !busy
    && (!needsSession || (sessionOpen && posCompanyId))
    && (payMode !== 'prepaid' || selectedPayMethod));

  // Every call in here goes through a bare fetch, which REJECTS on a dropped connection rather than
  // returning the {ok:false} envelope the branches below test. Without this wrapper a dead connection
  // mid-confirm leaves the button stuck on "Working…" with nothing on screen saying what happened to
  // bookings that may already have been finalised.
  async function confirmBooking() {
    const progress = { finalised: [] };
    try {
      await runConfirm(progress);
    } catch (e) {
      setBusy(false);
      setConfirmStatus({
        text: `✘ The call failed part-way through: ${e.message || e}.`
          + (progress.finalised.length
            ? ` ${progress.finalised.length} booking(s) were already finalised (${progress.finalised.join(', ')}) — check Odoo for an order before retrying, and cancel those bookings if none exists.`
            : ' No seat was confirmed finalised — but the call that failed may still have been applied,'
              + ' so check the bookings in BookingEngine before retrying rather than assuming nothing happened.'),
        cls: 'err',
      });
    }
  }

  async function runConfirm(progress) {
    if (!canConfirm) return;
    setBusy(true);
    setBooking(null);

    // 1. FINALISE THE HOLDS FIRST. The engine's Finalize never re-checks availability (FR-29) — the
    // slot was held at add-to-cart time — so the only way this fails is an expired hold, and it fails
    // before any money document exists. Doing it the other way round risks an order the customer owes
    // money on for a slot that has just lapsed.
    //
    // WHAT ALREADY HAPPENED IS REMEMBERED. A booking that a previous attempt finalised has no live hold
    // left, so finalising it again answers 409 `hold_expired` — and a retry that re-ran the whole loop
    // would read that as "the holds lapsed", refuse to write the order and advise cancelling bookings
    // that are actually confirmed. The flag is written back into the cart, so the retry the failure
    // messages promise is a retry of what is left, not of everything.
    setConfirmStatus({ text: 'Finalising the held slots…', cls: '' });
    const allBookings = cart.flatMap((l) => l.bookings.map((b) => ({ ...b, line: l })));
    const failed = [];
    const nowFinal = [];
    for (const b of allBookings) {
      if (b.finalised) { progress.finalised.push(b.id); continue; }
      const r = await engineCallCtx('PATCH', `/bookings/${b.id}`, {
        is_temporary: false,
        metadata: { name: partner.name, ngcp_stage: 'confirmed' },
      });
      // Same envelope test as addToCart: this engine can answer 200 with `success:false`, and treating
      // that as a finalised seat would put an unconfirmed hold on a real order.
      if (r.ok && r.data?.success !== false) { progress.finalised.push(b.id); nowFinal.push(b.id); }
      else failed.push({ id: b.id, line: b.line, reason: errorMessage(r) });
    }
    if (nowFinal.length) {
      const finalSet = new Set(nowFinal);
      setCart((prev) => prev.map((l) => ({
        ...l,
        bookings: l.bookings.map((b) => (finalSet.has(b.id) ? { ...b, finalised: true } : b)),
      })));
    }
    if (failed.length) {
      setBusy(false);
      setBooking({ finalised: progress.finalised, failed: failed.map((f) => ({ id: f.id, reason: f.reason })) });
      setConfirmStatus({
        text: `✘ ${failed.length} of ${allBookings.length} seat(s) could not be finalised — most likely the hold ran out: ${failed[0].reason}. NO order was created. `
          + (progress.finalised.length
            ? `${progress.finalised.length} seat(s) ARE now final bookings (${progress.finalised.join(', ')}); remove the lost line and confirm again, or cancel those in BookingEngine.`
            : 'Remove the expired line and book that slot again.'),
        cls: 'err',
      });
      return;
    }

    // 2. the money document — one line per cart line, on whichever document the payment mode needs.
    // 'lounge' and 'prepaid' write the SAME pos.order through the same pricing; the only difference is
    // whether a pos.payment row is attached, which is what flips it from draft to paid.
    if (payMode === 'lounge' || payMode === 'prepaid') {
      // Re-checked here and not only in canConfirm: the session is read asynchronously per Point of
      // Sale, and an order must never be written into a session belonging to a different till from the
      // one these slots were held at.
      if (!session || session.state !== 'opened' || session.posConfigId !== posConfigId) {
        setBusy(false);
        setBooking({ finalised: progress.finalised, orphaned: true });
        setConfirmStatus({ text: `✘ The open session for this Point of Sale could not be confirmed, so no order was written. The seats ARE booked (${progress.finalised.join(', ')}) — open a session and press the button again, or cancel them in BookingEngine.`, cls: 'err' });
        return;
      }
      // Re-checked for the same reason: the method list is reloaded asynchronously per till, so a
      // method chosen for the previous Point of Sale must not settle an order on this one.
      if (payMode === 'prepaid'
        && (!selectedPayMethod || !(payMethods || []).some((m) => m.id === selectedPayMethod.id))) {
        setBusy(false);
        setBooking({ finalised: progress.finalised, orphaned: true });
        setConfirmStatus({ text: `✘ No payment method is selected for this Point of Sale, so nothing was written rather than an order Odoo would refuse. The seats ARE booked (${progress.finalised.join(', ')}).`, cls: 'err' });
        return;
      }

      setConfirmStatus({ text: 'Slots booked. Pricing the lines in Odoo…', cls: '' });
      const priced = [];
      for (const line of cart) {
        const product = await resolvePosProduct(odooCallCtx, line.tmplId, posCompanyId);
        if (product.error) {
          setBusy(false);
          setBooking({ finalised: progress.finalised, orphaned: true });
          setConfirmStatus({ text: `✘ ${line.productName}: ${product.error} No order was created, and the seats ARE booked (${progress.finalised.join(', ')}).`, cls: 'err' });
          return;
        }
        // `|| priceUnit` would be wrong: 0 is falsy, and a comped ride is a real thing to type.
        const typed = Number(line.priceUnit);
        const effectiveUnitPrice = (line.priceUnit === '' || line.priceUnit === null || !Number.isFinite(typed))
          ? product.priceUnit : typed;
        const amounts = await priceLine(
          odooCallCtx, { ...product, priceUnit: effectiveUnitPrice }, line.qty, taxCacheRef.current
        );
        if (amounts.error) {
          setBusy(false);
          setBooking({ finalised: progress.finalised, orphaned: true });
          setConfirmStatus({ text: `✘ ${line.productName} could not be priced: ${amounts.error} No order was created, and the seats ARE booked (${progress.finalised.join(', ')}).`, cls: 'err' });
          return;
        }
        priced.push({ line, product, effectiveUnitPrice, amounts });
      }

      setConfirmStatus({
        text: payMode === 'prepaid'
          ? 'Simulating the online payment and creating the paid POS order in Odoo…'
          : 'Creating the open POS order in Odoo…',
        cls: '',
      });
      // WHICH DATE THE ORDER IS FOR. `date_order` is when the sale happened and the session carries
      // today's business date, so neither says "this ride is next Saturday". `internal_note` carries the
      // list, and each line's `full_product_name` carries its own slot.
      //
      // NOT `preset_time` — see the warning in lib/odooPosOrder.js. It is half of Odoo's preset
      // mechanism, and an hour with no preset behind it crashed the POS client's order list.
      const posFields = await probeFields(odooCallCtx, 'pos.order',
        ['internal_note', 'floating_order_name'], { allowEmpty: true });
      // ONE STRING PER EXPERIENCE, not one blob: the POS turns these into tags
      // (`<TagsList tags="getInternalNotes()"/>`), so a tag per booking is what it is built for.
      const scheduleNote = cart
        .map((l) => `${l.qty}× ${l.productName} — ${new Date(l.startsAt).toLocaleString()}`);

      // THE SIMULATED PAYMENT. The amount is the sum of the ALREADY-ROUNDED line totals that Odoo
      // computed — never a separately derived number, because a payment that disagrees with the lines
      // by a cent is an order the till cannot close, and Odoo stores whatever it is given.
      const orderTotalIncl = payMode === 'prepaid'
        ? Math.round(priced.reduce((sum, p) => sum + Math.round(p.amounts.subtotalIncl * 100), 0)) / 100
        : 0;
      const simPayments = payMode === 'prepaid' ? [{
        paymentMethodId: selectedPayMethod.id,
        amount: orderTotalIncl,
        transactionId: simRefRef.current,
        // What the booking is, in the acquirer's own reference slot — this is what reconciliation is
        // done on, so it carries the thing a human would search for.
        reference: `NGCP ${partner.name}`,
        // `payment_date` is readonly on pos.payment (Odoo stamps it at creation), so the moment the
        // money was actually taken has to live here or be lost. SIMULATED is in the text on purpose:
        // nothing in this tab has spoken to Stripe, and a reference that looks real in a ledger a year
        // from now is worse than no reference.
        ticket: `SIMULATED online payment — no acquirer was contacted. ${new Date().toISOString()}`,
      }] : undefined;

      const order = buildDraftPosOrder({
        payments: simPayments,
        note: scheduleNote,
        // The name the till shows in its order list — and, on a restaurant config, what stops this
        // order being adopted as the register's own "direct sale". The POS names a tableless order
        // after its customer; so does this.
        floatingOrderName: partner.name,
        supportedFields: new Set(posFields),
        sessionId: session.id,
        companyId: posCompanyId,
        partnerId: partner.id,
        orderUuid: orderUuidRef.current,
        lines: priced.map((p) => ({
          // The line's OWN uuid, generated when it entered the cart: stable across retries (so a retry
          // updates the same line rather than adding one) and unique per line (so removing a line and
          // retrying cannot make Odoo rewrite the first product's line into the second's).
          lineUuid: p.line.lineUuid,
          productId: p.product.productId,
          quantity: p.line.qty,
          priceUnit: p.effectiveUnitPrice,
          taxIds: p.product.tax.ids,
          subtotalExcl: p.amounts.subtotalExcl,
          subtotalIncl: p.amounts.subtotalIncl,
          // What the POS prints on the receipt and shows in its order list — the ride and the slot
          // time are exactly what someone checking an order at the counter wants to see.
          fullProductName: `${p.product.name} — ${new Date(p.line.startsAt).toLocaleString()}`,
        })),
        now: new Date(),
      });
      const posted = await postPosOrder(odooCallCtx, order, posCompanyId);
      if (posted.error) {
        setBusy(false);
        setBooking({ finalised: progress.finalised, orphaned: true });
        setConfirmStatus({ text: `✘ Odoo refused the POS order: ${posted.error}. The seats ARE booked (${progress.finalised.join(', ')}) — the order uuid is stable, so pressing the button again retries the SAME order rather than writing a second one, or cancel the bookings in BookingEngine if you are giving up on this sale.`, cls: 'err' });
        return;
      }
      if (posted.ambiguous) {
        setBusy(false);
        setBooking({ finalised: progress.finalised, orphaned: true });
        setConfirmStatus({ text: `⚠ Odoo accepted the call but returned no POS order — it may or may not exist. Check Point of Sale ▸ Orders before doing anything else: pressing the button again writes to the SAME order (safe). The seats are booked (${progress.finalised.join(', ')}).`, cls: 'warn' });
        return;
      }

      const record = posted.record || {};
      const prepaid = payMode === 'prepaid';
      const stampFailures = await stampBookings(allBookings, {
        ngcp_odoo_pos_order_id: String(posted.id),
        ngcp_odoo_pos_reference: String(record.pos_reference || ''),
        ngcp_odoo_tracking_number: String(record.tracking_number || ''),
        ngcp_odoo_paid: prepaid ? 'true' : 'false',
        ngcp_odoo_order_state: prepaid ? 'paid' : 'open',
        // Only stamped when there is one, so a lounge booking is not given an empty reference field
        // that later looks like a payment that went missing.
        ...(prepaid ? { ngcp_payment_reference: simRefRef.current } : {}),
      });

      finishSale();
      const orderLabel = record.tracking_number
        ? `#${record.tracking_number}` : (record.pos_reference || posted.id);
      setBooking({
        payMode, bookings: allBookings.map((b) => b.id), posOrderId: posted.id, posOrder: record,
        priceSource: priced.every((p) => p.amounts.source === 'odoo') ? 'odoo' : 'local',
        lineCount: cart.length, seatCount: allBookings.length,
        // Shown in the result panel so the simulation is legible afterwards, not only while it runs.
        ...(prepaid ? {
          paymentRef: simRefRef.current,
          paymentMethod: selectedPayMethod,
          paidAmount: orderTotalIncl,
        } : {}),
      });
      setConfirmStatus({
        text: prepaid
          ? `✔ ${allBookings.length} seat(s) across ${cart.length} line(s) booked. PAID POS order ${orderLabel} created in session ${session.name || session.id}, settled with a simulated online payment of ${orderTotalIncl} on ${selectedPayMethod.name}${selectedPayMethod.intermediaryAccount ? ` (parks on ${selectedPayMethod.intermediaryAccount})` : ''}. No acquirer was contacted.${stampFailures ? ` (${stampFailures} booking(s) could not be stamped — cosmetic only.)` : ''}`
          : `✔ ${allBookings.length} seat(s) across ${cart.length} line(s) booked. Open POS order ${orderLabel} created in session ${session.name || session.id} — unpaid, recall it at the till when the customer arrives.${stampFailures ? ` (${stampFailures} booking(s) could not be stamped with the order number — cosmetic only.)` : ''}`,
        cls: 'ok',
      });
      return;
    }

    setConfirmStatus({ text: 'Slots booked. Creating the sale order in Odoo…', cls: '' });
    const orderLines = [];
    for (const line of cart) {
      const variantId = odooVariantByTmpl.get(Number(line.tmplId));
      if (!variantId) {
        setBusy(false);
        setBooking({ finalised: progress.finalised, orphaned: true });
        setConfirmStatus({ text: `✘ No product variant found for ${line.productName}, so no order could be created. The seats ARE booked (${progress.finalised.join(', ')}) — cancel them in BookingEngine.`, cls: 'err' });
        return;
      }
      orderLines.push([0, 0, {
        product_id: variantId,
        name: `${line.productName} — ${new Date(line.startsAt).toLocaleString()}`,
        product_uom_qty: line.qty,
        price_unit: Number(line.priceUnit) || 0,
      }]);
    }

    const defaults = await odooCallCtx('sale.order', 'default_get', {
      fields_list: ['name', 'date_order', 'picking_policy', 'company_id', 'warehouse_id'],
      context: { allowed_company_ids: [Number(companyId)], default_company_id: Number(companyId) },
    });
    const base = defaults.ok && defaults.data && typeof defaults.data === 'object' ? defaults.data : {};

    const orderResult = await odooCallCtx('sale.order', 'create', {
      // Lines travel as one2many commands in the same create — which is why sale.order.line needs no
      // allow-list entry of its own.
      // `commitment_date` is Odoo's "Delivery Date" on a sale order — a stored, writable datetime that
      // shows in the list view and can be filtered and grouped on. It is what answers "what day is this
      // order for", which `date_order` (when it was placed) does not.
      vals_list: [{
        ...base,
        partner_id: partner.id,
        company_id: Number(companyId),
        commitment_date: odooDatetime(new Date(cart.reduce((min, l) => (!min || l.startsAt < min ? l.startsAt : min), cart[0].startsAt))),
        order_line: orderLines,
      }],
      context: { allowed_company_ids: [Number(companyId)], default_company_id: Number(companyId) },
    });
    if (!orderResult.ok) {
      setBusy(false);
      setBooking({ finalised: progress.finalised, orphaned: true });
      setConfirmStatus({ text: `✘ The sale order was refused (${orderResult.status}): ${odooError(orderResult)}. The seats ARE booked (${progress.finalised.join(', ')}) — cancel them in BookingEngine, or create the order by hand.`, cls: 'err' });
      return;
    }
    const orderId = Array.isArray(orderResult.data) ? orderResult.data[0] : orderResult.data;

    const orderRead = await odooCallCtx('sale.order', 'read', {
      ids: [orderId], fields: ['name', 'amount_total', 'currency_id', 'state'],
      context: { allowed_company_ids: [Number(companyId)] },
    });
    const order = orderRead.ok && Array.isArray(orderRead.data) ? orderRead.data[0] : { id: orderId };
    // The link charges a NUMBER. `cartTotal` is the tax-EXCLUSIVE sum of what was typed on screen, so
    // falling back to it would put a hosted checkout in front of a customer for the wrong amount and
    // leave the mismatch visible only inside Odoo. If Odoo will not tell us what the order came to,
    // the honest move is to say so and let someone send the link from Odoo, where the number is right.
    const orderTotal = Number(order.amount_total);
    if (!Number.isFinite(orderTotal)) {
      finishSale();
      setBooking({ payMode, bookings: allBookings.map((b) => b.id), orderId, order, linkFailed: true, lineCount: cart.length, seatCount: allBookings.length });
      setConfirmStatus({ text: `⚠ Booked, and sale order ${order.name || orderId} exists — but Odoo did not return its total, so no payment link was generated rather than one for a guessed amount. Send the link from Odoo, where the amount is the order's own.`, cls: 'warn' });
      return;
    }

    // 3. the payment link — the whole reason this path writes a sale.order rather than a POS order.
    setConfirmStatus({ text: 'Asking Odoo for a payment link…', cls: '' });
    const wizardResult = await odooCallCtx('payment.link.wizard', 'create', {
      vals_list: [{
        res_model: 'sale.order',
        res_id: orderId,
        amount: orderTotal,
        partner_id: partner.id,
      }],
      context: { allowed_company_ids: [Number(companyId)] },
    });
    const stamped = await stampBookings(allBookings, {
      ngcp_odoo_sale_order_id: String(orderId),
      ngcp_odoo_sale_order_name: String(order.name || ''),
      ngcp_odoo_paid: 'false',
      ngcp_odoo_order_state: String(order.state || 'draft'),
    });
    if (!wizardResult.ok) {
      finishSale();
      setBooking({ payMode, bookings: allBookings.map((b) => b.id), orderId, order, linkFailed: true, lineCount: cart.length, seatCount: allBookings.length });
      setConfirmStatus({ text: `⚠ Booked, and sale order ${order.name || orderId} exists — but the payment link could not be generated (${wizardResult.status}): ${odooError(wizardResult)}. Send the order from Odoo instead; nothing is lost.`, cls: 'warn' });
      return;
    }
    const wizardId = Array.isArray(wizardResult.data) ? wizardResult.data[0] : wizardResult.data;
    // `link` is computed, not stored — reading it is what builds the URL (with its access token).
    const linkRead = await odooCallCtx('payment.link.wizard', 'read', { ids: [wizardId], fields: ['link', 'amount'] });
    const link = linkRead.ok && Array.isArray(linkRead.data) ? linkRead.data[0]?.link : null;

    finishSale();
    setBooking({ payMode, bookings: allBookings.map((b) => b.id), orderId, order, link, lineCount: cart.length, seatCount: allBookings.length, stampFailures: stamped });
    setConfirmStatus(link
      ? { text: `✔ ${allBookings.length} seat(s) booked. Send the customer the payment link below — Odoo takes the money.`, cls: 'ok' }
      : { text: '⚠ Booked and the order exists, but Odoo returned no payment link. Check that a payment provider is enabled.', cls: 'warn' });
  }

  // Best-effort traceability both ways: each booking carries the order it was sold on, so it can be
  // traced to its fiscal document without going through this app. A BookingEngine that refuses the
  // PATCH does not invalidate an order that already exists — hence a count, not a failure.
  async function stampBookings(bookings, metadata) {
    let failures = 0;
    for (const b of bookings) {
      try {
        const r = await engineCallCtx('PATCH', `/bookings/${b.id}`, { metadata });
        if (!r.ok || r.data?.success === false) failures += 1;
      } catch { failures += 1; }
    }
    return failures;
  }

  // The sale is done: the cart empties, and the keys rotate so the NEXT sale is a different order.
  function finishSale() {
    setBusy(false);
    setCart([]);
    setAddStatus({ text: '', cls: '' });
    orderUuidRef.current = newUuid();
    lineUuidRef.current = newUuid();
    saleIdentityRef.current = '';
  }

  // --- render ------------------------------------------------------------------
  if (!configured) {
    return (
      <div className="card">
        <h2>Ride Booking (Odoo + BookingEngine)</h2>
        <p className="desc">
          This tab needs <strong>both</strong> connections: BookingEngine for the slot and Odoo for the
          money. Open <strong>Connection settings</strong> at the top of the page and configure
          {!engineConfigured ? ' BookingEngine' : ''}{!engineConfigured && !odooConfigured ? ' and' : ''}
          {!odooConfigured ? ' Odoo' : ''}.
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Ride Booking (Odoo + BookingEngine)</h2>

      <div className="btn-row" style={{ marginTop: 4, marginBottom: 10 }}>
        <button className={tab === 'book' ? 'btn' : 'btn secondary'} onClick={() => setTab('book')}>
          Book a ride
        </button>
        <button className={tab === 'remove' ? 'btn' : 'btn secondary'} onClick={() => setTab('remove')}>
          Emergency order removal
        </button>
      </div>

      {tab === 'remove' && (
        <OdooEmergencyOrderRemoval
          odooCallCtx={odooCallCtx}
          engineCallCtx={engineCallCtx}
          engineConfigured={engineConfigured}
          companies={companies}
        />
      )}

      {tab === 'book' && (<>
      <p className="desc">
        Sell a ride from the Odoo catalogue: pick a product, hold a real slot in BookingEngine, and
        build a cart of experiences — several rides, several slots, several seats — and create the one
        money document that carries them: an open POS order at the till, or a sale order with a payment
        link. Each line is HELD in BookingEngine the moment it enters the cart, and finalised when the
        order is confirmed. Only products linked to <em>both</em> systems on
        their NGCP hub row are offered — an Odoo product with no bookable counterpart has no slot to
        sell, and a bookable product with no Odoo counterpart has no price to charge. The venue works
        the same way: you pick the <strong>Odoo Point of Sale</strong>, and the slot is asked of the
        BookingEngine lounge paired with it on that Location's hub row.
      </p>

      {catalogueStatus.text && <div className={`status-line ${catalogueStatus.cls}`}>{catalogueStatus.text}</div>}
      {providerOk === false && (
        <div className="status-line warn">
          No payment provider is enabled in Odoo (<code>payment.provider</code>, state ≠ disabled), so a
          payment link would have nothing to charge with. Paying at the lounge still works.
        </div>
      )}

      {/* 1 — what --------------------------------------------------------------- */}
      <div className="location-group" style={{ marginTop: 10 }}>
        <strong>1. The ride</strong>
        <div className="conn-grid" style={{ marginTop: 6 }}>
          <div style={{ flex: '1 1 280px' }}>
            <label>Product (linked in both systems)</label>
            <select value={selectedTmplId} onChange={(e) => { setSelectedTmplId(e.target.value); setSelectedSlot(null); }}>
              <option value="">— pick a ride —</option>
              {bookableLinks.map((l) => {
                const tmpl = odooProducts.find((p) => p.id === Number(l[HUB_TMPL_FIELD]));
                const svc = engineProducts.find((s) => String(s.id) === String(l[HUB_SERVICE_FIELD]));
                return (
                  <option key={l[HUB_TMPL_FIELD]} value={l[HUB_TMPL_FIELD]}>
                    {tmpl?.name || `Odoo #${l[HUB_TMPL_FIELD]}`}
                    {svc?.name ? ` → ${svc.name}` : ''}
                  </option>
                );
              })}
            </select>
          </div>
          <div style={{ flex: '1 1 220px' }}>
            <label>Company</label>
            <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
              {companies.length === 0 && (
                <option value="">{companiesLoaded ? 'No company readable' : 'Loading…'}</option>
              )}
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {companiesLoaded && companies.length === 0 && (
              <div className="status-line err" style={{ marginTop: 4 }}>
                ✘ Odoo returned no company{companiesError ? `: ${companiesError}` : ''}. Nothing can be
                sold without one — a sale order needs a company.
              </div>
            )}
          </div>
          <div style={{ flex: '1 1 300px' }}>
            <label>Lounge (Odoo POS ↔ BookingEngine)</label>
            <select
              value={venueKey}
              disabled={venueList.length === 0 || venueLocked}
              onChange={(e) => { setVenueKey(e.target.value); setSelectedSlot(null); }}
            >
              <option value="">
                {venuesLoading || venues === null ? 'Loading venues…'
                  : venuesError ? 'Venues unavailable'
                  : venueList.length === 0 ? 'No Point of Sale is paired with a lounge'
                  : '— pick a lounge —'}
              </option>
              {venueList.map((v) => {
                const loungeName = loungeNameById.get(String(v.engineLoungeId));
                const mismatch = v.posCompanyId && companyId && String(v.posCompanyId) !== String(companyId);
                return (
                  <option key={v.locationId} value={v.locationId}>
                    {v.posName || `POS #${v.posConfigId}`}
                    {' → '}
                    {loungeName || `lounge ${String(v.engineLoungeId).slice(0, 8)}…`}
                    {mismatch ? ` (${v.posCompanyName})` : ''}
                  </option>
                );
              })}
            </select>
            {venuesError && (
              <div className="status-line err" style={{ marginTop: 4 }}>
                ✘ The POS↔lounge pairing could not be read: {venuesError}{' '}
                <button className="btn tiny muted" onClick={loadVenues} disabled={venuesLoading}>Retry</button>
              </div>
            )}
            {venues !== null && !venuesLoading && !venuesError && venues.length === 0 && (
              <div className="status-line warn" style={{ marginTop: 4 }}>
                No tcPOS Location carries <em>both</em> an Odoo Point of Sale and a BookingEngine lounge.
                Pair them on the <strong>Manage Locations</strong> tab — the "Odoo POS" column and the
                Hapio/BookingEngine sync on the same row — and this list fills itself.
              </div>
            )}
            {selectedVenue && (
              <p className="hint" style={{ marginTop: 4 }}>
                Slots and the booking go to BookingEngine lounge <code>{selectedVenue.engineLoungeId}</code>.
              </p>
            )}
            {venueLocked && (
              <p className="hint" style={{ marginTop: 4 }}>
                Locked while the cart has lines: one order is one POS session, which belongs to one Point
                of Sale. Empty the cart to sell from another venue.
              </p>
            )}
            {companyMismatch && (
              <div className="status-line warn" style={{ marginTop: 4 }}>
                This Point of Sale belongs to <strong>{selectedVenue.posCompanyName}</strong>, not the
                company selected above — the sale order would be booked in a different company from the
                venue holding the slot.
              </div>
            )}
            {posNamesError && (
              <div className="status-line warn" style={{ marginTop: 4 }}>
                Odoo did not return the Point of Sale records ({posNamesError}), so these are shown by id
                and <em>the company check below cannot run</em> — a POS belonging to another company
                would not be flagged.{' '}
                <button className="btn tiny muted" onClick={loadVenues} disabled={venuesLoading}>Retry</button>
              </div>
            )}
            {loungesError && (
              <p className="hint" style={{ marginTop: 4 }}>
                Lounge names could not be read from BookingEngine ({loungesError}), so ids are shown. The
                pairing itself comes from NGCP and is unaffected.{' '}
                <button className="btn tiny muted" onClick={loadLounges} disabled={loungesLoading}>Retry</button>
              </p>
            )}
          </div>
        </div>
      </div>

      {/* 2 — when --------------------------------------------------------------- */}
      <div className="location-group" style={{ marginTop: 10 }}>
        <strong>2. The day and the slot</strong>
        {/* The same month grid as the two Ticket Booking tabs, now a shared component. A day with no
            availability cannot be CLICKED — but the day the page opens on is today, which nobody
            clicked, so an empty slot list below is still a normal thing to see. */}
        {/* Always mounted, even before a ride and a lounge are chosen: unmounting it would reset the
            month it is showing while `dayKey` survives, so the grid could show September with nothing
            highlighted while the slot list below belonged to November. With no service or lounge it
            simply renders no available days. */}
        <div style={{ marginTop: 8 }}>
          <BookingDayCalendar
            engineCallCtx={engineCallCtx}
            serviceId={selectedLink ? selectedLink[HUB_SERVICE_FIELD] : null}
            loungeId={loungeId}
            selectedDateKey={dayKey}
            onSelectDate={(key) => { setDayKey(key); setSelectedSlot(null); }}
            disabled={busy}
          />
        </div>
        {slotStatus.text && <div className={`status-line ${slotStatus.cls}`}>{slotStatus.text}</div>}
        {!selectedLink && <p className="hint">Pick a ride first.</p>}
        {selectedLink && !loungeId && (
          <p className="hint">
            Pick a lounge first — BookingEngine computes free slots per lounge, so there is nothing to
            ask for until one is chosen.
          </p>
        )}
        {selectedLink && loungeId && slotsLoading && <p className="hint">Loading…</p>}
        {selectedLink && loungeId && Array.isArray(slots) && slots.length > 0 && (
          <div className="btn-row" style={{ flexWrap: 'wrap', marginTop: 6 }}>
            {slots.map((s) => {
              const chosen = selectedSlot && selectedSlot.startsAt === s.startsAt;
              return (
                <button
                  key={s.startsAt}
                  className={chosen ? 'btn tiny' : 'btn tiny secondary'}
                  disabled={busy}
                  onClick={() => setSelectedSlot(s)}
                  title={`${s.startsAt} → ${s.endsAt}`}
                >
                  {new Date(s.startsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  {' '}({s.freeResourceIds.length} free)
                </button>
              );
            })}
          </div>
        )}

        {selectedSlot && (
          <div className="conn-grid" style={{ marginTop: 10, alignItems: 'flex-end' }}>
            <div style={{ flex: '0 1 140px' }}>
              <label>Seats</label>
              <input
                type="number" min="1" max={selectedSlot.freeResourceIds.length} step="1"
                value={qty} onChange={(e) => setQty(e.target.value)}
              />
            </div>
            <div style={{ flex: '0 1 200px' }}>
              <label>Unit price ({currency || 'company currency'})</label>
              <input type="number" step="any" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
            </div>
            <div style={{ flex: '0 0 auto' }}>
              <button className="btn" onClick={addToCart} disabled={adding || busy}>
                {adding ? 'Holding…' : 'Add to cart (holds the seats)'}
              </button>
            </div>
          </div>
        )}
        {selectedSlot && (
          <p className="hint" style={{ marginTop: 4 }}>
            The engine books a <em>resource</em>, so {Math.max(1, Number(qty) || 1)} seat
            {Math.max(1, Number(qty) || 1) === 1 ? '' : 's'} on this slot {Math.max(1, Number(qty) || 1) === 1 ? 'is' : 'are'}{' '}
            {Math.max(1, Number(qty) || 1) === 1 ? 'one Booking' : `${Math.max(1, Number(qty) || 1)} Bookings`} —
            this slot has {selectedSlot.freeResourceIds.length} free.
          </p>
        )}
        {addStatus.text && <div className={`status-line ${addStatus.cls}`}>{addStatus.text}</div>}
      </div>

      {/* 3 — the cart ------------------------------------------------------------ */}
      <div className="location-group" style={{ marginTop: 10 }}>
        <strong>3. The cart</strong>
        {cart.length === 0 && (
          <p className="hint">
            Empty. Pick a slot above and add it — each line is held in BookingEngine the moment it goes
            in, so nobody else can take it while you build the order.
          </p>
        )}
        {cart.length > 0 && (
          <>
            <table className="summary-table" style={{ marginTop: 6 }}>
              <thead>
                <tr>
                  <th>Experience</th><th>When</th><th style={{ width: 70 }}>Seats</th>
                  <th style={{ width: 130 }}>Unit price</th><th style={{ width: 110 }}>Line total</th>
                  <th style={{ width: 130 }}>Hold</th><th style={{ width: 90 }}></th>
                </tr>
              </thead>
              <tbody>
                {cart.map((l) => {
                  const left = secondsLeft(l);
                  const expired = lineExpired(l);
                  const final = lineFinalised(l);
                  const noPrice = linePriceMissing(l);
                  return (
                    <tr key={l.key}>
                      <td>{l.productName}</td>
                      <td>{new Date(l.startsAt).toLocaleString()}</td>
                      <td>{l.qty}</td>
                      <td>
                        <input
                          type="number" step="any" value={l.priceUnit} style={{ width: 110 }}
                          onChange={(e) => setLinePrice(l.key, e.target.value)}
                        />
                      </td>
                      <td style={{ color: noPrice ? 'var(--err, #c00)' : undefined }}>
                        {noPrice ? 'no price' : money(Number(l.priceUnit) * l.qty, currency)}
                      </td>
                      <td style={{ color: expired ? 'var(--err, #c00)' : undefined }}>
                        {final ? 'booked'
                          : expired ? 'expired'
                          : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}
                      </td>
                      <td>
                        <button className="btn tiny muted" onClick={() => removeLine(l.key)} disabled={busy}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
                <tr>
                  <th colSpan={4} style={{ textAlign: 'right' }}>Total</th>
                  <th>{money(cartTotal, currency)}</th>
                  <th colSpan={2}></th>
                </tr>
              </tbody>
            </table>
            <p className="hint" style={{ marginTop: 4 }}>
              The countdown is the engine's own hold (<code>hold_expires_at</code>), not a timer of this
              page's. When it runs out the slot goes back on sale for everyone — an expired line is
              marked rather than removed behind your back, so it is clear why the sale stopped.
            </p>
            {anyPriceMissing && (
              <div className="status-line err">
                ✘ A line has no price. The screen, the POS order and the sale order would each put a
                different number in its place, so nothing is confirmed until every line carries one —
                type 0 for a comped ride.
              </div>
            )}
            {cart.some(lineFinalised) && (
              <div className="status-line warn">
                Lines marked <strong>booked</strong> are already FINALISED in BookingEngine — a previous
                confirm got that far. Pressing confirm again finalises only what is left and writes the
                order; removing such a line takes it off this screen but does NOT cancel the booking.
              </div>
            )}
            {anyExpired && (
              <div className="status-line err">
                ✘ At least one hold has expired. Remove that line and pick the slot again — it may
                already be gone. Nothing can be confirmed while an expired line is in the cart.
              </div>
            )}
          </>
        )}
      </div>

      {/* 3 — who ---------------------------------------------------------------- */}
      <div className="location-group" style={{ marginTop: 10 }}>
        <strong>4. The customer</strong>
        <p className="hint">A sale order cannot exist without one — <code>partner_id</code> is required.</p>
        {partner ? (
          <p className="status-line ok">
            {partner.name} (id {partner.id}){' '}
            <button className="btn tiny muted" onClick={() => setPartner(null)}>Change</button>
          </p>
        ) : (
          <>
            <div className="conn-grid" style={{ marginTop: 6 }}>
              <div style={{ flex: '1 1 240px' }}>
                <label>Find an existing customer</label>
                <input
                  type="text" value={partnerQuery}
                  onChange={(e) => setPartnerQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') searchPartners(); }}
                  placeholder="type a name and press Enter"
                />
              </div>
              <div style={{ flex: '0 0 auto' }}>
                <button className="btn secondary" onClick={searchPartners}>Search</button>
              </div>
            </div>
            {partnerResults.length > 0 && (
              <div className="btn-row" style={{ flexWrap: 'wrap', marginTop: 6 }}>
                {partnerResults.map((p) => (
                  <button key={p.id} className="btn tiny secondary" onClick={() => setPartner(p)}>{p.name}</button>
                ))}
              </div>
            )}
            <div className="conn-grid" style={{ marginTop: 8 }}>
              <div style={{ flex: '1 1 200px' }}>
                <label>…or create one — name</label>
                <input type="text" value={newPartnerName} onChange={(e) => setNewPartnerName(e.target.value)} />
              </div>
              <div style={{ flex: '1 1 200px' }}>
                <label>Email</label>
                <input type="text" value={newPartnerEmail} onChange={(e) => setNewPartnerEmail(e.target.value)} />
              </div>
              <div style={{ flex: '0 0 auto' }}>
                <button className="btn secondary" onClick={createPartner}>Create customer</button>
              </div>
            </div>
            {partnerStatus.text && <div className={`status-line ${partnerStatus.cls}`}>{partnerStatus.text}</div>}
          </>
        )}
      </div>

      {/* 5 — money -------------------------------------------------------------- */}
      <div className="location-group" style={{ marginTop: 10 }}>
        <strong>5. Payment</strong>
        <p className="hint">
          Prices are per line in the cart, prefilled from each product&rsquo;s catalogue price. They are
          <em> not</em> pricelist-resolved: Odoo&rsquo;s own price computation is not reachable through
          this proxy, so the number is shown for what it is and left editable rather than dressed up as
          a zone price.
        </p>

        <div className="btn-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
          <button className={payMode === 'lounge' ? 'btn' : 'btn secondary'} onClick={() => setPayMode('lounge')}>
            Pay at the lounge
          </button>
          <button className={payMode === 'online' ? 'btn' : 'btn secondary'} onClick={() => setPayMode('online')}>
            Pay online
          </button>
          <button className={payMode === 'prepaid' ? 'btn' : 'btn secondary'} onClick={() => setPayMode('prepaid')}>
            Simulate a paid online booking
          </button>
        </div>
        <p className="hint" style={{ marginTop: 4 }}>
          {payMode === 'lounge'
            && 'An OPEN (draft) POS order is pushed to this Point of Sale with pos.order.sync_from_ui — the same call, payload and tax handling as the Odoo Ticket Booking tab. The till recalls it when the customer arrives, and can still add a drink to the same order before tendering it.'}
          {payMode === 'online'
            && 'Odoo generates a hosted checkout link for a sale order (payment.link.wizard). The customer opens it and Odoo takes the money through whichever payment provider is enabled — this app never sees a card number. Odoo’s checkout lives in web controllers, not the ORM, so a link is the furthest an API integration can go.'}
          {payMode === 'prepaid'
            && 'Pretends the customer already paid online and pushes the document that records it: a PAID pos.order carrying a pos.payment row, exactly as a real prepaid booking would arrive on the service day. Nothing is sent to Stripe or any other acquirer — the transaction reference is generated here and says so.'}
        </p>

        {payMode === 'prepaid' && (
          <div className="location-group" style={{ marginTop: 8 }}>
            <strong>The simulated payment</strong>
            <p className="hint">
              Which method settles the order decides <em>where the money parks</em>. The session closing
              entry debits the method&rsquo;s <strong>Intermediary Account</strong> — point that at a
              liability account and a prepayment sits there from the moment the customer pays until the
              session containing the ride is closed, which is the whole deferral. The
              <em> Outstanding Account</em> is the bank-matching side and is <em>not</em> what validation
              touches; both are shown because they read as interchangeable and are not.
            </p>
            {payMethodsStatus.text && <div className={`status-line ${payMethodsStatus.cls}`}>{payMethodsStatus.text}</div>}
            {!selectedVenue && <p className="hint">Pick a lounge above and its till&rsquo;s methods are listed.</p>}
            {selectedVenue && payMethods === null && !payMethodsStatus.text && <p className="hint">Reading the methods…</p>}
            {payMethods && payMethods.length > 0 && (
              <>
                <label>Payment method</label>
                <select value={payMethodId} onChange={(e) => setPayMethodId(e.target.value)}>
                  <option value="">— pick the method this payment lands on —</option>
                  {payMethods.map((m) => (
                    <option key={m.id} value={String(m.id)}>
                      {m.name}{m.type ? ` (${m.type})` : ''}{m.journal ? ` — ${m.journal}` : ''}
                    </option>
                  ))}
                </select>
                {selectedPayMethod && (
                  <table className="table" style={{ marginTop: 8 }}>
                    <tbody>
                      <tr>
                        <th style={{ width: '40%' }}>Intermediary account (what validation debits)</th>
                        <td>{selectedPayMethod.intermediaryAccount || <em>not set</em>}</td>
                      </tr>
                      <tr>
                        <th>Outstanding account (bank matching)</th>
                        <td>{selectedPayMethod.outstandingAccount || <em>not set</em>}</td>
                      </tr>
                      <tr>
                        <th>Simulated transaction reference</th>
                        <td><code>{simRefRef.current}</code></td>
                      </tr>
                    </tbody>
                  </table>
                )}
                {selectedPayMethod && selectedPayMethod.type === 'cash' && (
                  <div className="status-line warn">
                    ⚠ <strong>{selectedPayMethod.name}</strong> is a <em>cash</em> method. Money taken
                    online did not arrive in a drawer, and settling a prepaid order on it will make the
                    till&rsquo;s cash count disagree with what is physically there at closing.
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {needsSession && (
          <div className="location-group" style={{ marginTop: 8 }}>
            <strong>The till session</strong>
            <p className="hint">
              A POS order has to belong to an <em>open</em> session on the Point of Sale it is sold from
              — Odoo refuses the order otherwise. Nothing is opened automatically here: opening a
              session is a real till event with a business date on it.
            </p>
            {!selectedVenue && <p className="hint">Pick a lounge above and its Point of Sale is checked.</p>}
            {sessionStatus.text && <div className={`status-line ${sessionStatus.cls}`}>{sessionStatus.text}</div>}
            {selectedVenue && !sessionOpen && session?.state !== 'closing_control' && (
              <button className="btn tiny" onClick={handleOpenSession} disabled={sessionBusy}>
                {sessionBusy ? 'Opening…' : `Open a session on ${selectedVenue.posName || `POS #${selectedVenue.posConfigId}`}`}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="btn-row" style={{ marginTop: 12 }}>
        <button className="btn" onClick={confirmBooking} disabled={!canConfirm}>
          {busy ? 'Working…'
            : `Confirm ${cart.length} line${cart.length === 1 ? '' : 's'} — ${
              payMode === 'online' ? 'book and create the payment link'
                : payMode === 'prepaid' ? 'book and create the PAID POS order'
                  : 'book and create the POS order'}`}
        </button>
        {!canConfirm && !busy && (
          <span className="hint">
            Needs: {[cart.length === 0 && 'at least one line in the cart',
                     anyExpired && 'an expired line removed',
                     anyPriceMissing && 'a price on every line',
                     !companyId && 'a company', !partner && 'a customer',
                     needsSession && !sessionOpen && 'an open till session',
                     needsSession && selectedVenue && !posCompanyId && "this Point of Sale's company (pos.config could not be read, so the tax rate is unknown)",
                     payMode === 'prepaid' && !selectedPayMethod && 'a payment method for the simulated payment to land on',
                    ].filter(Boolean).join(', ')}.
          </span>
        )}
      </div>
      {confirmStatus.text && <div className={`status-line ${confirmStatus.cls}`}>{confirmStatus.text}</div>}

      {booking && (
        <div className="detail-panel" style={{ marginTop: 12 }}>
          <h3 style={{ margin: 0 }}>Booking result</h3>
          <table className="summary-table" style={{ marginTop: 6 }}>
            <tbody>
              {Array.isArray(booking.bookings) && (
                <tr>
                  <th style={{ width: 200 }}>BookingEngine bookings</th>
                  <td>
                    {booking.seatCount} seat{booking.seatCount === 1 ? '' : 's'} across {booking.lineCount}{' '}
                    line{booking.lineCount === 1 ? '' : 's'} —{' '}
                    {booking.bookings.map((id) => <code key={id} style={{ marginRight: 6 }}>{id}</code>)}
                  </td>
                </tr>
              )}
              {booking.orderId && (
                <tr>
                  <th>Odoo sale order</th>
                  <td>{booking.order?.name || `#${booking.orderId}`} — {money(booking.order?.amount_total, currency)} ({booking.order?.state || 'draft'})</td>
                </tr>
              )}
              {Array.isArray(booking.failed) && booking.failed.length > 0 && (
                <tr>
                  <th>⚠ Holds that lapsed</th>
                  <td style={{ color: 'var(--err, #c00)' }}>
                    {booking.failed.map((f) => `${f.id}: ${f.reason}`).join(' · ')}
                  </td>
                </tr>
              )}
              {booking.orphaned && (
                <tr>
                  <th>⚠ Needs attention</th>
                  <td style={{ color: 'var(--err, #c00)' }}>
                    The seats are booked but no order exists. Cancel{' '}
                    {(booking.finalised || []).map((id) => <code key={id} style={{ marginRight: 6 }}>{id}</code>)}
                    in BookingEngine, or create the order by hand in Odoo — this page will not guess which.
                  </td>
                </tr>
              )}
              {booking.payMode === 'online' && (
                <tr>
                  <th>Payment link</th>
                  <td>
                    {booking.link
                      ? <a href={booking.link} target="_blank" rel="noreferrer">{booking.link}</a>
                      : <span style={{ color: 'var(--warn, #b60)' }}>Not generated — send the order from Odoo instead.</span>}
                  </td>
                </tr>
              )}
              {booking.posOrderId && (
                <>
                  <tr>
                    <th>Odoo POS order</th>
                    <td>
                      {booking.posOrder?.pos_reference || `#${booking.posOrderId}`}
                      {booking.posOrder?.tracking_number ? ` — order number ${booking.posOrder.tracking_number}` : ''}
                      {' — '}{money(booking.posOrder?.amount_total, currency)} ({booking.posOrder?.state || 'draft'})
                    </td>
                  </tr>
                  <tr>
                    <th>Tax</th>
                    <td>
                      {money(booking.posOrder?.amount_tax, currency)}
                      {booking.priceSource === 'local' && (
                        <span style={{ color: 'var(--warn, #b60)' }}>
                          {' '}— computed locally, not by Odoo (account.tax.compute_all was unreachable),
                          so check it against the product's tax before this order is tendered.
                        </span>
                      )}
                    </td>
                  </tr>
                </>
              )}
              {booking.payMode === 'lounge' && (
                <tr>
                  <th>Settlement</th>
                  <td>
                    At the till: the order is already in the session, unpaid. Recall it by its order
                    number and tender it — a drink can be added to the same order first.
                  </td>
                </tr>
              )}
              {booking.payMode === 'prepaid' && (
                <>
                  <tr>
                    <th>Settlement</th>
                    <td>
                      Already paid. The order was written <strong>settled</strong>, with a
                      <code> pos.payment</code> of {money(booking.paidAmount, currency)} on
                      {' '}<strong>{booking.paymentMethod?.name}</strong>
                      {booking.paymentMethod?.intermediaryAccount
                        ? <> — which the session closing entry will debit against <code>{booking.paymentMethod.intermediaryAccount}</code></>
                        : null}.
                      Nothing is owed at the counter. Because the order is not <code>draft</code> the
                      till cannot edit or delete it, so anything bought on the day is its own order.
                    </td>
                  </tr>
                  <tr>
                    <th>Transaction reference</th>
                    <td>
                      <code>{booking.paymentRef}</code>
                      {' — '}<strong>simulated.</strong> No acquirer was contacted; the reference was
                      generated in this tab and the payment&rsquo;s receipt field says so, so it cannot
                      be mistaken for a real Stripe charge during reconciliation.
                    </td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
      )}
      </>)}
    </div>
  );
}
