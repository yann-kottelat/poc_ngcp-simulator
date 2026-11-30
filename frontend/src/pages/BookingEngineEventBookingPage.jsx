import { useEffect, useMemo, useState } from 'react';

// Event Booking (BookingEngine) — added 2026-09-25, per explicit request ("Create a new event
// booking actually booking the room for a certain time. According to the rules of the room").
//
// Books a room made in "Manage Rooms (BookingEngine)" — or the whole lounge — for a time the
// customer chooses. The rules come from the room's hire Product, and the engine enforces them; the
// tab only offers what they allow:
//
//   duration            min_duration … max_duration in duration_step steps (default_duration first)
//   start times         bookable-slots?duration=… — every bookable_interval, only where the space,
//                       the n rigs and anything else attached are all free for the whole span
//   set-up / clear-down buffer_time_before / _after: added around the event, they block the room
//                       (and, unless the room says otherwise, what it takes) and must fit in the
//                       opening hours
//   booking window      booking_window_start / _end, when the room has one
//
// One POST /bookings books the whole room atomically: the engine returns a session booking group
// with one Booking per Resource (the space, each rig, a coach…). Cancelling goes through
// DELETE /booking-groups/{id}, which cancels every member at once; a single member cannot be
// cancelled on its own (409 cancel_the_session_instead).
//
// The engine stores no customer identity (IDesign DI-5): the metadata carries the event name and an
// opaque customer reference only.

function unwrapList(result) {
  if (!result?.ok) return null;
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return null;
}
function unwrapOne(result) {
  if (!result?.ok) return null;
  return result.data?.data || result.data || null;
}
function meta(x) {
  return (x && typeof x.metadata === 'object' && x.metadata) || {};
}
function errMessage(result) {
  const d = result?.data;
  if (d && typeof d === 'object') {
    const fieldErrors = d.errors ? Object.values(d.errors).flat().join(' ') : '';
    return [d.message, fieldErrors, d.code ? `(${d.code})` : ''].filter(Boolean).join(' ');
  }
  return `${result?.status ?? '?'}: ${String(d ?? '').slice(0, 200)}`;
}
function seconds(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
  if (!m) return 0;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3] || 0) * 60) + Number(m[4] || 0);
}
function iso(sec) {
  const h = Math.floor(sec / 3600), mi = Math.floor((sec % 3600) / 60);
  if (!h && !mi) return 'PT0S';
  return `PT${h ? `${h}H` : ''}${mi ? `${mi}M` : ''}`;
}
function human(sec) {
  if (!sec) return 'none';
  const h = Math.floor(sec / 3600), mi = Math.floor((sec % 3600) / 60);
  if (!h) return `${mi} min`;
  return mi ? `${h} h ${mi} min` : `${h} h`;
}
// The zone's UTC offset on a date, as "+02:00" — for the from/to of a local day.
function zoneOffset(zone, date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(`${date}T12:00:00Z`));
    const tz = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    return tz === 'GMT' ? '+00:00' : tz.slice(3);
  } catch { return '+00:00'; }
}
function localDate(zone, d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function hhmm(instant, zone) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date(instant));
}
function dayLabel(instant, zone) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(instant));
}
function roomName(p) {
  return (p?.name || '').replace(/^Event - /, '');
}

export default function BookingEngineEventBookingPage({ engineCallCtx, engineConfigured }) {
  const [lounges, setLounges] = useState([]);
  const [loungeId, setLoungeId] = useState('');
  const [products, setProducts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [resources, setResources] = useState([]);
  const [requirements, setRequirements] = useState({}); // productId -> Requirement[]
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [productId, setProductId] = useState('');
  const [date, setDate] = useState('');
  const [duration, setDuration] = useState('');
  const [slots, setSlots] = useState(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slot, setSlot] = useState(null);
  const [eventName, setEventName] = useState('');
  const [customerRef, setCustomerRef] = useState('');
  const [booking, setBooking] = useState(false);
  const [lastBooked, setLastBooked] = useState(null);

  const [events, setEvents] = useState([]);
  const [confirmCancel, setConfirmCancel] = useState(null);

  // ---------------------------------------------------------------- loading
  async function loadAll() {
    if (!engineConfigured) return;
    setStatus({ text: 'Loading rooms…', cls: '' });
    const [rL, rP, rG, rR] = await Promise.all([
      engineCallCtx('GET', '/lounges?per_page=500'),
      engineCallCtx('GET', '/products?per_page=500'),
      engineCallCtx('GET', '/resource-groups?per_page=500'),
      engineCallCtx('GET', '/resources?per_page=500'),
    ]);
    const l = unwrapList(rL), p = unwrapList(rP), g = unwrapList(rG), r = unwrapList(rR);
    if (!l || !p || !g || !r) {
      setStatus({ text: `Could not load (${[rL, rP, rG, rR].find((x) => !x?.ok)?.status}) — see Activity log.`, cls: 'err' });
      return;
    }
    const roomProducts = p.filter((x) => ['room_hire', 'whole_lounge'].includes(meta(x).ngcp_role));
    const reqPairs = await Promise.all(roomProducts.map(async (x) =>
      [x.id, unwrapList(await engineCallCtx('GET', `/products/${x.id}/requirements?per_page=500`)) || []]));
    setLounges(l);
    setProducts(p);
    setGroups(g);
    setResources(r);
    setRequirements(Object.fromEntries(reqPairs));
    if (!loungeId && l.length) setLoungeId(l[0].id);
    setStatus({ text: '', cls: '' });
  }

  useEffect(() => { loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [engineConfigured]);

  const lounge = lounges.find((l) => l.id === loungeId);
  const zone = lounge?.time_zone || 'UTC';
  const resName = useMemo(() => Object.fromEntries(resources.map((r) => [r.id, r.name])), [resources]);
  const groupById = useMemo(() => Object.fromEntries(groups.map((g) => [g.id, g])), [groups]);

  // Rooms bookable at this Lounge: enabled hire Products made by Manage Rooms, whole lounge last.
  const rooms = useMemo(() => products
    .filter((p) => meta(p).lounge_id === loungeId && p.enabled !== false && ['room_hire', 'whole_lounge'].includes(meta(p).ngcp_role))
    .sort((a, b) => (meta(a).ngcp_role === 'whole_lounge') - (meta(b).ngcp_role === 'whole_lounge') || a.name.localeCompare(b.name)),
  [products, loungeId]);
  const room = rooms.find((p) => p.id === productId) || null;

  // Durations the room allows.
  const durations = useMemo(() => {
    if (!room) return [];
    if (room.type === 'fixed') return [room.duration];
    const min = seconds(room.min_duration), max = seconds(room.max_duration), step = seconds(room.duration_step) || 1800;
    const list = [];
    for (let s = min; s <= max && list.length < 100; s += step) list.push(iso(s));
    return list;
  }, [room]);

  // What the room takes, in words.
  function describeTakes(p) {
    return (requirements[p.id] || []).map((q) => {
      const role = meta(groupById[q.resource_group_id]).ngcp_role;
      if (role === 'room') return 'the room';
      if (role === 'spaces') return `${q.count} space(s)`;
      if (role === 'rigs') return `${q.count} × any rig`;
      return `${q.count} × ${q.resource_group_name}`;
    }).join(' + ') || '—';
  }

  // Pick a Lounge / room → reset the choice below it.
  useEffect(() => {
    if (!lounge) return;
    if (!date) setDate(addDays(localDate(zone), 1));
    if (!rooms.some((p) => p.id === productId)) setProductId(rooms[0]?.id || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loungeId, rooms]);
  useEffect(() => {
    if (!room) { setDuration(''); return; }
    setDuration(room.type === 'fixed' ? room.duration : (durations.includes(room.default_duration) ? room.default_duration : durations[0] || ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, durations]);

  // ---------------------------------------------------------------- slots
  async function loadSlots() {
    if (!room || !date || !duration) { setSlots(null); return; }
    setSlotsLoading(true);
    setSlot(null);
    const off = encodeURIComponent(zoneOffset(zone, date));
    const q = `lounge=${loungeId}&from=${date}T00:00:00${off}&to=${date}T23:59:59${off}${room.type === 'flexible' ? `&duration=${duration}` : ''}&per_page=500`;
    const r = await engineCallCtx('GET', `/products/${room.id}/bookable-slots?${q}`);
    const list = unwrapList(r);
    setSlots(list ? { list } : { error: errMessage(r) });
    setSlotsLoading(false);
  }
  useEffect(() => { loadSlots(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [productId, date, duration]);

  // ---------------------------------------------------------------- upcoming events
  async function loadEvents() {
    if (!rooms.length) { setEvents([]); return; }
    const now = encodeURIComponent(new Date().toISOString());
    const r = await engineCallCtx('GET', `/bookings?product_id[in]=${rooms.map((p) => p.id).join(',')}&ends_at[gte]=${now}&sort=starts_at.asc&per_page=500`);
    const list = (unwrapList(r) || []).filter((b) => !b.is_canceled);
    const byGroup = new Map();
    for (const b of list) {
      const key = b.booking_group_id || b.id;
      if (!byGroup.has(key)) byGroup.set(key, { id: key, isGroup: !!b.booking_group_id, members: [] });
      byGroup.get(key).members.push(b);
    }
    setEvents([...byGroup.values()].map((e) => {
      const first = e.members[0];
      return {
        ...e,
        product: products.find((p) => p.id === first.product_id),
        starts_at: first.starts_at, ends_at: first.ends_at,
        buffer_starts_at: e.members.reduce((a, b) => (new Date(b.buffer_starts_at) < new Date(a) ? b.buffer_starts_at : a), first.buffer_starts_at),
        buffer_ends_at: e.members.reduce((a, b) => (new Date(b.buffer_ends_at) > new Date(a) ? b.buffer_ends_at : a), first.buffer_ends_at),
        metadata: meta(first),
      };
    }).sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at)));
  }
  useEffect(() => { loadEvents(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [rooms]);

  // ---------------------------------------------------------------- book / cancel
  async function book() {
    if (!room || !slot) return;
    if (!eventName.trim()) { setStatus({ text: 'Give the event a name.', cls: 'err' }); return; }
    setBooking(true);
    setStatus({ text: `Booking ${roomName(room)}…`, cls: '' });
    const r = await engineCallCtx('POST', '/bookings', {
      product_id: room.id, lounge_id: loungeId, starts_at: slot.starts_at, ends_at: slot.ends_at,
      metadata: { ngcp_event: 'true', event_name: eventName.trim(), ...(customerRef.trim() ? { customer_ref: customerRef.trim() } : {}) },
    });
    const created = unwrapOne(r);
    if (!created) {
      setStatus({ text: `✘ Not booked: ${errMessage(r)}`, cls: 'err' });
      setLastBooked(null);
    } else {
      const members = created.bookings || [created];
      setLastBooked({ room, members, groupId: created.bookings ? created.id : null });
      setStatus({ text: `✔ ${roomName(room)} booked, ${dayLabel(slot.starts_at, zone)} ${hhmm(slot.starts_at, zone)}–${hhmm(slot.ends_at, zone)}.`, cls: 'ok' });
      setEventName('');
      setCustomerRef('');
    }
    setBooking(false);
    await Promise.all([loadSlots(), loadEvents()]);
  }

  async function cancelEvent(ev) {
    setConfirmCancel(null);
    const r = ev.isGroup
      ? await engineCallCtx('DELETE', `/booking-groups/${ev.id}`)
      : await engineCallCtx('DELETE', `/bookings/${ev.id}`);
    setStatus(r.ok
      ? { text: `✔ Cancelled "${ev.metadata.event_name || roomName(ev.product)}" — ${ev.members.length} Booking(s) released.`, cls: 'ok' }
      : { text: `✘ Could not cancel: ${errMessage(r)}`, cls: 'err' });
    if (lastBooked && (lastBooked.groupId === ev.id)) setLastBooked(null);
    await Promise.all([loadSlots(), loadEvents()]);
  }

  // ---------------------------------------------------------------- render
  if (!engineConfigured) {
    return (
      <div className="card">
        <h2>Event Booking (BookingEngine)</h2>
        <p className="desc">Configure the BookingEngine connection (see "Connection settings" at the top of the page) to book events.</p>
      </div>
    );
  }

  const before = room ? seconds(room.buffer_time_before) : 0;
  const after = room ? seconds(room.buffer_time_after) : 0;
  const roomOnlyBuffers = room && meta(room).buffer_scope === 'room';

  return (
    <div className="card">
      <h2>Event Booking (BookingEngine)</h2>
      <p className="desc">
        Book a room — or the whole lounge — for an event. Pick the room, the day and how long the event lasts; the
        start times offered are the ones where the room, its rigs and anything else it takes are all free, set-up
        and clear-down included. One booking holds everything together. Rooms are set up in "Manage Rooms (BookingEngine)".
      </p>

      <div className="row">
        <div>
          <label>Lounge</label>
          <select value={loungeId} onChange={(e) => { setLoungeId(e.target.value); setLastBooked(null); }}>
            {lounges.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div>
          <label>Room</label>
          <select value={productId} onChange={(e) => { setProductId(e.target.value); setLastBooked(null); }} disabled={!rooms.length}>
            {!rooms.length && <option value="">— no rooms at this Lounge —</option>}
            {rooms.map((p) => <option key={p.id} value={p.id}>{meta(p).ngcp_role === 'whole_lounge' ? 'Whole lounge' : roomName(p)}</option>)}
          </select>
        </div>
        <div>
          <label>Day</label>
          <input type="date" value={date} min={lounge ? localDate(zone) : undefined} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label>Duration</label>
          <select value={duration} onChange={(e) => setDuration(e.target.value)} disabled={!room || room.type === 'fixed'}>
            {durations.map((d) => <option key={d} value={d}>{human(seconds(d))}</option>)}
          </select>
        </div>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button className="btn secondary" onClick={() => { loadAll(); loadSlots(); loadEvents(); }}>Refresh</button>
        </div>
      </div>

      {room && (
        <table className="summary-table" style={{ marginTop: 10 }}>
          <tbody>
            <tr><th style={{ width: 180 }}>Takes</th><td>{describeTakes(room)}</td></tr>
            <tr><th>Duration</th><td>{room.type === 'fixed' ? `fixed ${human(seconds(room.duration))}`
              : `${human(seconds(room.min_duration))} to ${human(seconds(room.max_duration))}, in ${human(seconds(room.duration_step))} steps`}
              {room.bookable_interval ? `; starts every ${human(seconds(room.bookable_interval))}` : ''}</td></tr>
            <tr><th>Set-up / clear-down</th><td>{before || after
              ? <>{human(before)} before, {human(after)} after — blocks {roomOnlyBuffers ? 'the room only' : 'the room and everything it takes'}</>
              : 'none'}</td></tr>
            {(room.booking_window_start || room.booking_window_end) && (
              <tr><th>Booking window</th><td>
                {room.booking_window_start ? `from ${human(seconds(room.booking_window_start))} ahead` : ''}
                {room.booking_window_start && room.booking_window_end ? ', ' : ''}
                {room.booking_window_end ? `up to ${human(seconds(room.booking_window_end))} ahead` : ''}
              </td></tr>
            )}
            {room.cancelation_threshold && <tr><th>Late cancellation</th><td>within {human(seconds(room.cancelation_threshold))} of the start (recorded, never refused)</td></tr>}
          </tbody>
        </table>
      )}

      {room && (
        <>
          <h3 style={{ marginTop: 16 }}>Start times{date ? ` — ${dayLabel(`${date}T12:00:00Z`, 'UTC')}` : ''}, {human(seconds(duration))}</h3>
          {slotsLoading ? <p className="hint">Loading…</p>
            : slots?.error ? <p className="err">✘ {slots.error}</p>
              : !slots?.list?.length ? <p className="desc">No start time on this day for {human(seconds(duration))}. Try a shorter event or another day.</p>
                : (
                  <div className="btn-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    {slots.list.map((s) => {
                      const on = slot && slot.starts_at === s.starts_at;
                      return (
                        <button key={s.starts_at} className={on ? 'btn' : 'btn secondary'} onClick={() => setSlot(s)}
                          title={`Room blocked ${hhmm(s.buffer_starts_at || s.starts_at, zone)}–${hhmm(s.buffer_ends_at || s.ends_at, zone)}`}>
                          {hhmm(s.starts_at, zone)}–{hhmm(s.ends_at, zone)}
                        </button>
                      );
                    })}
                  </div>
                )}

          {slot && (
            <>
              <p className="desc" style={{ marginTop: 12 }}>
                <strong>{roomName(room)}</strong>, {dayLabel(slot.starts_at, zone)}, event {hhmm(slot.starts_at, zone)}–{hhmm(slot.ends_at, zone)}
                {(before || after) ? <> — blocked {hhmm(slot.buffer_starts_at, zone)}–{hhmm(slot.buffer_ends_at, zone)} with set-up and clear-down</> : null}
              </p>
              <div className="row">
                <div>
                  <label>Event name</label>
                  <input type="text" maxLength={120} placeholder="Company summer party" value={eventName} onChange={(e) => setEventName(e.target.value)} />
                </div>
                <div>
                  <label className="opt">Customer reference</label>
                  <input type="text" maxLength={80} placeholder="NGCP customer / order id" value={customerRef} onChange={(e) => setCustomerRef(e.target.value)} />
                  <p className="hint" style={{ marginTop: 4 }}>An id only — the engine stores no names or contact details.</p>
                </div>
                <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                  <button className="btn" disabled={booking} onClick={book}>{booking ? 'Booking…' : 'Book the room'}</button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      <p className={`status-line ${status.cls}`} style={{ marginTop: 10 }}>{status.text}</p>

      {lastBooked && (
        <div style={{ marginTop: 6 }}>
          <p className="desc">Booked {lastBooked.members.length} Resource(s), held together{lastBooked.groupId ? ` (booking group ${lastBooked.groupId.slice(0, 8)}…)` : ''}:</p>
          <table className="summary-table">
            <thead><tr><th>Resource</th><th>Event</th><th>Blocked</th></tr></thead>
            <tbody>
              {lastBooked.members.map((b) => (
                <tr key={b.id}>
                  <td>{resName[b.resource_id] || b.resource_id}</td>
                  <td>{hhmm(b.starts_at, zone)}–{hhmm(b.ends_at, zone)}</td>
                  <td>{hhmm(b.buffer_starts_at, zone)}–{hhmm(b.buffer_ends_at, zone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 style={{ marginTop: 16 }}>Upcoming events at {lounge?.name}</h3>
      {!events.length ? <p className="desc">None.</p> : (
        <table className="summary-table">
          <thead><tr><th>When</th><th>Room</th><th>Event</th><th>Blocked</th><th>Resources</th><th></th></tr></thead>
          <tbody>
            {events.map((ev) => (
              <tr key={ev.id}>
                <td>{dayLabel(ev.starts_at, zone)}<div className="hint">{hhmm(ev.starts_at, zone)}–{hhmm(ev.ends_at, zone)}</div></td>
                <td>{meta(ev.product).ngcp_role === 'whole_lounge' ? 'Whole lounge' : roomName(ev.product)}</td>
                <td>{ev.metadata.event_name || '—'}{ev.metadata.customer_ref && <div className="hint">ref {ev.metadata.customer_ref}</div>}</td>
                <td>{hhmm(ev.buffer_starts_at, zone)}–{hhmm(ev.buffer_ends_at, zone)}</td>
                <td title={ev.members.map((b) => resName[b.resource_id] || b.resource_id).join(', ')}>{ev.members.length}</td>
                <td><div className="btn-row">
                  {confirmCancel === ev.id ? (
                    <>
                      <button className="btn danger" onClick={() => cancelEvent(ev)}>Confirm cancel</button>
                      <button className="btn secondary" onClick={() => setConfirmCancel(null)}>Keep</button>
                    </>
                  ) : <button className="btn secondary" onClick={() => setConfirmCancel(ev.id)}>Cancel event</button>}
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
