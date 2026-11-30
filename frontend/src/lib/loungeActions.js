// Shared Location + Shop ("Lounge") creation logic — extracted out of
// LoungesStep.jsx so the new one-click QuickCreatePage can create lounges
// using the exact same, already-hard-won-against-a-real-Kumo-deployment
// logic instead of a second, divergent copy. LoungesStep.jsx imports these
// same functions; nothing about the proven behavior changed in the move,
// only where the code lives.
import { fetchAllPages, ngcpUpsertLounge } from '../api.js';
import { SHOP_FIXED_DEFAULTS } from '../constants.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `shops.end_of_day_offset` is a plain `float` in the schema, but the real
// Admin's "Main definitions" tab shows it as an "End of day hour" HH:MM time
// picker (confirmed from a screenshot: a shop with the field at its 0 default
// showed "00:00"). Inferred — not separately confirmed against a live
// non-zero value — that it's simply hours-from-midnight (so e.g. 4.5 would
// be 04:30); flagged the same way this project flags every other inferred-
// but-unconfirmed-for-non-default-values field.
export function hoursOffsetToClock(offset) {
  const n = Number(offset);
  if (!Number.isFinite(n)) return '00:00';
  const wrapped = ((n % 24) + 24) % 24;
  const h = Math.floor(wrapped);
  const m = Math.round((wrapped - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(Math.min(m, 59)).padStart(2, '0')}`;
}

export function clockToHoursOffset(clock) {
  const [hStr, mStr] = String(clock || '00:00').split(':');
  const h = Number(hStr) || 0;
  const m = Number(mStr) || 0;
  return h + m / 60;
}

// Confirmed live against a real Kumo/SQL Server deployment: creating a Shop
// with LocationId set to the Id the Locations POST response just returned can
// still 400 with "970002-DbCheckConstraint" / a FOREIGN KEY violation on
// fk_shops_locations — and a several-second retry-with-backoff on the Shop
// create alone did NOT clear it, which rules out a plain short replication
// lag (a genuinely committed SQL Server row is visible to the very next
// statement immediately under normal isolation). Kumo's own stack trace runs
// through TCPOS.Lib.Data.Batches.Engine.Runners.ErpInsertRunner — a
// batch/queue-shaped write path — which instead points at a different
// explanation: the POST /Locations response's `Id` may be a provisional
// tracking value handed back when the request is *enqueued*, not the Id the
// row is actually assigned when the batch runner *commits* it. If that's
// what's happening, no amount of retrying the Shop create with the original
// Id will ever succeed, because it's the wrong Id, not a timing problem.
//
// The fix: don't trust the POST response's Id at all. After creating the
// Location, poll GET /api/erp/1.0/Locations for a record matching the Code we
// just set, and use *that* record's Id — the one an independent read
// confirms actually exists — as the Shop's LocationId. The retry-on-FK-error
// loop below stays as a secondary safety net in case there's also a short
// gap between "GET shows it" and "insert's FK check sees it", but the real
// fix is using the confirmed Id in the first place.
export async function findLocationByCode(proxyCall, code, maxAttempts = 6, delaysMs = [300, 500, 800, 1200, 2000, 3000]) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = await fetchAllPages(proxyCall, '/api/erp/1.0/Locations');
    if (result.ok && Array.isArray(result.data)) {
      const match = result.data.find((l) => l.Code === code);
      if (match) return { location: match, attempts: attempt + 1 };
    }
    if (attempt < maxAttempts - 1) await sleep(delaysMs[attempt] ?? 1000);
  }
  return { location: null, attempts: maxAttempts };
}

export function isLocationFkNotYetVisible(result) {
  const text = typeof result.data === 'string' ? result.data : JSON.stringify(result.data || {});
  return /fk_shops_locations/i.test(text) || (/FOREIGN KEY/i.test(text) && /locations/i.test(text));
}

// Real error hit live: "Violation of UNIQUE KEY constraint 'unq_locations'.
// Cannot insert duplicate key ... (UK-LONDON-01)" — tcPOS enforces Code
// uniqueness on Locations (and, very plausibly, Shops has an analogous
// unique constraint on its own Code). Per explicit instruction: if a record
// with this Code already exists, take/reuse it instead of attempting to
// create a duplicate. This is a plain one-shot lookup (no polling/backoff —
// that's what findLocationByCode is for, for a record we *just* created and
// are waiting to become visible), used up front to decide whether to POST
// at all.
export async function findByCode(proxyCall, apiPath, code) {
  const result = await fetchAllPages(proxyCall, apiPath);
  if (result.ok && Array.isArray(result.data)) {
    const match = result.data.find((r) => r.Code === code);
    if (match) return match;
  }
  return null;
}

export function isDuplicateKeyViolation(result) {
  const text = typeof result.data === 'string' ? result.data : JSON.stringify(result.data || {});
  return /unq_locations/i.test(text) || /unq_shops/i.test(text) || /UNIQUE KEY/i.test(text) || /duplicate key/i.test(text);
}

// `JSON.stringify(undefined)` returns the *value* `undefined`, not the
// string `"undefined"` — calling `.slice()` on that throws and, with no
// error boundary in this app, takes down the whole page. That's not just a
// theoretical edge case: a non-2xx response from this app's own backend
// (e.g. a 400 for a disallowed proxy method) can legitimately come back
// shaped as `{ error }` instead of the usual `{ ok, status, data }`, leaving
// `result.data` undefined. Every place that builds an error message from
// `result.data` should go through this instead of a bare `JSON.stringify(...).slice(...)`.
export function describeError(data, maxLen = 200) {
  if (data === undefined) return '(no response body)';
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

// Kumo's own delete contract (the API reference's "Standard CRUD Pattern"):
// DELETE /api/erp/1.0/{Entity}/{key}/{concurrencycode} — the ConcurrencyCode
// is an optimistic-concurrency token, not something the UI ever has lying
// around, so this always does a GET first to fetch the record's *current*
// one right before deleting. A 404 on that GET means the record is already
// gone in tcPOS (e.g. someone deleted it directly) — treated as success so
// the ledger entry can still be cleaned up instead of getting stuck.
export async function deleteKumoRecord(proxyCall, entity, id) {
  const getResult = await proxyCall('GET', `/api/erp/1.0/${entity}/${id}`);
  if (!getResult.ok) {
    if (getResult.status === 404) return { ok: true, alreadyGone: true };
    return { ok: false, status: getResult.status, data: getResult.data };
  }
  const concurrencyCode = getResult.data?.ConcurrencyCode;
  const delPath = `/api/erp/1.0/${entity}/${id}/${encodeURIComponent(concurrencyCode ?? '')}`;
  return proxyCall('DELETE', delPath);
}

// The full Location(-or-reuse) + Shop(-or-reuse) + NGCP ledger entry flow,
// exactly as LoungesStep.jsx's handleCreate ran it — same dup-key reuse, same
// FK-not-yet-visible retry, same "trust the confirmed GET, not the POST
// response's Id" fix. `input` mirrors the fields the Lounges step form
// collects; `onStatus(text, cls)` is called at each stage so a caller (either
// LoungesStep.jsx or QuickCreatePage.jsx) can render its own live progress —
// this function does no local UI state at all.
//
// Returns { ok: true, created } on success (created ready to append to a
// `lounges` list) or { ok: false } — the failure reason was already reported
// through onStatus with cls 'err', not re-thrown, so a caller doing several
// of these in sequence (QuickCreatePage's multi-lounge case) can just check
// `.ok` and decide whether to keep going.
export async function createLounge(proxyCall, input, onStatus) {
  const {
    regionIdNum, iso2, region,
    locCode, locDescription, shopCode, shopDescription,
    ownershipType, companyName, tvaNumber, iban, address, city, zipCode, phoneNumber,
    odooCompany, adyenBalanceAccount,
  } = input;

  const report = (text, cls = '') => onStatus && onStatus(text, cls);

  if (!Number.isFinite(regionIdNum)) {
    report(`Region doesn't have a valid numeric Id — reselect it (or recreate the Region if it's not listed).`, 'err');
    return { ok: false };
  }
  if (!locCode || !locDescription || !shopCode || !shopDescription) {
    report('Location Code/Description and Shop Code/Description are required.', 'err');
    return { ok: false };
  }
  if (!companyName) {
    report('Company name is required — this is what makes ownership real on the Shop record.', 'err');
    return { ok: false };
  }

  report(`Checking whether Location "${locCode}" already exists…`);
  let locationId;
  const existingLocation = await findByCode(proxyCall, '/api/erp/1.0/Locations', locCode);
  if (existingLocation) {
    locationId = existingLocation.Id;
    report(`Location "${locCode}" already exists (Id ${locationId}) — reusing it instead of creating a duplicate.`, 'warn');
  } else {
    report('Creating Location…');
    let locResult = await proxyCall('POST', '/api/erp/1.0/Locations', {
      Code: locCode, Description: locDescription, RegionId: regionIdNum,
    });
    if (!locResult.ok && isDuplicateKeyViolation(locResult)) {
      report(`Location "${locCode}" was created concurrently — looking it up instead of failing…`, 'warn');
      const raced = await findByCode(proxyCall, '/api/erp/1.0/Locations', locCode);
      if (!raced) {
        report(`✘ Location "${locCode}" reported as a duplicate, but it could not be found via GET: ${describeError(locResult.data, 250)}`, 'err');
        return { ok: false };
      }
      locationId = raced.Id;
    } else if (!locResult.ok) {
      report(`✘ Location failed (${locResult.status}): ${describeError(locResult.data, 250)}`, 'err');
      return { ok: false };
    } else {
      const postedLocationId = locResult.data.Id;
      report(`Location ${postedLocationId} created — confirming it's queryable before creating its Shop…`);
      const { location: confirmedLocation, attempts: confirmAttempts } = await findLocationByCode(proxyCall, locCode);
      locationId = postedLocationId;
      if (confirmedLocation) {
        if (confirmedLocation.Id !== postedLocationId) {
          locationId = confirmedLocation.Id;
          report(
            `⚠ Locations POST returned Id ${postedLocationId}, but the actual committed row is Id ${locationId} (found after ${confirmAttempts} check${confirmAttempts > 1 ? 's' : ''}) — using ${locationId} for the Shop.`,
            'warn',
          );
        }
      } else {
        report(
          `⚠ Could not confirm Location "${locCode}" via GET after ${confirmAttempts} checks — proceeding with Id ${postedLocationId} from the create response anyway.`,
          'warn',
        );
      }
    }
  }

  report(`Checking whether Shop "${shopCode}" already exists…`);
  let shopId;
  const existingShop = await findByCode(proxyCall, '/api/erp/1.0/Shops', shopCode);
  if (existingShop) {
    shopId = existingShop.Id;
    report(`Shop "${shopCode}" already exists (Id ${shopId}) — reusing it instead of creating a duplicate.`, 'warn');
  } else {
    report('Creating Shop…');
    const shopBody = {
      ...SHOP_FIXED_DEFAULTS,
      Code: shopCode,
      Description: shopDescription,
      LocationId: locationId,
      CompanyName: companyName || undefined,
      TvaNumber: tvaNumber || undefined,
      Address: address || undefined,
      City: city || undefined,
      ZipCode: zipCode || undefined,
      Country: region ? region.Description : undefined,
      CountryIsoCode: (iso2 || '').toUpperCase() || undefined,
      PhoneNumber: phoneNumber || undefined,
      Iban: iban || undefined,
    };
    const retryDelaysMs = [300, 700, 1500, 3000];
    let shopResult = await proxyCall('POST', '/api/erp/1.0/Shops', shopBody);
    for (let attempt = 0; !shopResult.ok && isLocationFkNotYetVisible(shopResult) && attempt < retryDelaysMs.length; attempt++) {
      report(`Location ${locationId} not visible to the Shop insert yet — retrying (${attempt + 1}/${retryDelaysMs.length})…`);
      await sleep(retryDelaysMs[attempt]);
      shopResult = await proxyCall('POST', '/api/erp/1.0/Shops', shopBody);
    }
    if (!shopResult.ok && isDuplicateKeyViolation(shopResult)) {
      report(`Shop "${shopCode}" was created concurrently — looking it up instead of failing…`, 'warn');
      const raced = await findByCode(proxyCall, '/api/erp/1.0/Shops', shopCode);
      if (!raced) {
        report(`✘ Shop "${shopCode}" reported as a duplicate, but it could not be found via GET: ${describeError(shopResult.data, 250)}`, 'err');
        return { ok: false };
      }
      shopId = raced.Id;
    } else if (!shopResult.ok) {
      report(`✘ Shop failed (${shopResult.status}) — Location ${locationId} was created. ${describeError(shopResult.data, 250)}`, 'err');
      return { ok: false };
    } else {
      shopId = shopResult.data.Id;
    }
  }

  report('Recording in the NGCP ownership ledger…');
  const ledgerEntry = await ngcpUpsertLounge({
    country_iso2: iso2 || null,
    kumo_region_id: regionIdNum,
    kumo_location_id: locationId,
    kumo_shop_id: shopId,
    location_code: locCode,
    location_name: locDescription,
    shop_code: shopCode,
    shop_name: shopDescription,
    ownership_type: ownershipType,
    company_name: companyName,
    tva_number: tvaNumber || null,
    iban: iban || null,
    address, city, zip_code: zipCode, phone_number: phoneNumber,
    odoo_company: odooCompany || companyName,
    adyen_balance_account: adyenBalanceAccount || null,
  });

  const created = {
    locationId, shopId, locCode, locDescription, shopCode, shopDescription,
    ownershipType, companyName, ledgerId: ledgerEntry.id, regionId: regionIdNum, status: 'active',
  };
  report(`✔ Created — Location ${locationId}, Shop ${shopId}, ledger entry ${ledgerEntry.id}`, 'ok');
  return { ok: true, created };
}
