// Shared BookingEngine booking-flow helpers.
//
// A port of lib/hapioBooking.js (the Hapio / Custom Hapio Engine version), changed ONLY where the two
// APIs genuinely differ. Kept as a separate file rather than parameterising the original, so the Hapio
// tab keeps working untouched while both engines run side by side during the migration.
//
// What actually differs from the Hapio version:
//   - vocabulary:  /locations -> /lounges, /services -> /products, and the `location=` query
//                  parameter on the computed reads -> `lounge=`
//   - timestamps:  IDENTICAL. BookingEngine requires ISO 8601 with a MANDATORY numeric offset
//                  (04 section 1.1), which is exactly what formatForEngine below emits. It also
//                  tolerates a space where an unencoded `+` should be, but this never relies on that.
//   - envelopes:   IDENTICAL. `{data:[...], meta:{last_page}}` for lists, per 04 section 2.2.
//
// Nothing here is Odoo-aware or tcPOS-aware — this is only "talk to BookingEngine about availability".

export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function pad2(n) {
  return String(n).padStart(2, '0');
}

// Local wall-clock time plus that same moment's UTC offset, e.g. "2026-09-01T14:00:00+02:00".
// BookingEngine REQUIRES the explicit offset and rejects a bare "2026-09-01T14:00:00" outright rather
// than guessing a zone (04 §1.1) — the same format the Hapio version emitted, for a different stated
// reason. It also tolerates a space where an unencoded `+` should be, but this never relies on that.
export function formatForEngine(date) {
  const offsetMin = date.getTimezoneOffset(); // minutes; positive means behind UTC
  const sign = offsetMin <= 0 ? '+' : '-';
  const oh = pad2(Math.floor(Math.abs(offsetMin) / 60));
  const om = pad2(Math.abs(offsetMin) % 60);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T`
    + `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}${sign}${oh}:${om}`;
}

export function dateKey(y, m, d) {
  return `${y}-${pad2(m + 1)}-${pad2(d)}`;
}

export function dateKeyFromDate(date) {
  return dateKey(date.getFullYear(), date.getMonth(), date.getDate());
}

// Builds a "?a=1&b=2" query-string suffix (or '' if there's nothing to add) — appended directly onto
// the `path` string passed to engineCallCtx, since engineCallCtx and the /api/bookingengine/proxy
// backend take one opaque path string, not a separate params object.
export function buildQuery(params) {
  if (!params) return '';
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.append(k, v);
  });
  const s = qs.toString();
  return s ? `?${s}` : '';
}

// The engine deliberately says nothing about a 500 beyond "An unexpected error occurred." (NFR-20 — a
// 500 never leaks SQL or a stack trace), which on its own is indistinguishable from an expired token or
// a missing ability. The status code is the part that tells you where to look — 401/403 is this app's
// problem, 500 is the engine's — so it is always appended, even when the engine did send a message.
export function errorMessage(result) {
  const body = (result.data && (result.data.message || result.data.error)) || '';
  const status = result.status ? `HTTP ${result.status}` : 'no response';
  return body ? `${body} (${status})` : `Request failed (${status})`;
}

// `/lounges` and `/products` — single-page `{data:[...]}` envelope (falling back to a bare array,
// just in case) via the shared engineCallCtx proxy.
export async function fetchList(engineCallCtx, path) {
  const result = await engineCallCtx('GET', path);
  if (!result.ok) throw new Error(errorMessage(result));
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return [];
}

// `/products/:id/availability-days` — the month view. Added to BookingEngine for this port (04
// section 5.4): same query parameters as `bookable-slots`, but one `{date, available, slot_count}` row
// per calendar day in the Lounge's own time zone, computed server-side by the SAME SlotComputer that
// `bookable-slots` uses. That sameness is the whole point — a month view that bucketed slot start
// times client-side would compute availability by a second path and drift from the day view the first
// time either was corrected.
//
// Every day in the window comes back, including the unavailable ones, so a missing day can never be
// mistaken for a day that simply fell off a page. Flat array, no pagination envelope. The window cap
// is 366 days here rather than bookable-slots' 90 — a row per day is small even for a year.
export async function fetchAvailabilityDays(engineCallCtx, serviceId, params) {
  const result = await engineCallCtx('GET', `/products/${serviceId}/availability-days${buildQuery(params)}`);
  if (!result.ok) throw new Error(errorMessage(result));
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return [];
}

// `/products/:id/bookable-slots` — paginated `{data:[...], meta:{last_page}}` envelope, following the
// booking-flow widget's own do-while pagination loop. Used for the per-day slot fetch once a date is
// actually picked; the month view uses availability-days above instead.
export async function fetchAllBookableSlots(engineCallCtx, serviceId, params) {
  let page = 1;
  let lastPage = 1;
  const all = [];
  do {
    const result = await engineCallCtx('GET', `/products/${serviceId}/bookable-slots${buildQuery({ ...params, page })}`);
    if (!result.ok) throw new Error(errorMessage(result));
    const data = result.data;
    all.push(...(Array.isArray(data && data.data) ? data.data : []));
    lastPage = (data && data.meta && data.meta.last_page) || 1;
    page += 1;
  } while (page <= lastPage);
  return all;
}

// Local-midnight-to-local-midnight `from`/`to` for one calendar day, from its "YYYY-MM-DD" key. Shared
// by the on-screen day list and by the pre-booking recheck, so both ever compute the exact same window
// for a given date rather than risk the two independently drifting apart.
export function dayRangeForKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return {
    from: formatForEngine(new Date(y, m - 1, d, 0, 0, 0)),
    to: formatForEngine(new Date(y, m - 1, d, 23, 59, 59)),
  };
}

// Raw `bookable-slots` entries -> this app's own `{startsAt, endsAt, freeResourceIds}` shape, sorted by
// start time. Each slot's `resources` array is taken AS-IS: BookingEngine has already excluded whichever
// Resources are booked for that exact window (07 section 8 — `resources` lists every Resource free for
// that exact span), so there is nothing left to compute or merge client-side.
//
// NOTE the shape difference from Hapio: BookingEngine returns OBJECTS here, `{id, name}` per Resource,
// not bare id strings. Mapped to ids below so the rest of the page is unchanged.
export function mapAndSortSlots(rawList) {
  return rawList
    .map((s) => ({
      startsAt: s.starts_at,
      endsAt: s.ends_at,
      freeResourceIds: Array.isArray(s.resources)
        ? s.resources.map((r) => (r && typeof r === 'object' ? r.id : r)).filter(Boolean)
        : [],
    }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

// --- A MULTI-PLAYER RIDE BOOKING: several rides held as one unit (04 section 5.6) ---------------
//
// A single ride booking is one rig; a multi-player ride booking is n rides at the same time, n rigs.
// In BOTH the ENGINE chooses the rigs (the Lounge's selection strategy - prioritize, equalize or
// randomize). This helper therefore sends members WITHOUT a resource_id: it asks for `count` rides,
// and reads back which rigs the engine placed them on. Naming rigs from the client would bypass the
// strategy and pick the same first-listed rigs every time.
//
// Racing Unleashed keeps one Resource per simulator RIG, each of capacity 1 — twenty machines are
// twenty Resources, not one Resource of capacity 20. ("Simulator" alone is this app, the NGCP
// Structure Simulator; the machines are rigs.) So "two seats on this slot" is genuinely two Bookings
// against two named Resources, and the question is only whether they are placed together or one after
// another.
//
// TOGETHER. `POST /booking-groups` places every member inside one transaction and one fixed lock
// order: either both seats are held or neither is, and nothing is persisted in between — not even the
// group row. A loop of single `POST /bookings` calls cannot promise that. Its failure is not
// theoretical and not rare: two operators selling the last two seats of a slot at the same moment each
// take one, each sees their second call refused, and each is left holding a seat the customer did not
// ask for and nobody will release until the TTL lapses.
//
// The loop also has to unwind itself by hand on failure, and that unwinding is a second thing that can
// fail — which is why the old code had a message about holds it could not release. There is nothing to
// unwind here.
export async function holdMultiPlayerRideBooking(engineCallCtx, {
  count, productId, loungeId, startsAt, endsAt, holdTtlSeconds, metadata,
}) {
  const players = Number(count);
  if (!Number.isInteger(players) || players < 1) {
    throw new Error(`A multi-player ride booking needs at least one player (got ${count}).`);
  }
  const result = await engineCallCtx('POST', '/booking-groups', {
    // No resource_id: the engine picks a distinct free rig for every member, all or nothing.
    bookings: Array.from({ length: players }, () => ({
      product_id: productId,
      lounge_id: loungeId,
      starts_at: startsAt,
      ends_at: endsAt,
      // units: 1 is the default and is left implicit on purpose. Sending 2 here would mean "two
      // seats on THIS machine", which a capacity-1 Resource refuses — the quantity lives in how many
      // members this array has, not in a member's units.
      is_temporary: true,
      hold_ttl_seconds: holdTtlSeconds,
      metadata,
    })),
    metadata,
  });

  if (!result.ok || result.data?.success === false) {
    // `failed_index` names WHICH member the engine refused, as a field rather than buried in the
    // sentence, so the seat can be named without parsing prose. Nothing was persisted either way.
    const body = result.data || {};
    const idx = Number.isInteger(body.failed_index) ? body.failed_index : null;
    const err = new Error(errorMessage(result));
    err.failedIndex = idx;
    err.failedResourceId = null; // the engine chose the rigs, so there is no client-named rig to blame
    err.code = body.code || null;
    throw err;
  }

  const group = result.data?.data || result.data;
  const members = Array.isArray(group?.bookings) ? group.bookings : [];
  if (!group?.id || members.length !== players) {
    throw new Error(`The engine accepted the group but returned ${members.length} of ${players} rides.`);
  }

  return {
    groupId: group.id,
    bookings: members.map((b) => ({
      id: b.id,
      resourceId: b.resource_id,
      holdExpiresAt: b.hold_expires_at || null,
      finalised: false,
    })),
  };
}

// One call releases every seat in the group. Cancelling is idempotent and, since 2026-09-22, ALWAYS
// succeeds: a cancellation inside the Product's threshold is recorded on the row and reported with
// `x-warning: inside_cancelation_threshold` rather than refused with 409 `cancelation_too_late`. So
// there is no "too late to release a hold" branch to write — whether a late cancellation is charged
// is a commercial decision the engine has no standing to make.
export async function releaseGroup(engineCallCtx, groupId) {
  try {
    const r = await engineCallCtx('DELETE', `/booking-groups/${groupId}`);
    return r.ok || r.status === 404;
  } catch {
    return false;
  }
}
