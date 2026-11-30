import { Fragment, useEffect, useMemo, useState } from 'react';

// Manage Coaches (BookingEngine) — added 2026-09-25, per explicit request ("implement a coach
// management screen in the NGCP simulator as well as a coach booking page. A coach can be booked
// independently (add-on) to a ride or together with a ride (special coached ride product)").
//
// WHAT A COACH IS IN THE ENGINE. A `staff` Resource of capacity 1 (IDesign `06` R1a) that may
// belong to SEVERAL Lounges (`06` §2.1, `25` §0.3). It has ONE diary: a lesson at Zurich City blocks
// the coach at Zurich Airport too, and the engine adds the travel time between the two Lounges
// (`12` §6.1) — at the same Lounge the next lesson may start after the coach's clear-down, at
// another Lounge only after the clear-down PLUS the travel.
//
// HOURS (IDesign DI-12, `06` §2.2b). The engine has no Lounge opening hours; a Lounge's rigs carry
// them. A coach has PERSONAL hours, one of:
//   The Lounge's hours   at each Lounge the coach works at, that Lounge's hours (its rigs' hours),
//                        kept in step by this tab when they change.
//   Own hours            one weekly pattern, written at every Lounge the coach works at.
// Hours at two Lounges may overlap: the coach is available at either, and the FIRST booking decides
// where he is (the engine keeps his bookings a travel time apart). He is only ever bookable while the
// Lounge is open too, because a coach is always booked with a rig of the Lounge (coached ride) or on a
// ride already booked there (add-on). The choice is kept in the coach's metadata (hours_mode, hours_own).
//
// WHAT THIS TAB BUILDS AND KEEPS IN STEP:
//
//   Coaches group        every coach (every staff Resource). A coached ride needs "1 × any coach".
//   Coaching (add-on)    one flexible Product, network scope, associated with every coach. Booked for
//                        the exact span of an existing ride booking (Coach Booking tab), 5 min – 4 h.
//                        Its buffers ARE the coach's set-up and clear-down.
//   Coached ride         one Product per Lounge and length ("Coached ride 30 min – Zurich City"),
//                        restricted to that Lounge: 1 × Coaches (with the coach's set-up / clear-down
//                        as a per-requirement override, IDesign `06` PR4) + 1 × that Lounge's Rigs.
//                        One booking holds the coach and a rig together (a session).
//   Travel times         the Lounge-pair matrix (`06` §2.1a), per direction, plus a per-coach override.
//
// Pieces are tagged in metadata.ngcp_role (coach, coaches, coach_addon, coached_ride) so the tab
// can find them again. The Rigs group of a Lounge is shared with Manage Rooms (ngcp_role rigs).

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DAY_SHORT = { monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri', saturday: 'Sat', sunday: 'Sun' };
const BUFFERS = ['PT0S', 'PT5M', 'PT10M', 'PT15M', 'PT20M', 'PT30M', 'PT45M', 'PT1H'];
const RIDE_MINUTES = [15, 20, 30, 45, 60, 90, 120];
const ADDON = { type: 'flexible', min_duration: 'PT5M', max_duration: 'PT4H', duration_step: 'PT5M', default_duration: 'PT30M', bookable_interval: 'PT5M' };
const ROTA_START = '2026-01-01';
const DEFAULT_OWN = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday'].map((d) => [d, { from: '10:00:00', to: '18:00:00' }]));
// A days map, normalised, for comparing: "10:00-18:00|10:00-18:00|…|-|-".
const daysKey = (days) => ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  .map((d) => (days?.[d] ? `${(days[d].from || '').slice(0, 5)}-${(days[d].to || '').slice(0, 5)}` : '-')).join('|');
// Days map -> the editor's form ({ on, from, to } per weekday) and back.
const toForm = (days) => Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  .map((d) => [d, { on: !!days?.[d], from: (days?.[d]?.from || '10:00').slice(0, 5), to: (days?.[d]?.to || '18:00').slice(0, 5) }]));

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
function errText(result) {
  const d = result?.data;
  if (d && typeof d === 'object') {
    const f = d.errors ? Object.values(d.errors).flat().join(' ') : '';
    return `${result.status}: ${[d.message, f, d.code ? `(${d.code})` : ''].filter(Boolean).join(' ')}`.slice(0, 260);
  }
  return `${result?.status ?? '?'}: ${String(d ?? '').slice(0, 200)}`;
}
function meta(x) {
  return (x && typeof x.metadata === 'object' && x.metadata) || {};
}
function secs(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
  return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : 0;
}
function isoOf(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (!h && !m) return 'PT0S';
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}`;
}
function human(iso) {
  const s = secs(iso);
  if (!s) return 'none';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
const hm = (t) => (t || '').slice(0, 5);
const sameIso = (a, b) => secs(a) === secs(b);

// "Mon–Wed 10:00–18:00, Sat 12:00–20:00"
function summariseDays(days) {
  const parts = [];
  let run = null;
  for (const d of WEEKDAYS) {
    const v = days[d];
    const key = v ? `${hm(v.from)}–${hm(v.to)}` : null;
    if (run && run.key === key) { run.last = d; continue; }
    if (run && run.key) parts.push(run);
    run = { key, first: d, last: d };
  }
  if (run && run.key) parts.push(run);
  return parts.map((r) => `${DAY_SHORT[r.first]}${r.first !== r.last ? `–${DAY_SHORT[r.last]}` : ''} ${r.key}`).join(', ');
}

export default function BookingEngineCoachesManagerPage({ engineCallCtx, engineConfigured }) {
  const [lounges, setLounges] = useState([]);
  const [resources, setResources] = useState([]);
  const [groups, setGroups] = useState([]);
  const [members, setMembers] = useState({});          // groupId -> Resource[]
  const [products, setProducts] = useState([]);
  const [requirements, setRequirements] = useState({}); // productId -> Requirement[]
  const [assoc, setAssoc] = useState({});               // productId -> Set(resourceId)
  const [rotas, setRotas] = useState({});               // coachId -> loungeId -> { schedules, days }
  const [loungeHours, setLoungeHours] = useState({});   // loungeId -> days (the hours of its rigs)
  const [transfers, setTransfers] = useState([]);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [steps, setSteps] = useState([]);

  const [createForm, setCreateForm] = useState({ name: '', lounges: [], mode: 'lounge', own: toForm(DEFAULT_OWN) });
  const [openCoach, setOpenCoach] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [bufferForm, setBufferForm] = useState(null);
  const [rideForm, setRideForm] = useState({ loungeId: '', minutes: '30', interval: 'PT15M', rigAfter: 'PT0S' });
  const [travelEdits, setTravelEdits] = useState({});

  // ---------------------------------------------------------------- loading
  async function loadAll(keepStatus) {
    if (!engineConfigured) return;
    setLoading(true);
    if (!keepStatus) setStatus({ text: 'Loading coaches…', cls: '' });
    const [rL, rR, rG, rP, rT, rH] = await Promise.all([
      engineCallCtx('GET', '/lounges?per_page=500'),
      engineCallCtx('GET', '/resources?per_page=500'),
      engineCallCtx('GET', '/resource-groups?per_page=500'),
      engineCallCtx('GET', '/products?per_page=500'),
      engineCallCtx('GET', '/lounge-transfer-times?per_page=500'),
      engineCallCtx('GET', '/health'),
    ]);
    const l = unwrapList(rL), r = unwrapList(rR), g = unwrapList(rG), p = unwrapList(rP);
    if (!l || !r || !g || !p) {
      setStatus({ text: `Could not load (${[rL, rR, rG, rP].find((x) => !x?.ok)?.status}) — see Activity log.`, cls: 'err' });
      setLoading(false);
      return;
    }
    const coaches = r.filter((x) => x.kind === 'staff');
    const coachProducts = p.filter((x) => ['coach_addon', 'coached_ride'].includes(meta(x).ngcp_role));
    const [memberPairs, reqPairs, assocPairs, rotaPairs] = await Promise.all([
      Promise.all(g.map(async (x) => [x.id, unwrapList(await engineCallCtx('GET', `/resource-groups/${x.id}/resources?per_page=500`)) || []])),
      Promise.all(coachProducts.map(async (x) => [x.id, unwrapList(await engineCallCtx('GET', `/products/${x.id}/requirements?per_page=500`)) || []])),
      Promise.all(coachProducts.map(async (x) => [x.id, new Set((unwrapList(await engineCallCtx('GET', `/products/${x.id}/resources?per_page=500`)) || []).map((y) => y.id))])),
      Promise.all(coaches.map(async (c) => {
        const schedules = unwrapList(await engineCallCtx('GET', `/resources/${c.id}/recurring-schedules?per_page=500`)) || [];
        const byLounge = {};
        for (const s of schedules) {
          const blocks = unwrapList(await engineCallCtx('GET', `/resources/${c.id}/recurring-schedules/${s.id}/schedule-blocks?per_page=500`)) || [];
          const entry = byLounge[s.lounge_id] || (byLounge[s.lounge_id] = { schedules: [], days: {} });
          entry.schedules.push(s);
          for (const b of blocks) if (!entry.days[b.weekday]) entry.days[b.weekday] = { from: b.start_time, to: b.end_time };
        }
        return [c.id, byLounge];
      })),
    ]);
    setLounges(l);
    setResources(r);
    setGroups(g);
    setProducts(p);
    setMembers(Object.fromEntries(memberPairs));
    setRequirements(Object.fromEntries(reqPairs));
    setAssoc(Object.fromEntries(assocPairs));
    setRotas(Object.fromEntries(rotaPairs));
    // The Lounge's hours are its rigs' hours: the pattern most of its rigs share (a few rigs read).
    const spaceIds = new Set(r.filter((x) => meta(x).ngcp_role === 'space').map((x) => x.id));
    for (const x of g) if (meta(x).ngcp_role === 'spaces') (Object.fromEntries(memberPairs)[x.id] || []).forEach((m) => spaceIds.add(m.id));
    const lh = {};
    for (const lo of l) {
      const rigs = r.filter((x) => x.kind === 'fixture' && !spaceIds.has(x.id) && (x.home_lounge_id === lo.id || (x.lounge_ids || []).includes(lo.id))).slice(0, 3);
      const counts = {};
      for (const rig of rigs) {
        const days = {};
        for (const sch of (unwrapList(await engineCallCtx('GET', `/resources/${rig.id}/recurring-schedules?per_page=500`)) || []).filter((y) => y.lounge_id === lo.id)) {
          for (const b of unwrapList(await engineCallCtx('GET', `/resources/${rig.id}/recurring-schedules/${sch.id}/schedule-blocks?per_page=500`)) || []) {
            if (!days[b.weekday]) days[b.weekday] = { from: b.start_time, to: b.end_time };
          }
        }
        if (!Object.keys(days).length) continue;
        const k = daysKey(days);
        counts[k] = counts[k] || { n: 0, days };
        counts[k].n += 1;
      }
      const best = Object.values(counts).sort((a, b) => b.n - a.n)[0];
      if (best) lh[lo.id] = best.days;
    }
    setLoungeHours(lh);
    setTransfers(unwrapList(rT) || []);
    setHealth(unwrapOne(rH));
    if (!rideForm.loungeId && l.length) setRideForm((f) => ({ ...f, loungeId: l[0].id }));
    if (!keepStatus) setStatus({ text: '', cls: '' });
    setLoading(false);
  }

  useEffect(() => { loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [engineConfigured]);

  // ---------------------------------------------------------------- model
  const model = useMemo(() => {
    const loungeName = Object.fromEntries(lounges.map((l) => [l.id, l.name]));
    const coaches = resources.filter((r) => r.kind === 'staff').sort((a, b) => a.name.localeCompare(b.name));
    const coachIds = new Set(coaches.map((c) => c.id));
    const membersOf = (gid) => members[gid] || [];
    const at = (r, lid) => r && (r.home_lounge_id === lid || (r.lounge_ids || []).includes(lid));

    const coachesTagged = groups.find((g) => meta(g).ngcp_role === 'coaches');
    const coachesGroup = coachesTagged || groups.find((g) => g.name?.toLowerCase().startsWith('coach')) || null;
    const coachesMissing = coachesGroup ? coaches.filter((c) => !membersOf(coachesGroup.id).some((m) => m.id === c.id)) : coaches;
    const coachesExtra = coachesGroup ? membersOf(coachesGroup.id).filter((m) => !coachIds.has(m.id)) : [];

    // The rigs of a Lounge, the same way Manage Rooms reads them: every fixture there that is not a space.
    const rigsOf = (lid) => {
      const spaces = new Set(resources.filter((r) => meta(r).ngcp_role === 'space').map((r) => r.id));
      for (const g of groups) if (meta(g).ngcp_role === 'spaces' && meta(g).lounge_id === lid) membersOf(g.id).forEach((m) => spaces.add(m.id));
      return resources.filter((r) => at(r, lid) && r.kind === 'fixture' && !spaces.has(r.id));
    };
    const rigsGroupOf = (lid) => groups.find((g) => meta(g).ngcp_role === 'rigs' && meta(g).lounge_id === lid)
      || groups.find((g) => g.name?.toLowerCase().startsWith('rigs') && membersOf(g.id).length > 0 && membersOf(g.id).every((m) => at(resources.find((r) => r.id === m.id) || m, lid)))
      || null;

    const live = (p) => meta(p).ngcp_role !== 'retired';
    const addon = products.find((p) => live(p) && meta(p).ngcp_role === 'coach_addon') || null;
    const coachedRides = products.filter((p) => live(p) && meta(p).ngcp_role === 'coached_ride')
      .sort((a, b) => (loungeName[meta(a).lounge_id] || '').localeCompare(loungeName[meta(b).lounge_id] || '') || secs(a.duration) - secs(b.duration));
    const coachBefore = addon?.buffer_time_before || 'PT10M';
    const coachAfter = addon?.buffer_time_after || 'PT5M';

    const drift = [];
    if (coaches.length && (!coachesGroup || !coachesTagged)) drift.push('the Coaches group is not set up');
    if (coachesMissing.length && coachesGroup) drift.push(`${coachesMissing.length} coach(es) not in the Coaches group`);
    if (coachesExtra.length) drift.push(`${coachesExtra.length} non-coach(es) in the Coaches group`);
    if (addon && coaches.some((c) => !assoc[addon.id]?.has(c.id))) drift.push('coaching add-on not linked to every coach');
    for (const p of coachedRides) {
      const lid = meta(p).lounge_id;
      const reqs = requirements[p.id] || [];
      const cq = coachesGroup && reqs.find((q) => q.resource_group_id === coachesGroup.id);
      const rg = rigsGroupOf(lid);
      const want = [...coaches.filter((c) => at(c, lid)), ...rigsOf(lid)];
      if (!cq || !rg || !reqs.some((q) => q.resource_group_id === rg.id)) drift.push(`${p.name}: requirements incomplete`);
      else if (!sameIso(cq.buffer_time_before, coachBefore) || !sameIso(cq.buffer_time_after, coachAfter)) drift.push(`${p.name}: coach set-up / clear-down differ`);
      if (rg && rigsOf(lid).some((r) => !membersOf(rg.id).some((m) => m.id === r.id))) drift.push(`${p.name}: new rigs not in the Rigs group`);
      if (want.some((r) => !assoc[p.id]?.has(r.id))) drift.push(`${p.name}: not linked to every coach / rig of the Lounge`);
      if (p.scope !== 'network') drift.push(`${p.name}: restricted scope (a coach of two Lounges cannot be linked)`);
    }
    // Hours the coach should have at a Lounge, by his choice (DI-12). Null: no choice recorded, or the
    // Lounge's hours are not known (no rig with hours) — nothing to keep in step.
    const modeOf = (c) => meta(c).hours_mode || null;
    const desiredDays = (c, lid) => modeOf(c) === 'lounge' ? (loungeHours[lid] || null) : modeOf(c) === 'own' ? (meta(c).hours_own || null) : null;
    for (const c of coaches) {
      for (const lid of [...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])]) {
        const want = desiredDays(c, lid);
        if (want && daysKey(want) !== daysKey(rotas[c.id]?.[lid]?.days)) drift.push(`${c.name}: hours at ${loungeName[lid]} not in step`);
      }
    }
    return { modeOf, desiredDays, loungeName, coaches, coachesGroup, coachesTagged, coachesMissing, coachesExtra, rigsOf, rigsGroupOf, at, addon, coachedRides, coachBefore, coachAfter, drift, membersOf };
  }, [lounges, resources, groups, members, products, requirements, assoc, rotas, loungeHours]);

  // ---------------------------------------------------------------- helpers
  function log(line) { setSteps((s) => [...s, line]); }
  async function call(method, path, body, label) {
    const r = await engineCallCtx(method, path, body);
    log(`${r.ok ? '✔' : '✘'} ${label}${r.ok ? '' : ` — ${errText(r)}`}`);
    return r;
  }
  async function run(label, fn) {
    setSteps([]);
    setStatus({ text: `${label}…`, cls: '' });
    let outcome;
    try { await fn(); outcome = { text: `✔ ${label} — done. See the steps below.`, cls: 'ok' }; }
    catch (e) { outcome = { text: `✘ ${label}: ${e.message}`, cls: 'err' }; }
    await loadAll(true);
    setStatus(outcome);
  }
  const freshReqs = async (pid) => unwrapList(await engineCallCtx('GET', `/products/${pid}/requirements?per_page=500`)) || [];
  async function link(productId, resourceIds, label) {
    const have = new Set((unwrapList(await engineCallCtx('GET', `/products/${productId}/resources?per_page=500`)) || []).map((r) => r.id));
    let added = 0;
    for (const id of resourceIds) {
      if (have.has(id)) continue;
      const r = await engineCallCtx('PUT', `/resources/${id}/products/${productId}`);
      if (r.ok) added += 1; else log(`✘ link ${id.slice(0, 8)}… — ${errText(r)}`);
    }
    if (added) log(`✔ ${label}: ${added} link(s) added`);
  }

  // Bring everything in step (called before every change, and by the banner button).
  // extraCoach: a coach created during this action, not yet in the loaded model.
  async function upkeep({ extraCoach, buffers, skipHours } = {}) {
    const coaches = extraCoach ? [...model.coaches, extraCoach] : model.coaches;
    let groupId = model.coachesGroup?.id;
    if (coaches.length || model.coachedRides.length) {
      if (!model.coachesGroup) {
        const g = unwrapOne(await call('POST', '/resource-groups', { name: 'Coaches', metadata: { ngcp_role: 'coaches' } }, 'create group "Coaches"'));
        if (!g) throw new Error('the Coaches group could not be created');
        groupId = g.id;
      } else if (!model.coachesTagged) {
        await call('PATCH', `/resource-groups/${groupId}`, { metadata: { ...meta(model.coachesGroup), ngcp_role: 'coaches' } }, `use "${model.coachesGroup.name}" as the Coaches group`);
      }
      const inGroup = new Set(model.membersOf(groupId).map((m) => m.id));
      for (const c of coaches) if (!inGroup.has(c.id)) await call('PUT', `/resources/${c.id}/groups/${groupId}`, undefined, `put ${c.name} in the Coaches group`);
      for (const x of model.coachesExtra) await call('DELETE', `/resources/${x.id}/groups/${groupId}`, undefined, `take ${x.name} out of the Coaches group (not a coach)`);
    }
    if (model.addon) await link(model.addon.id, coaches.map((c) => c.id), 'coaching add-on');
    for (const c of skipHours ? [] : model.coaches) {
      for (const lid of [...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])]) {
        const want = model.desiredDays(c, lid);
        if (want && daysKey(want) !== daysKey(rotas[c.id]?.[lid]?.days)) await writeRota(c.id, lid, want, rotas[c.id]?.[lid]?.schedules || []);
      }
    }
    for (const p of model.coachedRides) await keepCoachedRide(p, groupId, coaches, buffers);
    return { coachesGroupId: groupId };
  }

  async function ensureRigsGroup(lid) {
    let g = model.rigsGroupOf(lid);
    if (!g) {
      g = unwrapOne(await call('POST', '/resource-groups', { name: `Rigs - ${model.loungeName[lid]}`, metadata: { ngcp_role: 'rigs', lounge_id: lid } }, `create group "Rigs - ${model.loungeName[lid]}"`));
      if (!g) throw new Error('the Rigs group could not be created');
    } else if (meta(g).ngcp_role !== 'rigs') {
      await call('PATCH', `/resource-groups/${g.id}`, { metadata: { ...meta(g), ngcp_role: 'rigs', lounge_id: lid } }, `use "${g.name}" as the Rigs group`);
    }
    const inGroup = new Set(model.membersOf(g.id).map((m) => m.id));
    const missing = model.rigsOf(lid).filter((r) => !inGroup.has(r.id));
    for (const r of missing) await engineCallCtx('PUT', `/resources/${r.id}/groups/${g.id}`);
    if (missing.length) log(`✔ ${missing.length} rig(s) added to ${g.name}`);
    return g.id;
  }

  async function keepCoachedRide(p, coachesGroupId, coaches, buffers) {
    const lid = meta(p).lounge_id;
    if (p.scope !== 'network') await call('PATCH', `/products/${p.id}`, { scope: 'network' }, `${p.name}: offerable wherever its coaches work`);
    const rigsId = await ensureRigsGroup(lid);
    const before = buffers?.before ?? model.coachBefore, after = buffers?.after ?? model.coachAfter;
    const reqs = requirements[p.id] || await freshReqs(p.id);
    const cq = reqs.find((q) => q.resource_group_id === coachesGroupId);
    if (!cq || !sameIso(cq.buffer_time_before, before) || !sameIso(cq.buffer_time_after, after)) {
      await call('PUT', `/products/${p.id}/requirements/${coachesGroupId}`, { count: 1, buffer_time_before: before, buffer_time_after: after },
        `${p.name}: 1 × any coach, set-up ${human(before)}, clear-down ${human(after)}`);
    }
    if (!reqs.some((q) => q.resource_group_id === rigsId)) await call('PUT', `/products/${p.id}/requirements/${rigsId}`, { count: 1 }, `${p.name}: 1 × any rig`);
    await link(p.id, [...coaches.filter((c) => model.at(c, lid)).map((c) => c.id), ...model.rigsOf(lid).map((r) => r.id)], p.name);
  }

  // ---------------------------------------------------------------- coaches
  // Replace a coach's weekly hours at one Lounge. The new rota is written FIRST and the old one
  // deleted only when every block was accepted, so a refusal leaves the coach's hours as they were.
  async function writeRota(coachId, lid, days, oldSchedules) {
    const on = WEEKDAYS.filter((d) => days[d]);
    if (on.length) {
      const s = unwrapOne(await call('POST', `/resources/${coachId}/recurring-schedules`, { lounge_id: lid, start_date: ROTA_START }, `hours at ${model.loungeName[lid]}`));
      if (!s) throw new Error('the rota could not be created');
      for (const d of on) {
        const r = await engineCallCtx('POST', `/resources/${coachId}/recurring-schedules/${s.id}/schedule-blocks`, { weekday: d, start_time: days[d].from, end_time: days[d].to });
        if (!r.ok) {
          log(`✘ ${DAY_SHORT[d]} ${hm(days[d].from)}–${hm(days[d].to)} — ${errText(r)}`);
          await engineCallCtx('DELETE', `/resources/${coachId}/recurring-schedules/${s.id}`);
          throw new Error(`${DAY_SHORT[d]} was refused`);
        }
      }
      log(`✔ ${summariseDays(days)} at ${model.loungeName[lid]}`);
    }
    for (const s of oldSchedules) await call('DELETE', `/resources/${coachId}/recurring-schedules/${s.id}`, undefined, `remove the previous hours at ${model.loungeName[lid]}`);
  }

  // The editor's form -> a days map; false (and a status) when a ticked day has no valid times.
  function fromForm(form) {
    const days = {};
    for (const d of WEEKDAYS) {
      const v = form[d];
      if (!v.on) continue;
      if (!v.from || !v.to || v.from === v.to) { setStatus({ text: `${DAY_SHORT[d]}: give an opening and a closing time.`, cls: 'err' }); return false; }
      days[d] = { from: `${v.from}:00`, to: `${v.to}:00` };
    }
    return days;
  }

  // Write a coach's hours at each of his Lounges by his choice: that Lounge's hours, or his own
  // pattern everywhere. Skips a Lounge whose hours already match.
  async function writeHours(coachId, loungeIds, mode, own, current) {
    for (const lid of loungeIds) {
      const want = mode === 'lounge' ? model.desiredDays({ metadata: { hours_mode: 'lounge' } }, lid) : own;
      if (!want) { log(`⚠ ${model.loungeName[lid]} has no rig with opening hours — the coach has no hours there`); continue; }
      if (daysKey(want) === daysKey(current[lid]?.days)) continue;
      await writeRota(coachId, lid, want, current[lid]?.schedules || []);
      if (!Object.keys(want).length) log(`ℹ no hours at ${model.loungeName[lid]}: never bookable there`);
    }
  }

  async function createCoach() {
    const name = createForm.name.trim();
    const ls = createForm.lounges;
    if (!name) { setStatus({ text: 'Coach name is required.', cls: 'err' }); return; }
    if (!ls.length) { setStatus({ text: 'Pick at least one Lounge.', cls: 'err' }); return; }
    const own = createForm.mode === 'own' ? fromForm(createForm.own) : null;
    if (own === false) return;
    await run(`Create coach "${name}"`, async () => {
      const c = unwrapOne(await call('POST', '/resources', {
        name, kind: 'staff', home_lounge_id: ls[0], lounge_ids: ls, max_simultaneous_bookings: 1, enabled: true,
        metadata: { ngcp_role: 'coach', hours_mode: createForm.mode, ...(own ? { hours_own: own } : {}) },
      }, `create coach "${name}" at ${ls.map((l) => model.loungeName[l]).join(', ')}`));
      if (!c) throw new Error('the coach could not be created');
      await upkeep({ extraCoach: c });
      await writeHours(c.id, ls, createForm.mode, own, {});
      setCreateForm({ name: '', lounges: [], mode: 'lounge', own: toForm(DEFAULT_OWN) });
    });
  }

  function openEditor(c) {
    if (openCoach === c.id) { setOpenCoach(null); return; }
    setOpenCoach(c.id);
    // No choice recorded yet (a coach made elsewhere): "the Lounge's hours" if that is what he has
    // everywhere, otherwise his home Lounge's hours as his own.
    const ls = [...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])];
    const followsLounge = ls.every((l) => loungeHours[l] && daysKey(loungeHours[l]) === daysKey(rotas[c.id]?.[l]?.days));
    const mode = model.modeOf(c) || (followsLounge ? 'lounge' : 'own');
    const own = meta(c).hours_own || rotas[c.id]?.[c.home_lounge_id]?.days || DEFAULT_OWN;
    setEditForm({
      mode, own: toForm(own),
      name: c.name, home: c.home_lounge_id, lounges: [...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])],
      override: c.transfer_time_override_seconds == null ? '' : String(Math.round(c.transfer_time_override_seconds / 60)),
      enabled: c.enabled !== false,
    });
  }

  async function saveCoach(c) {
    const f = editForm;
    if (!f.name.trim()) { setStatus({ text: 'Coach name is required.', cls: 'err' }); return; }
    if (!f.lounges.includes(f.home)) { setStatus({ text: 'The home Lounge must be one of the coach\'s Lounges.', cls: 'err' }); return; }
    const own = f.mode === 'own' ? fromForm(f.own) : null;
    if (own === false) return;
    await run(`Save ${f.name.trim()}`, async () => {
      const current = new Set([c.home_lounge_id, ...(c.lounge_ids || [])]);
      for (const l of f.lounges) if (!current.has(l)) await call('PUT', `/resources/${c.id}/lounges/${l}`, undefined, `add ${model.loungeName[l]}`);
      const body = {};
      if (f.name.trim() !== c.name) body.name = f.name.trim();
      if (f.home !== c.home_lounge_id) body.home_lounge_id = f.home;
      const ov = f.override === '' ? null : Math.max(0, Math.round(Number(f.override) * 60));
      if (ov !== (c.transfer_time_override_seconds ?? null)) body.transfer_time_override_seconds = ov;
      if (f.enabled !== (c.enabled !== false)) body.enabled = f.enabled;
      const m0 = meta(c);
      if (m0.hours_mode !== f.mode || (f.mode === 'own' && daysKey(m0.hours_own) !== daysKey(own))) {
        const next = { ...m0, ngcp_role: m0.ngcp_role || 'coach', hours_mode: f.mode };
        if (f.mode === 'own') next.hours_own = own; else delete next.hours_own;
        body.metadata = next;
      }
      if (Object.keys(body).length) {
        const r = await call('PATCH', `/resources/${c.id}`, body, 'update the coach');
        if (!r.ok) throw new Error('the coach could not be updated');
      }
      for (const l of current) {
        if (f.lounges.includes(l)) continue;
        const r = await call('DELETE', `/resources/${c.id}/lounges/${l}`, undefined, `remove ${model.loungeName[l]}`);
        if (!r.ok) throw new Error(`${model.loungeName[l]} could not be removed — bookings or hours there`);
      }
      await writeHours(c.id, f.lounges, f.mode, own, rotas[c.id] || {});
      await upkeep({ skipHours: true });
    });
  }

  async function deleteCoach(c) {
    setConfirmDelete(null);
    await run(`Delete ${c.name}`, async () => {
      const r = await call('DELETE', `/resources/${c.id}`, undefined, `delete ${c.name}`);
      if (!r.ok) throw new Error(`${c.name} has bookings — disable the coach instead`);
    });
  }

  // ---------------------------------------------------------------- products
  async function createAddon() {
    const before = bufferForm?.before || model.coachBefore, after = bufferForm?.after || model.coachAfter;
    await run('Set up the coaching add-on', async () => {
      const p = unwrapOne(await call('POST', '/products', {
        name: 'Coaching (add-on)', ...ADDON, scope: 'network', buffer_time_before: before, buffer_time_after: after, metadata: { ngcp_role: 'coach_addon' },
      }, 'create "Coaching (add-on)" — 5 min to 4 h, the length of the ride it is added to'));
      if (!p) throw new Error('the Product could not be created');
      await upkeep();
      await link(p.id, model.coaches.map((c) => c.id), 'coaching add-on');
    });
  }

  async function saveCoachBuffers() {
    const { before, after } = bufferForm;
    await run('Save the coach\'s set-up and clear-down', async () => {
      if (model.addon) await call('PATCH', `/products/${model.addon.id}`, { buffer_time_before: before, buffer_time_after: after }, `coaching add-on: set-up ${human(before)}, clear-down ${human(after)}`);
      await upkeep({ buffers: { before, after } });
      setBufferForm(null);
    });
  }

  async function createCoachedRide() {
    const lid = rideForm.loungeId;
    const minutes = Number(rideForm.minutes);
    if (!lid) { setStatus({ text: 'Pick a Lounge.', cls: 'err' }); return; }
    const name = `Coached ride ${minutes} min – ${model.loungeName[lid]}`;
    await run(`Create "${name}"`, async () => {
      const { coachesGroupId } = await upkeep();
      if (!coachesGroupId) throw new Error('create a coach first');
      const p = unwrapOne(await call('POST', '/products', {
        // NETWORK scope, not restricted: a coach who also works at another Lounge can only be linked
        // to a Product offerable at every Lounge he works at. The Lounge's Rigs group is what keeps
        // this Product bookable at its own Lounge only (no rig of it anywhere else -> no slot).
        name, type: 'fixed', duration: isoOf(minutes * 60), bookable_interval: rideForm.interval, scope: 'network',
        buffer_time_before: 'PT0S', buffer_time_after: rideForm.rigAfter,
        metadata: { ngcp_role: 'coached_ride', lounge_id: lid },
      }, `create "${name}"`));
      if (!p) throw new Error('the Product could not be created');
      await keepCoachedRide(p, coachesGroupId, model.coaches);
    });
  }

  async function patchProduct(p, body, label) {
    await run(label, async () => { await call('PATCH', `/products/${p.id}`, body, `${p.name}: ${label.toLowerCase()}`); });
  }

  async function deleteProduct(p) {
    await run(`Delete "${p.name}"`, async () => {
      const r = await call('DELETE', `/products/${p.id}`, undefined, `delete "${p.name}"`);
      if (!r.ok) throw new Error('it has bookings — disable it instead');
    });
  }

  // ---------------------------------------------------------------- travel
  const travelLounges = useMemo(() => {
    const ids = new Set();
    for (const c of model.coaches) {
      const ls = [...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])];
      if (ls.length > 1) ls.forEach((l) => ids.add(l));
    }
    return lounges.filter((l) => ids.has(l.id));
  }, [model.coaches, lounges]);
  const transferOf = (from, to) => transfers.find((t) => t.from_lounge_id === from && t.to_lounge_id === to);

  async function saveTravel(from, to) {
    const v = travelEdits[`${from}|${to}`];
    await run(`Travel ${model.loungeName[from]} → ${model.loungeName[to]}`, async () => {
      if (v === '') await call('DELETE', `/lounge-transfer-times/${from}/${to}`, undefined, 'use the default');
      else await call('PUT', `/lounge-transfer-times/${from}/${to}`, { transfer_seconds: Math.max(0, Math.round(Number(v) * 60)) }, `${v} min`);
      setTravelEdits((e) => { const n = { ...e }; delete n[`${from}|${to}`]; return n; });
    });
  }

  // ---------------------------------------------------------------- render
  if (!engineConfigured) {
    return (
      <div className="card">
        <h2>Coaches — manage (BookingEngine)</h2>
        <p className="desc">Configure the BookingEngine connection (see "Connection settings" at the top of the page) to manage coaches.</p>
      </div>
    );
  }

  const m = model;
  const bf = bufferForm || { before: m.coachBefore, after: m.coachAfter };
  const defaultTravel = health?.default_transfer_time_seconds ?? 0;

  return (
    <div className="card">
      <h2>Coaches — manage (BookingEngine)</h2>
      <p className="desc">
        A <strong>coach</strong> can work at several Lounges but has one diary: a lesson at one Lounge blocks the coach
        everywhere. At the same Lounge the next lesson can start after the coach's <strong>clear-down</strong>; at another
        Lounge only after the clear-down <strong>plus the travel time</strong>. A coach is booked either as an
        <strong> add-on</strong> to a ride already booked, or with a rig as a <strong>coached ride</strong>.
      </p>

      <div className="btn-row" style={{ marginTop: 0 }}>
        <button className="btn secondary" onClick={() => loadAll()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
      {m.drift.length > 0 && (
        <div className="btn-row">
          <span className="err">⚠ Not in step: {m.drift.join('; ')}.</span>
          <button className="btn secondary" onClick={() => run('Bring up to date', async () => { await upkeep(); })}>Bring up to date</button>
        </div>
      )}

      {/* ------------------------------------------------ coaches */}
      <h3 style={{ marginTop: 16 }}>Coaches</h3>
      {m.coaches.length === 0 ? <p className="desc">No coaches yet — create one below.</p> : (
        <table className="summary-table">
          <thead><tr><th>Coach</th><th>Lounges and weekly hours</th><th>Travel</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {m.coaches.map((c) => {
              const ls = [...new Set([c.home_lounge_id, ...(c.lounge_ids || [])])];
              const isOpen = openCoach === c.id;
              const warn = ls.filter((l) => !Object.keys(rotas[c.id]?.[l]?.days || {}).length).map((l) => `no hours at ${m.loungeName[l]}`);
              const mode = m.modeOf(c);
              return (
                <Fragment key={c.id}>
                  <tr>
                    <td><strong>{c.name}</strong>{meta(c).ngcp_role !== 'coach' && <div className="hint">staff Resource</div>}</td>
                    <td>
                      <div className="hint">{mode === 'lounge' ? "the Lounge's hours" : mode === 'own' ? 'own hours, at every Lounge' : 'set per Lounge elsewhere'}</div>
                      {ls.map((l) => {
                        const beyond = beyondLounge(rotas[c.id]?.[l]?.days, loungeHours[l]);
                        return (
                          <div key={l}>{m.loungeName[l]}{l === c.home_lounge_id ? ' (home)' : ''}: <span className="hint">{summariseDays(rotas[c.id]?.[l]?.days || {}) || 'no hours'}</span>
                            {beyond.length > 0 && <div className="hint">↳ outside {m.loungeName[l]}'s hours on {beyond.join(', ')}: bookable there only while the Lounge is open</div>}
                          </div>
                        );
                      })}
                    </td>
                    <td>{c.transfer_time_override_seconds == null ? <span className="hint">Lounge times</span> : `${Math.round(c.transfer_time_override_seconds / 60)} min (own)`}</td>
                    <td>{c.enabled === false ? <span className="err">disabled</span> : warn.length ? <span className="err">⚠ {warn.join('; ')}</span> : <span className="ok">✔</span>}</td>
                    <td><div className="btn-row" style={{ marginTop: 0 }}>
                      <button className="btn secondary" onClick={() => openEditor(c)}>{isOpen ? 'Close' : 'Edit'}</button>
                      {confirmDelete === c.id
                        ? <><button className="btn danger" onClick={() => deleteCoach(c)}>Confirm delete</button><button className="btn secondary" onClick={() => setConfirmDelete(null)}>Cancel</button></>
                        : <button className="btn secondary" onClick={() => setConfirmDelete(c.id)}>Delete</button>}
                    </div></td>
                  </tr>
                  {isOpen && editForm && (
                    <tr><td colSpan={5}>
                      <div className="row">
                        <div>
                          <label>Name</label>
                          <input type="text" maxLength={80} value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} />
                        </div>
                        <div>
                          <label>Lounges</label>
                          {lounges.map((l) => (
                            <label key={l.id} style={{ display: 'block' }}>
                              <input type="checkbox" checked={editForm.lounges.includes(l.id)}
                                onChange={(e) => setEditForm((f) => ({ ...f, lounges: e.target.checked ? [...f.lounges, l.id] : f.lounges.filter((x) => x !== l.id) }))} /> {l.name}
                              {editForm.lounges.includes(l.id) && (
                                <> · <label style={{ display: 'inline' }}><input type="radio" name={`home-${c.id}`} checked={editForm.home === l.id} onChange={() => setEditForm((f) => ({ ...f, home: l.id }))} /> home</label></>
                              )}
                            </label>
                          ))}
                        </div>
                        <div>
                          <label className="opt">Own travel time (min)</label>
                          <input type="number" min={0} placeholder="Lounge times" value={editForm.override} onChange={(e) => setEditForm((f) => ({ ...f, override: e.target.value }))} />
                          <p className="hint">Empty: the Lounge-pair times below apply. A number replaces them for this coach.</p>
                        </div>
                        <div>
                          <label className="opt">Status</label>
                          <label><input type="checkbox" checked={editForm.enabled} onChange={(e) => setEditForm((f) => ({ ...f, enabled: e.target.checked }))} /> enabled</label>
                        </div>
                        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                          <button className="btn" onClick={() => saveCoach(c)}>Save coach</button>
                        </div>
                      </div>

                      <div style={{ marginTop: 12 }}>
                        <HoursChoice form={editForm} setForm={setEditForm} name={`mode-${c.id}`} />
                        <p className="hint">Saved with "Save coach", at every Lounge ticked above. Hours at two Lounges may overlap: the coach is
                          available at either, and his first booking decides where he is (the engine keeps his bookings a travel time apart).</p>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}

      <p className="desc" style={{ marginTop: 12 }}>Create a coach:</p>
      <div className="row">
        <div>
          <label>Name</label>
          <input type="text" maxLength={80} placeholder="Coach Anna" value={createForm.name} onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))} />
        </div>
        <div>
          <label>Lounges (the first ticked is home)</label>
          {lounges.map((l) => (
            <label key={l.id} style={{ display: 'block' }}>
              <input type="checkbox" checked={createForm.lounges.includes(l.id)}
                onChange={(e) => setCreateForm((f) => ({ ...f, lounges: e.target.checked ? [...f.lounges, l.id] : f.lounges.filter((x) => x !== l.id) }))} /> {l.name}
              {createForm.lounges[0] === l.id && <span className="hint"> (home)</span>}
            </label>
          ))}
        </div>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button className="btn" onClick={createCoach}>Create coach</button>
        </div>
      </div>
      <div style={{ marginTop: 8 }}>
        <HoursChoice form={createForm} setForm={setCreateForm} name="mode-new" />
      </div>

      {/* ------------------------------------------------ travel */}
      <h3 style={{ marginTop: 16 }}>Travel time between Lounges</h3>
      {health && health.transfer_time_enforced === false && <p className="err">⚠ Travel time is switched off in the engine settings — coaches are treated as being everywhere at once.</p>}
      {travelLounges.length < 2 ? (
        <p className="desc">No coach works at more than one Lounge yet. Tick a second Lounge on a coach to set the travel time here.</p>
      ) : (
        <table className="summary-table">
          <thead><tr><th>From</th><th>To</th><th>Travel (min)</th><th></th></tr></thead>
          <tbody>
            {travelLounges.flatMap((a) => travelLounges.filter((b) => b.id !== a.id).map((b) => {
              const key = `${a.id}|${b.id}`;
              const t = transferOf(a.id, b.id);
              const val = travelEdits[key] ?? (t ? String(Math.round(t.transfer_seconds / 60)) : '');
              return (
                <tr key={key}>
                  <td>{a.name}</td><td>{b.name}</td>
                  <td>
                    <input type="number" min={0} style={{ width: 90 }} placeholder={`default ${Math.round(defaultTravel / 60)}`} value={val}
                      onChange={(e) => setTravelEdits((x) => ({ ...x, [key]: e.target.value }))} />
                    {!t && <span className="hint"> default ({Math.round(defaultTravel / 60)} min)</span>}
                  </td>
                  <td><button className="btn secondary" disabled={travelEdits[key] === undefined} onClick={() => saveTravel(a.id, b.id)}>Save</button></td>
                </tr>
              );
            }))}
          </tbody>
        </table>
      )}

      {/* ------------------------------------------------ products */}
      <h3 style={{ marginTop: 16 }}>How coaches are booked</h3>
      <div className="row">
        <div>
          <label>Coach set-up before</label>
          <select value={bf.before} onChange={(e) => setBufferForm({ ...bf, before: e.target.value })}>
            {[...new Set([...BUFFERS, bf.before])].map((d) => <option key={d} value={d}>{human(d)}</option>)}
          </select>
        </div>
        <div>
          <label>Coach clear-down after</label>
          <select value={bf.after} onChange={(e) => setBufferForm({ ...bf, after: e.target.value })}>
            {[...new Set([...BUFFERS, bf.after])].map((d) => <option key={d} value={d}>{human(d)}</option>)}
          </select>
        </div>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button className="btn" disabled={!bufferForm || !m.addon && !m.coachedRides.length} onClick={saveCoachBuffers}>Save set-up and clear-down</button>
        </div>
      </div>
      <p className="hint">Briefing and debriefing: the coach is held for these around every lesson, add-on or coached ride. Two buffers may overlap (DI-11); a lesson may not overlap another's buffer.</p>

      <table className="summary-table" style={{ marginTop: 10 }}>
        <thead><tr><th>Product</th><th>Books</th><th>Length</th><th>Status</th><th></th></tr></thead>
        <tbody>
          <tr>
            <td><strong>Coaching (add-on)</strong><div className="hint">every Lounge</div></td>
            <td>1 coach, for a ride already booked</td>
            <td>the ride's length (5 min – 4 h)</td>
            <td>{!m.addon ? <span className="hint">not set up</span> : m.addon.enabled === false ? <span className="err">disabled</span> : <span className="ok">✔</span>}</td>
            <td><div className="btn-row" style={{ marginTop: 0 }}>
              {!m.addon && <button className="btn" onClick={createAddon}>Set up</button>}
              {m.addon && <button className="btn secondary" onClick={() => patchProduct(m.addon, { enabled: m.addon.enabled === false }, m.addon.enabled === false ? 'Enable' : 'Disable')}>{m.addon.enabled === false ? 'Enable' : 'Disable'}</button>}
            </div></td>
          </tr>
          {m.coachedRides.map((p) => (
            <CoachedRideRow key={p.id} p={p} loungeName={m.loungeName[meta(p).lounge_id]}
              onSave={(body, label) => patchProduct(p, body, label)} onDelete={() => deleteProduct(p)} />
          ))}
        </tbody>
      </table>

      <p className="desc" style={{ marginTop: 12 }}>Create a coached ride (a coach and a rig in one booking):</p>
      <div className="row">
        <div>
          <label>Lounge</label>
          <select value={rideForm.loungeId} onChange={(e) => setRideForm((f) => ({ ...f, loungeId: e.target.value }))}>
            {lounges.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div>
          <label>Ride length</label>
          <select value={rideForm.minutes} onChange={(e) => setRideForm((f) => ({ ...f, minutes: e.target.value }))}>
            {RIDE_MINUTES.map((n) => <option key={n} value={n}>{n} min</option>)}
          </select>
        </div>
        <div>
          <label>Starts every</label>
          <select value={rideForm.interval} onChange={(e) => setRideForm((f) => ({ ...f, interval: e.target.value }))}>
            {['PT5M', 'PT10M', 'PT15M', 'PT30M'].map((d) => <option key={d} value={d}>{human(d)}</option>)}
          </select>
        </div>
        <div>
          <label>Rig reset after</label>
          <select value={rideForm.rigAfter} onChange={(e) => setRideForm((f) => ({ ...f, rigAfter: e.target.value }))}>
            {['PT0S', 'PT5M', 'PT10M', 'PT15M'].map((d) => <option key={d} value={d}>{human(d)}</option>)}
          </select>
        </div>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button className="btn" disabled={!m.coaches.length} onClick={createCoachedRide}>Create coached ride</button>
        </div>
      </div>
      <p className="hint">Bookable at that Lounge only, because only its rigs qualify. Requires 1 × any coach at that Lounge (with the set-up and clear-down above) + 1 × any rig of the Lounge. The customer may pick a coach or leave it to the engine.</p>

      {steps.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <p className="desc">Last action, step by step:</p>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{steps.join('\n')}</pre>
        </div>
      )}
    </div>
  );
}

function CoachedRideRow({ p, loungeName, onSave, onDelete }) {
  const [minutes, setMinutes] = useState(String(secs(p.duration) / 60));
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { setMinutes(String(secs(p.duration) / 60)); }, [p.duration]);
  return (
    <tr>
      <td><strong>{p.name}</strong><div className="hint">{loungeName}</div></td>
      <td>1 coach + 1 rig, together</td>
      <td>
        <select value={minutes} onChange={(e) => setMinutes(e.target.value)}>
          {[...new Set([...RIDE_MINUTES, Number(minutes)])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} min</option>)}
        </select>
        <div className="hint">starts every {human(p.bookable_interval)}; rig reset {human(p.buffer_time_after)}</div>
      </td>
      <td>{p.enabled === false ? <span className="err">disabled</span> : <span className="ok">✔</span>}</td>
      <td><div className="btn-row" style={{ marginTop: 0 }}>
        <button className="btn secondary" disabled={Number(minutes) * 60 === secs(p.duration)} onClick={() => onSave({ duration: isoOf(Number(minutes) * 60), name: p.name.replace(/\d+ min/, `${minutes} min`) }, `Length ${minutes} min`)}>Save</button>
        <button className="btn secondary" onClick={() => onSave({ enabled: p.enabled === false }, p.enabled === false ? 'Enable' : 'Disable')}>{p.enabled === false ? 'Enable' : 'Disable'}</button>
        {confirm
          ? <><button className="btn danger" onClick={() => { setConfirm(false); onDelete(); }}>Confirm delete</button><button className="btn secondary" onClick={() => setConfirm(false)}>Cancel</button></>
          : <button className="btn secondary" onClick={() => setConfirm(true)}>Delete</button>}
      </div></td>
    </tr>
  );
}

// Weekdays on which the coach's hours go beyond the Lounge's (its rigs'): informational only — the
// coach is bookable there only while the Lounge is open anyway (a rig or a ride is always involved).
function beyondLounge(coachDays, loungeDays) {
  if (!coachDays || !loungeDays) return [];
  const out = [];
  for (const d of WEEKDAYS) {
    const c = coachDays[d];
    if (!c) continue;
    const l = loungeDays[d];
    if (!l || hm(c.from) < hm(l.from) || hm(c.to) > hm(l.to)) out.push(DAY_SHORT[d]);
  }
  return out;
}

// "The Lounge's hours" or "Own hours", with the weekly editor for own hours.
function HoursChoice({ form, setForm, name }) {
  return (
    <>
      <label className="opt" style={{ display: 'block' }}>Hours</label>
      <label style={{ display: 'block' }}><input type="radio" name={name} checked={form.mode === 'lounge'} onChange={() => setForm((f) => ({ ...f, mode: 'lounge' }))} /> the Lounge's hours — at each Lounge, its opening hours (its rigs'), kept in step</label>
      <label style={{ display: 'block' }}><input type="radio" name={name} checked={form.mode === 'own'} onChange={() => setForm((f) => ({ ...f, mode: 'own' }))} /> own hours — the same weekly hours at every Lounge the coach works at</label>
      {form.mode === 'own' && (
        <div className="btn-row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 12 }}>
          {WEEKDAYS.map((d) => {
            const v = form.own[d];
            const set = (patch) => setForm((f) => ({ ...f, own: { ...f.own, [d]: { ...f.own[d], ...patch } } }));
            return (
              <span key={d} style={{ whiteSpace: 'nowrap' }}>
                <label style={{ display: 'inline' }}><input type="checkbox" checked={v.on} onChange={(e) => set({ on: e.target.checked })} /> {DAY_SHORT[d]}</label>{' '}
                <input type="time" style={{ width: 92 }} value={v.from} disabled={!v.on} onChange={(e) => set({ from: e.target.value })} />–
                <input type="time" style={{ width: 92 }} value={v.to} disabled={!v.on} onChange={(e) => set({ to: e.target.value })} />
              </span>
            );
          })}
        </div>
      )}
    </>
  );
}
