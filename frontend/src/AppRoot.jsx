import { useCallback, useEffect, useRef, useState } from 'react';
import App from './App.jsx';
import ConnectionPanel from './components/ConnectionPanel.jsx';
import MedusaConnectionPanel from './components/MedusaConnectionPanel.jsx';
import WondConnectionPanel from './components/WondConnectionPanel.jsx';
import BookingEngineConnectionPanel from './components/BookingEngineConnectionPanel.jsx';
import OdooConnectionPanel from './components/OdooConnectionPanel.jsx';
import TcposLabConnectionPanel from './components/TcposLabConnectionPanel.jsx';
import QuickCreatePage from './pages/QuickCreatePage.jsx';
import CountryReferenceManagerPage from './pages/CountryReferenceManagerPage.jsx';
import CurrencyReferenceManagerPage from './pages/CurrencyReferenceManagerPage.jsx';
import VatsManagerPage from './pages/VatsManagerPage.jsx';
import VatOverridesManagerPage from './pages/VatOverridesManagerPage.jsx';
import PricelevelsManagerPage from './pages/PricelevelsManagerPage.jsx';
import RegionsManagerPage from './pages/RegionsManagerPage.jsx';
import MedusaRegionsManagerPage from './pages/MedusaRegionsManagerPage.jsx';
import LocationsManagerPage from './pages/LocationsManagerPage.jsx';
import BookingEngineResourcesManagerPage from './pages/BookingEngineResourcesManagerPage.jsx';
import BookingEngineResourceProductLinksManagerPage from './pages/BookingEngineResourceProductLinksManagerPage.jsx';
import BookingEngineSchedulesManagerPage from './pages/BookingEngineSchedulesManagerPage.jsx';
import BookingEngineRoomsManagerPage from './pages/BookingEngineRoomsManagerPage.jsx';
import BookingEngineEventBookingPage from './pages/BookingEngineEventBookingPage.jsx';
import BookingEngineCoachesManagerPage from './pages/BookingEngineCoachesManagerPage.jsx';
import BookingEngineCoachBookingPage from './pages/BookingEngineCoachBookingPage.jsx';
import BookingEngineTicketBookingPage from './pages/BookingEngineTicketBookingPage.jsx';
import OdooProductsManagerPage from './pages/OdooProductsManagerPage.jsx';
import OdooMedusaSyncPage from './pages/OdooMedusaSyncPage.jsx';
import UcS60SimulatorFleetPage from './pages/UcS60SimulatorFleetPage.jsx';
import UcS60LoungesPage from './pages/UcS60LoungesPage.jsx';
import UcS60ColoursPage from './pages/UcS60ColoursPage.jsx';
import OdooGiftCardsManagerPage from './pages/OdooGiftCardsManagerPage.jsx';
import OdooCustomersManagerPage from './pages/OdooCustomersManagerPage.jsx';
import OdooTicketBookingPage from './pages/OdooTicketBookingPage.jsx';
import OdooSaleOrderBookingPage from './pages/OdooSaleOrderBookingPage.jsx';
import OdooExplorerPage from './pages/OdooExplorerPage.jsx';
import OdooPosConfigsManagerPage from './pages/OdooPosConfigsManagerPage.jsx';
import OdooCompaniesManagerPage from './pages/OdooCompaniesManagerPage.jsx';
import OdooRideBookingPage from './pages/OdooRideBookingPage.jsx';
import ShopsManagerPage from './pages/ShopsManagerPage.jsx';
import TillsManagerPage from './pages/TillsManagerPage.jsx';
import TillTemplatesManagerPage from './pages/TillTemplatesManagerPage.jsx';
import ArticlesManagerPage from './pages/ArticlesManagerPage.jsx';
import DietaryElementsManagerPage from './pages/DietaryElementsManagerPage.jsx';
import VisibilityCriteriaManagerPage from './pages/VisibilityCriteriaManagerPage.jsx';
import ShopOwnersManagerPage from './pages/ShopOwnersManagerPage.jsx';
import ShopTypesManagerPage from './pages/ShopTypesManagerPage.jsx';
import SubsidiesManagerPage from './pages/SubsidiesManagerPage.jsx';
import VouchersManagerPage from './pages/VouchersManagerPage.jsx';
import HierarchyPage from './pages/HierarchyPage.jsx';
import SystemParametersPage from './pages/SystemParametersPage.jsx';
import MedusaConfigPage from './pages/MedusaConfigPage.jsx';
import MedusaShippingTab from './components/MedusaShippingTab.jsx';
import CartSidebar from './components/CartSidebar.jsx';
import useCart from './lib/useCart.js';
import { proxyCall as rawProxyCall, medusaCall as rawMedusaCall, medusaStoreCall as rawMedusaStoreCall, wondCall as rawWondCall, bookingEngineCall as rawBookingEngineCall, tcposLabCall as rawTcposLabCall, odooCall as rawOdooCall } from './api.js';

// Two nav levels: a top-level SECTION (a coarse grouping of the whole app) and, under whichever
// section is active, the existing flat per-page ROUTES strip — unchanged hashes, so nothing that
// already links to e.g. '#/manage/shops' breaks. "Generic" holds everything that existed before this
// section concept was introduced; "IT NGCP Administration" is for pages that configure the platform
// itself (starting with Basic Medusa Configuration) rather than day-to-day reference/structure data.
// Add a new section here, tag routes with its id, and both nav rows pick it up automatically.
const SECTIONS = [
  { id: 'generic', label: 'Generic' },
  { id: 'it-ngcp-admin', label: 'IT NGCP Administration' },
  // Added 2026-11-17: one main button per use case spec, holding the tab(s) that walk its steps.
  { id: 'uc-s-60', label: 'UC-S-60' },
];

const ROUTES = [
  { hash: '#/wizard', label: 'Step-by-step wizard', section: 'generic', tcpos: true },
  { hash: '#/quick', label: 'Quick Create', section: 'generic', tcpos: true },
  // `completed: true` puts a green flag in front of this tab's label in TopNav below — a plain,
  // manually-set marker (not derived from anything) for pages considered done for now; add it to any
  // other route's entry the same way if it earns the same status later.
  // Labels suffixed "(tcPOS + Medusa)"/"(tcPOS)"/"(Medusa)" 2026-08-24 (twenty-second follow-up,
  // explicit instruction) to show at a glance which backend(s) each page actually talks to.
  { hash: '#/manage/countries', label: 'Manage Countries (tcPOS + Medusa)', section: 'generic', completed: true },
  // 'Manage Currencies' (#/manage/currencies, CurrenciesManagerPage.jsx) was removed 2026-08-23 — this
  // route grew full feature parity with it (see CurrencyReferenceManagerPage.jsx's own top-of-file
  // HISTORY comment for exactly what was folded in and what was deliberately left out).
  { hash: '#/manage/currency-reference', label: 'Manage Currencies (tcPOS + Medusa)', section: 'generic', completed: true, tcpos: true },
  { hash: '#/manage/regions', label: 'Manage Regions (tcPOS)', section: 'generic', completed: true, tcpos: true },
  // New 2026-08-28, per explicit request/question ("Add a tab to manage Medusa regions (or are the
  // medusa regions already set somewhere?"). See MedusaRegionsManagerPage.jsx's own header comment for
  // the full answer/scope — short version: Medusa Regions were previously only ever created by the
  // QuickCreate wizard's `/admin/ngcp/countries` route; this tab is the first place to list/edit/
  // delete an existing one directly.
  { hash: '#/manage/medusa-regions', label: 'Manage Regions (Medusa)', section: 'generic', completed: true },
  { hash: '#/manage/locations', label: 'Manage Locations (tcPOS + Medusa + BookingEngine)', section: 'generic', completed: true, tcpos: true },
  { hash: '#/manage/engine-resources', label: 'Manage Resource (BookingEngine)', section: 'generic', completed: true },
  { hash: '#/manage/engine-resource-product-links', label: 'Manage Resource ↔ Product (BookingEngine)', section: 'generic', completed: true },
  { hash: '#/manage/engine-schedules', label: 'Manage Resource Schedule (BookingEngine)', section: 'generic', completed: true },
  // New 2026-09-25, per explicit request ("Create a new tab in the simulator to manage the room and their
  // attached other resources"): rooms = a space Resource + attached groups (rigs, …), plus the whole
  // lounge (IDesign DI-7). See pages/BookingEngineRoomsManagerPage.jsx.
  { hash: '#/manage/engine-rooms', label: 'Manage Rooms (BookingEngine)', section: 'generic' },
  // New 2026-09-25, per explicit request ("implement a coach management screen in the NGCP simulator as
  // well as a coach booking page"): coaches at one or several Lounges, their hours, travel times, the
  // coaching add-on and coached-ride Products. See pages/BookingEngineCoachesManagerPage.jsx.
  { hash: '#/manage/engine-coaches', label: 'Manage Coaches (BookingEngine)', section: 'generic' },
  // 2026-09-17: the Hapio connector was removed and every booking path now goes to BookingEngine.
  // The three admin pages above and the booking tab below are the ported HapioEngine ones - the two
  // APIs are the same call with a different noun, so this was a retarget, not a rewrite. What was
  // deleted rather than ported: '#/hapio-ticket-booking' (HapioTicketBookingPage.jsx), superseded by
  // the BookingEngine tab below, and the Hapio connection panel and its /api/hapio/proxy route.
  { hash: '#/bookingengine-ticket-booking', label: 'Ticket Booking (BookingEngine)', section: 'generic', tcpos: true },
  // New 2026-09-25, per explicit request ("Create a new event booking actually booking the room for a
  // certain time. According to the rules of the room"): books a room made in Manage Rooms, or the
  // whole lounge. See pages/BookingEngineEventBookingPage.jsx.
  { hash: '#/bookingengine-event-booking', label: 'Event Booking (BookingEngine)', section: 'generic' },
  // New 2026-09-25 with Manage Coaches: a coached ride (coach + rig) or a coach added to a booked ride.
  { hash: '#/bookingengine-coach-booking', label: 'Coach Booking (BookingEngine)', section: 'generic' },
  // New 2026-09-15, per explicit instruction ("add a new ticket booking with Odoo instead of tcPOS.
  // Create a parallel cart using Odoo for fiscalization"), with the goal stated as "I want to validate if
  // I can do the same things with Odoo only and dropping tcPOS" and the fiscal record confirmed as
  // pos.order (Odoo POS). Sits directly under the tcPOS-fiscalized booking tab on purpose: the two are
  // meant to be run one after the other and compared. See OdooTicketBookingPage.jsx's header comment for
  // the Odoo 19 POS API details and for what the proof deliberately simplifies.
  { hash: '#/odoo-ticket-booking', label: 'Odoo Ticket Booking (BookingEngine + Odoo)', section: 'generic' },
  // New 2026-09-30, per explicit instruction ("create a new ticket booking page the same as the current
  // one, but that will send a sales order instead of a POS order"). The reason: a POS order needs an
  // OPEN POS session, and NGCP must be able to push a booking at any time. A sale.order needs none —
  // the till loads it (pos_sale) when the customer arrives, or the customer pays through an Odoo
  // payment link. Sits right under its POS-order twin so the two can be compared. See
  // OdooSaleOrderBookingPage.jsx's header comment.
  { hash: '#/odoo-ticket-booking-so', label: 'Odoo Ticket Booking — Sales Order (BookingEngine + Odoo)', section: 'generic' },
  // New 2026-09-17, per explicit instruction ("build a new tab, booking a ride from odoo products.
  // Currently only propose Odoo products that are linked to Hapio products. Then propose me to pay at
  // the lounge or pay online. When paying online, use Odoo payment"). Sits next to the tab above
  // because they are the same journey settled two different ways: that one fiscalises through POS,
  // this one sells a sale.order and — for online payment — hands the customer an Odoo checkout link.
  //
  // Confirmed up front: a sale.order on BOTH payment paths (pos_sale is installed, so the till can load
  // and settle the open one), and the tab books the REAL slot in BookingEngine, not just the document.
  // Products are filtered to hub rows carrying BOTH an Odoo template id and a BookingEngine product id.
  { hash: '#/odoo-ride-booking', label: 'Ride Booking (Odoo + BookingEngine)', section: 'generic' },
  // New 2026-09-15, per explicit instruction ("add a connection to the Odoo Json 2 API in my NGCP app.
  // Then create a tab to list the Odoo products"). Read-only for now — see
  // OdooProductsManagerPage.jsx's header comment for the three scope choices confirmed up front.
  { hash: '#/manage/odoo-products', label: 'Products (Odoo)', section: 'generic' },
  // New 2026-11-17, per "build a small sync app to sync product between Medusa and Odoo … select which
  // product kinds I want to keep in sync". Odoo → Medusa only, scoped by Odoo product category, no prices;
  // runs server-side on a schedule (see pages/OdooMedusaSyncPage.jsx and backend/OdooMedusaProductSync.cs).
  { hash: '#/manage/odoo-medusa-sync', label: 'Product Sync (Odoo → Medusa)', section: 'generic' },
  // New 2026-09-16, per explicit instruction ("Create a new tab in my simulator. that will manage the
  // gift cards in Odoo"). Read-only browse for this first cut (confirmed up front, along with
  // gift-cards-only and no cross-system linking) — see OdooGiftCardsManagerPage.jsx's header comment
  // for where a gift card actually lives in Odoo (loyalty.program/loyalty.card, there is no gift.card
  // model) and for the two traps the page is built around.
  { hash: '#/manage/odoo-gift-cards', label: 'Gift Cards (Odoo)', section: 'generic' },
  // New 2026-09-16, per explicit instruction ("Now create a tab to get customers that are in Odoo").
  // Read-only, customers only (`customer_rank > 0` + address type `contact`), no cross-system linking —
  // all three confirmed up front. See OdooCustomersManagerPage.jsx's header comment for why those two
  // leaves are what turn res.partner into a customer list, and for the four res.partner quirks (no
  // `mobile` field in 19, half the useful fields unstored, many2many returning bare ids) it works around.
  { hash: '#/manage/odoo-customers', label: 'Customers (Odoo)', section: 'generic' },
  // New 2026-09-16, per "where to find all the calls…" — a model/field browser and a read-only
  // search_read runner that shows the exact /json/2 request it sends, so a call can be worked out here
  // and pasted into code. Deliberately has no free-text method box; see the page's header comment.
  { hash: '#/manage/odoo-explore', label: 'Explore (Odoo)', section: 'it-ngcp-admin' },
  // Moved out of Basic Medusa Configuration's "Shipping" sub-tab (2026-08-24, sixteenth follow-up,
  // explicit instruction: "Move the 'Shipping' tab in the main 'Generic' tab. Make it full screen.") —
  // its flat, store-wide Shipping Profile/Option tables (see MedusaShippingTab.jsx's own module
  // comment) needed the full browser width the sub-tab's narrower `.card` couldn't give it, so it's now
  // a top-level route of its own rather than nested inside Basic Medusa Configuration. Repositioned
  // right after Manage Locations, and flagged `completed: true`, 2026-08-24 (twenty-first follow-up,
  // explicit instruction: "Add a green flag and move after the Location tab") — it manages the same
  // Locations' Service Zones/Options, just store-wide instead of one Location at a time.
  { hash: '#/manage/medusa-shipping', label: 'Manage Shipping (Medusa)', section: 'generic', completed: true },
  // Repositioned right after Manage Shipping, and flagged `completed: true`, 2026-08-24 (per explicit
  // instruction: "add a green flag and move it after manage shipping") — same green-flag/reposition
  // treatment Manage Shipping itself got a few follow-ups earlier.
  { hash: '#/manage/shops', label: 'Manage Shops (tcPOS)', section: 'generic', completed: true, tcpos: true },
  // New 2026-08-28, per explicit request ("Please add a tab to manage the tills") — a follow-up to two
  // earlier questions about where a Shop's till template lives (answer: it doesn't — it's per-Till). See
  // TillsManagerPage.jsx's own header comment for scope/field-set details.
  { hash: '#/manage/tills', label: 'Manage Tills (tcPOS)', section: 'generic', completed: true, tcpos: true },
  // New 2026-09-09, per explicit request ("reproduce the till template editor in my app"), following two
  // earlier questions this session about where a Till Template's keyboard design lives (Admin > Outlets >
  // Till templates > Configure keyboard, and the TilltplEnhancedKeys/TilltplInfoTexts/TilltplGraphicItems/
  // TilltplAbcAreas tables underneath it). See TillTemplatesManagerPage.jsx's and
  // TillKeyboardDesigner.jsx's own header comments for full scope and the open assumptions (colour
  // encoding, coordinate system, unconfirmed live writes) that come with a brand-new visual editor like
  // this one.
  { hash: '#/manage/till-templates', label: 'Manage Till Templates (tcPOS)', section: 'generic', tcpos: true },
  // New 2026-08-24, per explicit instruction: "create a NEW tab to create a tcPOS article and manage
  // them. it must create a parallel Medusa product." See ArticlesManagerPage.jsx's own header comment
  // for the full design (53-field Articles schema across sub-tabs, tcPOS Pricelevel prices vs. Medusa
  // currency prices as two independent panels, automatic Medusa product creation on tcPOS create).
  { hash: '#/manage/articles', label: 'Manage Articles (tcPOS + Medusa)', section: 'generic', completed: true, tcpos: true },
  // New 2026-08-25, per explicit instruction: "is the list of the attributes or so editable with
  // KUMO. Please create a tab for the dietary elements edition" — CRUD on the CustomAttrCategories/
  // CustomAttributes entities the Articles page's own "Dietary" tab reads from (see
  // DietaryElementsManagerPage.jsx's own header comment).
  { hash: '#/manage/dietary-elements', label: 'Manage Dietary Elements (tcPOS)', section: 'generic', completed: true, tcpos: true },
  { hash: '#/manage/vats', label: 'Manage VATs', section: 'generic', tcpos: true },
  { hash: '#/manage/vat-overrides', label: 'Manage VAT Overrides', section: 'generic', tcpos: true },
  { hash: '#/manage/pricelevels', label: 'Manage Price levels', section: 'generic', tcpos: true },
  { hash: '#/manage/visibility-criteria', label: 'Manage Visibility Criteria', section: 'generic', tcpos: true },
  { hash: '#/manage/shop-owners', label: 'Manage Shop Owners', section: 'generic', tcpos: true },
  { hash: '#/manage/shop-types', label: 'Manage Shop Types', section: 'generic', tcpos: true },
  { hash: '#/manage/subsidies', label: 'Manage Subsidies', section: 'generic', tcpos: true },
  { hash: '#/manage/vouchers', label: 'Manage Vouchers', section: 'generic', tcpos: true },
  { hash: '#/manage/system-parameters', label: 'tcPOS System Management (Vx)', section: 'it-ngcp-admin', tcpos: true },
  { hash: '#/hierarchy', label: 'View Hierarchy', section: 'generic', tcpos: true },
  { hash: '#/manage/medusa-config', label: 'Basic Medusa Configuration (Vx)', section: 'it-ngcp-admin' },
  // New 2026-09-17, per explicit instruction ("Add a new tab just before to manage (edit and create
  // companies)") — "just before" meaning immediately ahead of POS Locations, which is where it belongs:
  // a pos.config must belong to a company, and that tab's company selector reads exactly this model.
  // Writes res.company (create + write now allow-listed in Program.cs). The page is blunt about the one
  // thing the API cannot do: a company created this way has no chart of accounts until its fiscal
  // localisation is installed in Odoo itself.
  { hash: '#/manage/odoo-companies', label: 'Companies (Odoo)', section: 'generic' },
  // New 2026-09-17, per explicit instruction ("create a new Tab at the end of my simulator. I should be
  // able to manage (create, update) a POS location. So I want to select a current company and manage POS
  // location inside it"), after a conversation about pricing one shared product per company and per POS
  // location. Deliberately LAST in this array, which is what "at the end" means for the nav order.
  //
  // "POS location" = pos.config, confirmed up front along with two other scope choices: write access
  // widened to pos.config AND the two pricelist models (this is the FIRST tab in the app that writes
  // into Odoo at all — see Program.cs's odooAllowedModelMethods), and the FULL pos.config form rather
  // than a cut-down one. The form is generated from fields_get instead of hand-written, because
  // pos.config has ~148 fields whose presence depends on the installed apps; see the page's header
  // comment for that and for why `allowed_company_ids` in the context, not the domain, is what actually
  // scopes a multi-company call.
  { hash: '#/manage/odoo-pos-configs', label: 'POS Locations (Odoo)', section: 'generic' },
  // UC-S-60 (2026-11-17, reworked 2026-11-19 to the revised spec) — "01. UC-S-60 - BPMN.md", walked step by step. See UcS60SimulatorFleetPage.jsx and
  // backend/SimulatorFleet.cs.
  { hash: '#/uc-s-60/simulator-added-to-fleet', label: 'Simulator added to the fleet', section: 'uc-s-60' },
  // 2026-11-19: stand-in for lounge onboarding, so step 5 has the lounge's rooms (target data model §3.1–3.2).
  { hash: '#/uc-s-60/lounges', label: 'Lounges, floors & rooms', section: 'uc-s-60' },
  // 2026-11-19: the colour list step 5 picks from (target data model §3.9), imported from Odoo's free-text colours.
  { hash: '#/uc-s-60/colours', label: 'Simulator colours', section: 'uc-s-60' },
];

// 2026-11-30 (Yann: "grey out KUMO and WOND connection … grey out all tabs that are talking to KUMO or WOND"):
// tcPOS (Kumo API) and WOND are out of the NextGen architecture. Routes flagged `tcpos: true` above talk to
// one of them (directly, or through the Medusa-cart → WOND checkout); they stay listed but greyed out and
// cannot be opened. Remove the flag from a route to bring it back.
const TCPOS_DISABLED_REASON = 'Disabled — talks to tcPOS (Kumo API, WOND or the tcPOS database via TcposLabTillApi), which is no longer part of NextGen.';
const isDisabledRoute = (hash) => !!ROUTES.find((r) => r.hash === hash)?.tcpos;
const DEFAULT_ROUTE = ROUTES.find((r) => !r.tcpos)?.hash || '#/manage/countries';

function normalizeRoute(hash) {
  return ROUTES.some((r) => r.hash === hash) && !isDisabledRoute(hash) ? hash : DEFAULT_ROUTE;
}

// Routes whose content needs the full browser width rather than the standard `.wrap` max-width
// (1180px, styles.css) — Manage Countries (7-column table that was horizontal-scrolling inside that
// width), plus Currencies — reference list (added 2026-08-21, per explicit instruction — its
// "Create missing currency" picker now lays out three side-by-side field groups that were cramped at
// the standard width), plus Manage Shipping (2026-08-24, sixteenth follow-up, explicit instruction:
// "Make it full screen" — its flat, store-wide Shipping Options table has 8 columns across every
// Location/Zone). A per-route opt-in (inline style below) rather than widening `.wrap` itself, so
// every other page keeps its existing, narrower layout unchanged.
const FULL_WIDTH_ROUTES = new Set(['#/manage/countries', '#/manage/currency-reference', '#/manage/regions', '#/manage/medusa-regions', '#/manage/locations', '#/manage/medusa-shipping', '#/manage/shops', '#/manage/tills', '#/manage/till-templates', '#/manage/articles', '#/odoo-ticket-booking', '#/odoo-ticket-booking-so', '#/manage/odoo-products', '#/manage/odoo-medusa-sync', '#/manage/odoo-gift-cards', '#/manage/odoo-customers', '#/manage/odoo-explore', '#/manage/odoo-companies', '#/manage/odoo-pos-configs', '#/odoo-ride-booking', '#/uc-s-60/simulator-added-to-fleet', '#/uc-s-60/lounges', '#/uc-s-60/colours']);

function sectionOf(hash) {
  return ROUTES.find((r) => r.hash === hash)?.section || SECTIONS[0].id;
}

// The new pages (Quick Create + the three Manage pages) share ONE Kumo/Medusa
// connection — signed in once, it stays signed in while switching between
// them — separate from the step-by-step wizard's own connection state in
// App.jsx, which is untouched and keeps working exactly as it did before.
// Per explicit instruction, signing in is no longer a mandatory front-and-
// center step here: both panels below still auto-connect at startup using
// whatever's stored in the NGCP ledger (see ConnectionPanel.jsx), and are
// tucked into a collapsed "Connection settings" section by default — a
// compact status line is all that's visible unless something needs
// attention.
export default function AppRoot() {
  const [route, setRoute] = useState(() => normalizeRoute(window.location.hash));

  // A disabled or unknown route in the address bar is replaced by the one actually shown.
  useEffect(() => {
    if (window.location.hash !== route) window.history.replaceState(null, '', route);
  }, [route]);

  useEffect(() => {
    const onHashChange = () => {
      const next = normalizeRoute(window.location.hash);
      if (next !== window.location.hash) window.history.replaceState(null, '', next);
      setRoute(next);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const [baseUrl, setBaseUrl] = useState('');
  const [auth, setAuth] = useState(null);
  const [medusaBaseUrl, setMedusaBaseUrl] = useState('http://localhost:9000');
  const [medusaAuth, setMedusaAuth] = useState(null);
  // Store API publishable key — a SEPARATE credential from medusaAuth's admin JWT above (see
  // MedusaConnectionPanel.jsx and Program.cs's "2b. Medusa Store API" section), added 2026-08-26 for
  // the cart sidebar. Persisted in Connections.medusa alongside base_url/email/password.
  const [medusaPublishableKey, setMedusaPublishableKey] = useState('');
  const [wondBaseUrl, setWondBaseUrl] = useState('');
  // Optional WOND operator credentials (createOrder/confirmOrder need a session token — see
  // Program.cs's wondConnectionDefaults comment) — added 2026-08-26, purely for the cart sidebar's
  // "Pay at lounge"; every other WOND call in this app still needs none of this.
  const [wondOperatorUsername, setWondOperatorUsername] = useState('');
  const [wondOperatorPassword, setWondOperatorPassword] = useState('');
  // BookingEngine's own connection - the only availability engine left, since the Hapio connector
  // at once and the two booking tabs compared side by side during the migration.
  const [bookingEngineBaseUrl, setBookingEngineBaseUrl] = useState('');
  const [bookingEngineToken, setBookingEngineToken] = useState('');
  // TcposLabTillApi — added 2026-08-31, see TcposLabConnectionPanel.jsx's header comment. No
  // token, same "host-only, optional" shape as WOND above.
  const [tcposLabBaseUrl, setTcposLabBaseUrl] = useState('');
  // Odoo — added 2026-09-15, see OdooConnectionPanel.jsx. Same "static credential, no sign-in" shape as
  // BookingEngine, plus an optional database name for multi-database hosts.
  const [odooBaseUrl, setOdooBaseUrl] = useState('');
  const [odooApiKey, setOdooApiKey] = useState('');
  const [odooDatabase, setOdooDatabase] = useState('');
  const [logEntries, setLogEntries] = useState([]);
  const logIdRef = useRef(0);

  const addLog = useCallback((method, apiPath, result) => {
    logIdRef.current += 1;
    setLogEntries((prev) => [{ id: logIdRef.current, method, apiPath, result }, ...prev].slice(0, 200));
  }, []);

  const proxyCall = useCallback(async (method, apiPath, body) => {
    if (!baseUrl || !auth?.accessToken) {
      window.alert('Enter the Kumo API base URL and sign in first (see "Connection settings" at the top of the page).');
      throw new Error('missing connection details');
    }
    if (auth.expiresAt && Date.now() > auth.expiresAt) {
      window.alert('Your Kumo access token has expired — sign in again (see "Connection settings" at the top of the page).');
      throw new Error('token expired');
    }
    const result = await rawProxyCall({ baseUrl, token: auth.accessToken }, method, apiPath, body);
    addLog(method, apiPath, result);
    return result;
  }, [baseUrl, auth, addLog]);

  const medusaCallCtx = useCallback(async (method, apiPath, body) => {
    if (!medusaBaseUrl || !medusaAuth?.accessToken) {
      window.alert('Enter the Medusa backend URL and sign in first (see "Connection settings" at the top of the page).');
      throw new Error('missing Medusa connection details');
    }
    const result = await rawMedusaCall({ baseUrl: medusaBaseUrl, token: medusaAuth.accessToken }, method, apiPath, body);
    addLog(method, apiPath, result);
    return result;
  }, [medusaBaseUrl, medusaAuth, addLog]);

  // Medusa Store API — a static "x-publishable-api-key" header, no sign-in exchange (see
  // MedusaConnectionPanel.jsx), same non-throwing "return an error result" shape as wondCallCtx/
  // bookingEngineCallCtx below rather than medusaCallCtx's alert()+throw above, since the cart sidebar handles
  // "not configured" inline (it just doesn't render) rather than via a popup.
  const medusaStoreCallCtx = useCallback(async (method, apiPath, body) => {
    if (!medusaBaseUrl || !medusaPublishableKey) {
      return { ok: false, status: 400, statusText: 'Medusa Store API not configured', data: { error: 'Missing Medusa base URL or Store publishable API key' } };
    }
    const result = await rawMedusaStoreCall({ baseUrl: medusaBaseUrl, publishableKey: medusaPublishableKey }, method, apiPath, body);
    addLog(method, apiPath, result);
    return result;
  }, [medusaBaseUrl, medusaPublishableKey, addLog]);

  // WOND has no sign-in step at all (see WondConnectionPanel.jsx) — the
  // methods this app calls require no auth token, so "configured" just means
  // a host is set. wondCallCtx deliberately does NOT alert()/throw when
  // unconfigured (unlike proxyCall/medusaCallCtx above) — WOND is optional,
  // and the two tabs that use it (ShopOrderDeliveryDepositTab.jsx/
  // ShopOrderAndDeliveryTab.jsx) need to quietly fall back to their disabled
  // placeholder rendering rather than interrupt the user with a popup.
  const wondCallCtx = useCallback(async (method, params) => {
    if (!wondBaseUrl) {
      return { ok: false, status: 400, statusText: 'WOND not configured', data: { error: 'Missing "baseUrl"' } };
    }
    const result = await rawWondCall({ baseUrl: wondBaseUrl }, method, params);
    addLog('GET', method, result);
    return result;
  }, [wondBaseUrl, addLog]);

  // BookingEngine - the only availability/booking engine this app talks to since the Hapio connector
  // was removed. No per-user sign-in: a static Bearer API token is used as-is. Non-throwing "return an
  // error result" shape, like wondCallCtx (not proxyCall/medusaCallCtx's alert()+throw), so an
  // unconfigured engine degrades quietly wherever it is used rather than interrupting with a popup.
  const bookingEngineCallCtx = useCallback(async (method, apiPath, body) => {
    if (!bookingEngineBaseUrl || !bookingEngineToken) {
      return { ok: false, status: 400, statusText: 'BookingEngine not configured', data: { error: 'Missing BookingEngine base URL or API token' } };
    }
    const result = await rawBookingEngineCall({ baseUrl: bookingEngineBaseUrl, token: bookingEngineToken }, method, apiPath, body);
    addLog(method, apiPath, result);
    return result;
  }, [bookingEngineBaseUrl, bookingEngineToken, addLog]);

  // Same non-throwing "return an error result" shape as wondCallCtx/bookingEngineCallCtx above — optional,
  // degrades quietly wherever it's used rather than interrupting with a popup.
  const tcposLabCallCtx = useCallback(async (path) => {
    if (!tcposLabBaseUrl) {
      return { ok: false, status: 400, statusText: 'TcposLabTillApi not configured', data: { error: 'Missing "baseUrl"' } };
    }
    const result = await rawTcposLabCall({ baseUrl: tcposLabBaseUrl }, path);
    addLog('GET', path, result);
    return result;
  }, [tcposLabBaseUrl, addLog]);

  // Odoo's JSON-2 API is RPC-over-HTTP rather than REST, so this ctx takes (model, method, body)
  // instead of the (method, path, body) every other call context here uses — see api.js's odooCall.
  // Same non-throwing "return an error result" shape as wondCallCtx/bookingEngineCallCtx, so an unconfigured
  // Odoo connection degrades quietly instead of interrupting with a popup.
  const odooCallCtx = useCallback(async (model, method, body) => {
    if (!odooBaseUrl || !odooApiKey) {
      return { ok: false, status: 400, statusText: 'Odoo not configured', data: { error: 'Missing Odoo base URL or API key' } };
    }
    const result = await rawOdooCall({ baseUrl: odooBaseUrl, apiKey: odooApiKey, database: odooDatabase }, model, method, body);
    addLog('POST', `/json/2/${model}/${method}`, result);
    return result;
  }, [odooBaseUrl, odooApiKey, odooDatabase, addLog]);

  const kumoSignedIn = !!(baseUrl && auth?.accessToken && !(auth.expiresAt && Date.now() > auth.expiresAt));
  const medusaSignedIn = !!(medusaBaseUrl && medusaAuth?.accessToken);
  const medusaStoreConfigured = !!(medusaBaseUrl && medusaPublishableKey);
  const wondConfigured = !!wondBaseUrl;
  const bookingEngineConfigured = !!(bookingEngineBaseUrl && bookingEngineToken);
  const tcposLabConfigured = !!tcposLabBaseUrl;
  const odooConfigured = !!(odooBaseUrl && odooApiKey);
  const wondOperatorCreds = (wondOperatorUsername && wondOperatorPassword)
    ? { username: wondOperatorUsername, password: wondOperatorPassword }
    : null;

  // The ticket → Medusa-cart → WOND-checkout cart — one shared instance for the whole app (not
  // per-route), so it survives switching tabs; see lib/useCart.js for the full behavior.
  const cartApi = useCart({
    medusaStoreCallCtx, medusaStoreConfigured, wondCallCtx, wondConfigured, bookingEngineCallCtx, wondOperatorCreds,
    proxyCall, kumoSignedIn, tcposLabCall: tcposLabCallCtx, tcposLabConfigured,
  });

  if (route === '#/wizard') {
    // The original step-by-step wizard, byte-for-byte — its own independent
    // connection state and ConnectionPanel instances live inside App.jsx
    // itself, untouched by anything above.
    return (
      <>
        <TopNav route={route} />
        <App />
      </>
    );
  }

  return (
    <div className="wrap" style={FULL_WIDTH_ROUTES.has(route) ? { maxWidth: 'none' } : undefined}>
      <TopNav route={route} />
      <header>
        <h1>NGCP Structure Simulator</h1>
        <p>Quick Create and reference-data management — an alternate, faster front end over the same backend and NGCP ledger as the step-by-step wizard.</p>
      </header>

      <div className="card">
        <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13 }}>
            tcPOS: <strong style={{ color: '#aaa' }} title={TCPOS_DISABLED_REASON}>⊘ Disabled</strong>
          </span>
          <span style={{ fontSize: 13 }}>
            Medusa: <strong style={{ color: medusaSignedIn ? 'var(--ok)' : '#999' }}>{medusaSignedIn ? '● Connected' : '○ Not connected'}</strong>
          </span>
          <span style={{ fontSize: 13 }}>
            WOND: <strong style={{ color: '#aaa' }} title={TCPOS_DISABLED_REASON}>⊘ Disabled</strong>
          </span>
          <span style={{ fontSize: 13 }}>
            BookingEngine: <strong style={{ color: bookingEngineConfigured ? 'var(--ok)' : '#999' }}>{bookingEngineConfigured ? '● Configured' : '○ Not configured (optional)'}</strong>
          </span>
          <span style={{ fontSize: 13 }}>
            TcposLabTillApi: <strong style={{ color: '#aaa' }} title={TCPOS_DISABLED_REASON}>⊘ Disabled</strong>
          </span>
          <span style={{ fontSize: 13 }}>
            Odoo: <strong style={{ color: odooConfigured ? 'var(--ok)' : '#999' }}>{odooConfigured ? '● Configured' : '○ Not configured (optional)'}</strong>
          </span>
        </div>
        <details className="advanced" open={!medusaSignedIn}>
          <summary>Connection settings (Medusa auto-connects at startup — only open this if one needs attention; Kumo, WOND and TcposLabTillApi are disabled)</summary>
          <DisabledPanel>
            <ConnectionPanel baseUrl={baseUrl} setBaseUrl={setBaseUrl} setAuth={setAuth} addLog={addLog} disabled />
          </DisabledPanel>
          <MedusaConnectionPanel
            baseUrl={medusaBaseUrl} setBaseUrl={setMedusaBaseUrl} setAuth={setMedusaAuth} addLog={addLog}
            publishableKey={medusaPublishableKey} setPublishableKey={setMedusaPublishableKey}
          />
          <DisabledPanel>
            <WondConnectionPanel
              baseUrl={wondBaseUrl} setBaseUrl={setWondBaseUrl} addLog={addLog}
              operatorUsername={wondOperatorUsername} setOperatorUsername={setWondOperatorUsername}
              operatorPassword={wondOperatorPassword} setOperatorPassword={setWondOperatorPassword}
              disabled
            />
          </DisabledPanel>
          <BookingEngineConnectionPanel baseUrl={bookingEngineBaseUrl} setBaseUrl={setBookingEngineBaseUrl} token={bookingEngineToken} setToken={setBookingEngineToken} addLog={addLog} />
          <DisabledPanel>
            <TcposLabConnectionPanel baseUrl={tcposLabBaseUrl} setBaseUrl={setTcposLabBaseUrl} addLog={addLog} disabled />
          </DisabledPanel>
          <OdooConnectionPanel
            baseUrl={odooBaseUrl} setBaseUrl={setOdooBaseUrl}
            apiKey={odooApiKey} setApiKey={setOdooApiKey}
            database={odooDatabase} setDatabase={setOdooDatabase}
            addLog={addLog}
          />
        </details>
      </div>

      {route === '#/quick' && (
        <QuickCreatePage proxyCall={proxyCall} medusaCallCtx={medusaCallCtx} kumoSignedIn={kumoSignedIn} medusaSignedIn={medusaSignedIn} />
      )}
      {route === '#/manage/medusa-config' && <MedusaConfigPage medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} />}
      {route === '#/manage/medusa-shipping' && <MedusaShippingTab medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} />}
      {route === '#/manage/countries' && <CountryReferenceManagerPage medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} />}
      {route === '#/manage/currency-reference' && <CurrencyReferenceManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} />}
      {route === '#/manage/vats' && <VatsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/vat-overrides' && <VatOverridesManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/pricelevels' && <PricelevelsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/regions' && <RegionsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/manage/medusa-regions' && <MedusaRegionsManagerPage medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} />}
      {/* odooCallCtx/odooConfigured added 2026-09-17 so a tcPOS Location can be matched to an Odoo
          Point of Sale from here, alongside its Medusa and BookingEngine counterparts. */}
      {route === '#/manage/locations' && <LocationsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/engine-resources' && <BookingEngineResourcesManagerPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/manage/engine-resource-product-links' && <BookingEngineResourceProductLinksManagerPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/manage/engine-schedules' && <BookingEngineSchedulesManagerPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/manage/engine-rooms' && <BookingEngineRoomsManagerPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/bookingengine-event-booking' && <BookingEngineEventBookingPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/manage/engine-coaches' && <BookingEngineCoachesManagerPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/bookingengine-coach-booking' && <BookingEngineCoachBookingPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} />}
      {route === '#/bookingengine-ticket-booking' && <BookingEngineTicketBookingPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} onAddToCart={cartApi.addTicket} cartConfigured={medusaStoreConfigured} proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/shops' && <ShopsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} wondCall={wondCallCtx} tcposLabCall={tcposLabCallCtx} tcposLabConfigured={tcposLabConfigured} />}
      {route === '#/manage/tills' && <TillsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/till-templates' && <TillTemplatesManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/odoo-products' && <OdooProductsManagerPage odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/odoo-medusa-sync' && <OdooMedusaSyncPage />}
      {route === '#/uc-s-60/simulator-added-to-fleet' && <UcS60SimulatorFleetPage />}
      {route === '#/uc-s-60/lounges' && <UcS60LoungesPage />}
      {route === '#/uc-s-60/colours' && <UcS60ColoursPage />}
      {route === '#/manage/odoo-gift-cards' && <OdooGiftCardsManagerPage odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/odoo-customers' && <OdooCustomersManagerPage odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/odoo-explore' && <OdooExplorerPage odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/odoo-ride-booking' && <OdooRideBookingPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/odoo-companies' && <OdooCompaniesManagerPage odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/odoo-pos-configs' && <OdooPosConfigsManagerPage odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {/* Deliberately NOT given cartApi/proxyCall/medusaStore*: the Odoo booking page fiscalizes through
          Odoo POS alone and must not be able to reach tcPOS, WOND or Medusa even by accident — that
          isolation is what makes it a fair test of "Odoo only". */}
      {route === '#/odoo-ticket-booking' && <OdooTicketBookingPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/odoo-ticket-booking-so' && <OdooSaleOrderBookingPage engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/articles' && <ArticlesManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} engineCallCtx={bookingEngineCallCtx} engineConfigured={bookingEngineConfigured} odooCallCtx={odooCallCtx} odooConfigured={odooConfigured} />}
      {route === '#/manage/dietary-elements' && <DietaryElementsManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/visibility-criteria' && <VisibilityCriteriaManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/shop-owners' && <ShopOwnersManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/shop-types' && <ShopTypesManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/subsidies' && <SubsidiesManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/vouchers' && <VouchersManagerPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/manage/system-parameters' && <SystemParametersPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} />}
      {route === '#/hierarchy' && <HierarchyPage proxyCall={proxyCall} kumoSignedIn={kumoSignedIn} wondCall={wondCallCtx} />}

      <p className="footer-note">
        Runs against the Medusa, BookingEngine and Odoo hosts you point it at, plus its own local NGCP ledger.
        tcPOS (Kumo, WOND, TcposLabTillApi) is disabled. This tool sends no data anywhere except those hosts and its own backend.
      </p>

      {/* Cart sidebar hidden 2026-11-30: it is only filled by "Ticket Booking (BookingEngine)" (disabled) and checks
          out through WOND. Put it back together with that tab. */}
    </div>
  );
}

// Renders both nav rows: the SECTION strip (always the full list, so you can always jump to the other
// section), and beneath it a second strip of only the ROUTES belonging to the *active* section — the
// active section being whichever one the current route falls under, not separately tracked state. So
// e.g. landing on '#/manage/shops' always shows "Generic" highlighted above, with the full Generic
// route list below it; clicking "IT NGCP Administration" jumps to that section's first route (Basic
// Medusa Configuration today) and the lower strip switches to just that section's routes.
function TopNav({ route }) {
  const activeSection = sectionOf(route);
  const routesInSection = ROUTES.filter((r) => r.section === activeSection);

  return (
    <>
      <nav style={{
        display: 'flex', gap: 6, flexWrap: 'wrap', padding: '10px 20px 4px', marginBottom: 0,
        background: '#fff',
      }}
      >
        {SECTIONS.map((s) => {
          const firstRouteHash = ROUTES.find((r) => r.section === s.id && !r.tcpos)?.hash || DEFAULT_ROUTE;
          const isActive = s.id === activeSection;
          return (
            <a
              key={s.id}
              href={firstRouteHash}
              style={{
                fontSize: 13.5, fontWeight: 700, padding: '6px 14px', borderRadius: 6, textDecoration: 'none',
                textTransform: 'uppercase', letterSpacing: '0.03em',
                color: isActive ? '#fff' : 'var(--accent-dark)',
                background: isActive ? 'var(--accent-dark)' : '#e4e9f7',
              }}
            >
              {s.label}
            </a>
          );
        })}
      </nav>
      <nav style={{
        display: 'flex', gap: 6, flexWrap: 'wrap', padding: '6px 20px 10px', marginBottom: 4,
        background: '#fff', borderBottom: '1px solid var(--border)',
      }}
      >
        {routesInSection.map((r) => (r.tcpos ? (
          <span
            key={r.hash}
            title={TCPOS_DISABLED_REASON}
            aria-disabled="true"
            style={{
              fontSize: 12.5, fontWeight: 600, padding: '5px 10px', borderRadius: 6,
              color: '#aaa', background: '#f2f2f2', cursor: 'not-allowed', textDecoration: 'line-through',
            }}
          >
            {r.label}
          </span>
        ) : (
          <a
            key={r.hash}
            href={r.hash}
            style={{
              fontSize: 12.5, fontWeight: 600, padding: '5px 10px', borderRadius: 6, textDecoration: 'none',
              color: route === r.hash ? '#fff' : 'var(--accent)',
              background: route === r.hash ? 'var(--accent)' : '#eef2fd',
            }}
          >
            {r.completed && (
              <span
                style={{ color: 'var(--ok)', marginRight: 5 }}
                title="Completed"
                aria-label="Completed"
              >
                ⚑
              </span>
            )}
            {r.label}
          </a>
        )))}
      </nav>
    </>
  );
}

// Greys out a connection panel and makes every field and button in it inert (a disabled <fieldset> disables all
// its controls natively). The panel itself also gets `disabled`, which stops its startup auto-connect.
function DisabledPanel({ children }) {
  return (
    <div title={TCPOS_DISABLED_REASON} style={{ opacity: 0.45, filter: 'grayscale(1)', position: 'relative' }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: '#777', margin: '8px 0 -4px' }}>⊘ {TCPOS_DISABLED_REASON}</div>
      <fieldset disabled style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {children}
      </fieldset>
    </div>
  );
}
