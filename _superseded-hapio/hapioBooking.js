// Shared Hapio booking-flow helpers — extracted 2026-09-15 from HapioTicketBookingPage.jsx, when a
// SECOND booking page (OdooTicketBookingPage.jsx, the Odoo-fiscalized variant) needed exactly the same
// availability plumbing.
//
// Extracted rather than copy-pasted deliberately. Every function below encodes something that was
// learned the hard way against a live Hapio instance and is easy to get subtly wrong in a second copy:
// the `Y-m-d\TH:i:sP` local-wall-clock-plus-offset timestamp format (NOT ISO/UTC), the
// `{data:[...], meta:{last_page}}` pagination envelope vs. bare arrays, and the fact that each slot's
// own `resources` array is already the live free-resource list. Two copies of that would drift the
// first time one of them was corrected.
//
// Nothing here is Odoo-aware or tcPOS-aware — this is only "talk to Hapio about availability". The two
// pages diverge entirely after a slot is picked, which is the point.

export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function pad2(n) {
  return String(n).padStart(2, '0');
}

// Hapio's own timestamp format, confirmed from the booking-flow widget's bundled `formatDateForAPI`
// helper: Y-m-d\TH:i:sP — local wall-clock time plus that same moment's UTC offset (e.g.
// "2026-09-01T14:00:00+02:00"), NOT a plain ISO/UTC timestamp.
export function formatForHapio(date) {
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
// the `path` string passed to hapioCallCtx, the same way every other Hapio page in this app already
// embeds query params, since hapioCallCtx/the /api/hapio/proxy backend take one opaque path string,
// not a separate params object.
export function buildQuery(params) {
  if (!params) return '';
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.append(k, v);
  });
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export function errorMessage(result) {
  return (result.data && (result.data.message || result.data.error)) || `Request failed (HTTP ${result.status})`;
}

// `/locations` and `/services` — single-page `{data:[...]}` envelope (falling back to a bare array,
// just in case) via the shared hapioCallCtx proxy.
export async function fetchList(hapioCallCtx, path) {
  const result = await hapioCallCtx('GET', path);
  if (!result.ok) throw new Error(errorMessage(result));
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return [];
}

// `/services/:id/availability-days` — added 2026-08-31 to the Custom Hapio Engine specifically for the
// booking calendars' month view. NOT a Hapio-documented endpoint (Hapio's own API only goes down to
// slot-level `bookable-slots` — no native day-granularity view), so it only exists against this
// deployment's own engine. Same query params as `bookable-slots` (`from`/`to`/`location`/`resource`/
// `duration`/etc), but returns one `{date, available, slot_count}` entry per calendar day in range (max
// 366 days — a 422 past that), computed server-side via the exact same `BookableSlotsService.Compute()`
// algorithm `bookable-slots` itself uses — deliberately, so this can never disagree with what the
// day-level fetch below finds once a day is picked. Single flat array, no pagination envelope.
export async function fetchAvailabilityDays(hapioCallCtx, serviceId, params) {
  const result = await hapioCallCtx('GET', `/services/${serviceId}/availability-days${buildQuery(params)}`);
  if (!result.ok) throw new Error(errorMessage(result));
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return [];
}

// `/services/:id/bookable-slots` — paginated `{data:[...], meta:{last_page}}` envelope, following the
// booking-flow widget's own do-while pagination loop. Used for the per-day slot fetch once a date is
// actually picked; the month view uses availability-days above instead.
export async function fetchAllBookableSlots(hapioCallCtx, serviceId, params) {
  let page = 1;
  let lastPage = 1;
  const all = [];
  do {
    const result = await hapioCallCtx('GET', `/services/${serviceId}/bookable-slots${buildQuery({ ...params, page })}`);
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
    from: formatForHapio(new Date(y, m - 1, d, 0, 0, 0)),
    to: formatForHapio(new Date(y, m - 1, d, 23, 59, 59)),
  };
}

// Raw `bookable-slots` entries -> this app's own `{startsAt, endsAt, freeResourceIds}` shape, sorted by
// start time. Each slot's `resources` array is taken AS-IS: Hapio has already excluded whichever
// resources are booked for that exact window, so there is nothing left to compute or merge client-side.
export function mapAndSortSlots(rawList) {
  return rawList
    .map((s) => ({
      startsAt: s.starts_at,
      endsAt: s.ends_at,
      freeResourceIds: Array.isArray(s.resources) ? s.resources : [],
    }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
