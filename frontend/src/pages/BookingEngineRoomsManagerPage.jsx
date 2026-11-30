import { Fragment, useEffect, useMemo, useState } from 'react';

// Manage Rooms (BookingEngine) — added 2026-09-25, per explicit request ("Create a new tab in the
// simulator to manage the room and their attached other resources"). Revised the same day on
// feedback: no hire duration in the room set-up (the customer chooses it when booking), no rig
// assignment (every rig of the Lounge counts), and "2 rigs" means any 2 free rigs.
//
// THE ROOM MODEL (IDesign DI-7, `24` §4a, engine test db/12-event-rooms.sql). The engine has no
// "room" entity; a room is built from ordinary pieces, and this tab builds and maintains them:
//
//   Space            one capacity-1 fixture Resource per room (a floor, a bar, a briefing room).
//                    It is what stops the same room being hired twice at once.
//   Room group       a one-member Resource group holding just that space.
//   Spaces group     every space of the Lounge. The whole lounge requires all of them.
//   Rigs group       every rig of the Lounge, kept in step automatically: every fixture at the
//                    Lounge that is not a space. It exists only because the engine expresses
//                    "n of any rig" as a requirement on a group (DI-1, Q6); the user never manages it.
//   Hire Product     "Event - <room>", flexible: the customer picks the duration when booking
//                    (1 h – 12 h in 30-minute steps). Requires 1 × its room group + n × Rigs (any
//                    free rigs, the engine picks which), optionally other groups (e.g. 1 × Coaches).
//   Whole lounge     one flexible Product requiring every space plus every rig. The counts are kept
//                    in step by this tab until `count_all` ships (spec 027).
//
// ASSOCIATIONS. Until `count_all`, the engine only picks a group member for a requirement when
// that Resource is also associated with the Product (IDesign `06` PR3). The tab keeps every rig and
// every space associated with the Products that require them.
//
// Pieces the tab creates are tagged in `metadata.ngcp_role` (spaces | rigs | space | room |
// room_hire | whole_lounge | retired_hire, with `lounge_id`); resource groups have no Lounge of their
// own (`06` GR3). Pieces made elsewhere (db/12-event-rooms.sql) are recognised by shape.

// What the customer may choose when booking a room. The duration is sent with the booking and
// with `bookable-slots?duration=…`; the Product only bounds it. bookable_interval lets a hire start
// on any half hour (without it, slots follow each other back to back at the chosen duration).
const HIRE = { type: 'flexible', min_duration: 'PT1H', max_duration: 'PT12H', duration_step: 'PT30M', default_duration: 'PT2H', bookable_interval: 'PT30M' };
const needsDurationFix = (p) => !!p && (p.type !== 'flexible' || !p.bookable_interval);

function hireBody(name, metadata, buffers) {
  return {
    name, ...HIRE, scope: 'restricted',
    buffer_time_before: buffers?.before || 'PT0S', buffer_time_after: buffers?.after || 'PT0S', metadata,
  };
}

// Set-up before and clear-down after a hire (the Product's buffer_time_before / _after). The engine
// blocks the buffered span, so the room cannot be booked again until the clear-down is over, and
// the buffered span must fit in the opening hours. A requirement can override the Product's
// buffers (IDesign `06` PR4): when the buffers are for the room only, the rigs and other attached
// groups get an explicit 0 so they are free again as soon as the event ends.
const BUFFERS = ['PT0S', 'PT15M', 'PT30M', 'PT45M', 'PT1H', 'PT1H30M', 'PT2H'];
const isZero = (iso) => !iso || /^PT0+[SMH]?$/.test(iso);
function bufferLabel(iso) { return isZero(iso) ? 'none' : isoHours(iso); }
// The requirement body for a group the room takes besides its own space.
function attachedReqBody(product, count) {
  return meta(product).buffer_scope === 'room'
    ? { count, buffer_time_before: 'PT0S', buffer_time_after: 'PT0S' }
    : { count };
}
function describeBuffers(p) {
  if (!p || (isZero(p.buffer_time_before) && isZero(p.buffer_time_after))) return null;
  const who = meta(p).buffer_scope === 'room' ? 'room only' : 'room and everything it takes';
  return `set-up ${bufferLabel(p.buffer_time_before)}, clear-down ${bufferLabel(p.buffer_time_after)} (${who})`;
}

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
  return `${result?.status ?? '?'}: ${JSON.stringify(result?.data ?? '').slice(0, 220)}`;
}
function meta(x) {
  return (x && typeof x.metadata === 'object' && x.metadata) || {};
}
function isoHours(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(iso || '');
  if (!m) return iso || '—';
  const h = Number(m[1] || 0), mi = Number(m[2] || 0);
  if (!h) return `${mi} min`;
  return mi ? `${h} h ${mi} min` : `${h} h`;
}
function describeDuration(p) {
  if (!p) return '—';
  if (p.type === 'flexible') return `customer chooses ${isoHours(p.min_duration)}–${isoHours(p.max_duration)}${p.bookable_interval ? `, starts every ${isoHours(p.bookable_interval)}` : ''}`;
  if (p.type === 'fixed') return `fixed ${isoHours(p.duration)}`;
  return p.type;
}

export default function BookingEngineRoomsManagerPage({ engineCallCtx, engineConfigured }) {
  const [lounges, setLounges] = useState([]);
  const [loungeId, setLoungeId] = useState('');
  const [resources, setResources] = useState([]);
  const [groups, setGroups] = useState([]);
  const [members, setMembers] = useState({});          // groupId -> Resource[]
  const [products, setProducts] = useState([]);
  const [requirements, setRequirements] = useState({}); // productId -> Requirement[]
  const [rotas, setRotas] = useState({});               // space resource id -> RecurringSchedule[]
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [steps, setSteps] = useState([]);              // log of the last multi-step action

  const [createForm, setCreateForm] = useState({ name: '', rigs: '0', addToWhole: true, copyHours: true, before: 'PT0S', after: 'PT0S', bufferAll: true });
  const [openRoom, setOpenRoom] = useState(null);      // space resource id
  const [attachForm, setAttachForm] = useState({ groupId: '', count: '1' });
  const [renameForm, setRenameForm] = useState({ name: '', rigs: '0', before: 'PT0S', after: 'PT0S', bufferAll: true });
  const [confirmDelete, setConfirmDelete] = useState(null);

  // ---------------------------------------------------------------- loading
  async function loadLounges() {
    const r = await engineCallCtx('GET', '/lounges?per_page=500');
    const list = unwrapList(r) || [];
    setLounges(list);
    if (!loungeId && list.length) setLoungeId(list[0].id);
  }

  async function loadAll(keepStatus) {
    if (!engineConfigured) return;
    setLoading(true);
    if (!keepStatus) setStatus({ text: 'Loading Resources, groups and Products…', cls: '' });
    const [rRes, rGrp, rProd] = await Promise.all([
      engineCallCtx('GET', '/resources?per_page=500'),
      engineCallCtx('GET', '/resource-groups?per_page=500'),
      engineCallCtx('GET', '/products?per_page=500'),
    ]);
    const res = unwrapList(rRes), grp = unwrapList(rGrp), prod = unwrapList(rProd);
    if (!res || !grp || !prod) {
      setStatus({ text: `Could not load (${[rRes, rGrp, rProd].find((x) => !x?.ok)?.status}) — see Activity log.`, cls: 'err' });
      setLoading(false);
      return;
    }
    const memberPairs = await Promise.all(grp.map(async (g) => {
      const r = await engineCallCtx('GET', `/resource-groups/${g.id}/resources?per_page=500`);
      return [g.id, unwrapList(r) || []];
    }));
    const reqPairs = await Promise.all(prod.map(async (p) => {
      const r = await engineCallCtx('GET', `/products/${p.id}/requirements?per_page=500`);
      return [p.id, unwrapList(r) || []];
    }));
    // Opening hours of every fixture (spaces and rigs): one with no rota is never available, so a
    // room built on that space — or the whole lounge, which needs every rig — can never be hired
    // (IDesign `23` §8: "No rota means no availability — silently").
    const fixtureIds = res.filter((r) => r.kind === 'fixture').map((r) => r.id);
    const rotaPairs = await Promise.all(fixtureIds.map(async (rid) => {
      const r = await engineCallCtx('GET', `/resources/${rid}/recurring-schedules?per_page=500`);
      return [rid, unwrapList(r) || []];
    }));
    setRotas(Object.fromEntries(rotaPairs));
    setResources(res);
    setGroups(grp);
    setProducts(prod);
    setMembers(Object.fromEntries(memberPairs));
    setRequirements(Object.fromEntries(reqPairs));
    if (!keepStatus) setStatus({ text: '', cls: '' });
    setLoading(false);
  }

  useEffect(() => {
    if (!engineConfigured) return;
    loadLounges();
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

  // ---------------------------------------------------------------- derived model for one Lounge
  const lounge = lounges.find((l) => l.id === loungeId);
  const model = useMemo(() => {
    if (!loungeId) return null;
    const atLounge = (r) => r && (r.home_lounge_id === loungeId || (r.lounge_ids || []).includes(loungeId));
    const resById = Object.fromEntries(resources.map((r) => [r.id, r]));
    const membersOf = (gid) => (members[gid] || []).map((m) => resById[m.id] || m);

    const findGroup = (role, namePrefix) => {
      const tagged = groups.find((g) => meta(g).ngcp_role === role && meta(g).lounge_id === loungeId);
      if (tagged) return { group: tagged, tagged: true };
      const byShape = groups.find((g) => {
        if (!g.name?.toLowerCase().startsWith(namePrefix)) return false;
        const m = membersOf(g.id);
        return m.length > 0 && m.every(atLounge);
      });
      return byShape ? { group: byShape, tagged: false } : { group: null, tagged: false };
    };

    const spaces = findGroup('spaces', 'spaces');
    const rigsG = findGroup('rigs', 'rigs');

    // Spaces: members of the Spaces group, plus spaces this tab created (tagged) at the Lounge.
    const spaceMap = new Map();
    if (spaces.group) for (const r of membersOf(spaces.group.id)) spaceMap.set(r.id, r);
    for (const r of resources) if (atLounge(r) && meta(r).ngcp_role === 'space') spaceMap.set(r.id, r);
    const spaceList = [...spaceMap.values()];
    const spaceIds = new Set(spaceMap.keys());

    // Rigs: every fixture at the Lounge that is not a space. Nobody assigns them.
    const rigs = resources.filter((r) => atLounge(r) && r.kind === 'fixture' && !spaceIds.has(r.id));
    const rigIds = new Set(rigs.map((r) => r.id));
    const inRigsGroup = rigsG.group ? membersOf(rigsG.group.id) : [];
    const inRigsIds = new Set(inRigsGroup.map((r) => r.id));
    const rigsMissing = rigs.filter((r) => !inRigsIds.has(r.id));
    const rigsExtra = inRigsGroup.filter((r) => !rigIds.has(r.id));

    const reqsOf = (pid) => requirements[pid] || [];
    const live = (p) => meta(p).ngcp_role !== 'retired_hire';
    const productsRequiring = (gid) => products.filter((p) => live(p) && reqsOf(p.id).some((q) => q.resource_group_id === gid));

    const wholeTagged = products.find((p) => live(p) && meta(p).ngcp_role === 'whole_lounge' && meta(p).lounge_id === loungeId);
    const whole = wholeTagged || (spaces.group ? productsRequiring(spaces.group.id)[0] : null) || null;

    const rooms = spaceList.map((space) => {
      const roomGroup =
        groups.find((g) => meta(g).ngcp_role === 'room' && meta(g).space_resource_id === space.id) ||
        groups.find((g) => {
          if (spaces.group && g.id === spaces.group.id) return false;
          const m = members[g.id] || [];
          return m.length === 1 && m[0].id === space.id;
        }) || null;
      const hire = roomGroup ? productsRequiring(roomGroup.id).filter((p) => !whole || p.id !== whole.id) : [];
      return { space, roomGroup, hire };
    });
    const roomGroupIds = new Set(rooms.map((r) => r.roomGroup?.id).filter(Boolean));

    const wholeReqs = whole ? reqsOf(whole.id) : [];
    const wholeSpacesReq = spaces.group ? wholeReqs.find((q) => q.resource_group_id === spaces.group.id) : null;
    const wholeRigsReq = rigsG.group ? wholeReqs.find((q) => q.resource_group_id === rigsG.group.id) : null;
    const wholeDrift = !!whole && ((wholeSpacesReq?.count ?? 0) !== spaceList.length || (wholeRigsReq?.count ?? 0) !== rigs.length);

    const needsUpkeep =
      (spaceList.length > 0 && (!spaces.group || !spaces.tagged || spaceList.some((s) => !(members[spaces.group.id] || []).some((m) => m.id === s.id)))) ||
      (rigs.length > 0 && (!rigsG.group || !rigsG.tagged)) ||
      rigsMissing.length > 0 || rigsExtra.length > 0 || wholeDrift;

    return {
      spaces, rigsG, spaceList, rigs, rigsMissing, rigsExtra, rooms, roomGroupIds, whole,
      wholeSpacesReq, wholeRigsReq, wholeDrift, needsUpkeep, membersOf, reqsOf, productsRequiring,
    };
  }, [loungeId, resources, groups, members, products, requirements]);

  // ---------------------------------------------------------------- helpers
  function log(line) { setSteps((s) => [...s, line]); }
  async function call(method, path, body, label) {
    const r = await engineCallCtx(method, path, body);
    log(`${r.ok ? '✔' : '✘'} ${label}${r.ok ? '' : ` — ${errText(r)}`}`);
    return r;
  }
  async function freshReqs(productId) {
    return unwrapList(await engineCallCtx('GET', `/products/${productId}/requirements?per_page=500`)) || [];
  }

  // Who should be associated with a Product for a requirement on this group. The Rigs group means
  // every rig of the Lounge (even before the group itself caught up); ctx.extra carries Resources
  // created during the current action, which the loaded model does not know yet.
  function wantedMembers(groupId, ctx) {
    const base = groupId === ctx?.rigsGroupId ? model.rigs.map((r) => r.id)
      : groupId === ctx?.spacesGroupId ? model.spaceList.map((r) => r.id)
        : model.membersOf(groupId).map((r) => r.id);
    return [...base, ...((ctx?.extra || {})[groupId] || [])];
  }

  // Every member of every group the Product requires must be associated with it (PR3).
  async function syncAssociations(productId, reqs, ctx, quiet) {
    const assoc = unwrapList(await engineCallCtx('GET', `/products/${productId}/resources?per_page=500`)) || [];
    const have = new Set(assoc.map((r) => r.id));
    const want = new Set();
    for (const q of reqs) for (const id of wantedMembers(q.resource_group_id, ctx)) want.add(id);
    let added = 0, failed = 0;
    for (const rid of want) {
      if (have.has(rid)) continue;
      const r = await engineCallCtx('PUT', `/resources/${rid}/products/${productId}`);
      if (r.ok) added += 1; else { failed += 1; log(`✘ associate ${rid.slice(0, 8)}… — ${errText(r)}`); }
    }
    if (!quiet || added || failed) log(`${failed ? '⚠' : '✔'} associations: ${added} added${failed ? `, ${failed} failed` : ''}, ${want.size} required`);
  }

  // Keep the Lounge's plumbing in step, before any change: the Spaces and Rigs groups exist and are
  // tagged, every space is in Spaces, every rig (and only rigs) is in Rigs, new rigs are associated
  // with the Products that take rigs, and the whole lounge requires every space and every rig.
  // extraSpaces: spaces about to be added (+1) or removed (-1) by the calling action.
  async function upkeep({ extraSpaces = 0 } = {}) {
    const { spaces, rigsG, spaceList, rigs, rigsMissing, rigsExtra, whole } = model;
    const ctx = { spacesGroupId: spaces.group?.id, rigsGroupId: rigsG.group?.id, extra: {} };
    const tagMeta = (g, role) => ({ metadata: { ...meta(g), ngcp_role: role, lounge_id: loungeId } });

    if (!spaces.group) {
      const g = unwrapOne(await call('POST', '/resource-groups', { name: `Spaces - ${lounge?.name}`, metadata: { ngcp_role: 'spaces', lounge_id: loungeId } }, `create group "Spaces - ${lounge?.name}"`));
      if (!g) throw new Error('the Spaces group could not be created');
      ctx.spacesGroupId = g.id;
    } else if (!spaces.tagged) {
      await call('PATCH', `/resource-groups/${spaces.group.id}`, tagMeta(spaces.group, 'spaces'), `use "${spaces.group.name}" as this Lounge's Spaces group`);
    }
    const inSpaces = new Set((members[ctx.spacesGroupId] || []).map((m) => m.id));
    for (const s of spaceList) if (!inSpaces.has(s.id)) await call('PUT', `/resources/${s.id}/groups/${ctx.spacesGroupId}`, undefined, `put "${s.name}" in the Spaces group`);

    let rigsChanged = false;
    if (rigs.length > 0) {
      if (!rigsG.group) {
        const g = unwrapOne(await call('POST', '/resource-groups', { name: `Rigs - ${lounge?.name}`, metadata: { ngcp_role: 'rigs', lounge_id: loungeId } }, `create group "Rigs - ${lounge?.name}"`));
        if (!g) throw new Error('the Rigs group could not be created');
        ctx.rigsGroupId = g.id;
      } else if (!rigsG.tagged) {
        await call('PATCH', `/resource-groups/${rigsG.group.id}`, tagMeta(rigsG.group, 'rigs'), `use "${rigsG.group.name}" as this Lounge's Rigs group`);
      }
      const missing = rigsG.group ? rigsMissing : rigs;
      let ok = 0;
      for (const r of missing) { const x = await engineCallCtx('PUT', `/resources/${r.id}/groups/${ctx.rigsGroupId}`); if (x.ok) ok += 1; else log(`✘ add "${r.name}" to Rigs — ${errText(x)}`); }
      if (missing.length) { log(`✔ ${ok}/${missing.length} rig(s) added to the Rigs group`); rigsChanged = true; }
    }
    if (ctx.rigsGroupId) for (const r of rigsExtra) {
      await call('DELETE', `/resources/${r.id}/groups/${ctx.rigsGroupId}`, undefined, `take "${r.name}" out of the Rigs group (not a rig of this Lounge)`);
      rigsChanged = true;
    }
    if (rigsChanged && ctx.rigsGroupId) {
      for (const p of model.productsRequiring(ctx.rigsGroupId)) if (!whole || p.id !== whole.id) await syncAssociations(p.id, model.reqsOf(p.id), ctx, true);
    }

    if (whole) {
      const nSpaces = spaceList.length + extraSpaces;
      const curSpaces = model.wholeSpacesReq?.count ?? 0;
      const curRigs = model.wholeRigsReq?.count ?? 0;
      if (nSpaces > 0 && nSpaces !== curSpaces) await call('PUT', `/products/${whole.id}/requirements/${ctx.spacesGroupId}`, { count: nSpaces }, `whole lounge: ${nSpaces} × every space`);
      if (nSpaces <= 0 && model.wholeSpacesReq) await call('DELETE', `/products/${whole.id}/requirements/${ctx.spacesGroupId}`, undefined, 'whole lounge: no spaces left');
      if (rigs.length > 0 && rigs.length !== curRigs) await call('PUT', `/products/${whole.id}/requirements/${ctx.rigsGroupId}`, { count: rigs.length }, `whole lounge: ${rigs.length} × every rig`);
      if (rigs.length === 0 && model.wholeRigsReq) await call('DELETE', `/products/${whole.id}/requirements/${model.rigsG.group.id}`, undefined, 'whole lounge: no rigs left');
      if (rigsChanged || nSpaces !== curSpaces || rigs.length !== curRigs) await syncAssociations(whole.id, await freshReqs(whole.id), ctx, true);
    }
    return ctx;
  }

  // Give a space the same opening hours as a rig of the Lounge: every rota the rig has at this
  // Lounge, with its blocks. Adjust later in "Manage Resource Schedule (BookingEngine)".
  async function copyHoursFromRig(spaceId) {
    const rig = model.rigs.find((r) => hasHours(r.id)) || model.rigs[0];
    if (!rig) { log('⚠ no rig to copy opening hours from — set the space\'s schedule in "Manage Resource Schedule"'); return; }
    const schedules = (unwrapList(await engineCallCtx('GET', `/resources/${rig.id}/recurring-schedules?per_page=500`)) || [])
      .filter((sch) => sch.lounge_id === loungeId);
    if (!schedules.length) { log(`⚠ ${rig.name} has no opening hours at this Lounge to copy`); return; }
    for (const sch of schedules) {
      const body = { lounge_id: loungeId, start_date: sch.start_date };
      if (sch.end_date) body.end_date = sch.end_date;
      if (sch.interval) body.interval = sch.interval;
      const created = unwrapOne(await call('POST', `/resources/${spaceId}/recurring-schedules`, body, `opening hours from ${rig.name} (from ${sch.start_date})`));
      if (!created) continue;
      const blocks = unwrapList(await engineCallCtx('GET', `/resources/${rig.id}/recurring-schedules/${sch.id}/schedule-blocks?per_page=500`)) || [];
      let ok = 0;
      for (const bl of blocks) {
        const r = await engineCallCtx('POST', `/resources/${spaceId}/recurring-schedules/${created.id}/schedule-blocks`, { weekday: bl.weekday, start_time: bl.start_time, end_time: bl.end_time });
        if (r.ok) ok += 1; else log(`✘ block ${bl.weekday} ${bl.start_time}-${bl.end_time} — ${errText(r)}`);
      }
      log(`${ok === blocks.length ? '✔' : '⚠'} ${ok}/${blocks.length} opening-hour blocks copied`);
    }
  }

  async function run(label, fn) {
    setSteps([]);
    setStatus({ text: `${label}…`, cls: '' });
    let outcome;
    try {
      await fn();
      outcome = { text: `✔ ${label} — done. See the steps below.`, cls: 'ok' };
    } catch (e) {
      outcome = { text: `✘ ${label}: ${e.message}`, cls: 'err' };
    }
    await loadAll(true);
    setStatus(outcome);
  }

  // ---------------------------------------------------------------- whole lounge
  async function createWhole() {
    await run('Create the whole-lounge Product', async () => {
      const ctx = await upkeep();
      const product = unwrapOne(await call('POST', '/products',
        hireBody(`Event - whole lounge (${lounge?.name})`, { ngcp_role: 'whole_lounge', lounge_id: loungeId }), 'create the whole-lounge Product'));
      if (!product) throw new Error('the Product could not be created');
      await call('PUT', `/products/${product.id}/lounges/${loungeId}`, undefined, `entitle ${lounge?.name}`);
      if (model.spaceList.length) await call('PUT', `/products/${product.id}/requirements/${ctx.spacesGroupId}`, { count: model.spaceList.length }, `require every space (${model.spaceList.length})`);
      if (model.rigs.length) await call('PUT', `/products/${product.id}/requirements/${ctx.rigsGroupId}`, { count: model.rigs.length }, `require every rig (${model.rigs.length})`);
      await syncAssociations(product.id, await freshReqs(product.id), ctx);
    });
  }

  // ---------------------------------------------------------------- create a room
  async function createRoom() {
    const name = createForm.name.trim();
    const rigCount = Math.max(0, Math.trunc(Number(createForm.rigs) || 0));
    if (!name) { setStatus({ text: 'Room name is required.', cls: 'err' }); return; }
    if (rigCount > model.rigs.length) { setStatus({ text: `${lounge?.name} has ${model.rigs.length} rig(s); a room taking ${rigCount} could never be hired.`, cls: 'err' }); return; }
    const addToWhole = createForm.addToWhole && !!model.whole;

    await run(`Create room "${name}"`, async () => {
      const ctx = await upkeep({ extraSpaces: addToWhole ? 1 : 0 });
      const space = unwrapOne(await call('POST', '/resources', {
        name: `${name} (space)`, kind: 'fixture', home_lounge_id: loungeId, lounge_ids: [loungeId],
        max_simultaneous_bookings: 1, enabled: true, metadata: { ngcp_role: 'space' },
      }, `create space Resource "${name} (space)"`));
      if (!space) throw new Error('the space Resource could not be created');

      const roomGroup = unwrapOne(await call('POST', '/resource-groups', {
        name, metadata: { ngcp_role: 'room', lounge_id: loungeId, space_resource_id: space.id },
      }, `create room group "${name}"`));
      if (!roomGroup) throw new Error('the room group could not be created');
      await call('PUT', `/resources/${space.id}/groups/${roomGroup.id}`, undefined, `put the space in "${name}"`);
      await call('PUT', `/resources/${space.id}/groups/${ctx.spacesGroupId}`, undefined, 'put the space in the Spaces group');
      if (createForm.copyHours) await copyHoursFromRig(space.id);

      const product = unwrapOne(await call('POST', '/products',
        hireBody(`Event - ${name}`, { ngcp_role: 'room_hire', lounge_id: loungeId, room_group_id: roomGroup.id, buffer_scope: createForm.bufferAll ? 'all' : 'room' },
          { before: createForm.before, after: createForm.after }),
        `create hire Product "Event - ${name}" (customer chooses 1–12 h)`));
      if (!product) throw new Error('the hire Product could not be created');
      await call('PUT', `/products/${product.id}/lounges/${loungeId}`, undefined, `entitle ${lounge?.name}`);
      await call('PUT', `/products/${product.id}/requirements/${roomGroup.id}`, { count: 1 }, `require 1 × ${name}`);
      if (rigCount > 0) await call('PUT', `/products/${product.id}/requirements/${ctx.rigsGroupId}`, attachedReqBody(product, rigCount), `require ${rigCount} × any rig`);
      ctx.extra = { [roomGroup.id]: [space.id], [ctx.spacesGroupId]: [space.id] };
      await syncAssociations(product.id, await freshReqs(product.id), ctx);

      if (addToWhole) await call('PUT', `/resources/${space.id}/products/${model.whole.id}`, undefined, 'associate the space with the whole lounge');
      setCreateForm((f) => ({ ...f, name: '', rigs: '0' }));
    });
  }

  // ---------------------------------------------------------------- edit a room
  function rigReq(room) {
    const p = room.hire[0];
    return p && model.rigsG.group ? model.reqsOf(p.id).find((q) => q.resource_group_id === model.rigsG.group.id) : null;
  }
  function otherAttachments(room) {
    const p = room.hire[0];
    if (!p) return [];
    return model.reqsOf(p.id).filter((q) => q.resource_group_id !== room.roomGroup?.id && q.resource_group_id !== model.rigsG.group?.id);
  }

  function openEditor(room) {
    setOpenRoom((prev) => (prev === room.space.id ? null : room.space.id));
    const hp = room.hire[0];
    setRenameForm({
      name: room.roomGroup?.name || room.space.name.replace(/ \(space\)$/, ''), rigs: String(rigReq(room)?.count ?? 0),
      before: hp?.buffer_time_before || 'PT0S', after: hp?.buffer_time_after || 'PT0S', bufferAll: meta(hp).buffer_scope !== 'room',
    });
    setAttachForm({ groupId: '', count: '1' });
  }

  async function renameRoom(room) {
    const name = renameForm.name.trim();
    if (!name) { setStatus({ text: 'Room name is required.', cls: 'err' }); return; }
    await run(`Rename room to "${name}"`, async () => {
      await call('PATCH', `/resources/${room.space.id}`, { name: `${name} (space)` }, 'rename the space');
      if (room.roomGroup) await call('PATCH', `/resource-groups/${room.roomGroup.id}`, { name }, 'rename the room group');
      for (const p of room.hire) await call('PATCH', `/products/${p.id}`, { name: `Event - ${name}` }, `rename "${p.name}"`);
    });
  }

  async function setRigs(room, count) {
    const p = room.hire[0];
    const n = Math.max(0, Math.trunc(Number(count) || 0));
    if (n > model.rigs.length) { setStatus({ text: `${lounge?.name} has ${model.rigs.length} rig(s).`, cls: 'err' }); return; }
    await run(n ? `Take any ${n} rig(s)` : 'No rigs', async () => {
      const ctx = await upkeep();
      if (n === 0) {
        if (ctx.rigsGroupId && rigReq(room)) await call('DELETE', `/products/${p.id}/requirements/${ctx.rigsGroupId}`, undefined, `${p.name}: no rigs`);
        return;
      }
      await call('PUT', `/products/${p.id}/requirements/${ctx.rigsGroupId}`, attachedReqBody(p, n), `${p.name}: ${n} × any rig`);
      await syncAssociations(p.id, await freshReqs(p.id), ctx, true);
    });
  }

  async function setRequirement(product, groupId, count, label) {
    const n = Math.trunc(Number(count));
    if (!(n >= 1)) { setStatus({ text: 'A count must be 1 or more; use Remove to detach.', cls: 'err' }); return; }
    await run(label, async () => {
      const ctx = await upkeep();
      await call('PUT', `/products/${product.id}/requirements/${groupId}`, attachedReqBody(product, n), `${product.name}: ${n} × ${groups.find((g) => g.id === groupId)?.name}`);
      await syncAssociations(product.id, await freshReqs(product.id), ctx, true);
    });
  }

  async function removeRequirement(product, groupId) {
    await run('Detach', async () => {
      await call('DELETE', `/products/${product.id}/requirements/${groupId}`, undefined, `${product.name}: detach ${groups.find((g) => g.id === groupId)?.name}`);
    });
  }

  async function saveBuffers(room) {
    const p = room.hire[0];
    const { before, after, bufferAll } = renameForm;
    const scope = bufferAll ? 'all' : 'room';
    await run('Save set-up and clear-down', async () => {
      await call('PATCH', `/products/${p.id}`, { buffer_time_before: before, buffer_time_after: after, metadata: { ...meta(p), buffer_scope: scope } },
        `${p.name}: set-up ${bufferLabel(before)}, clear-down ${bufferLabel(after)}`);
      // Re-write every attached requirement so its override matches the scope: an explicit 0 for
      // "room only", none (inherit the Product's buffers) otherwise.
      const scoped = { ...p, metadata: { ...meta(p), buffer_scope: scope } };
      for (const q of model.reqsOf(p.id)) {
        if (q.resource_group_id === room.roomGroup?.id) continue;
        await call('PUT', `/products/${p.id}/requirements/${q.resource_group_id}`, attachedReqBody(scoped, q.count),
          `${q.resource_group_id === model.rigsG.group?.id ? 'rigs' : q.resource_group_name}: ${bufferAll ? 'held during set-up and clear-down' : 'free during set-up and clear-down'}`);
      }
    });
  }

  async function toggleRoomEnabled(room, enabled) {
    await run(enabled ? 'Enable room' : 'Disable room', async () => {
      for (const p of room.hire) await call('PATCH', `/products/${p.id}`, { enabled }, `${enabled ? 'enable' : 'disable'} "${p.name}"`);
    });
  }

  // A Product's type is immutable in the engine, so a fixed-duration Product (created by an older
  // version of this tab, or by db/12) is replaced by a flexible copy with the same requirements,
  // entitlement and associations. The old one is deleted, or retired if it has bookings.
  async function makeDurationFlexible(product) {
    if (product.type === 'flexible') {
      await run(`Let "${product.name}" start on any half hour`, async () => {
        await call('PATCH', `/products/${product.id}`, { bookable_interval: HIRE.bookable_interval }, `${product.name}: starts every 30 min`);
      });
      return;
    }
    await run(`Let the customer choose the duration of "${product.name}"`, async () => {
      const ctx = await upkeep();
      const reqs = model.reqsOf(product.id);
      const m = meta(product);
      const copy = unwrapOne(await call('POST', '/products', {
        ...hireBody(product.name, { ...m, lounge_id: m.lounge_id || loungeId }, { before: product.buffer_time_before, after: product.buffer_time_after }),
        enabled: product.enabled !== false,
      }, `create flexible "${product.name}"`));
      if (!copy) throw new Error('the flexible Product could not be created');
      await call('PUT', `/products/${copy.id}/lounges/${loungeId}`, undefined, `entitle ${lounge?.name}`);
      for (const q of reqs) {
        const body = { count: q.count };
        if (q.buffer_time_before) body.buffer_time_before = q.buffer_time_before;
        if (q.buffer_time_after) body.buffer_time_after = q.buffer_time_after;
        await call('PUT', `/products/${copy.id}/requirements/${q.resource_group_id}`, body, `require ${q.count} × ${q.resource_group_name}`);
      }
      const old = unwrapList(await engineCallCtx('GET', `/products/${product.id}/resources?per_page=500`)) || [];
      for (const r of old) await engineCallCtx('PUT', `/resources/${r.id}/products/${copy.id}`);
      log(`✔ ${old.length} association(s) copied`);
      await syncAssociations(copy.id, await freshReqs(copy.id), ctx, true);
      const del = await call('DELETE', `/products/${product.id}`, undefined, `delete the fixed "${product.name}"`);
      if (!del.ok) {
        await call('PATCH', `/products/${product.id}`, { enabled: false, name: `${product.name} (fixed, retired)`, metadata: { ...m, ngcp_role: 'retired_hire' } },
          'it has bookings: disable and retire it instead (its bookings stay valid)');
      }
    });
  }

  async function deleteRoom(room) {
    setConfirmDelete(null);
    await run(`Delete room "${room.roomGroup?.name || room.space.name}"`, async () => {
      for (const p of room.hire) {
        const r = await call('DELETE', `/products/${p.id}`, undefined, `delete "${p.name}"`);
        if (!r.ok) throw new Error(`"${p.name}" has bookings — disable the room instead, or cancel them first`);
      }
      const { spaces, whole } = model;
      if (whole && spaces.group) {
        const n = model.spaceList.length - 1;
        if (n > 0) await call('PUT', `/products/${whole.id}/requirements/${spaces.group.id}`, { count: n }, `whole lounge: ${n} × every space`);
        else await call('DELETE', `/products/${whole.id}/requirements/${spaces.group.id}`, undefined, 'whole lounge: no spaces left');
      }
      if (spaces.group) await call('DELETE', `/resources/${room.space.id}/groups/${spaces.group.id}`, undefined, 'take the space out of the Spaces group');
      if (room.roomGroup) await call('DELETE', `/resource-groups/${room.roomGroup.id}`, undefined, `delete group "${room.roomGroup.name}"`);
      const r = await call('DELETE', `/resources/${room.space.id}`, undefined, `delete the space "${room.space.name}"`);
      if (!r.ok) throw new Error('the space Resource is still referenced (bookings on the whole-lounge Product?) — disable it instead');
    });
  }

  // ---------------------------------------------------------------- render helpers
  function describeAttachments(room) {
    if (!room.hire.length) return <span className="hint">no hire Product</span>;
    const parts = [];
    const rq = rigReq(room);
    if (rq) parts.push(`${rq.count} × any rig`);
    for (const q of otherAttachments(room)) parts.push(`${q.count} × ${q.resource_group_name || groups.find((g) => g.id === q.resource_group_id)?.name}`);
    return parts.length ? parts.join(', ') : <span>space only (no rigs)</span>;
  }
  function warningsOf(room) {
    const w = [];
    const p = room.hire[0];
    if (!room.roomGroup) w.push('no room group');
    if (!p) w.push('no hire Product');
    if (p && p.type !== 'flexible') w.push('fixed duration — the customer cannot choose');
    else if (p && !p.bookable_interval) w.push(`starts only every ${isoHours(p.default_duration)}`);
    const rq = rigReq(room);
    if (rq && rq.count > model.rigs.length) w.push(`takes ${rq.count} rigs but the Lounge has ${model.rigs.length}`);
    for (const q of otherAttachments(room)) {
      const n = model.membersOf(q.resource_group_id).length;
      if (q.count > n) w.push(`needs ${q.count} but ${q.resource_group_name} has ${n}`);
    }
    if (!hasHours(room.space.id)) w.push('space has no opening hours — never available');
    if (room.space.enabled === false) w.push('space disabled');
    if (room.hire.length && room.hire.every((x) => x.enabled === false)) w.push('disabled');
    return w;
  }

  // ---------------------------------------------------------------- render
  if (!engineConfigured) {
    return (
      <div className="card">
        <h2>Rooms — manage (BookingEngine)</h2>
        <p className="desc">Configure the BookingEngine connection (see "Connection settings" at the top of the page) to manage rooms.</p>
      </div>
    );
  }

  const m = model;
  const hasHours = (rid) => (rotas[rid] || []).some((sch) => !sch.lounge_id || sch.lounge_id === loungeId);
  const rigsWithoutHours = m ? m.rigs.filter((r) => !hasHours(r.id)) : [];
  const attachable = m ? groups.filter((g) => g.id !== m.spaces.group?.id && g.id !== m.rigsG.group?.id && !m.roomGroupIds.has(g.id) && meta(g).ngcp_role !== 'room') : [];

  return (
    <div className="card">
      <h2>Rooms — manage (BookingEngine)</h2>
      <p className="desc">
        A <strong>room</strong> is hired as an event: its <strong>space</strong> (a floor, a bar, a briefing room — so the
        room cannot be hired twice at once) plus a number of <strong>rigs</strong>. "2 rigs" means <em>any</em> 2 free rigs
        of the Lounge: the engine picks which ones, and seating is settled on site. The <strong>customer chooses the
        duration</strong> when booking (1 h to 12 h in 30-minute steps, starting on any half hour). The <strong>whole lounge</strong> is every space
        plus every rig. The tab builds and maintains the engine pieces behind this for you (IDesign DI-7, `24` §4a).
      </p>

      <div className="row">
        <div>
          <label>Lounge</label>
          <select value={loungeId} onChange={(e) => { setLoungeId(e.target.value); setOpenRoom(null); setSteps([]); }}>
            <option value="">— pick a Lounge —</option>
            {lounges.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
          <button className="btn secondary" onClick={() => loadAll()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
          <span className={`status-line ${status.cls}`}>{status.text}</span>
        </div>
      </div>

      {m && (
        <>
          <p className="hint" style={{ marginTop: 8 }}>
            {m.rigs.length} rig(s) at {lounge?.name} — every fixture here that is not a space · {m.spaceList.length} space(s)
          </p>
          {m.needsUpkeep && (
            <div className="btn-row" style={{ marginTop: 4 }}>
              <span className="err">⚠ The engine's view of this Lounge is behind (new rigs, or counts that changed).</span>
              <button className="btn secondary" onClick={() => run('Bring up to date', async () => { await upkeep(); })}>Bring up to date</button>
            </div>
          )}

          {/* ------------------------------------------------ Rooms */}
          <h3 style={{ marginTop: 16 }}>Rooms at {lounge?.name}</h3>
          {m.rooms.length === 0 ? (
            <p className="desc">No rooms yet — create one below.</p>
          ) : (
            <table className="summary-table">
              <thead><tr><th>Room</th><th>Takes</th><th>Duration</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {m.rooms.map((room) => {
                  const w = warningsOf(room);
                  const p = room.hire[0];
                  const isOpen = openRoom === room.space.id;
                  return (
                    <Fragment key={room.space.id}>
                      <tr>
                        <td><strong>{room.roomGroup?.name || room.space.name}</strong><div className="hint">{p ? p.name : room.space.name}</div></td>
                        <td>{describeAttachments(room)}</td>
                        <td>{describeDuration(p)}{describeBuffers(p) && <div className="hint">{describeBuffers(p)}</div>}</td>
                        <td>{w.length ? <span className="err">⚠ {w.join('; ')}</span> : <span className="ok">✔</span>}</td>
                        <td><div className="btn-row">
                          <button className="btn secondary" onClick={() => openEditor(room)}>{isOpen ? 'Close' : 'Edit'}</button>
                          {confirmDelete === room.space.id ? (
                            <>
                              <button className="btn danger" onClick={() => deleteRoom(room)}>Confirm delete</button>
                              <button className="btn secondary" onClick={() => setConfirmDelete(null)}>Cancel</button>
                            </>
                          ) : (
                            <button className="btn secondary" onClick={() => setConfirmDelete(room.space.id)}>Delete</button>
                          )}
                        </div></td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={5}>
                            <div className="row">
                              <div>
                                <label>Room name</label>
                                <input type="text" maxLength={80} value={renameForm.name} onChange={(e) => setRenameForm((f) => ({ ...f, name: e.target.value }))} />
                              </div>
                              <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                                <button className="btn" onClick={() => renameRoom(room)}>Rename</button>
                              </div>
                              {p && (
                                <>
                                  <div>
                                    <label>Rigs (any free)</label>
                                    <input type="number" min={0} max={m.rigs.length} style={{ width: 90 }} value={renameForm.rigs} onChange={(e) => setRenameForm((f) => ({ ...f, rigs: e.target.value }))} />
                                  </div>
                                  <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                                    <button className="btn" disabled={String(rigReq(room)?.count ?? 0) === renameForm.rigs} onClick={() => setRigs(room, renameForm.rigs)}>Save rigs</button>
                                  </div>
                                </>
                              )}
                            </div>
                            {p && (
                              <div className="row" style={{ marginTop: 8 }}>
                                <BufferFields form={renameForm} setForm={setRenameForm} />
                                <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                                  <button className="btn"
                                    disabled={renameForm.before === (p.buffer_time_before || 'PT0S') && renameForm.after === (p.buffer_time_after || 'PT0S') && renameForm.bufferAll === (meta(p).buffer_scope !== 'room')}
                                    onClick={() => saveBuffers(room)}>Save set-up and clear-down</button>
                                </div>
                              </div>
                            )}
                            <div className="btn-row" style={{ marginTop: 8 }}>
                              {needsDurationFix(p) && <button className="btn" onClick={() => makeDurationFlexible(p)}>{p.type === 'flexible' ? 'Allow starts every 30 min' : 'Let the customer choose the duration'}</button>}
                              {!hasHours(room.space.id) && (
                                <button className="btn secondary" onClick={() => run('Copy opening hours', () => copyHoursFromRig(room.space.id))}>Copy opening hours from a rig</button>
                              )}
                              {p && (p.enabled === false
                                ? <button className="btn secondary" onClick={() => toggleRoomEnabled(room, true)}>Enable room</button>
                                : <button className="btn secondary" onClick={() => toggleRoomEnabled(room, false)}>Disable room</button>)}
                            </div>

                            {p ? (
                              <>
                                <p className="desc" style={{ marginTop: 10 }}>Also take — other Resources hired with the room (e.g. 1 × Coaches). Any free member of the group is taken.</p>
                                <table className="summary-table">
                                  <thead><tr><th>Group</th><th>Count</th><th>Members</th><th></th></tr></thead>
                                  <tbody>
                                    {otherAttachments(room).map((q) => (
                                      <AttachmentRow key={q.resource_group_id} q={q} membersCount={m.membersOf(q.resource_group_id).length}
                                        onSave={(n) => setRequirement(p, q.resource_group_id, n, 'Change count')}
                                        onRemove={() => removeRequirement(p, q.resource_group_id)} />
                                    ))}
                                    {otherAttachments(room).length === 0 && <tr><td colSpan={4} className="hint">Nothing else.</td></tr>}
                                  </tbody>
                                </table>
                                <div className="row" style={{ marginTop: 8 }}>
                                  <div>
                                    <label>Group</label>
                                    <select value={attachForm.groupId} onChange={(e) => setAttachForm((f) => ({ ...f, groupId: e.target.value }))}>
                                      <option value="">— pick a group —</option>
                                      {attachable.filter((g) => !otherAttachments(room).some((q) => q.resource_group_id === g.id))
                                        .map((g) => <option key={g.id} value={g.id}>{g.name} ({(members[g.id] || []).length})</option>)}
                                    </select>
                                  </div>
                                  <div>
                                    <label>Count</label>
                                    <input type="number" min={1} value={attachForm.count} onChange={(e) => setAttachForm((f) => ({ ...f, count: e.target.value }))} />
                                  </div>
                                  <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
                                    <button className="btn" disabled={!attachForm.groupId} onClick={() => setRequirement(p, attachForm.groupId, attachForm.count, 'Attach')}>Attach</button>
                                  </div>
                                </div>
                              </>
                            ) : (
                              <p className="desc">This space has no hire Product. Delete the room and create it again from this tab to rebuild it.</p>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}

          {/* ------------------------------------------------ Create */}
          <p className="desc" style={{ marginTop: 12 }}>Create a room:</p>
          <div className="row">
            <div>
              <label>Room name</label>
              <input type="text" maxLength={80} placeholder="Top floor" value={createForm.name} onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div>
              <label>Rigs (any free)</label>
              <input type="number" min={0} max={m.rigs.length} value={createForm.rigs} onChange={(e) => setCreateForm((f) => ({ ...f, rigs: e.target.value }))} />
              <p className="hint" style={{ marginTop: 4 }}>0 for a room without rigs (a bar). The engine picks which of the {m.rigs.length} rigs.</p>
            </div>
            <BufferFields form={createForm} setForm={setCreateForm} />
            <div>
              <label className="opt">Options</label>
              <label><input type="checkbox" checked={createForm.addToWhole} disabled={!m.whole} onChange={(e) => setCreateForm((f) => ({ ...f, addToWhole: e.target.checked }))} /> part of the whole lounge</label>
              <label style={{ display: 'block' }}><input type="checkbox" checked={createForm.copyHours} onChange={(e) => setCreateForm((f) => ({ ...f, copyHours: e.target.checked }))} /> open when the rigs are open</label>
            </div>
            <div className="btn-row" style={{ alignSelf: 'flex-end' }}>
              <button className="btn" onClick={createRoom}>Create room</button>
            </div>
          </div>
          <p className="hint">No duration to set: the customer chooses it when booking. Set-up and clear-down are added around it and block the room (and, if ticked, what it takes); they must fit in the opening hours. Behind the scenes this creates the space, its
            group and "Event - &lt;name&gt;" at {lounge?.name}, requiring the space and n of any rig.</p>

          {/* ------------------------------------------------ Whole lounge */}
          <h3 style={{ marginTop: 16 }}>Whole lounge</h3>
          {!m.whole ? (
            <div className="btn-row">
              <span className="desc">No whole-lounge Product for {lounge?.name}.</span>
              <button className="btn" disabled={!m.spaceList.length && !m.rigs.length} onClick={createWhole}>Create it ({m.spaceList.length} spaces + {m.rigs.length} rigs)</button>
            </div>
          ) : (
            <>
              <table className="summary-table">
                <thead><tr><th>Product</th><th>Takes</th><th>Duration</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  <tr>
                    <td><strong>{m.whole.name}</strong></td>
                    <td>{m.wholeSpacesReq?.count ?? 0} space(s) + {m.wholeRigsReq?.count ?? 0} rig(s)</td>
                    <td>{describeDuration(m.whole)}</td>
                    <td>{m.wholeDrift ? <span className="err">⚠ behind: the Lounge has {m.spaceList.length} spaces and {m.rigs.length} rigs</span>
                      : rigsWithoutHours.length ? <span className="err">⚠ never available: {rigsWithoutHours.map((r) => r.name).join(', ')} {rigsWithoutHours.length === 1 ? 'has' : 'have'} no opening hours</span>
                        : <span className="ok">✔ every space and every rig</span>}</td>
                    <td><div className="btn-row">
                      {needsDurationFix(m.whole) && <button className="btn secondary" onClick={() => makeDurationFlexible(m.whole)}>{m.whole.type === 'flexible' ? 'Allow starts every 30 min' : 'Let the customer choose the duration'}</button>}
                    </div></td>
                  </tr>
                </tbody>
              </table>
              <p className="hint">A space closed at that time makes the whole lounge unavailable (Q22).</p>
            </>
          )}

          {steps.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <p className="desc">Last action, step by step:</p>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{steps.join('\n')}</pre>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AttachmentRow({ q, membersCount, onSave, onRemove }) {
  const [count, setCount] = useState(String(q.count));
  useEffect(() => { setCount(String(q.count)); }, [q.count]);
  const over = Number(count) > membersCount;
  return (
    <tr>
      <td>{q.resource_group_name}</td>
      <td>
        <input type="number" min={1} style={{ width: 80 }} value={count} onChange={(e) => setCount(e.target.value)} />
        {over && <span className="err"> more than the group has</span>}
      </td>
      <td>{membersCount}</td>
      <td><div className="btn-row">
        <button className="btn secondary" disabled={String(q.count) === count} onClick={() => onSave(count)}>Save</button>
        <button className="btn secondary" onClick={onRemove}>Remove</button>
      </div></td>
    </tr>
  );
}

// Set-up / clear-down pickers, shared by the create form and the room editor.
function BufferFields({ form, setForm }) {
  const opts = (cur) => [...new Set([...BUFFERS, cur].filter(Boolean))];
  return (
    <>
      <div>
        <label>Set-up before</label>
        <select value={form.before} onChange={(e) => setForm((f) => ({ ...f, before: e.target.value }))}>
          {opts(form.before).map((d) => <option key={d} value={d}>{bufferLabel(d)}</option>)}
        </select>
      </div>
      <div>
        <label>Clear-down after</label>
        <select value={form.after} onChange={(e) => setForm((f) => ({ ...f, after: e.target.value }))}>
          {opts(form.after).map((d) => <option key={d} value={d}>{bufferLabel(d)}</option>)}
        </select>
      </div>
      <div>
        <label className="opt">During set-up / clear-down</label>
        <label><input type="checkbox" checked={form.bufferAll} onChange={(e) => setForm((f) => ({ ...f, bufferAll: e.target.checked }))} /> also hold the rigs and other attached Resources</label>
      </div>
    </>
  );
}
