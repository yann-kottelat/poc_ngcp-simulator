import { useEffect, useMemo, useState } from 'react';

// Coach Booking (BookingEngine) — added 2026-09-25, per explicit request ("a coach booking page. A
// coach can be booked independently (add-on) to a ride or together with a ride (special coached
// ride product)"). Coaches and the two Products are set up in "Manage Coaches (BookingEngine)".
//
//   Coached ride   one POST /bookings on a "Coached ride" Product: the engine books a coach and a
//                  rig together, as one session (both or neither). The customer may name a coach
//                  (`resources: { <Coaches group>: <coach> }`, the only pin the engine accepts,
//                  IDesign `03` §2) or leave the choice to the engine.
//   Add-on         a ride is already booked; the coach is booked for exactly that ride's span on
//                  "Coaching (add-on)", with resource_id = the coach, and joins the ride's booking
//                  group so cancelling the ride's group cancels the coach too. Cancelling the add-on
//                  alone leaves the ride.
//
// Availability comes from the engine only. A coach who also works at another Lounge is shown busy
// here for his lesson there PLUS the travel time between the two Lounges (`12` §6.1); at the same
// Lounge only for the lesson and its set-up / clear-down. The engine stores no customer identity
// (DI-5): metadata carries an opaque customer reference only.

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
    const f = d.errors ? Object.values(d.errors).flat().join(' ') : '';
    return [d.message, f, d.code ? `(${d.code})` : ''].filter(Boolean).join(' ');
  }
  return `${result?.status ?? '?'}: ${String(d ?? '').slice(0, 200)}`;
}
function secs(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
  return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : 0;
}
function isoOf(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}` || 'PT0S';
}
function human(sec) {
  if (!sec) return 'none';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
function zoneOffset(zone, date) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(`${date}T12:00:00Z`));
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
  if (!instant || Number.isNaN(new Date(instant).getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date(instant));
}
const sameInstant = (a, b) => new Date(a).getTime() === new Date(b).getTime();

export default function BookingEngineCoachBookingPage({ engineCallCtx, engineConfigured }) {
  const [lounges, setLounges] = useState([]);
  const [products, setProducts] = useState([]);
  const [resources, setResources] = useState([]);
  const [groups, setGroups] = useState([]);
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [loungeId, setLoungeId] = useState('');
  const [mode, setMode] = useState('ride');            // ride | addon
  const [date, setDate] = useState('');
  const [customerRef, setCustomerRef] = useState('');

  // coached ride
  const [productId, setProductId] = useState('');
  const [coachId, setCoachId] = useState('');          // '' = any coach
  const [slots, setSlots] = useState(null);
  const [slot, setSlot] = useState(null);

  // add-on
  const [dayBookings, setDayBookings] = useState([]);
  const [rideId, setRideId] = useState('');
  const [freeCoaches, setFreeCoaches] = useState(null);
  const [addonCoach, setAddonCoach] = useState('');

  const [diary, setDiary] = useState([]);
  const [lastBooked, setLastBooked] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(null);

  // ---------------------------------------------------------------- loading
  async function loadAll() {
    if (!engineConfigured) return;
    setStatus({ text: 'Loading…', cls: '' });
    const [rL, rP, rR, rG] = await Promise.all([
      engineCallCtx('GET', '/lounges?per_page=500'),
      engineCallCtx('GET', '/products?per_page=500'),
      engineCallCtx('GET', '/resources?per_page=500'),
      engineCallCtx('GET', '/resource-groups?per_page=500'),
    ]);
    const l = unwrapList(rL), p = unwrapList(rP), r = unwrapList(rR), g = unwrapList(rG);
    if (!l || !p || !r || !g) { setStatus({ text: 'Could not load — see Activity log.', cls: 'err' }); return; }
    setLounges(l); setProducts(p); setResources(r); setGroups(g);
    if (!loungeId && l.length) setLoungeId(l[0].id);
    setStatus({ text: '', cls: '' });
  }
  useEffect(() => { loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [engineConfigured]);

  const lounge = lounges.find((l) => l.id === loungeId);
  const zone = lounge?.time_zone || 'UTC';
  const loungeName = useMemo(() => Object.fromEntries(lounges.map((l) => [l.id, l.name])), [lounges]);
  const resById = useMemo(() => Object.fromEntries(resources.map((r) => [r.id, r])), [resources]);
  const at = (r, lid) => r && (r.home_lounge_id === lid || (r.lounge_ids || []).includes(lid));
  const coaches = useMemo(() => resources.filter((r) => r.kind === 'staff' && r.enabled !== false).sort((a, b) => a.name.localeCompare(b.name)), [resources]);
  const coachesHere = coaches.filter((c) => at(c, loungeId));
  const coachesGroup = groups.find((g) => meta(g).ngcp_role === 'coaches') || groups.find((g) => g.name?.toLowerCase().startsWith('coach'));
  const addon = products.find((p) => meta(p).ngcp_role === 'coach_addon' && p.enabled !== false);
  const coachedRides = products.filter((p) => meta(p).ngcp_role === 'coached_ride' && meta(p).lounge_id === loungeId && p.enabled !== false)
    .sort((a, b) => secs(a.duration) - secs(b.duration));
  const coachedRide = coachedRides.find((p) => p.id === productId) || null;
  const roleOf = (pid) => meta(products.find((p) => p.id === pid)).ngcp_role;

  useEffect(() => {
    if (lounge && !date) setDate(addDays(localDate(zone), 1));
    if (!coachedRides.some((p) => p.id === productId)) setProductId(coachedRides[0]?.id || '');
    if (coachId && !coachesHere.some((c) => c.id === coachId)) setCoachId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loungeId, products, resources]);

  const dayBounds = () => {
    const off = zoneOffset(zone, date);
    return { from: `${date}T00:00:00${off}`, to: `${date}T23:59:59${off}`,
             fromUtc: new Date(`${date}T00:00:00${off}`).toISOString(), toUtc: new Date(`${addDays(date, 1)}T00:00:00${off}`).toISOString() };
  };

  // ---------------------------------------------------------------- coached ride slots
  async function loadSlots() {
    setSlot(null);
    if (mode !== 'ride' || !coachedRide || !date) { setSlots(null); return; }
    const b = dayBounds();
    // per_page=500: a day of 5-minute add-on slots is more than the default page of 100.
    const q = `lounge=${loungeId}&from=${encodeURIComponent(b.from)}&to=${encodeURIComponent(b.to)}&per_page=500`;
    const r = await engineCallCtx('GET', `/products/${coachedRide.id}/bookable-slots?${q}`);
    let list = unwrapList(r);
    if (!list) { setSlots({ error: errMessage(r) }); return; }
    let note = '';
    // A NAMED coach: the coached-ride slots guarantee a coach and a rig; which coach is free is the
    // add-on Product's answer for the same length (its buffers are the coach's set-up and clear-down).
    if (coachId) {
      if (addon) {
        const a = await engineCallCtx('GET', `/products/${addon.id}/bookable-slots?${q}&duration=${coachedRide.duration}&resource=${coachId}`);
        const free = unwrapList(a) || [];
        list = list.filter((s) => free.some((f) => sameInstant(f.starts_at, s.starts_at)));
      } else note = 'Set up "Coaching (add-on)" in Manage Coaches to see one coach\'s times; the engine still checks the coach when booking.';
    }
    setSlots({ list, note });
  }
  useEffect(() => { loadSlots(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mode, productId, coachId, date, loungeId]);

  // ---------------------------------------------------------------- the day's bookings (rides + coach diary)
  async function loadDay() {
    if (!lounge || !date) return;
    const b = dayBounds();
    const f = encodeURIComponent(b.fromUtc), t = encodeURIComponent(b.toUtc);
    const [rHere, rCoach] = await Promise.all([
      engineCallCtx('GET', `/bookings?lounge_id=${loungeId}&starts_at[gte]=${f}&starts_at[lt]=${t}&sort=starts_at.asc&per_page=500`),
      coaches.length
        ? engineCallCtx('GET', `/bookings?resource_id[in]=${coaches.map((c) => c.id).join(',')}&starts_at[gte]=${f}&starts_at[lt]=${t}&sort=starts_at.asc&per_page=500`)
        : Promise.resolve({ ok: true, data: [] }),
    ]);
    setDayBookings((unwrapList(rHere) || []).filter((x) => !x.is_canceled));
    setDiary((unwrapList(rCoach) || []).filter((x) => !x.is_canceled));
  }
  useEffect(() => { loadDay(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [loungeId, date, resources, products]);

  // Rides at this Lounge on this day: a Booking of a rig on a Product that is not a room, a coached
  // ride or coaching.
  const rides = useMemo(() => dayBookings.filter((b) => {
    const r = resById[b.resource_id];
    if (!r || r.kind !== 'fixture' || meta(r).ngcp_role === 'space') return false;
    return !['room_hire', 'whole_lounge', 'coached_ride', 'coach_addon'].includes(roleOf(b.product_id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [dayBookings, resById, products]);
  const coachOfRide = (ride) => diary.find((b) => meta(b).ride_booking_id === ride.id);
  const ride = rides.find((r) => r.id === rideId) || null;

  async function loadFreeCoaches() {
    setFreeCoaches(null);
    setAddonCoach('');
    if (mode !== 'addon' || !ride || !addon) return;
    const length = (new Date(ride.ends_at) - new Date(ride.starts_at)) / 1000;
    if (length % 300 !== 0 || length < 300 || length > 4 * 3600) { setFreeCoaches({ error: `A ${human(length)} ride cannot take a coaching add-on (5 min – 4 h, in 5-minute steps).` }); return; }
    // Only around the ride: an hour either side keeps the answer small and the 5-minute grid aligned.
    const from = new Date(new Date(ride.starts_at).getTime() - 3600e3).toISOString();
    const to = new Date(new Date(ride.ends_at).getTime() + 3600e3).toISOString();
    const r = await engineCallCtx('GET', `/products/${addon.id}/bookable-slots?lounge=${loungeId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&duration=${isoOf(length)}&per_page=500`);
    const list = unwrapList(r);
    if (!list) { setFreeCoaches({ error: errMessage(r) }); return; }
    const s = list.find((x) => sameInstant(x.starts_at, ride.starts_at));
    setFreeCoaches({ list: s ? s.resources : [], slot: s });
  }
  useEffect(() => { loadFreeCoaches(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mode, rideId, dayBookings]);

  // ---------------------------------------------------------------- book / cancel
  async function bookCoachedRide() {
    if (!coachedRide || !slot) return;
    setBusy(true);
    setStatus({ text: 'Booking…', cls: '' });
    const body = {
      product_id: coachedRide.id, lounge_id: loungeId, starts_at: slot.starts_at, ends_at: slot.ends_at,
      metadata: { ngcp_coached_ride: 'true', ...(customerRef.trim() ? { customer_ref: customerRef.trim() } : {}) },
    };
    if (coachId && coachesGroup) body.resources = { [coachesGroup.id]: coachId };
    const r = await engineCallCtx('POST', '/bookings', body);
    const created = unwrapOne(r);
    if (created) {
      const members = created.bookings || [created];
      setLastBooked({ title: `${coachedRide.name}, ${hhmm(slot.starts_at, zone)}–${hhmm(slot.ends_at, zone)}`, members });
      setStatus({ text: `✔ Coached ride booked: ${members.map((x) => resById[x.resource_id]?.name).join(' + ')}.`, cls: 'ok' });
      setCustomerRef('');
    } else {
      setStatus({ text: `✘ Not booked: ${errMessage(r)}`, cls: 'err' });
    }
    setBusy(false);
    await Promise.all([loadSlots(), loadDay()]);
  }

  async function bookAddon() {
    if (!ride || !addon || !freeCoaches?.list?.length) return;
    const coach = addonCoach || freeCoaches.list[0].id;
    setBusy(true);
    setStatus({ text: 'Booking the coach…', cls: '' });
    const body = {
      product_id: addon.id, lounge_id: loungeId, resource_id: coach, starts_at: ride.starts_at, ends_at: ride.ends_at,
      metadata: { ngcp_coach_addon: 'true', ride_booking_id: ride.id, ...(customerRef.trim() ? { customer_ref: customerRef.trim() } : {}) },
    };
    if (ride.booking_group_id) body.booking_group_id = ride.booking_group_id;
    const r = await engineCallCtx('POST', '/bookings', body);
    const created = unwrapOne(r);
    if (created) {
      // Joining the ride's group answers with the group (its members), not the one new Booking.
      const mine = created.bookings ? created.bookings.filter((x) => x.resource_id === coach) : [created];
      setLastBooked({ title: `Coach for the ${hhmm(ride.starts_at, zone)} ride on ${resById[ride.resource_id]?.name}`, members: mine.length ? mine : [created] });
      setStatus({ text: `✔ ${resById[coach]?.name} booked for the ride${ride.booking_group_id ? ' (joined the ride\'s booking group)' : ''}.`, cls: 'ok' });
      setCustomerRef('');
      setRideId('');
    } else {
      setStatus({ text: `✘ Not booked: ${errMessage(r)}`, cls: 'err' });
    }
    setBusy(false);
    await loadDay();
  }

  async function cancel(b) {
    setConfirmCancel(null);
    const role = roleOf(b.product_id);
    const r = role === 'coached_ride' && b.booking_group_id
      ? await engineCallCtx('DELETE', `/booking-groups/${b.booking_group_id}`)
      : await engineCallCtx('DELETE', `/bookings/${b.id}`);
    setStatus(r.ok
      ? { text: role === 'coached_ride' ? '✔ Coached ride cancelled — coach and rig released.' : '✔ Coach cancelled — the ride stays booked.', cls: 'ok' }
      : { text: `✘ Could not cancel: ${errMessage(r)}`, cls: 'err' });
    await Promise.all([loadSlots(), loadDay()]);
  }

  // ---------------------------------------------------------------- render
  if (!engineConfigured) {
    return (
      <div className="card">
        <h2>Coach Booking (BookingEngine)</h2>
        <p className="desc">Configure the BookingEngine connection (see "Connection settings" at the top of the page) to book coaches.</p>
      </div>
    );
  }

  const diaryByCoach = coaches.map((c) => ({ c, list: diary.filter((b) => b.resource_id === c.id) })).filter((x) => x.list.length || at(x.c, loungeId));

  return (
    <div className="card">
      <h2>Coach Booking (BookingEngine)</h2>
      <p className="desc">
        Book a coach <strong>with a ride</strong> (a coached ride: coach and rig in one booking) or <strong>as an add-on</strong> to
        a ride already booked. A coach who works at several Lounges is free here only once his lesson elsewhere, its
        clear-down and the travel time are over; until his first booking of the day he is available at every Lounge he
        works at. A coach is only ever offered while the Lounge is open too, because a rig or a booked ride comes with him.
        Coaches and products are set up in "Manage Coaches (BookingEngine)".
      </p>

      <div className="row">
        <div>
          <label>Lounge</label>
          <select value={loungeId} onChange={(e) => { setLoungeId(e.target.value); setRideId(''); setLastBooked(null); }}>
            {lounges.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div>
          <label>Day</label>
          <input type="date" value={date} min={lounge ? localDate(zone) : undefined} onChange={(e) => { setDate(e.target.value); setRideId(''); }} />
        </div>
        <div>
          <label>Booking</label>
          <label style={{ display: 'block' }}><input type="radio" checked={mode === 'ride'} onChange={() => setMode('ride')} /> coached ride (coach + rig)</label>
          <label style={{ display: 'block' }}><input type="radio" checked={mode === 'addon'} onChange={() => setMode('addon')} /> coach add-on to a booked ride</label>
        </div>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button className="btn secondary" onClick={() => { loadAll(); loadSlots(); loadDay(); }}>Refresh</button>
        </div>
      </div>

      {/* ------------------------------------------------ coached ride */}
      {mode === 'ride' && (
        <>
          {!coachedRides.length ? (
            <p className="desc" style={{ marginTop: 12 }}>No coached ride at {lounge?.name} — create one in "Manage Coaches (BookingEngine)".</p>
          ) : (
            <>
              <div className="row" style={{ marginTop: 12 }}>
                <div>
                  <label>Coached ride</label>
                  <select value={productId} onChange={(e) => setProductId(e.target.value)}>
                    {coachedRides.map((p) => <option key={p.id} value={p.id}>{p.name.replace(/ – .*$/, '')}</option>)}
                  </select>
                </div>
                <div>
                  <label>Coach</label>
                  <select value={coachId} onChange={(e) => setCoachId(e.target.value)}>
                    <option value="">Any coach</option>
                    {coachesHere.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              </div>
              <h3 style={{ marginTop: 14 }}>Start times</h3>
              {slots?.note && <p className="hint">{slots.note}</p>}
              {!slots ? <p className="hint">Loading…</p>
                : slots.error ? <p className="err">✘ {slots.error}</p>
                  : !slots.list.length ? <p className="desc">No start time on this day{coachId ? ` with ${resById[coachId]?.name}` : ''}.</p>
                    : (
                      <div className="btn-row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                        {slots.list.map((s) => (
                          <button key={s.starts_at} className={slot?.starts_at === s.starts_at ? 'btn' : 'btn secondary'} onClick={() => setSlot(s)}
                            title={(s.resources || []).map((x) => x.name).join(' + ')}>
                            {hhmm(s.starts_at, zone)}–{hhmm(s.ends_at, zone)}
                          </button>
                        ))}
                      </div>
                    )}
              {slot && (
                <div className="row" style={{ marginTop: 12 }}>
                  <div>
                    <p className="desc" style={{ margin: 0 }}>
                      <strong>{coachedRide?.name.replace(/ – .*$/, '')}</strong>, {hhmm(slot.starts_at, zone)}–{hhmm(slot.ends_at, zone)} with
                      {' '}{coachId ? resById[coachId]?.name : 'any free coach'} and any free rig
                      {slot.buffer_starts_at !== slot.starts_at || slot.buffer_ends_at !== slot.ends_at
                        ? <> — coach held {hhmm(slot.buffer_starts_at, zone)}–{hhmm(slot.buffer_ends_at, zone)}</> : null}
                    </p>
                  </div>
                  <div>
                    <label className="opt">Customer reference</label>
                    <input type="text" maxLength={80} placeholder="NGCP customer / order id" value={customerRef} onChange={(e) => setCustomerRef(e.target.value)} />
                  </div>
                  <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                    <button className="btn" disabled={busy} onClick={bookCoachedRide}>{busy ? 'Booking…' : 'Book coached ride'}</button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* ------------------------------------------------ add-on */}
      {mode === 'addon' && (
        <>
          {!addon && <p className="err" style={{ marginTop: 12 }}>⚠ "Coaching (add-on)" is not set up — see "Manage Coaches (BookingEngine)".</p>}
          <h3 style={{ marginTop: 14 }}>Rides booked at {lounge?.name}</h3>
          {!rides.length ? <p className="desc">No ride booked on this day.</p> : (
            <table className="summary-table">
              <thead><tr><th></th><th>Ride</th><th>Rig</th><th>Product</th><th>Coach</th></tr></thead>
              <tbody>
                {rides.map((b) => {
                  const coach = coachOfRide(b);
                  const hold = b.is_temporary;
                  return (
                    <tr key={b.id}>
                      <td><input type="radio" name="ride" disabled={!!coach || hold || !addon} checked={rideId === b.id} onChange={() => setRideId(b.id)} /></td>
                      <td>{hhmm(b.starts_at, zone)}–{hhmm(b.ends_at, zone)}{hold && <div className="hint">on hold in a cart — add the coach after checkout</div>}</td>
                      <td>{resById[b.resource_id]?.name || b.resource_id.slice(0, 8)}</td>
                      <td>{products.find((p) => p.id === b.product_id)?.name || '—'}</td>
                      <td>{coach ? <>{resById[coach.resource_id]?.name} <span className="ok">✔</span></> : <span className="hint">none</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {ride && (
            <div style={{ marginTop: 10 }}>
              {!freeCoaches ? <p className="hint">Looking for free coaches…</p>
                : freeCoaches.error ? <p className="err">✘ {freeCoaches.error}</p>
                  : !freeCoaches.list.length ? <p className="desc">No coach is free for the {hhmm(ride.starts_at, zone)}–{hhmm(ride.ends_at, zone)} ride, set-up and clear-down included.</p>
                    : (
                      <div className="row">
                        <div>
                          <label>Coach for the {hhmm(ride.starts_at, zone)}–{hhmm(ride.ends_at, zone)} ride</label>
                          <select value={addonCoach} onChange={(e) => setAddonCoach(e.target.value)}>
                            <option value="">Any free coach ({freeCoaches.list[0].name})</option>
                            {freeCoaches.list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </select>
                          {freeCoaches.slot && <p className="hint">Coach held {hhmm(freeCoaches.slot.buffer_starts_at, zone)}–{hhmm(freeCoaches.slot.buffer_ends_at, zone)} (set-up and clear-down).</p>}
                        </div>
                        <div>
                          <label className="opt">Customer reference</label>
                          <input type="text" maxLength={80} placeholder="NGCP customer / order id" value={customerRef} onChange={(e) => setCustomerRef(e.target.value)} />
                        </div>
                        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                          <button className="btn" disabled={busy} onClick={bookAddon}>{busy ? 'Booking…' : 'Add the coach'}</button>
                        </div>
                      </div>
                    )}
            </div>
          )}
        </>
      )}

      <p className={`status-line ${status.cls}`} style={{ marginTop: 10 }}>{status.text}</p>
      {lastBooked && (
        <p className="desc">Booked — {lastBooked.title}: {lastBooked.members.map((x) => `${resById[x.resource_id]?.name} ${hhmm(x.starts_at, zone)}–${hhmm(x.ends_at, zone)} (held ${hhmm(x.buffer_starts_at, zone)}–${hhmm(x.buffer_ends_at, zone)})`).join('; ')}</p>
      )}

      {/* ------------------------------------------------ diary */}
      <h3 style={{ marginTop: 16 }}>Coach diary — {date}, every Lounge</h3>
      {!diaryByCoach.length ? <p className="desc">No coach at {lounge?.name}.</p> : (
        <table className="summary-table">
          <thead><tr><th>Coach</th><th>Lessons</th></tr></thead>
          <tbody>
            {diaryByCoach.map(({ c, list }) => (
              <tr key={c.id}>
                <td><strong>{c.name}</strong><div className="hint">{[...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])].map((l) => loungeName[l]).join(', ')}</div></td>
                <td>
                  {!list.length ? <span className="hint">free all day</span> : list.map((b) => {
                    const role = roleOf(b.product_id);
                    const elsewhere = b.lounge_id !== loungeId;
                    const rig = role === 'coached_ride' && b.booking_group_id
                      ? dayBookings.find((x) => x.booking_group_id === b.booking_group_id && x.resource_id !== b.resource_id)
                      : role === 'coach_addon' ? dayBookings.find((x) => x.id === meta(b).ride_booking_id) : null;
                    return (
                      <div key={b.id} className="btn-row" style={{ marginTop: 2, gap: 8 }}>
                        <span>
                          {hhmm(b.starts_at, zone)}–{hhmm(b.ends_at, zone)} <span className="hint">(held {hhmm(b.buffer_starts_at, zone)}–{hhmm(b.buffer_ends_at, zone)})</span>
                          {' '}· {loungeName[b.lounge_id]}{elsewhere && <span className="hint"> — plus travel to {lounge?.name}</span>}
                          {' '}· {role === 'coached_ride' ? 'coached ride' : role === 'coach_addon' ? 'add-on' : products.find((p) => p.id === b.product_id)?.name}
                          {rig && <> on {resById[rig.resource_id]?.name}</>}
                          {meta(b).customer_ref && <span className="hint"> · ref {meta(b).customer_ref}</span>}
                        </span>
                        {!elsewhere && (confirmCancel === b.id
                          ? <><button className="btn tiny danger" onClick={() => cancel(b)}>Confirm cancel</button><button className="btn tiny muted" onClick={() => setConfirmCancel(null)}>Keep</button></>
                          : <button className="btn tiny muted" onClick={() => setConfirmCancel(b.id)}>Cancel</button>)}
                      </div>
                    );
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
