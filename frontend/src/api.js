// Thin fetch wrappers around the two backend endpoints. Both always resolve
// (never reject on a non-2xx upstream response) and return
// { ok, status, statusText, url, data } so the UI can render the outcome —
// including tcPOS's own validation errors — without a try/catch at every call
// site. They only throw on a genuine network failure to *this* backend.

export async function fetchToken({ baseUrl, username, password, clientId, clientSecret, scope }) {
  const resp = await fetch('/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, username, password, clientId, clientSecret, scope }),
  });
  return resp.json();
}

export async function proxyCall({ baseUrl, token }, method, apiPath, body) {
  const resp = await fetch('/api/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, token, method, path: apiPath, body }),
  });
  return resp.json();
}

// --- Medusa: admin auth + narrow proxy --------------------------------------
// Mirrors the Kumo wrappers above exactly, against the /api/medusa/* backend
// endpoints — Medusa's own admin auth (POST /auth/user/emailpass -> JWT).

export async function fetchMedusaToken({ baseUrl, email, password }) {
  const resp = await fetch('/api/medusa/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, email, password }),
  });
  return resp.json();
}

export async function medusaCall({ baseUrl, token }, method, apiPath, body) {
  const resp = await fetch('/api/medusa/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, token, method, path: apiPath, body }),
  });
  return resp.json();
}

// --- Medusa Store API — publishable-key proxy, for the cart sidebar ---------
// A genuinely different Medusa auth scheme from medusaCall above (admin JWT): the Store API
// authenticates with a static "x-publishable-api-key" header, no sign-in exchange, same "one static
// token, attached as-is" shape as bookingEngineCall below. Added 2026-08-26 for the ticket → Medusa-cart
// → WOND-checkout feature — see Program.cs's "2b. Medusa Store API" section and lib/cart.js.
export async function medusaStoreCall({ baseUrl, publishableKey }, method, apiPath, body) {
  const resp = await fetch('/api/medusa-store/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, publishableKey, method, path: apiPath, body }),
  });
  return resp.json();
}

// --- WOND (Web Order aNd Delivery) — optional, read-only, per-shop config ---
// A genuinely separate API from Kumo/Medusa: its own host:port, its own
// RPC-style "one method name per URL" protocol (not REST, no OpenAPI spec of
// its own — see wond_api_reference.md, compiled from the tcPOS WOND protocol
// PDF v1.150). Used ONLY by ShopOrderDeliveryDepositTab.jsx/
// ShopOrderAndDeliveryTab.jsx, the two Shop tabs that have zero backing
// anywhere in Kumo, to show LIVE data (getShops' depositParameters/
// maxOrderDays/connectToShop/dateTimeType/pricelevelByOrderTypeIds) that
// genuinely exists — just served by this other API. Per WOND's own docs,
// "Writes: Orders, customers, prepay only — everything else read-only" — so
// this wrapper is GET-only and the two tabs that use it never try to save
// anything back through it; editing these values still happens in the real
// Admin. No login/token needed: `getShops` is one of WOND's documented
// "base data" methods, requiring no auth token at all.
export async function wondCall({ baseUrl }, method, params) {
  const resp = await fetch('/api/wond/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, method, params: params || {} }),
  });
  return resp.json();
}

// --- BookingEngine: Racing Unleashed's own availability/booking engine ------
// Added 2026-09-16, and since 2026-09-17 the ONLY availability-engine proxy here: the Hapio one and
// its /api/hapio/proxy route were removed when every booking path moved to BookingEngine. One static
// Bearer token, attached by the backend, no sign-in exchange.
//
// The two engines' APIs are the same call with a different noun, which is why that migration was a
// retarget rather than a rewrite: /lounges instead of /locations, /products instead of /services,
// lounge_id/product_id instead of location_id/service_id, and no /project at all. /resources,
// /bookings, /recurring-schedules and /schedule-blocks are identical. This wrapper takes the same
// opaque path string every other wrapper in this file does, so that difference lives in the callers.
//
// The token is machine-to-machine and never leaves the server side (BookingEngine's 04 §1.2a) — the
// browser posts it to this app's own backend, which attaches it upstream; it is never sent from the
// browser to the engine.
export async function bookingEngineCall({ baseUrl, token }, method, apiPath, body) {
  const resp = await fetch('/api/bookingengine/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, token, method, path: apiPath, body }),
  });
  return resp.json();
}

// --- TcposLabTillApi: read-only direct-DB source for "default virtual till" -
// Added 2026-08-31, after confirming two things the hard way this round: (1) Kumo's REST API does
// NOT return `shops.ond_default_vtill_id` under any field name at all on a live `GET /Shops/{id}`
// (the diagnostic panel in ShopOrderAndDeliveryTab.jsx came back with zero matching fields on a
// shop with a virtual till genuinely configured), and (2) WOND has no shop-configuration write
// capability whatsoever (its entire write surface is orders/customers/prepay). So neither
// documented API can read OR write this field — it only lives in tcPOS's own SQL Server database.
// TcposLabTillApi is a small separate ASP.NET Core service (not part of this app) that reads
// straight from TCPOS_RU_Lab (`dbo.shops.ond_default_vtill_id` -> `dbo.tills`, flagging whether the
// target is actually `till_type = 11` "Virtual till") and exposes it as plain JSON. It is
// deliberately READ-ONLY (see its own README) — this wrapper is GET-only, same as wondCall, and
// nothing in this app ever tries to write through it. No auth, no per-call token — just a base URL
// (see TcposLabConnectionPanel.jsx), same "optional, host-only" shape as WondConnectionPanel.
export async function tcposLabCall({ baseUrl }, path) {
  const resp = await fetch('/api/tcposlab/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, path }),
  });
  return resp.json();
}

// --- Odoo: External JSON-2 API, read-only proxy -----------------------------
// Added 2026-09-15. The signature deliberately differs from every other call wrapper in this file:
// Odoo's JSON-2 API is RPC-over-HTTP, not REST, so there is no (method, path) pair to pass — a call is
// a MODEL plus an ORM METHOD, and `body` is one flat object of named parameters (`ids` and `context`
// are Odoo's two reserved keys inside it; every other key goes to the method by name). The backend
// assembles /json/2/<model>/<method> and enforces a read-only method allow-list — see Program.cs §4c.
//
// Returns the same { ok, status, statusText, url, data } envelope as every other wrapper here. On
// failure `data` is Odoo's structured error object: { name, message, arguments, context, debug },
// where `name` is the Python exception class (e.g. "werkzeug.exceptions.Unauthorized") and `debug` is
// a full Python traceback — useful in the Activity log, not something to put on screen.
export async function odooCall({ baseUrl, apiKey, database }, model, method, body) {
  const resp = await fetch('/api/odoo/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, apiKey, database, model, method, body }),
  });
  return resp.json();
}

// --- Article ↔ Odoo product pairing ----------------------------------------
// Added 2026-09-15, reworked the same day per "I want to host the link between the different systems in
// NGCP. The linkage to Odoo must live in the same page as it leaves for Medusa Hapio and tcPOS."
// Writes/clears only the `odoo_product_tmpl_id` column on the SHARED ngcp_article_medusa_link row —
// the same one-hub-row-per-Article shape as ngcpUpsertArticleHapioLink above, not a table of its own.
//
// Ledger-only: neither call ever reaches Odoo. A link is an NGCP fact, which is why the Odoo proxy can
// stay strictly read-only.
export async function ngcpUpsertArticleOdooLink(kumoArticleId, odooProductTmplId) {
  const resp = await fetch('/api/ngcp/article-odoo-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kumo_article_id: kumoArticleId, odoo_product_tmpl_id: odooProductTmplId }),
  });
  return resp.json();
}

export async function ngcpDeleteArticleOdooLink(kumoArticleId) {
  const resp = await fetch(`/api/ngcp/article-odoo-links/${encodeURIComponent(kumoArticleId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- NGCP ledger — the simulated NGCP master record -------------------------
// Plain CRUD against this app's own backend (see Program.cs §3) — no host/
// token needed, since this *is* the simulated NGCP record store, not a proxy
// to somewhere else.

export async function ngcpUpsertCountry(country) {
  const resp = await fetch('/api/ngcp/countries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(country),
  });
  return resp.json();
}

export async function ngcpListCountries() {
  const resp = await fetch('/api/ngcp/countries');
  return resp.json();
}

export async function ngcpUpsertLounge(lounge) {
  const resp = await fetch('/api/ngcp/lounges', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(lounge),
  });
  return resp.json();
}

export async function ngcpListLounges() {
  const resp = await fetch('/api/ngcp/lounges');
  return resp.json();
}

// Hard-delete one Lounge/Shop ledger entry. To *archive* instead (keep the
// record, just hide it from the active view), call ngcpUpsertLounge({ id,
// status: 'archived' }) — the merge-upsert leaves every other field alone,
// no separate endpoint needed for that.
export async function ngcpDeleteLounge(id) {
  const resp = await fetch(`/api/ngcp/lounges/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return resp.json();
}

// Read-only projection over the Lounges ledger, grouped by kumo_location_id —
// one Location can have more than one Shop under it (e.g. a duty-free Shop
// and an F&B Shop at the same physical lounge), so this is how the ledger
// exposes that one-to-many relationship instead of a flat per-shop list.
export async function ngcpListLocations() {
  const resp = await fetch('/api/ngcp/locations');
  return resp.json();
}

// --- Region↔Medusa links — RegionsManagerPage's "Create in Medusa" flag -----
// Keyed by kumo_region_id (not iso2 like ngcpUpsertCountry/ngcpListCountries
// above), so it covers every Region in the hierarchy, including state/
// province children that have no iso2 of their own.
export async function ngcpListRegionMedusaLinks() {
  const resp = await fetch('/api/ngcp/region-medusa-links');
  return resp.json();
}

// Same fix as ngcpUpsertCurrencyMedusaLink above, same reason: a caller passing an unresolved
// `kumo_region_id` (e.g. right after creating a Region, if the create response didn't actually
// include Kumo's assigned Id) would have this silently 400 with no way for the caller to notice —
// JSON.stringify drops the undefined field, the backend rejects the request, and `return
// resp.json()` handed back `{ error: "..." }` looking just like a normal saved link.
export async function ngcpUpsertRegionMedusaLink(link) {
  const resp = await fetch('/api/ngcp/region-medusa-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

// Ledger-only cleanup (never touches Medusa itself) — used after a tcPOS
// Region delete succeeds, or when the admin just wants NGCP to forget this
// link record regardless of what's still live in Medusa.
export async function ngcpDeleteRegionMedusaLink(kumoRegionId) {
  const resp = await fetch(`/api/ngcp/region-medusa-links/${encodeURIComponent(kumoRegionId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Currency↔Medusa links — the NGCP Currency entity -----------------------
// Keyed by kumo_currency_id. Medusa currencies have no numeric id of their
// own (referenced everywhere by their bare `code` string), so "the Medusa id"
// this entity carries is that code — see CurrenciesManagerPage.jsx.
export async function ngcpListCurrencyMedusaLinks() {
  const resp = await fetch('/api/ngcp/currency-medusa-links');
  return resp.json();
}

// Real incident: this used to just `return resp.json()` — on a 400 (e.g. a caller accidentally
// sending `kumo_currency_id: undefined`, which JSON.stringify silently drops from the request body
// entirely, so the backend's "kumo_currency_id is required" check rejects it) the caller got back
// `{ error: "..." }` looking just like a normal response and had no way to tell it had actually
// failed — every call site just did `await ngcpUpsertCurrencyMedusaLink({...})` and assumed success.
// Returning the same `{ ok, status, data }` envelope the Kumo/Medusa proxy wrappers above use lets
// callers actually check `.ok` before reporting success.
export async function ngcpUpsertCurrencyMedusaLink(link) {
  const resp = await fetch('/api/ngcp/currency-medusa-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

export async function ngcpDeleteCurrencyMedusaLink(kumoCurrencyId) {
  const resp = await fetch(`/api/ngcp/currency-medusa-links/${encodeURIComponent(kumoCurrencyId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Location↔Medusa Stock Location links — LocationsManagerPage's cross-reference table ----------
// Added 2026-08-24. Distinct from ngcp_currency_medusa_link above (dead, do-not-extend) — this is a
// fresh, ACTIVE SQLite-backed table, same upsert-by-id shape as the Region/Currency links. Keyed by
// the raw Kumo Location `Id`; `medusa_stock_location_id` is Medusa's own string id (e.g. "sloc_..."),
// same reasoning as Currency's `medusa_currency_code` (Medusa entities with no numeric id of their
// own get their real string id stored here instead). Backend table is `ngcp_location_link`
// (Program.cs) — consolidated 2026-08-25 with the Hapio link below onto one shared table, though these
// endpoints and their request/response shape are unchanged by that.
export async function ngcpListLocationMedusaLinks() {
  const resp = await fetch('/api/ngcp/location-medusa-links');
  return resp.json();
}

// Same { ok, status, data } envelope as ngcpUpsertRegionMedusaLink/ngcpUpsertCurrencyMedusaLink above,
// for the same reason — callers need to check `.ok` rather than assume success from a `{ error }`
// response that superficially looks like a normal saved link.
export async function ngcpUpsertLocationMedusaLink(link) {
  const resp = await fetch('/api/ngcp/location-medusa-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

// Ledger-only cleanup (never touches Medusa itself) — used after a tcPOS Location delete succeeds.
export async function ngcpDeleteLocationMedusaLink(kumoLocationId) {
  const resp = await fetch(`/api/ngcp/location-medusa-links/${encodeURIComponent(kumoLocationId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Location↔Hapio links (same ngcp_location_link table as the Medusa links above) -----------------
// Same shape as the Location↔Medusa link helpers above, `hapio_location_id` being Hapio's own UUID
// string id — never a value the frontend lets an admin type in directly, only ever the id Hapio's own
// `POST /locations` returned. Added 2026-08-25 for LocationsManagerPage.jsx's "Hapio Location sync"
// panel; consolidated onto the shared ngcp_location_link table the same day (later) — these endpoints'
// request/response shape is unchanged by that.
// --- Location ↔ Odoo POS (third column of the same ngcp_location_link row) -------------------------
// Added 2026-09-17. Unlike the Hapio wrappers below, the upsert here carries a value the USER picked in
// the Locations page, so POST is a true upsert — re-pointing a Location at a different Point of Sale is
// one call, not delete-then-create.
export async function ngcpListLocationOdooLinks() {
  const resp = await fetch('/api/ngcp/location-odoo-links');
  if (!resp.ok) return { ok: false, status: resp.status, data: await resp.json().catch(() => null) };
  return resp.json();
}

export async function ngcpUpsertLocationOdooLink(link) {
  const resp = await fetch('/api/ngcp/location-odoo-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link),
  });
  return { ok: resp.ok, status: resp.status, data: await resp.json().catch(() => null) };
}

export async function ngcpDeleteLocationOdooLink(kumoLocationId) {
  const resp = await fetch(`/api/ngcp/location-odoo-links/${encodeURIComponent(kumoLocationId)}`, { method: 'DELETE' });
  return { ok: resp.ok, status: resp.status, data: await resp.json().catch(() => null) };
}

export async function ngcpListLocationHapioLinks() {
  const resp = await fetch('/api/ngcp/location-hapio-links');
  return resp.json();
}

export async function ngcpUpsertLocationHapioLink(link) {
  const resp = await fetch('/api/ngcp/location-hapio-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

// Ledger-only cleanup — call this AFTER the live Hapio Location itself has already been deleted via
// bookingEngineCallCtx('DELETE', ...) (unlike ngcpDeleteLocationMedusaLink, which never touches Medusa —
// Hapio Locations carry no fiscal/order history, so there's no reason to leave one as an orphan).
export async function ngcpDeleteLocationHapioLink(kumoLocationId) {
  const resp = await fetch(`/api/ngcp/location-hapio-links/${encodeURIComponent(kumoLocationId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Article↔Medusa links (ngcp_article_medusa_link) ------------------------------------------------
// Same shape as the Location↔Medusa link helpers above, for ArticlesManagerPage.jsx's own "creating a
// tcPOS Article creates a parallel Medusa Product" flow — plus `medusa_variant_id`, since this app only
// ever creates/manages ONE default variant per Article-backed Product (see Program.cs's own comment on
// ngcp_article_medusa_link for why that's worth storing rather than re-deriving each time).
export async function ngcpListArticleMedusaLinks() {
  const resp = await fetch('/api/ngcp/article-medusa-links');
  return resp.json();
}

export async function ngcpUpsertArticleMedusaLink(link) {
  const resp = await fetch('/api/ngcp/article-medusa-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(link),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

// Ledger-only cleanup (never touches Medusa itself) — used after a tcPOS Article delete succeeds.
export async function ngcpDeleteArticleMedusaLink(kumoArticleId) {
  const resp = await fetch(`/api/ngcp/article-medusa-links/${encodeURIComponent(kumoArticleId)}`, { method: 'DELETE' });
  return resp.json();
}

// Article ↔ Hapio Service pairing — writes/clears only the `hapio_service_id` column on the SAME
// `ngcp_article_medusa_link` row above (per explicit instruction, 2026-08-25: fold this into the
// existing Medusa link table rather than a new dedicated one, since both columns describe facets of the
// one real-world Article). The backend only ever UPDATEs an existing row — see Program.cs's own comment
// on why a link can't be created before that Article already has its Medusa product. Returns the same
// `{ ok, status, data }` envelope `ngcpUpsertArticleMedusaLink` above does, since ArticlesManagerPage.jsx
// checks `.ok` on the result.
export async function ngcpUpsertArticleHapioLink(kumoArticleId, hapioServiceId) {
  const resp = await fetch('/api/ngcp/article-hapio-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kumo_article_id: kumoArticleId, hapio_service_id: hapioServiceId }),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

export async function ngcpDeleteArticleHapioLink(kumoArticleId) {
  const resp = await fetch(`/api/ngcp/article-hapio-links/${encodeURIComponent(kumoArticleId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Checkout context (Hapio ticket → Medusa cart line → WOND order) -------------------------------
// Read-only lookup, added 2026-08-26 for the cart sidebar's "add to cart" step — resolves a Hapio
// Location+Service pair to everything the Medusa Store cart and WOND calculateOrder/createOrder need
// (kumo_article_id, medusa_product_id/variant_id, kumo_shop_id, medusa_region_id) in one round trip.
// See Program.cs's "Checkout context" endpoint for the full chain and its assumptions. Returns the
// plain `{ ...fields }` object on success, or `{ error }` (same shape either way, callers check
// `result.ok`) on a 404/400 — deliberately NOT the "never throw" pattern some helpers above use, since
// the cart sidebar always has an explicit try/catch around this call.
export async function ngcpGetCheckoutContext({ hapioLocationId, hapioServiceId }) {
  const qs = new URLSearchParams({ hapio_location_id: hapioLocationId, hapio_service_id: hapioServiceId });
  const resp = await fetch(`/api/ngcp/checkout-context?${qs.toString()}`);
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

// --- Medusa-only Stock Locations (ngcp_medusa_only_stock_location) --------------------------------
// Added 2026-08-24, per explicit instruction: "enable the fact that I can have orphan Stock location
// in Medusa that doesn't have a pendant location in tcPOS ... mark them clearly in SQLite ... they
// will never have a tcPOS pendant. Use a flag for that." A separate, tiny ledger table from the
// Location↔Medusa link above — that one PAIRS a tcPOS Location with its Medusa counterpart; this one
// just flags a Medusa Stock Location id as intentionally having no tcPOS counterpart at all, ever.
export async function ngcpListMedusaOnlyStockLocations() {
  const resp = await fetch('/api/ngcp/medusa-only-stock-locations');
  return resp.json();
}

// Same { ok, status, data } envelope as ngcpUpsertLocationMedusaLink above — set once, right after
// creating the Stock Location directly in Medusa with no tcPOS counterpart.
export async function ngcpMarkMedusaOnlyStockLocation(medusaStockLocationId) {
  const resp = await fetch('/api/ngcp/medusa-only-stock-locations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ medusa_stock_location_id: medusaStockLocationId }),
  });
  const data = await resp.json().catch(() => null);
  return { ok: resp.ok, status: resp.status, data };
}

// Ledger-only unflag (never touches Medusa itself) — lets an admin undo a mistaken flag; the Stock
// Location then simply reappears as a normal, actionable orphan in the sync panel.
export async function ngcpUnmarkMedusaOnlyStockLocation(medusaStockLocationId) {
  const resp = await fetch(`/api/ngcp/medusa-only-stock-locations/${encodeURIComponent(medusaStockLocationId)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Connection credentials (Kumo + Medusa), stored in the NGCP ledger -----
// So the app can auto-connect at startup instead of asking for a manual
// sign-in every session. GET always returns something usable (the backend
// backfills placeholders for anything unset); POST merges one level deep —
// { kumo: {...} } only touches the "kumo" section, see Program.cs.

export async function ngcpGetConnections() {
  const resp = await fetch('/api/ngcp/connections');
  return resp.json();
}

export async function ngcpUpsertConnections(partial) {
  const resp = await fetch('/api/ngcp/connections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(partial),
  });
  return resp.json();
}

// --- Archived reference-data ids (Currency/Vat/Region/VisibilityCriteria/ShopOwner/ShopType) ---
// Kumo has no native active/inactive flag on these entities — this is purely
// NGCP-side bookkeeping (same idea as a Lounge's ledger `status` field),
// used by the reference-data management pages to hide an id from "pick one"
// comboboxes without ever touching the real tcPOS record.

export async function ngcpGetArchived() {
  const resp = await fetch('/api/ngcp/archived');
  return resp.json();
}

export async function ngcpSetArchived(entity, id, archived) {
  const resp = await fetch('/api/ngcp/archived', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entity, id, archived }),
  });
  return resp.json();
}

// --- Languages (Admin > System > System parameters > "Other parameters" tab's
// Language/Enabled/Main grid) — NGCP-side bookkeeping, not a Kumo entity;
// there is no Languages/Language lookup table anywhere in the Kumo API. See
// SystemParametersPage.jsx's "Other parameters" tab and TranslationsPopup.jsx
// (which reads this list instead of a hardcoded one) for where this is used.

export async function ngcpListLanguages() {
  const resp = await fetch('/api/ngcp/languages');
  return resp.json();
}

export async function ngcpUpsertLanguage(language) {
  const resp = await fetch('/api/ngcp/languages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(language),
  });
  return resp.json();
}

export async function ngcpDeleteLanguage(id) {
  const resp = await fetch(`/api/ngcp/languages/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return resp.json();
}

// --- Country reference (NGCP's own pre-populated master list of world
// countries, ISO 3166-1) -----------------------------------------------------
// Distinct from ngcpListCountries()/ngcpUpsertCountry() above — those are the
// per-onboarded-country ledger records; this is the full ~249-entry lookup
// table (numeric code + alpha-2 + name) the wizard/Quick Create's Country
// dropdown draws its options from, and the Manage Countries page browses.
// Seeded once at backend startup, archive/unarchive only — no create/delete,
// since the list is meant to already be complete against the standard.

// Unlike every other wrapper in this file, this one is called from several
// places that only ever check `Array.isArray(result)` and otherwise quietly
// keep whatever default they already had (RegionStep's/QuickCreatePage's/
// RegionsManagerPage's/RegionTaxesStep's/App.jsx's Country dropdowns) — so it
// deliberately never throws. Without the try/catch, a failed fetch (backend
// not reachable, or a 404/500 with a non-JSON body — e.g. an old backend
// process from before this endpoint existed still answering the browser,
// see "If ngcp-store.json still looks stale" in the README) leaves `await
// ngcpListCountryReference()` rejecting inside CountryReferenceManagerPage's
// loadItems(), which has no try/catch of its own — the code right after that
// await (the one that would flip "Loading…" to a proper error message) never
// runs, so the page hangs on "Loading country reference table…" forever
// instead of showing anything useful. Returning null here instead means that
// page's existing `Array.isArray(result)` check does what it was always
// meant to: show "Could not load the country reference table" instead of
// hanging.
export async function ngcpListCountryReference() {
  try {
    const resp = await fetch('/api/ngcp/country-reference');
    return await resp.json();
  } catch {
    return null;
  }
}

// Same "never throw" reasoning as ngcpListCountryReference() above —
// CountryReferenceManagerPage's handleToggleArchive() awaits this directly
// with no try/catch of its own, so a rejected promise here would leave that
// row's status stuck on "Archiving…"/"Unarchiving…" forever instead of
// showing an error.
export async function ngcpSetCountryReferenceArchived(numericCode, archived) {
  try {
    const resp = await fetch('/api/ngcp/country-reference/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numericCode, archived }),
    });
    return await resp.json();
  } catch (e) {
    return { error: e?.message || 'Request failed — is the backend running?' };
  }
}

// Plain admin-set flags — "Available in Medusa" / "Available in tcPOS" checkboxes on
// CountryReferenceManagerPage's table, independent of Archived ("Sync with tcPOS"). Replaces the old
// ngcpSetCountryReferenceMedusaLink ("Sync with Medusa" link-tracking, now retired). Same "never
// throw" reasoning as ngcpSetCountryReferenceArchived above — the page's toggle handlers await these
// directly with no try/catch of their own.
export async function ngcpSetCountryReferenceAvailableInMedusa(numericCode, availableInMedusa) {
  try {
    const resp = await fetch('/api/ngcp/country-reference/available-in-medusa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numericCode, availableInMedusa }),
    });
    return await resp.json();
  } catch (e) {
    return { error: e?.message || 'Request failed — is the backend running?' };
  }
}

export async function ngcpSetCountryReferenceAvailableInTcpos(numericCode, availableInTcpos) {
  try {
    const resp = await fetch('/api/ngcp/country-reference/available-in-tcpos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numericCode, availableInTcpos }),
    });
    return await resp.json();
  } catch (e) {
    return { error: e?.message || 'Request failed — is the backend running?' };
  }
}

// Migrated 2026-08-21 from a hardcoded constants.js array (TCPOS_KNOWN_COUNTRY_CODES) into its own
// backend table (Program.cs's TcposKnownCountriesSeedData/ngcp_tcpos_known_countries) — this is
// still a manually-curated list server-side, not something derived from a live tcPOS/Kumo call (see
// that seed data's own comment for the open question to tcPOS/Zucchetti support). Consumers:
// CountryReferenceManagerPage's "Sync with tcPOS" action and SystemParametersPage's "Main parameters"
// Country dropdown. Same "never throw" reasoning as ngcpListCountryReference() above — both callers
// await this directly with no try/catch of their own, so a rejected promise here would leave "Sync
// with tcPOS" or the Country dropdown stuck/empty instead of showing an error.
export async function ngcpListTcposKnownCountries() {
  try {
    const resp = await fetch('/api/ngcp/tcpos-known-countries');
    return await resp.json();
  } catch {
    return null;
  }
}

// Added 2026-08-23 — backed by ngcp_region_state_required_countries, seeded from the real
// TCPOS.net_UserManual_V8.2.1.pdf (p.1221, the "State" field's own definition under Regions >
// Regional parameters override): the manual names an explicit, closed list of countries that need
// this field at all — France, USA, Canada, Brazil. Deliberately NOT the same list as
// GST_COUNTRY_CODES (constants.js) — that one is US/Canada/Singapore and governs a different
// feature (RegionTaxes). Consumer: RegionsManagerPage.jsx's create/edit forms, to gate the "State"
// input on the right list instead of the GST one. Same "never throw" reasoning as
// ngcpListCountryReference() above — the caller awaits this directly with no try/catch of its own.
export async function ngcpListRegionStateRequiredCountries() {
  try {
    const resp = await fetch('/api/ngcp/region-state-required-countries');
    return await resp.json();
  } catch {
    return null;
  }
}

// Same "never throw" reasoning as ngcpListCountryReference() above —
// CurrenciesManagerPage's "Start from ISO currency" combobox awaits this
// directly; a rejected promise here would leave that picker permanently
// empty instead of just falling back to a plain manual-entry form.
export async function ngcpListCurrencyReference() {
  try {
    const resp = await fetch('/api/ngcp/currency-reference');
    // Per a real incident: the backend can 500 here (an unhandled exception used to surface as an
    // HTML error page, not JSON), and treating that identically to "network error" left the actual
    // cause invisible anywhere except the backend's own console. Logging the status/body to the
    // browser console at least means an admin looking at devtools can see *something* failed and
    // why, instead of just a silently empty ISO picker.
    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => '');
      console.error(`GET /api/ngcp/currency-reference failed (${resp.status}):`, bodyText.slice(0, 500));
      return null;
    }
    return await resp.json();
  } catch (e) {
    console.error('GET /api/ngcp/currency-reference threw:', e);
    return null;
  }
}

// Plain sync/admin-set flags — "Available in Medusa" / "Available in tcPOS" on
// CurrencyReferenceManagerPage's table, independent of Archived and of each other. Same shape as
// ngcpSetCountryReferenceAvailableInMedusa/AvailableInTcpos, plus one extra optional field each: since
// Currency actually IS a standalone tcPOS entity (unlike Country), "available in tcPOS" also carries
// the Kumo-assigned internal Currency Id it resolved to, and "available in Medusa" carries the Medusa
// currency code (almost always just this row's Code lowercased, but the backend keeps it explicit
// rather than re-deriving it — see Program.cs's EnsureSqliteSchemaAsync comment on these columns).
// Same "never throw" reasoning as ngcpSetCountryReferenceAvailableInMedusa above — the page's sync/
// create-missing handlers await these directly with no try/catch of their own.
export async function ngcpSetCurrencyReferenceAvailableInMedusa(code, availableInMedusa, medusaCode) {
  try {
    const resp = await fetch('/api/ngcp/currency-reference/available-in-medusa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, availableInMedusa, ...(medusaCode !== undefined ? { medusaCode } : {}) }),
    });
    return await resp.json();
  } catch (e) {
    return { error: e?.message || 'Request failed — is the backend running?' };
  }
}

export async function ngcpSetCurrencyReferenceAvailableInTcpos(code, availableInTcpos, tcposCurrencyId) {
  try {
    const resp = await fetch('/api/ngcp/currency-reference/available-in-tcpos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, availableInTcpos, ...(tcposCurrencyId !== undefined ? { tcposCurrencyId } : {}) }),
    });
    return await resp.json();
  } catch (e) {
    return { error: e?.message || 'Request failed — is the backend running?' };
  }
}

// NOTE: an earlier round had an `ngcpSetCurrencyReferenceMedusaStoreAssignment` helper here, hitting
// `POST /api/ngcp/currency-reference/medusa-store-assignment` to track whether a currency was CURRENTLY
// assigned to the Medusa Store's supported_currencies (independent of just existing in Medusa's
// catalog). Per explicit correction, CurrencyReferenceManagerPage.jsx's scope was narrowed to only
// managing whether a currency exists in Medusa — attaching it to a Store (or any other entity) isn't
// managed from this page at all anymore, so the helper (and the backend endpoint it called) were
// removed since nothing calls them anymore.

// NOTE: an earlier round had an `ngcpEditCurrencyReference` helper here, hitting a backend endpoint
// that updated only ngcp_currency_reference's own name/decimals. Per explicit correction, editing a
// currency from CurrencyReferenceManagerPage's detail panel now pushes to the live tcPOS Currency
// (updateKumoEntity, below) and Medusa currency (medusaCallCtx POST /admin/ngcp/currencies) directly —
// see that page's own handleSaveReferenceEdit. The reference-table-only endpoint/helper were removed
// since nothing calls them anymore.

// --- Generic Kumo reference-data CRUD (Currency/Vat/Region/VisibilityCriteria/ShopOwner/ShopType)
// Shared by the reference-data management pages (Currencies/VATs/Regions/
// Visibility Criteria) —
// same "Standard CRUD Pattern" the app already relies on for Location/Shop
// delete (see deleteKumoRecord in LoungesStep.jsx): fetch the record first to
// get its current ConcurrencyCode (Kumo's optimistic-concurrency token),
// since neither the UI nor the ledger has any reason to be holding one
// already, then send it back with the write.
//
// updateKumoEntity's PUT is NOT yet confirmed against a real Kumo deployment
// — every other write path this app has built (POST create, DELETE) was
// confirmed live before being trusted, one at a time, over the course of
// this project (see README's "A RegionId: null 500" and delete-contract
// sections). PUT follows the documented "Standard CRUD Pattern" by the same
// logic, but flag/verify it the first time an Edit is actually used against
// a real deployment, the same way those others were.
export async function fetchKumoEntities(proxyCall, apiPath) {
  return fetchAllPages(proxyCall, apiPath);
}

export async function createKumoEntity(proxyCall, apiPath, body) {
  return proxyCall('POST', apiPath, body);
}

export async function updateKumoEntity(proxyCall, apiPath, id, partialBody) {
  // Fetches the full current record first and merges the edited fields onto
  // it (rather than PUTting just the edited fields) — a plain REST PUT is
  // usually a full replacement, and the edit forms here only expose a
  // handful of fields per entity, not every field the record was created
  // with. Sending just the partial edit could silently null out everything
  // else already set on the real record. This also picks up the current
  // ConcurrencyCode for free, from the same GET.
  const getResult = await proxyCall('GET', `${apiPath}/${id}`);
  if (!getResult.ok) return getResult;
  const merged = { ...getResult.data, ...partialBody };
  return proxyCall('PUT', `${apiPath}/${id}`, merged);
}

export async function deleteKumoEntity(proxyCall, apiPath, id) {
  const getResult = await proxyCall('GET', `${apiPath}/${id}`);
  if (!getResult.ok) {
    if (getResult.status === 404) return { ok: true, alreadyGone: true };
    return { ok: false, status: getResult.status, data: getResult.data };
  }
  const concurrencyCode = getResult.data?.ConcurrencyCode;
  return proxyCall('DELETE', `${apiPath}/${id}/${encodeURIComponent(concurrencyCode ?? '')}`);
}

// Kumo's list endpoints (GET /api/erp/1.0/{Entity}) cap out at a server
// default of 20 records per call — the reference docs confirm this default
// but don't document a way to change the page size in swagger, so this uses
// the standard OData query options ($top/$skip) that ASP.NET Core OData
// honors even when they're absent from the generated swagger. Confirmed live
// against a real Kumo deployment: $top must be in [10, 100] — anything
// outside that range 500s with "Page size must be between 10 and 100" (from
// Kumo's Dia layer), so pageSize is clamped into that range before use. It's
// written defensively because we can't confirm from the docs alone whether
// the live server actually honors $skip, or whether it enforces its own
// page-size cap regardless of the $top we send:
//   - it never assumes a page shorter than our *requested* $top means "last
//     page" — a server that silently caps every page at 20 would trigger
//     that on page one and truncate the whole list. Instead it keeps paging
//     until a page comes back genuinely empty (one extra "confirm there's
//     nothing left" call in the common case, in exchange for correctness).
//   - it advances `skip` by however many records the server actually
//     returned, not by the $top we asked for, so a hard 20-per-page cap
//     still gets walked correctly.
//   - if a page repeats the same first record as the previous one, $skip is
//     probably being ignored entirely — stop there rather than loop forever
//     re-fetching the same page (and don't double-count that page's items).
//   - if a later page fails after earlier ones already succeeded, the
//     records gathered so far are kept rather than discarded — the failed
//     call is still visible in the activity log since `call` logs every
//     request it makes.
//   - a hard cap on iterations guards against any other runaway case (e.g.
//     a server that always returns a full, distinct page and never repeats
//     or empties out).
//
// `call` should be a step's wrapped proxyCall (so auth/logging still apply
// to every page fetched, exactly like a single-page GET would).
export async function fetchAllPages(call, apiPath, { pageSize = 100, maxPages = 500 } = {}) {
  // Kumo's own Dia layer rejects $top outside [10, 100] with a 500 ("Page
  // size must be between 10 and 100") rather than a clean 400 — confirmed
  // live. Clamp here so a page size passed in from elsewhere (or a future
  // edit to the default) can't silently reintroduce that 500, which would
  // otherwise trip the page-0 fallback below and quietly cap results at
  // whatever the server's un-paginated default is (20).
  const effectivePageSize = Math.min(100, Math.max(10, pageSize));
  const all = [];
  let skip = 0;
  let lastFirstKey;
  let firstResult = null;

  for (let page = 0; page < maxPages; page++) {
    const sep = apiPath.includes('?') ? '&' : '?';
    const pagedPath = `${apiPath}${sep}$top=${effectivePageSize}&$skip=${skip}`;
    const result = await call('GET', pagedPath);
    if (page === 0) firstResult = result;

    if (!result.ok) {
      if (page === 0) {
        // The server may simply reject the $top/$skip query string outright
        // (some APIs 400 on unrecognized params) — fall back to a single
        // plain GET rather than surface a paging-specific error for what
        // might be a perfectly ordinary endpoint.
        return call('GET', apiPath);
      }
      return {
        ...result,
        ok: true,
        statusText: `${result.statusText || 'Error'} (stopped after ${all.length} records — a later page failed, see log)`,
        data: all,
      };
    }

    const items = Array.isArray(result.data) ? result.data : [];
    if (items.length === 0) break;

    const firstKey = items[0] && (items[0].Id ?? items[0].id ?? JSON.stringify(items[0]));
    if (page > 0 && firstKey !== undefined && firstKey === lastFirstKey) break; // $skip ignored — same page again

    all.push(...items);
    lastFirstKey = firstKey;
    skip += items.length; // advance by what came back, not by what we asked for
  }

  return { ...(firstResult || { ok: true, status: 200, statusText: 'OK' }), data: all };
}

// --- Odoo → Medusa product sync (added 2026-11-17) --------------------------------------------------------
// The sync itself runs in the backend (OdooMedusaProductSync.cs) with the STORED connection credentials;
// these wrappers only configure it, start runs and read its state. Same {ok, status, data} shape as the
// other ngcp* wrappers — never throws on a non-2xx.
async function syncFetch(method, path, body) {
  try {
    const resp = await fetch(`/api/sync/odoo-medusa${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
    return { ok: resp.ok, status: resp.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: { error: e.message } };
  }
}
export const syncGetSettings = () => syncFetch('GET', '/settings');
export const syncSaveSettings = (settings) => syncFetch('POST', '/settings', settings);
export const syncRotateSecret = () => syncFetch('POST', '/settings/rotate-secret', {});
export const syncResetCursor = () => syncFetch('POST', '/settings/reset-cursor', {});
export const syncStatus = () => syncFetch('GET', '/status');
export const syncTest = () => syncFetch('GET', '/test');
export const syncCategories = () => syncFetch('GET', '/categories');
export const syncProducts = () => syncFetch('GET', '/products');
export const syncRun = (body) => syncFetch('POST', '/run', body);
export const syncPushLog = (limit = 50) => syncFetch('GET', `/push-log?limit=${limit}`);
export const syncInbox = (limit = 100) => syncFetch('GET', `/inbox?limit=${limit}`);
export const syncInboxRequeue = () => syncFetch('POST', '/inbox/requeue', {});
export const syncProductDetail = (odooId) => syncFetch('GET', `/products/${odooId}`);
export const syncRemoveProduct = (odooId, force = false) => syncFetch('DELETE', `/products/${odooId}${force ? '?force=true' : ''}`);

// --- UC-S-60 — Simulator added to the fleet (re-implemented 2026-11-19 on the BPMN + target data model) -----
// Everything runs in the BACKEND (SimulatorFleet*.cs) with the STORED Odoo connection. Same {ok, status, data}
// shape — never throws.
async function ucS60Fetch(method, path, body) {
  try {
    const resp = await fetch(`/api/uc-s-60${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
    return { ok: resp.ok, status: resp.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: { error: e.message } };
  }
}
// Steps 2–9 and the fleet
export const ucS60Candidates = (category) => ucS60Fetch('GET', `/candidates${category ? `?category=${encodeURIComponent(category)}` : ''}`);
export const ucS60Fleet = () => ucS60Fetch('GET', '/fleet');
export const ucS60SelectableLounges = () => ucS60Fetch('GET', '/selectable-lounges');
export const ucS60AddToFleet = (body) => ucS60Fetch('POST', '/fleet', body);
export const ucS60FleetDetails = (id) => ucS60Fetch('GET', `/fleet/${id}/details`);
export const ucS60RetryInventory = (id) => ucS60Fetch('POST', `/fleet/${id}/inventory-retry`, {});
export const ucS60RemoveFromFleet = (id) => ucS60Fetch('DELETE', `/fleet/${id}`);
// Lounges, floors & rooms
export const ucS60Lounges = () => ucS60Fetch('GET', '/lounges');
export const ucS60CreateLounge = (body) => ucS60Fetch('POST', '/lounges', body);
export const ucS60UpdateLounge = (id, body) => ucS60Fetch('PUT', `/lounges/${id}`, body);
export const ucS60DeleteLounge = (id) => ucS60Fetch('DELETE', `/lounges/${id}`);
export const ucS60ImportPreview = () => ucS60Fetch('GET', '/lounges/import-preview');
export const ucS60ImportLounges = (partnerIds) => ucS60Fetch('POST', '/lounges/import-from-odoo', { partner_ids: partnerIds });
export const ucS60CreateFloor = (loungeId, body) => ucS60Fetch('POST', `/lounges/${loungeId}/floors`, body);
export const ucS60CreateRoom = (loungeId, body) => ucS60Fetch('POST', `/lounges/${loungeId}/rooms`, body);
export const ucS60UpdateFloor = (id, body) => ucS60Fetch('PUT', `/floors/${id}`, body);
export const ucS60UpdateRoom = (id, body) => ucS60Fetch('PUT', `/rooms/${id}`, body);
export const ucS60DeleteFloor = (id) => ucS60Fetch('DELETE', `/floors/${id}`);
export const ucS60DeleteRoom = (id) => ucS60Fetch('DELETE', `/rooms/${id}`);
export const ucS60RetryLoungeOdoo = (id) => ucS60Fetch('POST', `/lounges/${id}/odoo-retry`, {});
export const ucS60RetryOutbox = (id) => ucS60Fetch('POST', `/outbox/${id}/retry`, {});
// Simulator colours (Odoo has none: imported from the free-text x_studio_color_1 values)
export const ucS60Colours = () => ucS60Fetch('GET', '/colours');
export const ucS60ImportColours = () => ucS60Fetch('POST', '/colours/import-from-odoo', {});
export const ucS60CreateColour = (body) => ucS60Fetch('POST', '/colours', body);
export const ucS60UpdateColour = (id, body) => ucS60Fetch('PUT', `/colours/${id}`, body);
export const ucS60MergeColour = (id, targetId) => ucS60Fetch('POST', `/colours/${id}/merge-into/${targetId}`, {});
export const ucS60DeleteColour = (id) => ucS60Fetch('DELETE', `/colours/${id}`);
export const ucS60Partners = (q) => ucS60Fetch('GET', `/partners?q=${encodeURIComponent(q || '')}`);
