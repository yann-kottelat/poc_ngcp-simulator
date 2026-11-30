import { useCallback, useEffect, useState } from 'react';
import { ucS60Colours, ucS60ImportColours, ucS60CreateColour, ucS60UpdateColour, ucS60MergeColour, ucS60DeleteColour } from '../api.js';

// UC-S-60 — Simulator colours (2026-11-19). "UC-S-60 - Target Data Model.md" §3.9 simulator_colour.
//
// Yann: "List the possible colors from Odoo, import them as well in a table to provide it for me to choose from."
// Odoo has no colour list (stock.lot.x_studio_color_1 is free text), so the import takes the distinct values typed
// on simulator lots, merges spellings that differ only by case, and proposes sticker colour / RAL from those lots.
// Here the list is tidied (rename, sticker, RAL, deactivate, merge duplicates); step 5 of UC-S-60 picks from it.
// Renaming or merging a colour re-sends the colour to Odoo for every simulator that uses it (NGCP is the master).
// Proof of concept only.

function ColourRow({ c, all, reload, setMsg }) {
  const [mergeTo, setMergeTo] = useState('');
  async function upd(body, ok = 'Saved.') {
    const r = await ucS60UpdateColour(c.id, body);
    setMsg(r.ok ? { ok: true, text: r.data?.odoo_writes_queued ? `${ok} Odoo colour re-sent for ${r.data.odoo_writes_queued} simulator(s).` : ok } : { ok: false, text: r.data?.error || `HTTP ${r.status}` });
    reload();
  }
  async function merge() {
    const target = all.find((x) => x.id === mergeTo);
    if (!target || !window.confirm(`Merge “${c.name}” into “${target.name}”?\n\nIts simulators get “${target.name}” (also in Odoo) and “${c.name}” is removed from the list.`)) return;
    const r = await ucS60MergeColour(c.id, mergeTo);
    setMsg(r.ok ? { ok: true, text: `Merged into “${target.name}” (${r.data.simulators_moved} simulator(s) moved).` } : { ok: false, text: r.data?.error || `HTTP ${r.status}` });
    setMergeTo('');
    reload();
  }
  async function remove() {
    const r = await ucS60DeleteColour(c.id);
    setMsg(r.ok ? { ok: true, text: `“${c.name}” deleted.` } : { ok: false, text: r.data?.error || `HTTP ${r.status}` });
    reload();
  }
  return (
    <tr style={c.active === 1 ? undefined : { color: '#999' }}>
      <td><input type="text" defaultValue={c.name} onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && upd({ name: e.target.value }, 'Renamed.')} /></td>
      <td><input type="text" defaultValue={c.sticker_colour || ''} placeholder="—" onBlur={(e) => e.target.value !== (c.sticker_colour || '') && upd({ sticker_colour: e.target.value })} /></td>
      <td><input type="text" defaultValue={c.ral_code || ''} placeholder="—" onBlur={(e) => e.target.value !== (c.ral_code || '') && upd({ ral_code: e.target.value })} /></td>
      <td><input type="checkbox" style={{ width: 'auto' }} checked={c.active === 1} onChange={(e) => upd({ active: e.target.checked }, e.target.checked ? 'Activated.' : 'Deactivated: no longer offered at step 5.')} /></td>
      <td style={{ fontSize: 12 }}>
        {c.odoo_lots ?? '—'}
        {c.odoo_spellings && c.odoo_spellings.length > 0 && <div className="hint">as {c.odoo_spellings.join(' · ')}</div>}
        {c.aliases && <div className="hint" title="Old spellings kept after a rename or merge: a re-import won't add them back, step 5 recognises them">aliases: {c.aliases}</div>}
      </td>
      <td>{c.simulators}</td>
      <td style={{ whiteSpace: 'nowrap' }}>
        <select value={mergeTo} onChange={(e) => setMergeTo(e.target.value)} style={{ width: 160 }}>
          <option value="">merge into…</option>
          {all.filter((x) => x.id !== c.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button className="btn tiny secondary" style={{ marginLeft: 4 }} disabled={!mergeTo} onClick={merge}>Merge</button>
        <button className="btn tiny muted" style={{ marginLeft: 4 }} disabled={c.simulators > 0} title={c.simulators > 0 ? 'Used by simulators: merge or deactivate' : ''} onClick={remove}>Delete</button>
      </td>
    </tr>
  );
}

export default function UcS60ColoursPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState(null);
  const [imported, setImported] = useState(null);
  const [busy, setBusy] = useState(false);
  const [nc, setNc] = useState({ name: '', sticker_colour: '', ral_code: '' });

  const reload = useCallback(async () => {
    const r = await ucS60Colours();
    if (r.ok) { setData(r.data); setError(''); } else setError(r.data?.error || `HTTP ${r.status}`);
  }, []);
  useEffect(() => { reload(); }, [reload]);

  async function doImport() {
    setBusy(true);
    const r = await ucS60ImportColours();
    setBusy(false);
    if (r.ok) { setImported(r.data); setMsg(null); reload(); } else setMsg({ ok: false, text: r.data?.error || `HTTP ${r.status}` });
  }
  async function create() {
    const r = await ucS60CreateColour(nc);
    setMsg(r.ok ? { ok: true, text: `“${nc.name}” added.` } : { ok: false, text: r.data?.error || `HTTP ${r.status}` });
    if (r.ok) { setNc({ name: '', sticker_colour: '', ral_code: '' }); reload(); }
  }

  const colours = data?.colours || [];
  return (
    <div>
      <div className="card">
        <h2>UC-S-60 — Simulator colours</h2>
        <p className="desc">
          The colour list that step 5 of <a href="#/uc-s-60/simulator-added-to-fleet">Simulator added to the fleet</a> picks from
          (<code>ngcp_simulator_colour</code>, <code>UC-S-60 - Target Data Model.md</code> §3.9). Odoo has no colour list: <code>stock.lot.x_studio_color_1</code> is
          free text, so the import takes the distinct values typed on simulators (any owner, active or retired), merges spellings that differ only by
          case, and takes the sticker colour and colour code most used with each. It adds the colours not in the list yet and fills an empty
          sticker colour / code of the colours already there; a value set in NGCP is never overwritten (differences are reported).
          Tidy the list here: rename, deactivate vague ones, merge duplicates. A renamed or merged spelling is kept as an alias, so a
          re-import does not add it back and step 5 still recognises Odoo's old text. Proof of concept.
        </p>
        <div className="btn-row">
          <button className="btn secondary" onClick={doImport} disabled={busy}>{busy ? 'Importing…' : 'Import colours from Odoo'}</button>
        </div>
        {imported && (
          <div className="status-line ok" style={{ marginTop: 6 }}>
            {imported.distinct_in_odoo} distinct colour(s) in Odoo — {imported.created.length} added, {imported.already_in_table.length} already in the list
            {imported.filled?.length ? <>, sticker colour / code filled in for {imported.filled.length}</> : null}.
            {imported.filled?.length > 0 && (
              <div className="hint">Filled from Odoo: {imported.filled.map((f) => `${f.name} (${[f.sticker_colour && `stickers ${f.sticker_colour}`, f.ral_code].filter(Boolean).join(', ')})`).join(' · ')}</div>
            )}
            {imported.differs_kept_ngcp?.length > 0 && (
              <div className="hint" style={{ color: 'var(--warn)' }}>Different in Odoo, NGCP value kept: {imported.differs_kept_ngcp.join(' · ')}</div>
            )}
            {imported.odoo_without_sticker_or_code?.length > 0 && (
              <div className="hint">No sticker colour or code on any simulator in Odoo for: {imported.odoo_without_sticker_or_code.join(', ')}</div>
            )}
            {imported.created.some((c) => c.merged_spellings) && (
              <div className="hint">Merged spellings: {imported.created.filter((c) => c.merged_spellings).map((c) => `${c.merged_spellings.join(' / ')} → ${c.name}`).join(' · ')}</div>
            )}
            {[...imported.created, ...(imported.filled || [])].some((c) => c.ral_variants) && (
              <div className="hint">Several codes in Odoo for: {[...imported.created, ...(imported.filled || [])].filter((c) => c.ral_variants).map((c) => `${c.name} (${c.ral_variants.join(' / ')} — kept ${c.ral_code})`).join(' · ')}</div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <h2 style={{ fontSize: 15 }}>Colours ({colours.length}, {colours.filter((c) => c.active === 1).length} active)</h2>
        {data?.odoo_error && <p className="status-line warn">Odoo usage could not be read: {data.odoo_error}</p>}
        <div style={{ overflow: 'auto' }}>
          <table className="summary-table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead>
              <tr><th>Name (written to Odoo)</th><th>Sticker colour</th><th>Colour code (RAL / Pantone)</th><th>Active</th><th>Simulators in Odoo</th><th>In the NGCP fleet</th><th /></tr>
            </thead>
            <tbody>
              {data && colours.length === 0 && <tr><td colSpan={7} className="hint">The list is empty — import the colours from Odoo, or add one below.</td></tr>}
              {colours.map((c) => <ColourRow key={`${c.id}-${c.name}`} c={c} all={colours} reload={reload} setMsg={setMsg} />)}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          <input type="text" placeholder="New colour, e.g. Green Dark" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} />
          <input type="text" placeholder="Sticker colour" value={nc.sticker_colour} onChange={(e) => setNc({ ...nc, sticker_colour: e.target.value })} />
          <input type="text" placeholder="RAL / Pantone" value={nc.ral_code} onChange={(e) => setNc({ ...nc, ral_code: e.target.value })} />
          <button className="btn tiny secondary" onClick={create} disabled={!nc.name.trim()}>Add colour</button>
        </div>
        {msg && <p className={`status-line ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
        {error && <p className="status-line err">{error}</p>}
      </div>
    </div>
  );
}
