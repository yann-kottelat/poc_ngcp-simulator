import { useEffect, useRef, useState } from 'react';
import { parseLineItemMetadata, splitCartByFulfillment, cartTicketQuantity, FULFILLMENT_HOME, FULFILLMENT_LOUNGE } from '../lib/cart.js';
import { DEFAULT_FISCAL_TAX_PERCENT, simulateFiscalization } from '../lib/fiscalSimulator.js';
import { ngcpListArticleMedusaLinks, fetchKumoEntities } from '../api.js';

// Added 2026-08-27 (round 11), after the operator pulled their deployment's real tcPOS "Credit Cards"
// definition table (ADMIN > Closing transaction (Settlements) > Credit Cards) and confirmed its actual
// rows:
//   Id 2  / Code 11  / "MASTERCARD"           (ManualAuthorization: true)
//   Id 4  / Code 12  / "VISA"                 (ManualAuthorization: true)
//   Id 5  / Code 101 / "Digital Wond Payment" (ManualAuthorization: false)
//   Id 6  / Code 13  / "AMERICAN EXPRESS"     (ManualAuthorization: true)
// REVISED same round — first set to MASTERCARD's Id (2) per an initial instruction, then changed to "5"
// (the "Digital Wond Payment" entry's Id) per the operator's own follow-up correction ("Actually WOND
// payment is better than MASTERCARD") — semantically the better fit anyway: it's the one entry actually
// named for a WOND-originated payment, and the only one with `ManualAuthorization: false` (not meant to be
// picked manually at a till, consistent with arriving pre-authorized via WOND). `5` is that row's `Id`
// column — WOND's own field docs call `paymentDetailId` an "Internal ID", which points at `Id` rather than
// the separate admin-assigned `Code` column (101). If live-testing shows WOND actually wants the `Code`
// instead, change this to 101 (or try `Id: 2` / `Code: 11` for MASTERCARD if "Digital Wond Payment" itself
// doesn't validate — neither fallback tested live yet).
const DEFAULT_PAYMENT_DETAIL_ID = '5';

// Added round 12 — WOND's documented built-in order types (wond_api_reference.md §7), used as the order-
// type picker's always-available fallback (and initial state) below, since `getOrderTypes`'s response
// shape isn't confirmed live yet, same posture as DEFAULT_PAYMENT_DETAIL_ID above.
const BUILTIN_ORDER_TYPES = [
  { id: 1, label: 'None' }, { id: 2, label: 'DineIn' }, { id: 3, label: 'TakeAway' },
  { id: 4, label: 'OrderAndDelivery' }, { id: 5, label: 'ScanAndPay' },
];

// Same Kumo Articles path every other manager page in this app defines locally (e.g.
// ArticlesManagerPage.jsx's own ARTICLES_PATH) — no shared constants file for these exists yet, so this
// mirrors that existing per-file convention rather than introducing a new one just for this.
const ARTICLES_PATH = '/api/erp/1.0/Articles';
// Added 2026-08-31 for the Pricelevel override picker's dropdown list — same per-file-local-constant
// convention as ARTICLES_PATH above.
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
// Added 2026-09-01 per explicit instruction ("get the description from the tax list") — the tax
// breakdown below only ever showed a bare percent (e.g. "GST (6%)"), never which actual Vat record that
// percent came from. Same per-file-local-constant convention as the two paths above.
const VATS_PATH = '/api/erp/1.0/Vats';

// REVISED 2026-09-01 — this used to join Code and Description together (e.g. "MI_DA_COUNTY — Sale
// Tax"), same convention as RegionTaxTab.jsx's own `vatLabel`. Live-testing showed that made each tax
// line wrap onto two lines in the receipt-style box below once a real deployment's Vat had a long Code —
// per explicit instruction ("replace the first 'Sales tax' by the description... remove the - and what
// is after"), this now returns the Vat's own Description ONLY, used as the line's actual label instead
// of the generic "Sales tax"/"VAT" text, with nothing appended after it.
function vatDescription(vats, vatId) {
  if (vatId == null) return null;
  const v = (vats || []).find((x) => x.Id === vatId);
  return v?.Description || null;
}

function formatCountdown(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// REVISED 2026-08-26 — the old version of this file guessed at top-level field names
// (netTotal/vatTotal/total/...) directly on `validation.data`, per wond_api_reference.md's own vague
// "Response returns the recomputed transaction: totals, ..." (no exact shape given). That guess was
// wrong in a specific way: `unwrapWond` (lib/cart.js) returns the WHOLE method envelope as `data` —
// `{ result: "OK", data: { total, transactionTotal, transVats: { vatTotal, vatCodes[] }, shopId,
// priceLevelId, itemList[] }, ... }` — so every guessed field was being looked up one level too shallow
// and silently never matched, leaving only the raw JSON dump visible. Now confirmed against a real
// deployment's live calculateOrder response (2026-08-26 test order, 1×"15min Ride", 8% VAT): the actual
// totals live under `validation.data.data`, and vatCodes is an array of `{vatId, vatPercent, vatAmount,
// netAmount, grossAmount}` — one entry per VAT rate present in the order, not per line item. Built
// straight from that confirmed shape below rather than more guessing.
//
// REVISED 2026-08-31 — a GST-mode order (Pricelevel `TaxMode = GST Excluded`) confirmed live that WOND
// uses a COMPLETELY DIFFERENT response shape for GST than for VAT, not just different numbers under the
// same keys: `transVats: { vatTotal, vatCodes[] }` (vatCodes entries carry `netAmount`/`grossAmount` —
// the tax is backed OUT of a tax-inclusive price) becomes `transTaxes: { taxesTotal, taxDetails[] }`
// (taxDetails entries carry `taxableAmount`/`taxAmount` — the tax is added ON TOP of a tax-exclusive
// price), and the per-rate field is named `taxPercent` instead of `vatPercent`. Both shapes are read
// below now — `vatCodes`/`taxDetails` are simply two different (never both populated) possible sources
// for the tax breakdown, and the render picks whichever one is actually present.
//
// REVISED 2026-09-01 per a mockup ("List tax here on its own line" — a receipt showing a single
// "Sales Tax (7.00%)" line rather than a separate taxable-amount + tax-amount pair) plus explicit
// follow-up guidance ("use multiple lines if needed" — i.e. one line per distinct tax rate, not
// necessarily collapsed to a single line): each vat/rate now renders as ONE line (amount only, no
// separate "Net"/"Taxable" line — the taxable base is implicit from the item prices themselves), instead
// of the two lines (taxable-amount then tax-amount) this used to show per rate. The "VAT total"/"Tax
// total" summary rows now only render when there's more than one rate — with just one line, they'd be an
// exact duplicate of it.
function wondAmount(n, currency) {
  return n == null || Number.isNaN(Number(n)) ? '—' : `${Number(n).toFixed(2)}${currency ? ` ${currency}` : ''}`;
}

// Best-effort per-line-item price lookup: matches a cart line's Kumo article id against
// `wondData.itemList[].article.id`. The exact per-item price field name inside that nested `article`
// object is NOT confirmed live (the one real response seen so far was truncated in view before reaching
// a second field) — tried in a fallback order and simply omitted if none match, so an unconfirmed guess
// here can only ever add a number, never break or hide anything else.
// REVISED 2026-09-01, per explicit instruction to show each product line's own WOND-confirmed amount
// clearly (a receipt mockup, GST-mode) — this used to check `grossAmount`/`amount`/`total`/`price` only,
// none of which are GST-mode fields at all: a real GST-mode `itemList` entry (see CartSidebar's own
// module comment above) carries `price` (unit), `linePrice` (quantity × unit), and `discountedPrice`
// (post-discount line total) — with no `grossAmount`/`amount`/`total` fields present. Falling all the way
// through to bare `price` silently showed the WRONG number whenever quantity > 1 or a discount applied
// (every test so far happened to be quantity 1, no discount, so `price === linePrice === discountedPrice`
// and this bug never surfaced) — now prefers `discountedPrice`/`linePrice` first, keeping the old
// VAT-mode-oriented fallbacks after them for that shape's own per-item fields.
function wondItemAmount(entry) {
  if (!entry) return null;
  const src = entry.article || entry;
  const amt = src.discountedPrice ?? src.linePrice ?? src.grossAmount ?? src.amount ?? src.total ?? src.price
    ?? entry.grossAmount ?? entry.amount ?? entry.total ?? null;
  return amt == null ? null : Number(amt);
}

// Persistent, floating cart sidebar for the Hapio-ticket → Medusa-cart → WOND-checkout feature (added
// 2026-08-26). Rendered once from AppRoot.jsx (outside the per-route page swap) so it survives
// navigating between tabs — the whole point of "the cart will show on the side" is that it's not tied
// to any one page. Collapses to a small tab when empty so it doesn't take up space on pages that don't
// use it; auto-expands the first time a ticket is added.
export default function CartSidebar({ cartApi, medusaStoreConfigured, wondConfigured, proxyCall, kumoSignedIn }) {
  const {
    cart, cartError, msRemaining, expiredNotice, validation, checkout,
    addProduct, removeItem, setItemFulfillment, validate, payAtLounge, payOnline, loadWondPaymentMethods,
    orderTypeId, setOrderType, loadWondOrderTypes,
    autoPricelevel, pricelevelOverride, setPricelevelOverride,
    clearExpiredNotice,
  } = cartApi;
  const [expanded, setExpanded] = useState(false);
  const [wondCustomerId, setWondCustomerId] = useState('');
  // "Fiscalization simulator" tax rate — the one knob the simulator was explicitly asked to have. Lives
  // here (not in useCart.js) exactly like wondCustomerId above: an operator-entered checkout setting,
  // not cart state, so it doesn't need to survive a page reload or be part of cartSignature.
  const [fiscalTaxPercent, setFiscalTaxPercent] = useState(String(DEFAULT_FISCAL_TAX_PERCENT));

  // "Add another product" combobox state (added 2026-08-27) — the list of tcPOS Articles already linked
  // to a Medusa product/variant (ngcp_article_medusa_link, same ledger addTicket's checkout-context
  // lookup reads), MINUS the ones paired to a Hapio Service — those are bookable "tickets" and go
  // through the Hapio Ticket Booking tab, not this combobox. Loaded lazily (see the effect below), not
  // on every render, since it's a full live Kumo Articles fetch.
  const [productOptions, setProductOptions] = useState([]); // [{ kumoArticleId, medusaVariantId, label }]
  const [productsStatus, setProductsStatus] = useState('idle'); // idle | loading | ready | error
  const [selectedArticleId, setSelectedArticleId] = useState('');
  const [addProductStatus, setAddProductStatus] = useState({ status: 'idle' }); // idle | loading | error
  // Guards the load-once effect below WITHOUT being one of its own dependencies — see that effect's own
  // comment for why putting `productsStatus` itself in the dependency array caused the fetch's own
  // "loading" state to never resolve (a real bug, confirmed live 2026-08-27).
  const productsLoadStartedRef = useRef(false);

  // "Pay online" payment-method picker (added 2026-08-27, round 5 of live-testing the payments field —
  // see useCart.js's loadWondPaymentMethods / cart.js's wondGetPayments for the full story). WOND's
  // `getPayments` response shape isn't confirmed live yet — read defensively below (a named `paymentList`
  // field if present, else the first array-valued field on the envelope) rather than assume one exact key,
  // same "don't assume, verify live" posture as everything else new in this feature. Loaded lazily, once
  // WOND is configured — same load-once-via-ref pattern as the product picker above (that one had a real
  // bug when it used state instead of a ref as its guard; not repeating that here).
  const [paymentMethods, setPaymentMethods] = useState([]); // [{ id, label, raw }]
  const [paymentMethodsStatus, setPaymentMethodsStatus] = useState('idle'); // idle | loading | ready | error
  const [selectedPaymentDetailId, setSelectedPaymentDetailId] = useState(DEFAULT_PAYMENT_DETAIL_ID);
  const paymentMethodsLoadStartedRef = useRef(false);

  // Order-type picker (added 2026-08-27, round 12), per explicit instruction: "permit to change the
  // ordertype before creating the order." `getOrderTypes`'s response shape isn't confirmed live either
  // (same posture as the payment-methods picker above) — read defensively, and ALWAYS fall back to WOND's
  // documented built-in order types (BUILTIN_ORDER_TYPES) if the live call fails or returns nothing usable,
  // so this picker is never just empty/broken. `orderTypeId`/`setOrderType` themselves live in useCart.js
  // (single source of truth shared by Validate and both checkout buttons) — this component only owns the
  // catalog-loading state, same load-once-via-ref pattern as the payment-methods effect below.
  const [orderTypes, setOrderTypes] = useState(BUILTIN_ORDER_TYPES);
  const [orderTypesStatus, setOrderTypesStatus] = useState('idle'); // idle | loading | ready | error
  const orderTypesLoadStartedRef = useRef(false);

  // Pricelevel override picker's dropdown list (added 2026-08-31, alongside `autoPricelevel` in
  // useCart.js — see that file's own comment for the full root-cause story). This is a plain Kumo read
  // (`Pricelevels` is fully GET-exposed), same load-once-via-ref pattern as orderTypes/paymentMethods
  // above, gated on `kumoSignedIn` (it goes through `proxyCall`, not `wondCallCtx`) rather than
  // `wondConfigured`.
  const [pricelevels, setPricelevels] = useState([]);
  const [pricelevelsStatus, setPricelevelsStatus] = useState('idle'); // idle | loading | ready | error
  const pricelevelsLoadStartedRef = useRef(false);

  // Vats list for the tax breakdown's per-rate labels below (added 2026-09-01) — same load-once-via-ref
  // pattern as pricelevels above, gated the same way (`kumoSignedIn`/`proxyCall`, not `wondConfigured`,
  // since this is a plain Kumo read, not a WOND call).
  const [vats, setVats] = useState([]);
  const vatsLoadStartedRef = useRef(false);

  const items = cart?.items || [];
  const isOpen = expanded || items.length > 0 || !!cartError || !!expiredNotice;
  const urgent = msRemaining > 0 && msRemaining <= 15000;
  const currency = (cart?.region?.currency_code || cart?.currency_code || '').toUpperCase();
  const { loungeItems, homeItems } = splitCartByFulfillment(items);
  // Live preview of the home leg's simulated receipt — recomputed on every render straight from the
  // current cart + tax-rate input, since (unlike the WOND lounge totals) this is pure local math with
  // nothing external to call ahead of time; it doesn't need a "Validate" round trip to be accurate.
  const homePreview = homeItems.length > 0 ? simulateFiscalization(homeItems, fiscalTaxPercent) : null;

  // The actual totals object WOND returned (see the module comment above for why this is
  // `validation.data.data`, not `validation.data` itself) — only meaningful once Validate has
  // succeeded; a stale/failed validation must not show stale totals against a since-changed cart.
  const wondData = validation.status === 'ok' ? (validation.data?.data || null) : null;
  const vatCodes = Array.isArray(wondData?.transVats?.vatCodes) ? wondData.transVats.vatCodes : [];
  // GST-mode counterpart to vatCodes above — see the module comment above for the confirmed shape
  // difference. Only one of the two is ever populated on a given response (a Pricelevel is either VAT
  // Included or GST Excluded, never both at once for the same order).
  const taxDetails = Array.isArray(wondData?.transTaxes?.taxDetails) ? wondData.transTaxes.taxDetails : [];
  const wondItemsByArticleId = new Map();
  if (wondData && Array.isArray(wondData.itemList)) {
    for (const entry of wondData.itemList) {
      const aid = entry?.article?.id;
      const amt = wondItemAmount(entry);
      if (aid != null && amt != null) wondItemsByArticleId.set(String(aid), amt);
    }
  }

  // How many of a newly-added stand-alone product to request — see cartTicketQuantity's own comment in
  // lib/cart.js for why this isn't a free-text field: it's always "one per ticket already in the cart."
  const ticketQuantity = cartTicketQuantity(items);

  // Loads the product picker's options once a real ticket exists in the cart (before that there's
  // nothing to attach a stand-alone product to — see addProduct's own comment in useCart.js) and Kumo is
  // signed in. REVISED 2026-08-27 — confirmed live: the original version gated re-entry on
  // `productsStatus === 'idle'` AND listed `productsStatus` in this effect's own dependency array. That's
  // a real bug, not just a style nit: calling `setProductsStatus('loading')` synchronously inside the
  // effect changes a value the effect itself depends on, so React tears down THIS run (firing its
  // cleanup, which sets `cancelled = true`) and immediately starts a new run before the in-flight fetch
  // ever resolves — the new run then bails out instantly (`productsStatus !== 'idle'` is now true), but
  // the ORIGINAL fetch's own `if (cancelled) return;` also now trips when it finally resolves, so
  // `setProductsStatus('ready'|'error')` never fires and the sidebar is stuck on "Loading linked
  // products…" forever. Fixed by moving the "have I already started loading" guard into a ref
  // (`productsLoadStartedRef`, set outside React's render/state cycle) instead of state, and dropping
  // `productsStatus` from the dependency array entirely — the effect now only re-considers running when
  // the things that actually determine WHETHER it should run change (cart going non-empty, Kumo sign-in,
  // proxyCall identity), never because of its own status updates.
  useEffect(() => {
    if (items.length === 0 || !kumoSignedIn || typeof proxyCall !== 'function' || productsLoadStartedRef.current) return;
    productsLoadStartedRef.current = true;
    let cancelled = false;
    setProductsStatus('loading');
    (async () => {
      try {
        const [links, articlesResult] = await Promise.all([
          ngcpListArticleMedusaLinks(),
          fetchKumoEntities(proxyCall, ARTICLES_PATH),
        ]);
        if (cancelled) return;
        const linkList = Array.isArray(links) ? links : [];
        const articles = articlesResult?.ok && Array.isArray(articlesResult.data) ? articlesResult.data : [];
        const nameById = new Map(articles.map((a) => [String(a.Id), a.Description || `Article ${a.Id}`]));
        // Only plain, bookable-via-combobox products: linked to a Medusa variant AND NOT already paired
        // to a Hapio Service (those are tickets — see this state block's own header comment).
        const options = linkList
          .filter((l) => l.medusa_variant_id && !l.hapio_service_id)
          .map((l) => ({
            kumoArticleId: l.kumo_article_id,
            medusaVariantId: l.medusa_variant_id,
            label: nameById.get(String(l.kumo_article_id)) || `Article ${l.kumo_article_id}`,
          }));
        setProductOptions(options);
        setProductsStatus('ready');
      } catch {
        if (!cancelled) setProductsStatus('error');
      }
    })();
    return () => { cancelled = true; };
  }, [items.length, kumoSignedIn, proxyCall]);

  // Loads WOND's payment-method catalog (`getPayments`) once there's a lounge item to potentially pay
  // online for and WOND is configured — same load-once-via-ref guard as the effect above, not state, for
  // the same reason (see that effect's own comment for the bug this avoids repeating). `getPayments` needs
  // no auth token (§5.1 base-data method) so this doesn't wait on Kumo sign-in or a WOND token.
  useEffect(() => {
    if (loungeItems.length === 0 || !wondConfigured || typeof loadWondPaymentMethods !== 'function' || paymentMethodsLoadStartedRef.current) return;
    paymentMethodsLoadStartedRef.current = true;
    let cancelled = false;
    setPaymentMethodsStatus('loading');
    (async () => {
      try {
        const result = await loadWondPaymentMethods();
        if (cancelled) return;
        if (!result.ok) { setPaymentMethodsStatus('error'); return; }
        // Response shape not yet confirmed live — try the plausibly-named field first (matching the
        // `articleList`/`itemList` naming convention seen on every other confirmed WOND response in this
        // app), else fall back to the first array-valued field on the envelope.
        const envelope = result.data || {};
        const list = Array.isArray(envelope.paymentList)
          ? envelope.paymentList
          : (Object.values(envelope).find((v) => Array.isArray(v)) || []);
        const options = list
          .map((p) => {
            const id = p?.id ?? p?.paymentDetailId ?? p?.paymentId;
            if (id == null) return null;
            const label = p?.description || p?.name || p?.paymentType || `Payment method ${id}`;
            return { id, label, raw: p };
          })
          .filter(Boolean);
        setPaymentMethods(options);
        setPaymentMethodsStatus('ready');
      } catch {
        if (!cancelled) setPaymentMethodsStatus('error');
      }
    })();
    return () => { cancelled = true; };
  }, [loungeItems.length, wondConfigured, loadWondPaymentMethods]);

  // Loads WOND's order-type catalog (`getOrderTypes`) once there's a lounge item — same load-once-via-ref
  // guard, same "no auth token needed" §5.1 base-data posture as the payment-methods effect above. Unlike
  // that one, a failed/empty response here just leaves `orderTypes` on its BUILTIN_ORDER_TYPES initial
  // value rather than surfacing an error state — the built-ins are always a valid, usable picker on their
  // own (every real WOND deployment has them), so there's nothing broken to report to the operator.
  useEffect(() => {
    if (loungeItems.length === 0 || !wondConfigured || typeof loadWondOrderTypes !== 'function' || orderTypesLoadStartedRef.current) return;
    orderTypesLoadStartedRef.current = true;
    let cancelled = false;
    setOrderTypesStatus('loading');
    (async () => {
      try {
        const result = await loadWondOrderTypes();
        if (cancelled) return;
        if (!result.ok) { setOrderTypesStatus('error'); return; }
        // Response shape not yet confirmed live — same defensive read as the payment-methods effect above.
        const envelope = result.data || {};
        const list = Array.isArray(envelope.orderTypeList)
          ? envelope.orderTypeList
          : (Object.values(envelope).find((v) => Array.isArray(v)) || []);
        const options = list
          .map((o) => {
            const id = o?.id ?? o?.orderTypeId;
            if (id == null) return null;
            const label = o?.description || o?.name || `Order type ${id}`;
            return { id, label, raw: o };
          })
          .filter(Boolean);
        // Only replace the built-in fallback list if the live call actually returned something usable —
        // an empty/unparseable response leaves the built-ins in place rather than emptying the picker.
        if (options.length > 0) setOrderTypes(options);
        setOrderTypesStatus('ready');
      } catch {
        if (!cancelled) setOrderTypesStatus('error');
      }
    })();
    return () => { cancelled = true; };
  }, [loungeItems.length, wondConfigured, loadWondOrderTypes]);

  // Loads the Pricelevel override dropdown's options — see the state declaration above for why this is
  // gated on `kumoSignedIn`/`proxyCall` rather than `wondConfigured`/`wondCallCtx` like the two effects
  // above it. A failure just leaves the dropdown showing only the "Auto" option — the picker still works
  // for its primary (auto-resolved) purpose either way.
  useEffect(() => {
    if (loungeItems.length === 0 || !kumoSignedIn || pricelevelsLoadStartedRef.current) return;
    pricelevelsLoadStartedRef.current = true;
    let cancelled = false;
    setPricelevelsStatus('loading');
    (async () => {
      const result = await fetchKumoEntities(proxyCall, PRICELEVELS_PATH);
      if (cancelled) return;
      if (Array.isArray(result?.data)) { setPricelevels(result.data); setPricelevelsStatus('ready'); }
      else setPricelevelsStatus('error');
    })();
    return () => { cancelled = true; };
  }, [loungeItems.length, kumoSignedIn, proxyCall]);

  // Loads the Vats list used to label the tax breakdown below (e.g. "US1 GST 6%") instead of a bare
  // percent — a failure just leaves those labels off, falling back to the percent-only text this already
  // showed before, so this can't break the breakdown itself.
  useEffect(() => {
    if (loungeItems.length === 0 || !kumoSignedIn || vatsLoadStartedRef.current) return;
    vatsLoadStartedRef.current = true;
    let cancelled = false;
    (async () => {
      const result = await fetchKumoEntities(proxyCall, VATS_PATH);
      if (cancelled) return;
      if (Array.isArray(result?.data)) setVats(result.data);
    })();
    return () => { cancelled = true; };
  }, [loungeItems.length, kumoSignedIn, proxyCall]);

  // Added 2026-08-27 (round 8) — a real UX bug caught live: the operator picked a `paymentDetailId` that
  // WOND rejected (errorCode 809, "Payment with id = ... not found"), and on retry the dropdown was still
  // sitting on that same rejected id — nothing resets a <select>'s value on its own, so a bare "click Pay
  // online again" silently resent the exact same broken payload. Auto-resets the picker back to the
  // recommended default after any failed checkout, so a retry starts from a known state unless the operator
  // deliberately types a different id again.
  // REVISED round 11 — the recommended default changed from "none" (blank) to `DEFAULT_PAYMENT_DETAIL_ID`
  // (MASTERCARD's real `Id`, per the operator's own instruction), so the reset target changed to match.
  useEffect(() => {
    if (checkout.status === 'error') setSelectedPaymentDetailId(DEFAULT_PAYMENT_DETAIL_ID);
  }, [checkout.status]);

  async function handleAddProduct() {
    if (!selectedArticleId) return;
    const option = productOptions.find((o) => String(o.kumoArticleId) === selectedArticleId);
    if (!option) return;
    setAddProductStatus({ status: 'loading' });
    const result = await addProduct({ kumoArticleId: option.kumoArticleId, medusaVariantId: option.medusaVariantId });
    if (result?.ok) {
      setAddProductStatus({ status: 'idle' });
      setSelectedArticleId('');
    } else {
      setAddProductStatus({ status: 'error', error: result?.error || 'Could not add this product.' });
    }
  }

  if (!medusaStoreConfigured) return null; // no Store publishable key configured — nothing to show

  if (!isOpen) {
    return (
      <button
        className="btn secondary"
        onClick={() => setExpanded(true)}
        style={{ position: 'fixed', right: 16, top: 96, zIndex: 50, boxShadow: '0 4px 14px rgba(0,0,0,0.12)' }}
      >
        🛒 Cart
      </button>
    );
  }

  return (
    <div
      className="card"
      style={{
        position: 'fixed', right: 16, top: 96, width: 320, maxHeight: 'calc(100vh - 130px)',
        overflowY: 'auto', zIndex: 50, boxShadow: '0 6px 24px rgba(0,0,0,0.18)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>🛒 Cart</h2>
        <button className="remove-x" title="Collapse" onClick={() => setExpanded(false)} style={{ fontSize: 18 }}>×</button>
      </div>

      {items.length > 0 && (
        <div className={`status-line ${urgent ? 'err' : ''}`} style={{ marginLeft: 0, fontWeight: 700, fontSize: 15 }}>
          Hold expires in {formatCountdown(msRemaining)}
        </div>
      )}
      <p className="desc" style={{ marginTop: 4 }}>
        Each ticket is held as a real, temporary Hapio booking — the countdown restarts every time a
        ticket is added; if it reaches 0 the hold is released back to availability automatically.
      </p>

      {expiredNotice && (
        <div className="status-line warn" style={{ marginLeft: 0, display: 'block', marginBottom: 8 }}>
          ⚠ {expiredNotice}
          <button className="remove-x" onClick={clearExpiredNotice} style={{ marginLeft: 6 }} title="Dismiss">×</button>
        </div>
      )}
      {cartError && <div className="status-line err" style={{ marginLeft: 0, display: 'block', marginBottom: 8 }}>✘ {cartError}</div>}

      {items.length === 0 ? (
        <p className="desc">Empty — add a ticket from the Hapio Ticket Booking tab.</p>
      ) : (
        <>
          <p className="hint" style={{ marginTop: 0, marginBottom: 6 }}>
            Mixed-cart test (commerce_architecture.md §5d, simplified): tick "Deliver at home" on any
            ticket to fiscalize it via the simulator below instead of tcPOS/WOND. The two legs are never
            merged. Either checkout button below runs both legs in one action: the home-delivery leg is
            always fiscalized by the simulator (it's paid online — there's no lounge/till to pay at for a
            shipped item); the lounge leg stays "Ordered" — recallable at a till, routable to the kitchen —
            either way, with "Pay at lounge" leaving it unpaid (settle at the till) or "Pay online"
            attaching a simulated online payment so it already shows as paid without needing to be closed.
            Only the lounge leg is ever sent to WOND/tcPOS either way.
          </p>

          {items.map((li) => {
            const meta = parseLineItemMetadata(li);
            const start = meta.startsAt ? new Date(meta.startsAt) : null;
            const lineAmount = wondItemsByArticleId.get(String(meta.kumoArticleId));
            const isHome = meta.fulfillment === FULFILLMENT_HOME;
            return (
              <div key={li.id} className="list-row">
                <div className="grow">
                  <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>{li.title || li.product_title || 'Ticket'} × {li.quantity}</span>
                    {!isHome && lineAmount != null && <span style={{ fontWeight: 400 }}>{wondAmount(lineAmount, currency)}</span>}
                  </div>
                  {start && (
                    <div className="hint">
                      {start.toLocaleDateString()} {start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  )}
                  <label className="opt" style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                    <input
                      type="checkbox"
                      checked={isHome}
                      onChange={(e) => setItemFulfillment(li.id, e.target.checked ? FULFILLMENT_HOME : FULFILLMENT_LOUNGE)}
                    />
                    Deliver at home <span className="hint">(fiscalization simulator)</span>
                  </label>
                </div>
                <button className="remove-x" title="Remove" onClick={() => removeItem(li.id)}>×</button>
              </div>
            );
          })}

          <div style={{ marginTop: 10 }}>
            <label className="opt">Add another product</label>
            {!kumoSignedIn ? (
              <p className="hint" style={{ margin: 0 }}>Sign in to tcPOS in "Connection settings" to add other products.</p>
            ) : productsStatus === 'loading' ? (
              <p className="hint" style={{ margin: 0 }}>Loading linked products…</p>
            ) : productsStatus === 'error' ? (
              <p className="hint" style={{ margin: 0 }}>Could not load the tcPOS↔Medusa product list — see the Activity log.</p>
            ) : productOptions.length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>
                No other products are linked between tcPOS and Medusa yet — link one on the Manage
                Articles tab first (without a Hapio Service pairing, which marks it as a bookable ticket
                instead).
              </p>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    value={selectedArticleId}
                    onChange={(e) => setSelectedArticleId(e.target.value)}
                    style={{ flexGrow: 1 }}
                  >
                    <option value="">Select a product…</option>
                    {productOptions.map((o) => (
                      <option key={o.kumoArticleId} value={String(o.kumoArticleId)}>{o.label}</option>
                    ))}
                  </select>
                  <button
                    className="btn secondary"
                    disabled={!selectedArticleId || addProductStatus.status === 'loading'}
                    onClick={handleAddProduct}
                  >
                    {addProductStatus.status === 'loading' ? 'Adding…' : 'Add'}
                  </button>
                </div>
                <div className="hint">
                  Quantity is automatic — {ticketQuantity} (one per ticket currently in the cart), per
                  your own instruction, not a typed-in number.
                </div>
                {addProductStatus.status === 'error' && <div className="status-line err">✘ {addProductStatus.error}</div>}
              </>
            )}
          </div>

          {loungeItems.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 13 }}>
              <label className="opt">Order type</label>
              <select
                value={String(orderTypeId)}
                onChange={(e) => setOrderType(Number(e.target.value))}
              >
                {orderTypes.map((o) => (
                  <option key={o.id} value={String(o.id)}>{o.label} (id {o.id})</option>
                ))}
              </select>
              <div className="hint">
                Sent as `orderTypeId` on both Validate (calculateOrder) and checkout (createOrder), so a
                previewed total always matches what's actually ordered. Defaults to TakeAway (3) — the
                closest built-in fit for "ordered remotely, collected/paid in person" (see
                WOND_ORDER_TYPE_ID's own comment in cart.js) — but can be changed to any type this
                deployment supports before Validating.{' '}
                {orderTypesStatus === 'loading' && 'Loading this deployment\'s live order types…'}
                {orderTypesStatus === 'error' && 'Could not load live order types — showing WOND\'s documented built-ins only.'}
                {' '}Changing this invalidates any prior Validate result.
              </div>
            </div>
          )}

          {loungeItems.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 13 }}>
              <label className="opt">Pricelevel</label>
              <select
                value={pricelevelOverride}
                onChange={(e) => setPricelevelOverride(e.target.value)}
              >
                <option value="">
                  {autoPricelevel.status === 'ready'
                    ? `Auto — ${autoPricelevel.code || `#${autoPricelevel.pricelevelId}`}${autoPricelevel.description ? ` (${autoPricelevel.description})` : ''}`
                    : autoPricelevel.status === 'loading' ? 'Auto — resolving…'
                    : autoPricelevel.status === 'no-tcposlab' ? 'Auto — unavailable (TcposLabTillApi not configured)'
                    : autoPricelevel.status === 'no-till' ? 'Auto — unavailable (this Shop has no default virtual till set)'
                    : autoPricelevel.status === 'no-pricelevel' ? 'Auto — unavailable (that till has no default Pricelevel set)'
                    : autoPricelevel.status === 'error' ? 'Auto — could not resolve (see Activity log)'
                    : 'Auto — not resolved yet'}
                </option>
                {pricelevels.map((pl) => (
                  <option key={pl.Id} value={String(pl.Id)}>{[pl.Code, pl.Description].filter(Boolean).join(' — ') || `#${pl.Id}`}</option>
                ))}
              </select>
              <div className="hint">
                Sent as `pricelevelId` on both Validate and checkout — root-caused fix (2026-08-31) for a
                GST-vs-VAT mismatch: this was never sent before, leaving tcPOS to pick a Pricelevel on its
                own. "Auto" resolves it from this Shop's own default virtual till
                (`Tills.DefaultPricelevelId`, read straight from Kumo — no separate service needed once the
                till itself is known) — override only to deliberately test a different Pricelevel.{' '}
                {pricelevelsStatus === 'loading' && 'Loading this deployment\'s Pricelevels…'}
                {' '}Changing this invalidates any prior Validate result.
              </div>
            </div>
          )}

          <div className="btn-row">
            <button className="btn secondary" disabled={validation.status === 'loading'} onClick={validate}>
              {validation.status === 'loading' ? 'Validating…' : 'Validate'}
            </button>
          </div>

          {validation.status === 'error' && <div className="status-line err">✘ {validation.error}</div>}
          {validation.status === 'ok' && loungeItems.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 13 }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Lounge leg — taxes/totals (from WOND)</div>
              {wondData ? (
                <>
                  {/* Added 2026-09-01, per explicit instruction to match the look of a receipt mockup —
                      monospace, dashed rule lines, right-aligned amounts — rather than the plain card-style
                      rows this used to be. Item lines come straight from `wondData.itemList` (only the
                      lounge items, since that's all WOND ever sees) via the same `wondItemAmount` used
                      elsewhere; SUBTOTAL is a plain sum of those line amounts (no independent tax math —
                      still fully deferring to WOND for the tax figures below it, per this app's pricing-
                      source contract). */}
                  <div style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace',
                    fontSize: 12.5, background: 'var(--bg)', border: '1px solid var(--border)',
                    borderRadius: 6, padding: '10px 12px',
                  }}>
                    <div style={{ borderTop: '1px dashed var(--border)', margin: '0 0 6px' }} />
                    {(wondData.itemList || []).map((entry, i) => {
                      const desc = entry?.article?.description || entry?.article?.id || 'Item';
                      const qty = entry?.article?.quantity ?? 1;
                      const amt = wondItemAmount(entry);
                      return (
                        <div key={entry?.article?.orderItemId ?? i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>{qty}x {desc}</span>
                          <span>{wondAmount(amt, currency)}</span>
                        </div>
                      );
                    })}
                    <div style={{ borderTop: '1px dashed var(--border)', margin: '6px 0' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', textTransform: 'uppercase' }}>
                      <span>Subtotal</span>
                      <span>{wondAmount((wondData.itemList || []).reduce((sum, e) => sum + (wondItemAmount(e) || 0), 0), currency)}</span>
                    </div>
                    <div style={{ height: 8 }} />
                    {vatCodes.map((v, i) => (
                      <div key={`vat-${v.vatId ?? i}`} style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>{vatDescription(vats, v.vatId) || 'VAT'}{v.vatPercent != null ? ` (${v.vatPercent}%)` : ''}</span>
                        <span>{wondAmount(v.vatAmount, currency)}</span>
                      </div>
                    ))}
                    {vatCodes.length > 1 && wondData.transVats?.vatTotal != null && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>VAT total</span><span>{wondAmount(wondData.transVats.vatTotal, currency)}</span>
                      </div>
                    )}
                    {taxDetails.map((t, i) => (
                      <div key={`gst-${t.vatId ?? i}`} style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>{vatDescription(vats, t.vatId) || 'Sales tax'}{t.taxPercent != null ? ` (${t.taxPercent}%)` : ''}</span>
                        <span>{wondAmount(t.taxAmount, currency)}</span>
                      </div>
                    ))}
                    {taxDetails.length > 1 && wondData.transTaxes?.taxesTotal != null && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Tax total</span><span>{wondAmount(wondData.transTaxes.taxesTotal, currency)}</span>
                      </div>
                    )}
                    <div style={{ height: 8 }} />
                    <div style={{ borderTop: '1px dashed var(--border)', margin: '0 0 6px' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, textTransform: 'uppercase' }}>
                      <span>Total due</span>
                      <span>{wondAmount(wondData.total ?? wondData.transactionTotal, currency)}</span>
                    </div>
                    <div style={{ borderTop: '1px dashed var(--border)', margin: '6px 0 0' }} />
                  </div>
                  {/* Added 2026-08-31 — surfaced directly, not silently rendered as if normal: a real
                      GST response came back with FOUR taxDetails entries, all on the SAME taxableAmount,
                      summing to a combined ~44% tax rate on a $55 item. One item legitimately owing
                      several DIFFERENT tax jurisdictions at once (state/county/city) is real-world normal
                      for US sales tax — but the article's own base VAT rate (19%, matching this app's
                      "DE1 VAT 19%" default) showing up as a FIFTH-ish stacked entry alongside three GST
                      rates that are themselves probably meant to be alternatives, not all three at once,
                      would not be. This app can't tell which case it's looking at from here — it just
                      flags "more than one rate landed on the same taxable amount" so it's never silently
                      trusted at face value. Kept OUTSIDE the receipt-style box above (2026-09-01) — it's a
                      diagnostic aid for this app's operator, not part of what a real receipt would show. */}
                  {taxDetails.length > 1 && (
                    <p className="hint" style={{ marginTop: 6, color: '#b45309' }}>
                      ⚠ {taxDetails.length} separate tax rates were applied to the same {wondAmount(taxDetails[0]?.taxableAmount, currency)}{' '}
                      taxable amount (combined {taxDetails.reduce((sum, t) => sum + (Number(t.taxPercent) || 0), 0).toFixed(3)}%) — worth
                      confirming in tcPOS whether that's several real jurisdictions genuinely stacking on this
                      Shop, or several Region/Article tax rates being applied when only one should be.
                    </p>
                  )}
                </>
              ) : (
                <p className="hint" style={{ margin: 0 }}>
                  WOND's response didn't have the expected shape — see the raw response below.
                </p>
              )}
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer', fontSize: 11.5, color: 'var(--muted)' }}>Full WOND response</summary>
                <div className="json-dump" style={{ maxHeight: 160 }}>{JSON.stringify(validation.data, null, 2)}</div>
              </details>
            </div>
          )}

          {homeItems.length > 0 && (
            <div style={{ marginTop: 12, fontSize: 13 }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Home-delivery leg — fiscalization simulator</div>
              <label className="opt">Tax percent</label>
              <input
                type="number"
                min="0"
                step="0.1"
                value={fiscalTaxPercent}
                onChange={(e) => setFiscalTaxPercent(e.target.value)}
                style={{ width: 90 }}
              />
              <div className="hint" style={{ marginBottom: 6 }}>
                A very simple stand-in for a real external fiscalization system (e.g. Avalara, per
                commerce_architecture.md §5d) — applies this flat rate to the home-delivery item(s)'
                Medusa price, nothing is sent anywhere. Recomputes live as you edit the rate or the cart.
              </div>
              {homePreview && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted)', fontSize: 12 }}>
                    <span>Net</span><span>{wondAmount(homePreview.net, currency)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted)', fontSize: 12 }}>
                    <span>Tax ({homePreview.taxPercent}%)</span><span>{wondAmount(homePreview.tax, currency)}</span>
                  </div>
                  <div style={{
                    display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 14,
                    marginTop: 4, paddingTop: 4, borderTop: '1px solid var(--border, #ddd)',
                  }}>
                    <span>Total</span><span>{wondAmount(homePreview.gross, currency)}</span>
                  </div>
                </>
              )}
            </div>
          )}

          {loungeItems.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <label className="opt">WOND customer id</label>
              <input
                type="text"
                value={wondCustomerId}
                onChange={(e) => setWondCustomerId(e.target.value)}
                placeholder="leave blank if none"
              />
              <div className="hint">
                WOND's createOrder documents shopId+customerId+orderTypeId as required fields — this app has
                no source for a real WOND customer id anywhere upstream (no customer login step exists in
                this feature), so it's left to you to supply one here if your deployment needs it. Applies
                to the lounge leg only.
              </div>

              <label className="opt" style={{ marginTop: 8 }}>paymentDetailId for "Pay online" (defaults to "Digital Wond Payment")</label>
              <input
                type="text"
                inputMode="numeric"
                value={selectedPaymentDetailId}
                onChange={(e) => setSelectedPaymentDetailId(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder={`e.g. ${DEFAULT_PAYMENT_DETAIL_ID} ("Digital Wond Payment")`}
              />
              <div className="hint">
                Defaults to <code>{DEFAULT_PAYMENT_DETAIL_ID}</code> — the <code>Id</code> of "Digital Wond
                Payment" in this deployment's real tcPOS <strong>Credit Cards</strong> definition table
                (<code>ADMIN &gt; Closing transaction (Settlements) &gt; Credit Cards</code>: Id 2/Code 11
                MASTERCARD, Id 4/Code 12 VISA, Id 5/Code 101 "Digital Wond Payment", Id 6/Code 13 AMERICAN
                EXPRESS — confirmed live 2026-08-27). "Digital Wond Payment" is the one entry actually named
                for a WOND-originated payment and the only one with <code>ManualAuthorization: false</code>.
                WOND's own field docs call this an "Internal ID," which points at <code>Id</code> rather
                than the separate admin-assigned <code>Code</code> column — if <code>5</code> still errors,
                try <code>101</code> (its Code) or MASTERCARD's <code>2</code>/<code>11</code> instead. This
                is a different table from the one <code>getPayments</code> returns (below) — that one
                caused errorCode 809 when tried here. Only meaningful for "Pay online"; "Pay at lounge"
                ignores it either way.
              </div>

              <label className="opt" style={{ marginTop: 8 }}>WOND payment types (reference only — not a source for paymentDetailId above)</label>
              {!wondConfigured ? (
                <p className="hint" style={{ margin: 0 }}>Configure WOND in "Connection settings" first.</p>
              ) : paymentMethodsStatus === 'loading' ? (
                <p className="hint" style={{ margin: 0 }}>Loading WOND payment methods…</p>
              ) : paymentMethodsStatus === 'error' ? (
                <p className="hint" style={{ margin: 0 }}>Could not load WOND's payment-method catalog — see the Activity log below.</p>
              ) : paymentMethods.length === 0 ? (
                <p className="hint" style={{ margin: 0 }}>WOND's getPayments returned no usable entries.</p>
              ) : (
                <p className="hint" style={{ margin: 0 }}>
                  {paymentMethods.map((p) => `${p.label} (id ${p.id})`).join(', ')}
                  {' '}— this is WOND's `getPayments` catalog (the "Payments" definition table: payment{' '}
                  <em>types</em> like cash/creditCard/voucher). It's a different table from the
                  type-specific Credit Cards/Vouchers/Currencies detail tables that <code>paymentDetailId</code>
                  {' '}actually references, which is why id 3 ("Credit Cards") produced errorCode 809, "Payment
                  with id = 3 and type = CreditCard not found," when tried as a paymentDetailId — shown here
                  for reference/debugging only.
                </p>
              )}
            </div>
          )}

          <div className="btn-row">
            <button
              className="btn secondary"
              disabled={(loungeItems.length > 0 && !wondConfigured) || validation.status !== 'ok' || checkout.status === 'loading'}
              onClick={() => payAtLounge({ wondCustomerId: wondCustomerId.trim() || undefined, fiscalTaxPercent })}
              title={
                loungeItems.length > 0 && !wondConfigured
                  ? 'Configure WOND in "Connection settings" first'
                  : (validation.status !== 'ok' ? 'Validate the cart first' : 'Lounge leg stays unpaid/"Ordered" — settle it at a till later')
              }
            >
              {checkout.status === 'loading' ? 'Submitting…' : 'Pay at lounge'}
            </button>
            <button
              className="btn"
              disabled={(loungeItems.length > 0 && !wondConfigured) || validation.status !== 'ok' || checkout.status === 'loading'}
              onClick={() => payOnline({ wondCustomerId: wondCustomerId.trim() || undefined, fiscalTaxPercent, paymentDetailId: selectedPaymentDetailId || undefined })}
              title={
                loungeItems.length > 0 && !wondConfigured
                  ? 'Configure WOND in "Connection settings" first'
                  : (validation.status !== 'ok' ? 'Validate the cart first' : 'Simulates an online card payment — the lounge leg (if any) stays "Ordered"/recallable at a till, already shown as paid')
              }
            >
              {checkout.status === 'loading' ? 'Submitting…' : 'Pay online'}
            </button>
          </div>
          {checkout.status === 'error' && <div className="status-line err">✘ {checkout.error}</div>}
          {checkout.status === 'success' && (
            <div className="status-line ok" style={{ display: 'block' }}>
              {checkout.lounge && (
                <div>
                  {checkout.lounge.paidOnline
                    ? `✔ Lounge leg — WOND order ${checkout.lounge.guid}, paid online (still "Ordered" — recallable at a till/kitchen).`
                    : `✔ Lounge leg — WOND order ${checkout.lounge.guid}, payable at the lounge.`}
                </div>
              )}
              {checkout.home && (
                <div>
                  ✔ Home-delivery leg — simulated fiscal receipt {checkout.home.fiscalId} ({checkout.home.taxPercent}% tax, {wondAmount(checkout.home.gross, currency)} total).
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
