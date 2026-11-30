import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Pricelevel fallback chain" tab — per two
// screenshots of the real Admin screen: an "Insert new pricelevel" box
// (Select pricelevel of interest / Select alternative pricelevel / a "+"
// button) and a "Move alternative pricelevels in priority order (top row
// gets highest priority)" grid with Up/Down/Delete controls.
//
// Confirmed via the manual's own "Admin - Outlets - Pricelevel fallback
// chain" section (manual page ~780): "In this form it is possible to set up
// alternative price levels to be used when FrontEnd does not succeed in
// locating the price on the price level of interest." One pricelevel of
// interest can have several alternative pricelevels, tried in priority
// order (top = highest priority) until a price is found.
//
// Confirmed real Kumo entity: `PricelevelFallbacks` (kumo_api_reference_
// full_v2.md) — `{ Id, ConcurrencyCode, ShopId (FK→Shops), PricelevelId
// (FK→Pricelevels), AltPricelevelId (FK→Pricelevels), Priority (double) }`.
// This IS a per-Shop table (has its own ShopId FK, confirmed by checking the
// raw swagger paths too — full CRUD: get/post/put/patch/delete all exist,
// same as every other entity in this app), matching its placement as a
// per-Shop tab rather than a global Pricelevels-only setting.
//
// UI departs slightly from the real desktop app's "select a row, then use
// side Up/Down/Delete buttons" pattern — same departure this app already
// makes everywhere else (edit-pencil/remove-x directly on each row instead
// of a separate selection + toolbar) — so each alternative row gets its own
// ↑/↓/× buttons rather than one shared selection state. Every action here
// (+Add, ↑/↓ reorder, × remove) persists to Kumo immediately, same as
// ShopTypesOwnersTab.jsx's assign groups — there's no separate Save button
// because there's nothing left in local-only state to save.
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
const PRICELEVEL_FALLBACKS_PATH = '/api/erp/1.0/PricelevelFallbacks';

function pricelevelLabel(pricelevels, id) {
  const it = (pricelevels || []).find((p) => p.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

export default function ShopPricelevelFallbackChainTab({ proxyCall, shopId }) {
  const [pricelevels, setPricelevels] = useState([]);
  const [fallbacks, setFallbacks] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const [newPricelevelId, setNewPricelevelId] = useState('');
  const [newAltPricelevelId, setNewAltPricelevelId] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadPricelevels() {
    const result = await fetchKumoEntities(proxyCall, PRICELEVELS_PATH);
    if (result.ok && Array.isArray(result.data)) setPricelevels(result.data);
  }

  async function loadFallbacks() {
    const result = await fetchKumoEntities(proxyCall, PRICELEVEL_FALLBACKS_PATH);
    if (result.ok && Array.isArray(result.data)) {
      setFallbacks(result.data.filter((f) => f.ShopId === shopId));
    }
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([loadPricelevels(), loadFallbacks()]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure the pricelevel
        fallback chain.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  // Group by PricelevelId ("pricelevel of interest"), each group's rows
  // sorted by Priority ascending — top row (lowest Priority number) gets
  // highest priority, matching the section header's own wording.
  const byPricelevel = new Map();
  fallbacks.forEach((f) => {
    if (!byPricelevel.has(f.PricelevelId)) byPricelevel.set(f.PricelevelId, []);
    byPricelevel.get(f.PricelevelId).push(f);
  });
  const groups = Array.from(byPricelevel.entries()).map(([pricelevelId, rows]) => ({
    pricelevelId,
    rows: rows.slice().sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0)),
  }));

  async function handleAdd() {
    if (!newPricelevelId || !newAltPricelevelId) return;
    const pId = Number(newPricelevelId);
    const altId = Number(newAltPricelevelId);
    const existingGroup = fallbacks.filter((f) => f.PricelevelId === pId);
    const maxPriority = existingGroup.reduce((m, f) => Math.max(m, f.Priority ?? 0), -1);
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, PRICELEVEL_FALLBACKS_PATH, {
      ShopId: shopId, PricelevelId: pId, AltPricelevelId: altId, Priority: maxPriority + 1,
    });
    if (result.ok) {
      await loadFallbacks();
      setNewAltPricelevelId('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, PRICELEVEL_FALLBACKS_PATH, row.Id);
    if (result.ok) {
      await loadFallbacks();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemoveGroup(group) {
    setStatus({ text: 'Removing entire chain…', cls: '' });
    const results = await Promise.all(group.rows.map((row) => deleteKumoEntity(proxyCall, PRICELEVEL_FALLBACKS_PATH, row.Id)));
    if (results.every((r) => r.ok)) {
      await loadFallbacks();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: '✘ Could not remove every row — see Activity log.', cls: 'err' });
    }
  }

  async function handleMove(group, index, direction) {
    const otherIndex = index + direction;
    if (otherIndex < 0 || otherIndex >= group.rows.length) return;
    const a = group.rows[index];
    const b = group.rows[otherIndex];
    setStatus({ text: 'Reordering…', cls: '' });
    const [resA, resB] = await Promise.all([
      updateKumoEntity(proxyCall, PRICELEVEL_FALLBACKS_PATH, a.Id, { Priority: b.Priority }),
      updateKumoEntity(proxyCall, PRICELEVEL_FALLBACKS_PATH, b.Id, { Priority: a.Priority }),
    ]);
    if (resA.ok && resB.ok) {
      await loadFallbacks();
      setStatus({ text: '✔ Reordered', cls: 'ok' });
    } else {
      setStatus({ text: '✘ Could not reorder — see Activity log.', cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        When FrontEnd can't find a price on the pricelevel of interest, it searches the alternative
        pricelevels below in priority order (top = highest priority) and sells at the first price found.
      </p>

      <div className="location-group">
        <div className="location-group-header">Insert new pricelevel</div>
        <div className="row">
          <div>
            <label className="opt">Select pricelevel of interest</label>
            <select value={newPricelevelId} onChange={(e) => setNewPricelevelId(e.target.value)}>
              <option value="">— select —</option>
              {pricelevels.map((p) => <option key={p.Id} value={p.Id}>{pricelevelLabel(pricelevels, p.Id)}</option>)}
            </select>
          </div>
          <div>
            <label className="opt">Select alternative pricelevel</label>
            <select value={newAltPricelevelId} onChange={(e) => setNewAltPricelevelId(e.target.value)}>
              <option value="">— select —</option>
              {pricelevels.map((p) => <option key={p.Id} value={p.Id}>{pricelevelLabel(pricelevels, p.Id)}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button
              className="btn secondary tiny"
              disabled={!newPricelevelId || !newAltPricelevelId || newPricelevelId === newAltPricelevelId}
              onClick={handleAdd}
            >
              + Add
            </button>
          </div>
        </div>
        {newPricelevelId && newAltPricelevelId && newPricelevelId === newAltPricelevelId && (
          <p className="desc" style={{ color: '#b00020' }}>A pricelevel can't be its own alternative.</p>
        )}
      </div>

      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">Move alternative pricelevels in priority order (top row gets highest priority)</div>
        {groups.length === 0 ? (
          <p className="desc" style={{ margin: '4px 0' }}>No alternative pricelevels configured yet.</p>
        ) : (
          groups.map((group) => (
            <div key={group.pricelevelId} style={{ marginTop: 10 }}>
              <div className="list-row" style={{ background: '#eee', fontWeight: 600 }}>
                <span className="grow">
                  Pricelevel: {pricelevelLabel(pricelevels, group.pricelevelId)} (Alternative pricelevels: {group.rows.length})
                </span>
                <button className="remove-x" title="Remove this entire fallback chain" onClick={() => handleRemoveGroup(group)}>×</button>
              </div>
              {group.rows.map((row, idx) => (
                <div className="list-row" key={row.Id} style={{ marginLeft: 20 }}>
                  <span className="grow">{pricelevelLabel(pricelevels, row.AltPricelevelId)}</span>
                  <button className="btn muted tiny" disabled={idx === 0} onClick={() => handleMove(group, idx, -1)}>↑</button>
                  <button className="btn muted tiny" disabled={idx === group.rows.length - 1} onClick={() => handleMove(group, idx, 1)}>↓</button>
                  <button className="remove-x" title="Remove this alternative pricelevel" onClick={() => handleRemove(row)}>×</button>
                </div>
              ))}
            </div>
          ))
        )}
        {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 10 }}>{status.text}</div>}
      </div>
    </div>
  );
}
