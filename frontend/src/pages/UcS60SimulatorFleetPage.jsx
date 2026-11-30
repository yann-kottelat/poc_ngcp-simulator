import { useCallback, useEffect, useMemo, useState } from 'react';
import { ucS60Candidates, ucS60Fleet, ucS60AddToFleet, ucS60RetryInventory, ucS60RemoveFromFleet, ucS60SelectableLounges } from '../api.js';
import { internalReference, normaliseNumber, UNASSIGNED } from '../lib/ucS60.js';
import FleetSimulatorDetails from '../components/UcS60FleetSimulatorDetails.jsx';

// UC-S-60 — Simulator added to the fleet. RE-IMPLEMENTED 2026-11-19 on the two documents Yann approved:
// "01. UC-S-60 - BPMN.md" and "UC-S-60 - Target Data Model.md" rev 2. Backend: SimulatorFleet*.cs.
//
//   - step 2 lists Simulators-category serials with Active Simulator = yes and an RU-company owner (Odoo)
//   - step 5: lounge from the platform's lounges (tab "Lounges, floors & rooms"), room from that lounge's rooms
//     (the floor is the room's), number, colour; Maximum simultaneous bookings and Enabled shown read-only
//   - steps 6 + 7 + the Odoo outbox row are one transaction: resource + Simulator extension, lounge membership and
//     groups (or bookable nowhere without a lounge), maintenance history
//   - step 8 delivers the outbox (platform reference, internal reference, lounge and colour when set), retried
//     until done
// Proof of concept only.

const LANES = {
  operator: { icon: '👷', label: 'RU Operator' },
  mgmt: { icon: '🏁', label: 'RU Platform · Simulator Management' },
  avail: { icon: '🏁', label: 'RU Platform · Availability' },
  odoo: { icon: '🔧', label: 'Odoo Inventory' },
};

const STEPS = [
  { n: 1, lane: 'operator', text: 'The operator creates a new simulator' },
  { n: 2, lane: 'mgmt', text: 'The simulators not yet in the fleet are requested from Odoo Inventory' },
  { n: 3, lane: 'operator', text: 'The operator selects the simulator from the list' },
  { n: 4, lane: 'operator', text: "The simulator's imported attributes are shown to the operator, who cannot change them" },
  { n: 5, lane: 'operator', text: "The operator sets the simulator's colour, and its lounge, room and number if its lounge already exists" },
  { n: 6, lane: 'mgmt', text: 'The simulator is added to the fleet, in maintenance' },
  { n: 7, lane: 'avail', text: 'The simulator is created in availability, in maintenance' },
  { n: 8, lane: 'mgmt', text: "The simulator's platform reference, lounge, colour and internal reference are saved to Odoo Inventory" },
  { n: 9, lane: 'mgmt', text: "The state of the simulator's creation is sent to the operator" },
  { n: 10, lane: 'operator', text: "The operator is notified of the state of the simulator's creation" },
];

function show(value) {
  if (value === false || value === null || value === undefined || value === '') return '—';
  if (value === true) return 'Yes';
  if (Array.isArray(value)) return value[1] ?? String(value[0]);
  return String(value);
}
const m2oName = (v) => (Array.isArray(v) ? v[1] : '');
const stateColor = (st) => (st === 'done' ? 'var(--ok)' : st === 'failed' ? 'var(--err)' : st === 'waiting' ? 'var(--warn)' : st === 'active' ? 'var(--accent)' : '#bbb');
const stateMark = (st, n) => (st === 'done' ? '✓' : st === 'failed' ? '✕' : st === 'waiting' ? '↻' : n);
const roomLabel = (r) => `${r.name} — ${r.floor_name}`;

function LaneTag({ lane }) {
  const l = LANES[lane];
  return <span className="pill muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{l.icon} {l.label}</span>;
}

function StepHeader({ n, state }) {
  const s = STEPS[n - 1];
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
      <span className="step-num" style={{ background: stateColor(state) }}>{stateMark(state, n)}</span>
      <strong style={{ fontSize: 14 }}>Step {n}: {s.text}</strong>
      <span style={{ marginLeft: 'auto' }}><LaneTag lane={s.lane} /></span>
    </div>
  );
}

function InventoryBadge({ row }) {
  if (row.odoo_sync_state === 'saved') return <span className="pill" style={{ color: 'var(--ok)' }}>saved</span>;
  return (
    <span title={row.outbox_error || ''}>
      <span className="pill" style={{ color: 'var(--warn)' }}>pending</span>
      <span className="hint" style={{ display: 'block' }}>
        {row.outbox_attempts || 0} attempt(s){row.outbox_error ? ` — ${row.outbox_error.slice(0, 110)}${row.outbox_error.length > 110 ? '…' : ''}` : ''}
      </span>
    </span>
  );
}

export default function UcS60SimulatorFleetPage() {
  // phase: start → loading → select → edit → saving → result
  const [phase, setPhase] = useState('start');
  const [catalogue, setCatalogue] = useState(null);   // backend answer to step 2
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState(null);     // the chosen stock.lot (step 3)

  // Step 5 inputs
  const [loungeId, setLoungeId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [floorId, setFloorId] = useState('');   // filters the rooms; the simulator's floor is its room's floor
  const [loungesFresh, setLoungesFresh] = useState(null); // step 5: re-read from the database when a lounge is picked
  const [loungesLoading, setLoungesLoading] = useState(false);
  const [number, setNumber] = useState('');
  const [colour, setColour] = useState('');

  const [outcome, setOutcome] = useState(null);       // step 9 answer
  const [retrying, setRetrying] = useState(null);
  const [fleet, setFleet] = useState([]);
  const [workerEvery, setWorkerEvery] = useState(30);
  const [fleetError, setFleetError] = useState('');
  const [detailId, setDetailId] = useState(null);

  const loadFleet = useCallback(async () => {
    const r = await ucS60Fleet();
    if (r.ok) {
      setFleet(r.data?.fleet || []);
      if (r.data?.worker_every_seconds) setWorkerEvery(r.data.worker_every_seconds);
      setFleetError('');
    } else setFleetError(r.data?.error || `HTTP ${r.status}`);
  }, []);
  useEffect(() => { loadFleet(); }, [loadFleet]);

  // While an Odoo save is pending, follow the background retries.
  const anyPending = fleet.some((f) => f.odoo_sync_state === 'pending');
  useEffect(() => {
    if (!anyPending) return undefined;
    const t = setInterval(loadFleet, 10000);
    return () => clearInterval(t);
  }, [anyPending, loadFleet]);

  // Step 1 → step 2
  async function createNewSimulator() {
    setPhase('loading');
    setLoadError('');
    setSelected(null);
    setOutcome(null);
    const r = await ucS60Candidates();
    if (!r.ok) {
      setLoadError(r.data?.error || `HTTP ${r.status}`);
      setPhase('start');
      return;
    }
    setCatalogue(r.data);
    setPhase('select');
  }

  const lounges = useMemo(() => loungesFresh || catalogue?.lounges || [], [loungesFresh, catalogue]);
  const lounge = lounges.find((l) => l.id === loungeId) || null;
  const floors = lounge?.floors || [];
  const allRooms = lounge?.rooms || [];
  const rooms = floorId ? allRooms.filter((r) => r.floor_id === floorId) : allRooms;
  const room = allRooms.find((r) => r.id === roomId) || null;

  // Floors and rooms come from the database (ngcp_lounge_floor / ngcp_lounge_room), re-read when a lounge is picked
  // or on "Reload", so what was defined in "Lounges, floors & rooms" meanwhile is offered.
  async function reloadLounges() {
    setLoungesLoading(true);
    const r = await ucS60SelectableLounges();
    setLoungesLoading(false);
    if (r.ok) setLoungesFresh(r.data || []);
  }

  // Step 3 → steps 4 and 5. Proposed: the lounge linked to the Odoo contact Odoo records for it, the number read
  // from its internal reference, and its colour.
  function selectSimulator(lot) {
    setSelected(lot);
    setLoungeId(lot.proposed_lounge_id || '');
    setRoomId('');
    setFloorId('');
    reloadLounges();
    setNumber(lot.proposed_lounge_id && lot.proposed_number ? String(Number(lot.proposed_number)) : '');
    setColour(lot.proposed_colour_id || '');   // colour id from the colour list
    setPhase('edit');
  }

  function changeLounge(id) {
    setLoungeId(id);
    setRoomId('');
    setFloorId('');
    if (!id) setNumber('');
    else reloadLounges();
  }

  function changeFloor(id) {
    setFloorId(id);
    if (room && id && room.floor_id !== id) setRoomId('');
  }

  function changeRoom(id) {
    setRoomId(id);
    const r = allRooms.find((x) => x.id === id);
    if (r) setFloorId(r.floor_id);   // the room decides the floor
  }

  const colours = catalogue?.colours || [];
  const colourName = colours.find((c) => c.id === colour)?.name || '';
  const odooColourText = typeof selected?.x_studio_color_1 === 'string' ? selected.x_studio_color_1.trim() : '';
  const hasLounge = !!lounge;
  const numberNorm = hasLounge ? normaliseNumber(number) : null;
  const numberInvalid = hasLounge && number.trim() !== '' && numberNorm === null;
  const numberTaken = hasLounge && numberNorm !== null && (lounge.numbers_taken || []).includes(numberNorm);
  const refPreview = internalReference(numberNorm, lounge?.short_name);
  const currentRef = typeof selected?.ref === 'string' ? selected.ref : '';
  const replacesRef = currentRef && currentRef !== refPreview;
  const loungeHasNoOdooContact = hasLounge && !lounge.odoo_partner_id;

  // Step 5 → steps 6, 7 (one transaction with the outbox row), then 8 → step 9 (one backend call)
  async function addToFleet() {
    setPhase('saving');
    const r = await ucS60AddToFleet({
      odoo_lot_id: selected.id,
      lounge_id: hasLounge ? loungeId : null,
      room_id: hasLounge && roomId ? roomId : null,
      number: hasLounge && numberNorm ? String(numberNorm) : null,
      colour_id: colour || null,
      category: catalogue?.category,
    });
    setOutcome(r.ok ? r.data : { ok: false, error: r.data?.error || `HTTP ${r.status}`, rejected: true });
    setPhase('result');
    loadFleet();
  }

  async function retryInventory(id) {
    setRetrying(id);
    await ucS60RetryInventory(id);
    setRetrying(null);
    loadFleet();
  }

  function carryOn() {
    setPhase('start');
    setSelected(null);
    setOutcome(null);
    setCatalogue(null);
    setLoungesFresh(null);
  }

  async function removeFromFleet(row) {
    if (!window.confirm(`Remove ${row.serial_number} from this app's fleet and availability?\n\nPoC reset only — Odoo keeps the platform reference, lounge, colour and internal reference that were saved.`)) return;
    if (detailId === row.id) setDetailId(null);
    await ucS60RemoveFromFleet(row.id);
    loadFleet();
  }

  // The fleet row of the simulator just created: step 8 may have been completed by a retry since.
  const createdRow = outcome?.ok ? fleet.find((f) => f.id === outcome.fleet_simulator_id) : null;
  const inventoryNow = createdRow?.odoo_sync_state || (outcome?.inventory_saved?.done ? 'saved' : outcome?.inventory_saved?.pending ? 'pending' : null);

  const order = ['start', 'loading', 'select', 'edit', 'saving', 'result'];
  const at = order.indexOf(phase);
  function stepState(n) {
    if (n === 1) return at >= 1 ? 'done' : 'active';
    if (n === 2) return at >= 2 ? 'done' : at === 1 ? 'active' : 'pending';
    if (n === 3) return at >= 3 ? 'done' : at === 2 ? 'active' : 'pending';
    if (n === 4 || n === 5) return at >= 4 ? 'done' : at === 3 ? 'active' : 'pending';
    if (n === 6 || n === 7) {
      if (at === 4) return 'active';
      if (at < 4) return 'pending';
      return (n === 6 ? outcome?.fleet_added : outcome?.availability_created)?.done ? 'done' : 'failed';
    }
    if (n === 8) {
      if (at < 4) return 'pending';
      if (at === 4) return 'active';
      if (!outcome?.ok) return 'pending';
      return inventoryNow === 'saved' ? 'done' : 'waiting';
    }
    if (n === 9 || n === 10) return at === 5 ? 'done' : 'pending';
    return 'pending';
  }

  const candidates = (catalogue?.candidates || []).filter((c) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return [c.name, m2oName(c.product_id), m2oName(c.x_partner_id), c.ref].some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
  });

  const inventoryDetail = createdRow?.odoo_sync_state === 'saved' && !outcome?.inventory_saved?.done
    ? `Saved on a later attempt (${createdRow.outbox_attempts} in all).`
    : outcome?.inventory_saved?.detail;

  return (
    <div>
      <div className="card">
        <h2>UC-S-60 — Simulator added to the fleet</h2>
        <p className="desc">
          Follows <code>01. UC-S-60 - BPMN.md</code> and <code>UC-S-60 - Target Data Model.md</code> (rev 2). Trigger: an RU
          operator needs a simulator that is not yet in the fleet. Lounges, floors and rooms come from the
          {' '}<a href="#/uc-s-60/lounges">Lounges, floors &amp; rooms</a> tab. Odoo Inventory is read over the stored Odoo
          connection and only gets the platform reference, the internal reference, and the lounge and colour when set.
          Availability is simulated in this app (BookingEngine is not touched). Proof of concept — it explores the
          calls and the model; it is not NGCP's implementation.
        </p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {Object.keys(LANES).map((k) => <LaneTag key={k} lane={k} />)}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {/* Step tracker */}
        <div className="card" style={{ flex: '0 0 320px', position: 'sticky', top: 8 }}>
          <h2 style={{ fontSize: 15 }}>Steps</h2>
          <ol style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {STEPS.map((s) => {
              const st = stepState(s.n);
              return (
                <li key={s.n} style={{ display: 'flex', gap: 8, padding: '5px 0', borderBottom: '1px dashed var(--border)', fontSize: 12.5, color: st === 'pending' ? '#999' : 'var(--text)' }}>
                  <span style={{ color: stateColor(st), fontWeight: 700, width: 18, flex: 'none' }}>{stateMark(st, s.n)}</span>
                  <span>
                    {s.text}
                    <span style={{ display: 'block', color: '#999', fontSize: 11 }}>{LANES[s.lane].icon} {LANES[s.lane].label}</span>
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="hint" style={{ marginTop: 8 }}>
            Steps 6 and 7 are one transaction, together with the queued Odoo write. Step 8 delivers it after; if Odoo
            cannot be updated, the simulator stays created and the write is tried again (↻) until it is done.
          </p>
        </div>

        <div style={{ flex: '1 1 600px', minWidth: 0 }}>
          {/* Step 1 */}
          <div className="card">
            <StepHeader n={1} state={stepState(1)} />
            <div className="btn-row">
              <button className="btn" onClick={createNewSimulator} disabled={phase === 'loading' || phase === 'saving'}>
                {phase === 'start' ? 'Create a new simulator' : 'Start again'}
              </button>
            </div>
            {loadError && <p className="status-line err" style={{ marginTop: 8 }}>{loadError}</p>}
          </div>

          {/* Step 2 */}
          {at >= 1 && (
            <div className="card">
              <StepHeader n={2} state={stepState(2)} />
              {phase === 'loading' && <p className="status-line">Requesting the simulators not yet in the fleet from Odoo Inventory…</p>}
              {catalogue && (
                <>
                  <p className="status-line ok">
                    {catalogue.candidates.length} simulator(s) not yet in the fleet — of {catalogue.ru_simulators} simulator(s)
                    built for a lounge in <code>{catalogue.category}</code> (Active Simulator = yes, owner “{catalogue.ru_owner_pattern.replace('%', '…')}”),
                    {' '}{catalogue.in_fleet} already in the fleet.
                    {catalogue.odoo_database ? <> Odoo database <code>{catalogue.odoo_database}</code>.</> : null}
                  </p>
                  <p className="hint">Simulators sold to customers (another owner) or switched off as simulators are left out.</p>
                  {(catalogue.warnings || []).map((w) => <p key={w} className="status-line warn">{w}</p>)}
                  {!catalogue.platform_reference_field_exists && (
                    <p className="status-line warn">
                      Odoo has no <code>x_platform_reference</code> on stock.lot yet — step 8 creates it (“Platform Reference”, char) the
                      first time it runs. That needs an API user with Settings rights; otherwise the save stays pending.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {/* Step 3 */}
          {at >= 2 && catalogue && (
            <div className="card">
              <StepHeader n={3} state={stepState(3)} />
              <input type="text" placeholder="Filter by serial number, model, lounge or reference…" value={filter} onChange={(e) => setFilter(e.target.value)} disabled={at >= 4} />
              <div style={{ maxHeight: 340, overflow: 'auto', marginTop: 8 }}>
                <table className="summary-table" style={{ width: '100%' }}>
                  <thead>
                    <tr><th>Lot/Serial Number</th><th>Simulator Model</th><th>Lounge (Odoo)</th><th>Internal Reference (Odoo)</th><th>Simulator Color (Odoo)</th><th /></tr>
                  </thead>
                  <tbody>
                    {candidates.length === 0 && <tr><td colSpan={6} style={{ color: '#999' }}>No simulator matches.</td></tr>}
                    {candidates.map((c) => {
                      const isSel = selected?.id === c.id;
                      return (
                        <tr key={c.id} style={isSel ? { background: '#eef2fd' } : undefined}>
                          <td><strong>{c.name}</strong></td>
                          <td style={{ fontSize: 12 }}>{m2oName(c.product_id)}</td>
                          <td style={{ fontSize: 12 }}>{m2oName(c.x_partner_id) || '—'}</td>
                          <td style={{ fontSize: 12 }}>{show(c.ref)}</td>
                          <td style={{ fontSize: 12 }}>{show(c.x_studio_color_1)}</td>
                          <td>
                            <button className={`btn tiny ${isSel ? '' : 'secondary'}`} disabled={at >= 4} onClick={() => selectSimulator(c)}>
                              {isSel ? 'Selected' : 'Select'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Step 4 */}
          {at >= 3 && selected && (
            <div className="card">
              <StepHeader n={4} state={stepState(4)} />
              <p className="hint">
                Recorded in Odoo Inventory when it was built — which simulator it is and what kind (its type is its model).
                Read-only here, never changed by the platform. Only the serial number is kept in the fleet; the rest is
                asked for from Odoo whenever needed.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '2px 14px' }}>
                <div><label>Type</label><input type="text" value="Simulator" readOnly disabled /></div>
                <div><label>Lot/Serial Number</label><input type="text" value={show(selected.name)} readOnly disabled /></div>
                <div><label>Simulator Model</label><input type="text" value={show(selected.product_id)} readOnly disabled /></div>
              </div>
            </div>
          )}

          {/* Step 5 */}
          {at >= 3 && selected && (
            <div className="card">
              <StepHeader n={5} state={stepState(5)} />
              <fieldset disabled={at >= 4} style={{ border: 0, padding: 0, margin: 0 }}>
                <div className="row">
                  <div>
                    <label className="opt">Lounge</label>
                    <select value={loungeId} onChange={(e) => changeLounge(e.target.value)}>
                      <option value="">— Not set (new lounge: set later, in lounge onboarding) —</option>
                      {lounges.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}{l.status !== 'open' ? ` (${l.status})` : ''}{l.id === selected.proposed_lounge_id ? ' — recorded in Odoo' : ''}
                        </option>
                      ))}
                    </select>
                    <p className="hint">Open or onboarding lounges. The one linked to the Odoo contact this simulator is recorded at is proposed.</p>
                  </div>
                  <div>
                    <label className="opt">Floor</label>
                    <select value={floorId} onChange={(e) => changeFloor(e.target.value)} disabled={!hasLounge}>
                      <option value="">{!hasLounge ? 'needs a lounge' : floors.length === 0 ? 'no floor defined for this lounge' : '— Any floor —'}</option>
                      {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                    <p className="hint">From the lounge's floors. Narrows the rooms; the floor kept is the room's.</p>
                  </div>
                  <div>
                    <label className="opt">Room</label>
                    <select value={roomId} onChange={(e) => changeRoom(e.target.value)} disabled={!hasLounge}>
                      <option value="">
                        {!hasLounge ? 'needs a lounge' : rooms.length === 0 ? (floorId ? 'no room defined on this floor' : 'no room defined for this lounge') : '— Not set —'}
                      </option>
                      {rooms.map((r) => <option key={r.id} value={r.id}>{roomLabel(r)}</option>)}
                    </select>
                    <p className="hint">
                      From the lounge's rooms.{' '}
                      {hasLounge && <><a href="#/uc-s-60/lounges">Define floors &amp; rooms</a> · <a href="#/uc-s-60/simulator-added-to-fleet" onClick={(e) => { e.preventDefault(); reloadLounges(); }}>{loungesLoading ? 'reloading…' : 'reload'}</a></>}
                    </p>
                  </div>
                  <div>
                    <label className="opt">Number in the lounge</label>
                    <input type="text" value={hasLounge ? number : ''} onChange={(e) => setNumber(e.target.value)} disabled={!hasLounge} placeholder={hasLounge ? 'e.g. 5 → Sim 05' : 'needs a lounge'} />
                    {numberInvalid
                      ? <p className="status-line err">A whole number from 1 to 999.</p>
                      : numberTaken
                        ? <p className="status-line err">Already taken in this lounge.</p>
                        : <p className="hint">Not the serial number.{hasLounge && selected.proposed_number ? ` Proposed from Odoo: ${selected.proposed_number}.` : ''}</p>}
                  </div>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <label className="opt">Simulator Color</label>
                    <select value={colour} onChange={(e) => setColour(e.target.value)}>
                      <option value="">{colours.length === 0 ? 'the colour list is empty' : '— Not set (Odoo left as it is) —'}</option>
                      {colours.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}{c.sticker_colour || c.ral_code ? ` · ${[c.sticker_colour && `stickers ${c.sticker_colour}`, c.ral_code].filter(Boolean).join(', ')}` : ''}{c.id === selected.proposed_colour_id ? ' — recorded in Odoo' : ''}
                        </option>
                      ))}
                    </select>
                    <p className="hint">
                      From the <a href="#/uc-s-60/colours">colour list</a>. Doesn't need a lounge.
                      {odooColourText && !selected.proposed_colour_id && <> Odoo has “{odooColourText}”, which is not in the list.</>}
                    </p>
                  </div>
                  <div>
                    <label>Maximum simultaneous bookings</label>
                    <input type="text" value="1" readOnly disabled />
                    <p className="hint">From the type: one person at a time.</p>
                  </div>
                  <div>
                    <label>Enabled</label>
                    <input type="text" value="No — in maintenance" readOnly disabled />
                    <p className="hint">Yes once taken out of maintenance, in another process.</p>
                  </div>
                </div>
                <p className="hint">None of them has to be set.</p>

                <div style={{ marginTop: 10, padding: '8px 10px', background: '#f6f8fc', borderRadius: 6, fontSize: 12.5 }}>
                  Internal reference: <strong>{refPreview}</strong>
                  {refPreview === UNASSIGNED && <span className="hint"> (lounge and number are both needed to work it out)</span>}
                  <br />
                  {hasLounge && floorId && !room && (
                    <div className="status-line warn" style={{ margin: '0 0 4px' }}>
                      A floor without a room is not kept: the simulator's floor is its room's floor (target data model, decision 4). Pick a room, or define one on this floor.
                    </div>
                  )}
                  Availability: {hasLounge
                    ? <>bookable in <strong>{lounge.name}</strong> only, counted as one of its simulators{room ? <> (and of {room.name} / {room.floor_name} where counted)</> : null}</>
                    : <strong>bookable nowhere</strong>}
                  {' '}— disabled while in maintenance.
                  <br />
                  Odoo Inventory will then hold — Platform Reference: <strong>given at step 6</strong> · Internal Reference: <strong>{refPreview}</strong> ·
                  Product Location: <strong>{hasLounge ? (loungeHasNoOdooContact ? 'left as it is (lounge not linked to an Odoo contact)' : lounge.name) : 'left as it is'}</strong> ·
                  Color: <strong>{colourName || 'left as it is'}</strong>
                  {replacesRef && <div className="status-line warn" style={{ marginTop: 4 }}>Replaces the internal reference Odoo holds now: “{currentRef}”.</div>}
                </div>

                <div className="btn-row" style={{ marginTop: 16 }}>
                  <button className="btn" onClick={addToFleet} disabled={numberInvalid || numberTaken}>Add {selected.name} to the fleet</button>
                  <button className="btn muted" onClick={() => { setSelected(null); setPhase('select'); }}>Choose another simulator</button>
                </div>
              </fieldset>
            </div>
          )}

          {/* Steps 6–8 */}
          {at >= 4 && (
            <div className="card">
              {[6, 7].map((n) => {
                const part = n === 6 ? outcome?.fleet_added : outcome?.availability_created;
                return (
                  <div key={n} style={{ marginBottom: 10 }}>
                    <StepHeader n={n} state={stepState(n)} />
                    <p className={`status-line ${phase === 'saving' ? '' : part?.done ? 'ok' : 'err'}`} style={{ marginLeft: 32 }}>
                      {phase === 'saving' ? 'Running…' : part?.detail || (outcome?.rejected ? 'not started' : '—')}
                    </p>
                  </div>
                );
              })}
              <p className="hint" style={{ marginLeft: 32 }}>One transaction: resource, Simulator extension, lounge membership and groups, maintenance history and the queued Odoo write — or nothing.</p>
              <div style={{ marginTop: 10 }}>
                <StepHeader n={8} state={stepState(8)} />
                <p className={`status-line ${phase === 'saving' ? '' : inventoryNow === 'saved' ? 'ok' : inventoryNow === 'pending' ? 'warn' : ''}`} style={{ marginLeft: 32 }}>
                  {phase === 'saving' ? 'Waiting for steps 6 and 7…' : outcome?.ok ? inventoryDetail : 'Not started — the simulator was not created.'}
                </p>
                {outcome?.ok && inventoryNow === 'pending' && (
                  <div className="btn-row" style={{ marginLeft: 32 }}>
                    <button className="btn tiny secondary" disabled={retrying === outcome.fleet_simulator_id} onClick={() => retryInventory(outcome.fleet_simulator_id)}>
                      {retrying === outcome.fleet_simulator_id ? 'Trying…' : 'Retry now'}
                    </button>
                    <span className="hint">Otherwise tried again automatically (checked every {workerEvery} s, backing off).</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Steps 9–10 */}
          {phase === 'result' && outcome && (
            <div className="card" style={{ borderColor: outcome.ok ? (inventoryNow === 'saved' ? 'var(--ok)' : 'var(--warn)') : 'var(--err)' }}>
              <StepHeader n={9} state="done" />
              <StepHeader n={10} state="done" />
              {outcome.ok ? (
                <>
                  <p className="status-line ok" style={{ fontSize: 14 }}>
                    <strong>{outcome.simulator?.serial_number}</strong> was created as <code>{outcome.simulator?.id}</code>:
                    it is in the fleet and in availability, in maintenance and disabled,
                    {outcome.simulator?.lounge_name
                      ? <> in <strong>{outcome.simulator.lounge_name}</strong>{outcome.simulator.room ? <>, {outcome.simulator.room} ({outcome.simulator.floor})</> : null}{outcome.simulator.number ? <>, number {outcome.simulator.number}</> : null}.</>
                      : <> without a lounge yet — bookable nowhere until lounge onboarding gives it its lounge, room and number.</>}
                    {' '}Internal reference: <strong>{outcome.simulator?.internal_reference}</strong>.
                  </p>
                  {(outcome.simulator?.groups || []).length > 0 && <p className="hint">Counted in: {outcome.simulator.groups.join(' · ')}</p>}
                  {inventoryNow === 'saved'
                    ? <p className="status-line ok">Odoo Inventory is up to date.</p>
                    : <p className="status-line warn">Odoo Inventory is not up to date yet — it will be once saving is tried again.</p>}
                  {outcome.odoo_after && (
                    <table className="summary-table" style={{ marginTop: 8 }}>
                      <thead><tr><th>Odoo field</th><th>Before</th><th>After (read back from Odoo)</th></tr></thead>
                      <tbody>
                        <tr><td>Platform Reference</td><td>—</td><td><strong>{show(outcome.odoo_after.x_platform_reference)}</strong></td></tr>
                        <tr><td>Internal Reference</td><td>{show(outcome.odoo_before?.ref)}</td><td><strong>{show(outcome.odoo_after.ref)}</strong></td></tr>
                        <tr><td>Product Location</td><td>{show(outcome.odoo_before?.x_partner_id)}</td><td><strong>{show(outcome.odoo_after.x_partner_id)}</strong></td></tr>
                        <tr><td>Color</td><td>{show(outcome.odoo_before?.x_studio_color_1)}</td><td><strong>{show(outcome.odoo_after.x_studio_color_1)}</strong></td></tr>
                      </tbody>
                    </table>
                  )}
                  <p className="hint">It cannot be used, and none of its time is offered, until someone has checked it and taken it out of maintenance.</p>
                </>
              ) : (
                <p className="status-line err" style={{ fontSize: 14 }}>The simulator was not created. {outcome.error}</p>
              )}
              <div className="btn-row" style={{ marginTop: 10 }}>
                <button className="btn" onClick={carryOn}>Carry on</button>
              </div>
            </div>
          )}

          {/* The fleet */}
          <div className="card">
            <h2 style={{ fontSize: 15 }}>Fleet in this app ({fleet.length})</h2>
            <p className="desc">
              Resources of type Simulator, from the target data model's tables. <strong>Click a simulator to see every field of it</strong> and
              the platform records behind it.
            </p>
            {fleetError && <p className="status-line err">{fleetError}</p>}
            <div style={{ overflow: 'auto' }}>
              <table className="summary-table" style={{ width: '100%' }}>
                <thead>
                  <tr><th>Id</th><th>Serial number</th><th>Internal reference</th><th>Lounge</th><th>Room / floor</th><th>Colour</th><th>State</th><th>Bookable in · counted in</th><th>Odoo Inventory</th><th>Added</th><th /></tr>
                </thead>
                <tbody>
                  {fleet.length === 0 && <tr><td colSpan={11} style={{ color: '#999' }}>No simulator added yet.</td></tr>}
                  {fleet.map((f) => (
                    <tr key={f.id} onClick={() => setDetailId(detailId === f.id ? null : f.id)} title="Show every field of this simulator"
                      style={{ cursor: 'pointer', ...(detailId === f.id ? { background: '#eef2fd' } : {}) }}>
                      <td style={{ fontSize: 12 }} title={f.id}>{f.id.slice(0, 8)}…</td>
                      <td><strong>{f.serial_number}</strong></td>
                      <td style={{ fontSize: 12 }}>{f.internal_reference}</td>
                      <td>{f.lounge_name || <span style={{ color: '#999' }}>none yet</span>}</td>
                      <td style={{ fontSize: 12 }}>{f.room_name ? `${f.room_name} / ${f.floor_name}` : '—'}</td>
                      <td style={{ fontSize: 12 }}>{f.colour || '—'}</td>
                      <td><span className="pill">{f.service_state}</span>{f.enabled ? '' : <span className="hint" style={{ display: 'block' }}>disabled</span>}</td>
                      <td style={{ fontSize: 12 }}>
                        {f.bookable_in || <span style={{ color: '#999' }}>bookable nowhere</span>}
                        {f.groups && <span className="hint" style={{ display: 'block' }}>{f.groups}</span>}
                      </td>
                      <td style={{ fontSize: 12, minWidth: 140 }}>
                        <InventoryBadge row={f} />
                        {f.odoo_sync_state === 'pending' && (
                          <button className="btn tiny secondary" style={{ marginTop: 4 }} disabled={retrying === f.id} onClick={(e) => { e.stopPropagation(); retryInventory(f.id); }}>
                            {retrying === f.id ? 'Trying…' : 'Retry now'}
                          </button>
                        )}
                      </td>
                      <td style={{ fontSize: 12 }}>{new Date(f.created_at).toLocaleString()}</td>
                      <td><button className="btn tiny muted" title="PoC reset only — not part of UC-S-60" onClick={(e) => { e.stopPropagation(); removeFromFleet(f); }}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint">
              Pending Odoo writes are retried while the backend runs (the outbox survives a restart). “Remove” is a PoC reset, not part of
              UC-S-60: it deletes the resource and everything hanging off it here, and leaves Odoo as it is. Simulators added before
              2026-11-19 evening are in the old tables and no longer shown.
            </p>
          </div>

          {detailId && fleet.some((f) => f.id === detailId) && (
            <FleetSimulatorDetails id={detailId} onClose={() => setDetailId(null)} />
          )}
        </div>
      </div>
    </div>
  );
}

