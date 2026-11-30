import { useCallback, useEffect, useState } from 'react';
import {
  ucS60Lounges, ucS60CreateLounge, ucS60UpdateLounge, ucS60DeleteLounge, ucS60ImportLounges, ucS60ImportPreview,
  ucS60CreateFloor, ucS60CreateRoom, ucS60UpdateFloor, ucS60UpdateRoom, ucS60DeleteFloor, ucS60DeleteRoom, ucS60Partners,
  ucS60RetryLoungeOdoo, ucS60RetryOutbox,
} from '../api.js';

// UC-S-60 — Lounges, floors & rooms (2026-11-19). A stand-in for lounge onboarding, so that step 5 of UC-S-60 has
// "the rooms defined for that lounge" to choose from ("UC-S-60 - Target Data Model.md" §3.1–3.2, §3.6).
//
// - a lounge carries its short name (used in "Sim 05 <short name>"), time zone, day cutover, status and the Odoo
//   contact written to stock.lot.x_partner_id (an external_link, not a column)
// - floors per lounge; a room is on one floor; a simulator points to a room, its floor is the room's
// - "Counted" on a floor or room = it has its own Simulators group (only when a product needs it, model D-9)
// - changing the short name or the Odoo contact recomputes the simulators' internal references and queues the
//   Odoo writes; moving a room to another floor re-syncs group memberships — all in the backend's transaction.
// 2026-11-19 (later): a list of lounges on top (click a row to edit it, tick rows to delete several), and the Odoo
// import is a PREVIEW where the operator ticks the real lounges — Odoo has no "is a lounge" field, so the candidate
// contacts (Product Locations of RU-owned active simulators) include head office, legal entities and customer sites.
// 2026-11-19 (later): the lounge's Odoo reference is kept in NGCP (external_link product_location) AND Odoo gets the
// cross-reference: the linked contact's x_platform_reference holds the lounge uuid. Relinking clears the old contact;
// deleting the lounge clears it too. Those Odoo writes go through the outbox (retried until done); the list shows
// their state, and clean-ups still pending for deleted lounges are listed above it.
// Proof of concept only.

const STATUSES = ['onboarding', 'open', 'closed'];

function useBusy() {
  const [msg, setMsg] = useState(null);
  async function run(fn, okText) {
    const r = await fn();
    setMsg(r.ok ? { ok: true, text: okText ?? 'Saved.' } : { ok: false, text: r.data?.error || `HTTP ${r.status}` });
    return r;
  }
  return [msg, setMsg, run];
}

function PartnerPicker({ value, onPick }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  async function search() {
    setBusy(true);
    const r = await ucS60Partners(q);
    setBusy(false);
    setRes(r.ok ? r.data || [] : { error: r.data?.error || `HTTP ${r.status}` });
  }
  return (
    <div>
      <div style={{ fontSize: 12.5, marginBottom: 4 }}>
        {value?.id ? <>Linked to <strong>{value.name || `#${value.id}`}</strong> <span className="hint">(res.partner {value.id})</span>{' '}
          <button className="btn tiny muted" onClick={() => onPick(null)}>Unlink</button></> : <span className="hint">Not linked — Odoo's Product Location will be left as it is.</span>}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <input type="text" placeholder="Search an Odoo contact…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(); }} />
        <button className="btn tiny secondary" onClick={search} disabled={busy || !q.trim()}>Search</button>
      </div>
      {res?.error && <p className="status-line err">{res.error}</p>}
      {Array.isArray(res) && (
        <div style={{ border: '1px solid var(--border)', borderRadius: 6, marginTop: 4, maxHeight: 150, overflow: 'auto' }}>
          {res.length === 0 && <div className="hint" style={{ padding: 6 }}>No contact found.</div>}
          {res.map((p) => (
            <div key={p.id} className="list-row" style={{ cursor: 'pointer', padding: '4px 8px' }} onClick={() => { onPick(p); setRes(null); setQ(''); }}>{p.name}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function OdooRefBadge({ l, reload }) {
  const [busy, setBusy] = useState(false);
  if (l.odoo_ref_state === 'done') return <span className="pill" style={{ color: 'var(--ok)' }}>saved</span>;
  if (!l.odoo_ref_state) return <span className="hint">not queued</span>;
  return (
    <span title={l.odoo_ref_error || ''}>
      <span className="pill" style={{ color: 'var(--warn)' }}>{l.odoo_ref_state}</span> <span className="hint">{l.odoo_ref_attempts || 0} attempt(s)</span>
      <button className="btn tiny secondary" style={{ marginLeft: 4 }} disabled={busy}
        onClick={async (e) => { e.stopPropagation(); setBusy(true); await ucS60RetryLoungeOdoo(l.id); setBusy(false); reload(); }}>Retry</button>
    </span>
  );
}

// "The lounge's Odoo references" (UC-S-60 - Target Data Model.md §3.1): one row per reference, stored in
// external_link, with the cross-reference state in Odoo and a link to open the record there.
const ODOO_REFS = [
  { role: 'product_location', label: "Odoo contact (Product Location) — the lounge's Odoo id", model: 'res.partner',
    use: "Written to the simulators' Product Location (stock.lot.x_partner_id). The contact holds this lounge's NGCP id in its Platform Reference." },
  { role: 'stock_location', label: 'Odoo stock location', model: 'stock.location', use: "Later: update the simulators' Location (D-6)." },
  { role: 'owner', label: 'Odoo owner', model: 'res.partner', use: "Later: update the simulators' Owner (D-6)." },
];

// Shown straight from the database (Yann: "I would like that you show it to me from the external link database"):
// the lounge's rows of ngcp_external_link, every column as stored. The roles the model expects but that have no
// row are listed under the table.
const LINK_COLUMNS = ['id', 'entity_type', 'entity_id', 'system', 'role', 'external_model', 'external_id', 'external_scope', 'external_label', 'created_at'];

function OdooReferences({ lounge, reload, odooBaseUrl }) {
  const links = lounge.odoo_links || [];
  const missing = ODOO_REFS.filter((r) => !links.some((l) => l.role === r.role));
  return (
    <div style={{ marginTop: 12 }}>
      <h3 style={{ fontSize: 13.5, marginBottom: 4 }}>Odoo references — rows of <code>ngcp_external_link</code></h3>
      <p className="hint" style={{ margin: '0 0 6px' }}>
        <code>SELECT * FROM ngcp_external_link WHERE entity_type = 'lounge' AND entity_id = '{lounge.id}'</code>
        {' '}— {links.length} row(s). In Odoo, the linked contact holds this lounge's id in <code>res.partner.x_platform_reference</code>.
      </p>
      <div style={{ overflow: 'auto' }}>
        <table className="summary-table" style={{ width: '100%', fontSize: 12 }}>
          <thead>
            <tr>
              {LINK_COLUMNS.map((c) => <th key={c}><code>{c}</code></th>)}
              <th>Cross-reference in Odoo</th><th />
            </tr>
          </thead>
          <tbody>
            {links.length === 0 && <tr><td colSpan={LINK_COLUMNS.length + 2} className="hint">No row: this lounge has no Odoo reference.</td></tr>}
            {links.map((x) => (
              <tr key={x.id}>
                {LINK_COLUMNS.map((c) => (
                  <td key={c} style={{ wordBreak: c.endsWith('id') && c !== 'external_id' ? 'break-all' : 'normal', fontWeight: c === 'external_id' ? 700 : 400 }}>
                    {x[c] === null || x[c] === undefined ? <span className="hint">NULL</span> : String(x[c])}
                  </td>
                ))}
                <td>{x.role === 'product_location' ? <OdooRefBadge l={lounge} reload={reload} /> : <span className="hint">—</span>}</td>
                <td>{odooBaseUrl && <a href={`${odooBaseUrl}/odoo/${x.external_model}/${x.external_id}`} target="_blank" rel="noreferrer">Open in Odoo</a>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="hint" style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 11.5 }}>
        {ODOO_REFS.map((r) => (
          <li key={r.role}><code>{r.role}</code> ({r.model}) = {r.label}: {r.use}{missing.includes(r) ? ' — no row yet.' : ''}</li>
        ))}
      </ul>
    </div>
  );
}

function LoungeCard({ lounge, reload, onClose, odooBaseUrl }) {
  const [msg, setMsg, run] = useBusy();
  const [form, setForm] = useState(lounge);
  const [floorName, setFloorName] = useState('');
  const [floorLevel, setFloorLevel] = useState('');
  const [roomName, setRoomName] = useState('');
  const [roomFloor, setRoomFloor] = useState('');
  useEffect(() => { setForm(lounge); }, [lounge]);

  const dirty = ['name', 'short_name', 'time_zone', 'day_cutover_time', 'status'].some((k) => form[k] !== lounge[k]);
  const floors = lounge.floors || [];
  const rooms = lounge.rooms || [];
  const loungeGroup = (lounge.groups || []).find((g) => g.scope === 'lounge');

  async function save() {
    const r = await run(() => ucS60UpdateLounge(lounge.id, {
      name: form.name, short_name: form.short_name, time_zone: form.time_zone, day_cutover_time: form.day_cutover_time, status: form.status,
    }));
    if (r.ok) {
      if (r.data?.odoo_writes_queued) setMsg({ ok: true, text: `Saved. ${r.data.odoo_writes_queued} simulator(s) got a new internal reference; their Odoo write is queued.` });
      reload();
    }
  }
  async function link(p) {
    const r = await run(() => ucS60UpdateLounge(lounge.id, { odoo_partner_id: p ? p.id : null, odoo_partner_name: p ? p.name : null }));
    if (r.ok) {
      if (r.data?.odoo_writes_queued) setMsg({ ok: true, text: `Linked. Odoo write queued for ${r.data.odoo_writes_queued} simulator(s).` });
      reload();
    }
  }
  async function remove() {
    if (!window.confirm(`Delete lounge “${lounge.name}” with its floors, rooms and groups?${lounge.odoo_partner_id ? `\n\nIts cross-reference in Odoo (contact ${lounge.odoo_partner_name || lounge.odoo_partner_id}) is cleared too.` : ''}`)) return;
    const r = await run(() => ucS60DeleteLounge(lounge.id));
    if (r.ok) { onClose(); reload(); }
  }
  async function addFloor() {
    const r = await run(() => ucS60CreateFloor(lounge.id, { name: floorName, level: floorLevel === '' ? null : floorLevel }), 'Floor added.');
    if (r.ok) { setFloorName(''); setFloorLevel(''); reload(); }
  }
  async function addRoom() {
    const r = await run(() => ucS60CreateRoom(lounge.id, { name: roomName, floor_id: roomFloor }), 'Room added.');
    if (r.ok) { setRoomName(''); reload(); }
  }
  async function updFloor(f, body) { const r = await run(() => ucS60UpdateFloor(f.id, body)); if (r.ok) reload(); }
  async function updRoom(rm, body) { const r = await run(() => ucS60UpdateRoom(rm.id, body)); if (r.ok) reload(); }
  async function delFloor(f) { const r = await run(() => ucS60DeleteFloor(f.id), 'Floor deleted.'); if (r.ok) reload(); }
  async function delRoom(rm) { const r = await run(() => ucS60DeleteRoom(rm.id), 'Room deleted.'); if (r.ok) reload(); }

  return (
    <div className="card">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 15, margin: 0 }}>{lounge.name}</h2>
        <span className="pill">{lounge.status}</span>
        <span className="hint">
          {lounge.simulators} simulator(s){loungeGroup ? ` · group “${loungeGroup.name}”: ${loungeGroup.members}` : ''}
        </span>
        <button className="btn tiny muted" style={{ marginLeft: 'auto' }} onClick={remove} disabled={lounge.simulators > 0} title={lounge.simulators > 0 ? 'Has simulators' : ''}>Delete lounge</button>
        <button className="btn tiny secondary" onClick={onClose}>Close</button>
      </div>

      <div className="row" style={{ marginTop: 8 }}>
        <div><label>Name</label><input type="text" value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div>
          <label>Short name</label>
          <input type="text" value={form.short_name || ''} onChange={(e) => setForm({ ...form, short_name: e.target.value })} />
          <p className="hint">In the internal reference: “Sim 05 {form.short_name || '…'}”.</p>
        </div>
        <div><label>Time zone</label><input type="text" value={form.time_zone || ''} onChange={(e) => setForm({ ...form, time_zone: e.target.value })} /></div>
        <div><label>Day cutover</label><input type="text" value={form.day_cutover_time || ''} onChange={(e) => setForm({ ...form, day_cutover_time: e.target.value })} /></div>
        <div>
          <label>Status</label>
          <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <p className="hint">Open and onboarding lounges can be chosen at step 5.</p>
        </div>
      </div>
      <div className="btn-row">
        <button className="btn tiny" onClick={save} disabled={!dirty}>Save lounge</button>
        {dirty && <button className="btn tiny muted" onClick={() => setForm(lounge)}>Undo</button>}
      </div>

      <OdooReferences lounge={lounge} reload={reload} odooBaseUrl={odooBaseUrl} />
      <div style={{ marginTop: 8 }}>
        <label className="opt">Change the Odoo contact (Product Location)</label>
        <PartnerPicker value={lounge.odoo_partner_id ? { id: lounge.odoo_partner_id, name: lounge.odoo_partner_name } : null} onPick={link} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: 16, marginTop: 12 }}>
        <div>
          <h3 style={{ fontSize: 13.5 }}>Floors</h3>
          <table className="summary-table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead><tr><th>Name</th><th>Level</th><th>Active</th><th title="Has its own Simulators group">Counted</th><th>Sims</th><th /></tr></thead>
            <tbody>
              {floors.length === 0 && <tr><td colSpan={6} className="hint">No floor yet.</td></tr>}
              {floors.map((f) => (
                <tr key={f.id}>
                  <td><input type="text" defaultValue={f.name} onBlur={(e) => e.target.value.trim() && e.target.value !== f.name && updFloor(f, { name: e.target.value })} /></td>
                  <td style={{ width: 70 }}><input type="text" defaultValue={f.level ?? ''} onBlur={(e) => String(f.level ?? '') !== e.target.value && updFloor(f, { level: e.target.value === '' ? null : e.target.value })} /></td>
                  <td><input type="checkbox" style={{ width: 'auto' }} checked={f.active === 1} onChange={(e) => updFloor(f, { active: e.target.checked })} /></td>
                  <td><input type="checkbox" style={{ width: 'auto' }} checked={!!f.counted} onChange={(e) => updFloor(f, { counted: e.target.checked })} /></td>
                  <td>{f.simulators}</td>
                  <td><button className="btn tiny muted" onClick={() => delFloor(f)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <input type="text" placeholder="New floor, e.g. Ground" value={floorName} onChange={(e) => setFloorName(e.target.value)} />
            <input type="text" placeholder="Level" style={{ width: 70 }} value={floorLevel} onChange={(e) => setFloorLevel(e.target.value)} />
            <button className="btn tiny secondary" onClick={addFloor} disabled={!floorName.trim()}>Add floor</button>
          </div>
        </div>

        <div>
          <h3 style={{ fontSize: 13.5 }}>Rooms</h3>
          <table className="summary-table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead><tr><th>Name</th><th>Floor</th><th>Active</th><th title="Has its own Simulators group">Counted</th><th>Sims</th><th /></tr></thead>
            <tbody>
              {rooms.length === 0 && <tr><td colSpan={6} className="hint">No room yet.</td></tr>}
              {rooms.map((rm) => (
                <tr key={rm.id}>
                  <td><input type="text" defaultValue={rm.name} onBlur={(e) => e.target.value.trim() && e.target.value !== rm.name && updRoom(rm, { name: e.target.value })} /></td>
                  <td>
                    <select value={rm.floor_id} onChange={(e) => updRoom(rm, { floor_id: e.target.value })}>
                      {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                  </td>
                  <td><input type="checkbox" style={{ width: 'auto' }} checked={rm.active === 1} onChange={(e) => updRoom(rm, { active: e.target.checked })} /></td>
                  <td><input type="checkbox" style={{ width: 'auto' }} checked={!!rm.counted} onChange={(e) => updRoom(rm, { counted: e.target.checked })} /></td>
                  <td>{rm.simulators}</td>
                  <td><button className="btn tiny muted" onClick={() => delRoom(rm)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
            <input type="text" placeholder="New room, e.g. Main hall" value={roomName} onChange={(e) => setRoomName(e.target.value)} />
            <select value={roomFloor} onChange={(e) => setRoomFloor(e.target.value)} disabled={floors.length === 0}>
              <option value="">{floors.length === 0 ? 'add a floor first' : '— floor —'}</option>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
            <button className="btn tiny secondary" onClick={addRoom} disabled={!roomName.trim() || !roomFloor}>Add room</button>
          </div>
        </div>
      </div>

      {(lounge.groups || []).length > 0 && (
        <p className="hint" style={{ marginTop: 8 }}>Groups: {lounge.groups.map((g) => `${g.name} (${g.members})`).join(' · ')}</p>
      )}
      {msg && <p className={`status-line ${msg.ok ? 'ok' : 'err'}`} style={{ marginTop: 6 }}>{msg.text}</p>}
    </div>
  );
}

function ImportPreview({ onImported }) {
  const [preview, setPreview] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function load() {
    setBusy(true);
    setMsg(null);
    const r = await ucS60ImportPreview();
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.data?.error || `HTTP ${r.status}` }); return; }
    setPreview(r.data);
    setPicked(new Set((r.data.candidates || []).filter((c) => c.likely_lounge && !c.already_lounge).map((c) => c.partner_id)));
  }
  function toggle(id) {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id); else n.add(id);
    setPicked(n);
  }
  async function doImport() {
    setBusy(true);
    const r = await ucS60ImportLounges([...picked]);
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.data?.error || `HTTP ${r.status}` }); return; }
    setMsg({ ok: true, text: `${r.data.created.length} lounge(s) created${r.data.created.length ? `: ${r.data.created.map((c) => c.short_name).join(', ')}` : ''}.${r.data.skipped.length ? ` Skipped: ${r.data.skipped.join('; ')}.` : ''}` });
    setPreview(null);
    onImported();
  }

  return (
    <div>
      <div className="btn-row">
        <button className="btn secondary" onClick={load} disabled={busy}>{preview ? 'Refresh the preview' : 'Import lounges from Odoo…'}</button>
        {preview && <button className="btn muted" onClick={() => setPreview(null)}>Cancel</button>}
      </div>
      {preview && (
        <>
          <p className="hint" style={{ marginTop: 6 }}>
            <strong>Filter:</strong> {preview.filter}. Odoo has no field that marks a contact as a lounge, so this is “everywhere an RU-owned
            simulator stands” — it includes head office, legal entities and customer sites. <strong>Tick the real lounges</strong>; contacts
            named “Racing Lounge …” are pre-ticked as a hint only.
          </p>
          <table className="summary-table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead><tr><th /><th>Odoo contact (Product Location)</th><th>Simulators</th><th>Owner(s)</th><th>Example internal references</th><th>Would become</th></tr></thead>
            <tbody>
              {preview.candidates.length === 0 && <tr><td colSpan={6} className="hint">No candidate found.</td></tr>}
              {preview.candidates.map((c) => (
                <tr key={c.partner_id} style={c.already_lounge ? { color: '#999' } : picked.has(c.partner_id) ? { background: '#eef2fd' } : undefined}>
                  <td><input type="checkbox" style={{ width: 'auto' }} disabled={!!c.already_lounge} checked={picked.has(c.partner_id)} onChange={() => toggle(c.partner_id)} /></td>
                  <td><strong>{c.name}</strong> <span className="hint">#{c.partner_id}</span></td>
                  <td>{c.simulators}</td>
                  <td style={{ fontSize: 12 }}>{c.owners.join(', ')}</td>
                  <td style={{ fontSize: 12 }}>{c.example_refs.join(' · ')}</td>
                  <td style={{ fontSize: 12 }}>{c.already_lounge ? <>already lounge “{c.already_lounge}”</> : <>“{c.short_name}”, {c.time_zone}, open</>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="btn-row" style={{ marginTop: 6 }}>
            <button className="btn" onClick={doImport} disabled={busy || picked.size === 0}>Import {picked.size} selected</button>
          </div>
        </>
      )}
      {msg && <p className={`status-line ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
    </div>
  );
}

export default function UcS60LoungesPage() {
  const [lounges, setLounges] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg, run] = useBusy();
  const [nl, setNl] = useState({ name: '', short_name: '', time_zone: 'Europe/Zurich', status: 'onboarding' });
  const [openId, setOpenId] = useState(null);
  const [ticked, setTicked] = useState(new Set());
  const [showNew, setShowNew] = useState(false);
  const [cleanups, setCleanups] = useState([]);
  const [odooBaseUrl, setOdooBaseUrl] = useState(null);

  const reload = useCallback(async () => {
    const r = await ucS60Lounges();
    if (r.ok) { setLounges(r.data?.lounges || []); setCleanups(r.data?.odoo_cleanups || []); setOdooBaseUrl(r.data?.odoo_base_url || null); setError(''); } else setError(r.data?.error || `HTTP ${r.status}`);
  }, []);
  useEffect(() => { reload(); }, [reload]);

  // Follow pending Odoo writes (cross-references, clean-ups) while there are some.
  const anyPending = (lounges || []).some((l) => l.odoo_ref_state === 'pending') || cleanups.length > 0;
  useEffect(() => {
    if (!anyPending) return undefined;
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [anyPending, reload]);

  async function create() {
    const r = await run(() => ucS60CreateLounge(nl), 'Lounge created.');
    if (r.ok) { setNl({ name: '', short_name: '', time_zone: 'Europe/Zurich', status: 'onboarding' }); setShowNew(false); setOpenId(r.data?.id || null); reload(); }
  }
  function tick(id) {
    const n = new Set(ticked);
    if (n.has(id)) n.delete(id); else n.add(id);
    setTicked(n);
  }
  async function deleteTicked() {
    const list = (lounges || []).filter((l) => ticked.has(l.id));
    if (!window.confirm(`Delete ${list.length} lounge(s) with their floors, rooms and groups?\nTheir cross-references in Odoo are cleared too.\n\n${list.map((l) => l.name).join('\n')}`)) return;
    const failed = [];
    for (const l of list) {
      const r = await ucS60DeleteLounge(l.id);
      if (!r.ok) failed.push(`${l.name}: ${r.data?.error || r.status}`);
    }
    setTicked(new Set());
    if (list.some((l) => l.id === openId)) setOpenId(null);
    setMsg(failed.length ? { ok: false, text: `Not deleted — ${failed.join('; ')}` } : { ok: true, text: `${list.length} lounge(s) deleted.` });
    reload();
  }

  const all = lounges || [];
  const deletable = all.filter((l) => l.simulators === 0);
  const open = all.find((l) => l.id === openId) || null;

  return (
    <div>
      <div className="card">
        <h2>UC-S-60 — Lounges, floors &amp; rooms</h2>
        <p className="desc">
          Stand-in for lounge onboarding, so that step 5 of <a href="#/uc-s-60/simulator-added-to-fleet">Simulator added to the fleet</a> can
          offer the rooms defined for a lounge (<code>UC-S-60 - Target Data Model.md</code> §3.1–3.2). A room is on one floor; a simulator
          points to a room and its floor is the room's. Each lounge has a Simulators group; “Counted” on a floor or room gives it its own
          group. Proof of concept.
        </p>
        <ImportPreview onImported={reload} />
      </div>

      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Lounges ({all.length})</h2>
          <span className="hint">Click a lounge to edit it, its floors and rooms. Tick lounges to delete several (only those without simulators).</span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button className="btn tiny muted" onClick={deleteTicked} disabled={ticked.size === 0}>Delete {ticked.size || ''} selected</button>
            <button className="btn tiny secondary" onClick={() => setShowNew(!showNew)}>{showNew ? 'Cancel' : '+ New lounge'}</button>
          </span>
        </div>

        {showNew && (
          <div style={{ marginTop: 8, padding: 8, background: '#f6f8fc', borderRadius: 6 }}>
            <div className="row">
              <div><label>Name</label><input type="text" value={nl.name} onChange={(e) => setNl({ ...nl, name: e.target.value })} placeholder="Racing Lounge Madrid Pop-Up" /></div>
              <div><label>Short name</label><input type="text" value={nl.short_name} onChange={(e) => setNl({ ...nl, short_name: e.target.value })} placeholder="Madrid Pop-Up" /></div>
              <div><label>Time zone</label><input type="text" value={nl.time_zone} onChange={(e) => setNl({ ...nl, time_zone: e.target.value })} /></div>
              <div>
                <label>Status</label>
                <select value={nl.status} onChange={(e) => setNl({ ...nl, status: e.target.value })}>{STATUSES.map((st) => <option key={st}>{st}</option>)}</select>
              </div>
            </div>
            <div className="btn-row"><button className="btn tiny" onClick={create} disabled={!nl.name.trim() || !nl.short_name.trim()}>Create lounge</button></div>
          </div>
        )}

        <div style={{ overflow: 'auto', marginTop: 8 }}>
          <table className="summary-table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th>
                  <input type="checkbox" style={{ width: 'auto' }} title="Tick all lounges without simulators"
                    checked={deletable.length > 0 && deletable.every((l) => ticked.has(l.id))}
                    onChange={(e) => setTicked(e.target.checked ? new Set(deletable.map((l) => l.id)) : new Set())} />
                </th>
                <th>Name</th><th>Short name</th><th>Status</th><th>Odoo contact</th><th title="The contact's Platform Reference = this lounge's id">Odoo cross-ref</th><th>Time zone</th><th>Floors</th><th>Rooms</th><th>Simulators</th>
              </tr>
            </thead>
            <tbody>
              {lounges && all.length === 0 && <tr><td colSpan={10} className="hint">No lounge yet — import them from Odoo or create one.</td></tr>}
              {all.map((l) => (
                <tr key={l.id} onClick={() => setOpenId(openId === l.id ? null : l.id)} style={{ cursor: 'pointer', ...(openId === l.id ? { background: '#eef2fd' } : {}) }}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" style={{ width: 'auto' }} disabled={l.simulators > 0} title={l.simulators > 0 ? 'Has simulators' : ''}
                      checked={ticked.has(l.id)} onChange={() => tick(l.id)} />
                  </td>
                  <td><strong>{l.name}</strong></td>
                  <td>{l.short_name}</td>
                  <td><span className="pill">{l.status}</span></td>
                  <td style={{ fontSize: 12 }}>{l.odoo_partner_id ? <>{l.odoo_partner_name || ''} <span className="hint">#{l.odoo_partner_id}</span></> : <span className="hint">not linked</span>}</td>
                  <td style={{ fontSize: 12 }} onClick={(e) => e.stopPropagation()}>{l.odoo_partner_id ? <OdooRefBadge l={l} reload={reload} /> : <span className="hint">—</span>}</td>
                  <td style={{ fontSize: 12 }}>{l.time_zone}</td>
                  <td>{(l.floors || []).length}</td>
                  <td>{(l.rooms || []).length}</td>
                  <td>{l.simulators}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {msg && <p className={`status-line ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
        {error && <p className="status-line err">{error}</p>}
        {cleanups.length > 0 && (
          <div style={{ marginTop: 10, padding: 8, background: '#fff8e6', borderRadius: 6, fontSize: 12.5 }}>
            <strong>Odoo clean-ups still pending ({cleanups.length})</strong> — Odoo contacts whose cross-reference must be cleared after a lounge was
            deleted or unlinked. Tried again automatically until done.
            <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
              {cleanups.map((c) => (
                <li key={c.id}>
                  {c.target.replace('res.partner:', 'Odoo contact #')} — {c.reason}{c.lounge_name ? ` (${c.lounge_name})` : ''}; {c.attempts} attempt(s)
                  {c.last_error ? <span className="status-line err" style={{ display: 'block', fontSize: 11 }}>{c.last_error}</span> : null}
                  <button className="btn tiny secondary" style={{ marginLeft: 6 }} onClick={async () => { await ucS60RetryOutbox(c.id); reload(); }}>Retry now</button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {open && <LoungeCard key={open.id} lounge={open} reload={reload} onClose={() => setOpenId(null)} odooBaseUrl={odooBaseUrl} />}
    </div>
  );
}
