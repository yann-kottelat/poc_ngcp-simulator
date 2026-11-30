import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity } from '../api.js';
import { DAY_OF_WEEK_OPTIONS, DEFAULT_DAY_OF_WEEK } from '../constants.js';

// Admin › Outlets › Outlets › "Scheduled conversions" tab — three independent,
// day/time-boxed substitution grids stacked on the same tab (per the
// screenshot this was built from): Price levels (the "happy hour" mechanism),
// Subsidies, and ABC. Same nested-under-the-open-Shop shape as
// ShopTypesOwnersTab.jsx (a brand new Shop has no Id yet, so — same
// limitation, same message — pass shopId={null} while still in create mode
// and this just explains that instead of rendering the three grids).
//
// Backed by three real, separate tcPOS entities, one per grid — confirmed
// from kumo_api_reference_full_v2.md — each just `{ Id, ConcurrencyCode,
// ShopId, DayOfWeek, StartTime, EndTime, From<X>Id, To<X>Id }`:
//   PricelevelConversions  (FromPricelevelId/ToPricelevelId, both FK → Pricelevels, both required)
//   SubsidyConversions     (FromSubsidyId required, ToSubsidyId nullable — neither is FK-annotated
//                           in the swagger, but the manual's "Environment > Subsidies" points at Subsidies)
//   AbcConversions         (FromAbcId/ToAbcId, both FK → Abc, both required)
// `StartTime`/`EndTime` are plain `int32` minutes-since-midnight (0-1439,
// matching the manual's own 00:00/23:59 default) — not a time string — so
// this UI uses <input type="time"> and converts both ways.
//
// Pricelevels/Subsidies/Abc are fetched here read-only, purely to populate
// the From/To dropdowns — same "pick an existing one, don't create it here"
// boundary ShopTypesOwnersTab draws for Shop types/owners (those at least
// offer inline creation; these three don't, since Subsidies alone has ~30
// fields including several required ones — well outside a dropdown-side
// "quick add"). If the shop you're configuring needs a Pricelevel/Subsidy/Abc
// that doesn't exist yet, create it in tcPOS Admin first, then come back here.
const PRICELEVEL_CONVERSIONS_PATH = '/api/erp/1.0/PricelevelConversions';
const SUBSIDY_CONVERSIONS_PATH = '/api/erp/1.0/SubsidyConversions';
const ABC_CONVERSIONS_PATH = '/api/erp/1.0/AbcConversions';
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';
const SUBSIDIES_PATH = '/api/erp/1.0/Subsidies';
const ABC_PATH = '/api/erp/1.0/Abc';

function dayLabel(value) {
  const found = DAY_OF_WEEK_OPTIONS.find(([v]) => v === String(value));
  return found ? found[1] : `#${value}`;
}

function minutesToTimeInput(minutes) {
  if (minutes === null || minutes === undefined) return '00:00';
  const h = Math.floor(minutes / 60).toString().padStart(2, '0');
  const m = (minutes % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
}

function timeInputToMinutes(value, fallback) {
  if (!value) return fallback;
  const [h, m] = value.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return fallback;
  return h * 60 + m;
}

function itemLabel(items, id) {
  if (id === null || id === undefined || id === '') return '—';
  const it = (items || []).find((x) => x.Id === Number(id));
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter((v) => v !== null && v !== undefined && v !== '').join(' — ') || `#${id}`;
}

// One reusable day/time-boxed conversion grid — Price levels/Subsidies/ABC
// are the same shape (Day of week, From time, To time, From X, To X), so all
// three share this one component rather than being duplicated three times.
function ConversionGrid({
  title, shopId, rows, fromLookup, toLookup, fromField, toField, fromLabel, toLabel,
  toRequired = true, path, proxyCall, onRefresh,
}) {
  const [day, setDay] = useState(DEFAULT_DAY_OF_WEEK);
  const [fromTime, setFromTime] = useState('00:00');
  const [toTime, setToTime] = useState('23:59');
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  // Edit-in-place — separate state from the "Add new row" form above so
  // editing an existing row never disturbs whatever's half-typed in the add
  // form. Same shape as SubsidiesManagerPage.jsx's three child grids.
  const [editingId, setEditingId] = useState(null);
  const [editDay, setEditDay] = useState(DEFAULT_DAY_OF_WEEK);
  const [editFromTime, setEditFromTime] = useState('00:00');
  const [editToTime, setEditToTime] = useState('23:59');
  const [editFromId, setEditFromId] = useState('');
  const [editToId, setEditToId] = useState('');

  const mine = (rows || []).filter((r) => r.ShopId === shopId);

  function startEdit(row) {
    setEditingId(row.Id);
    setEditDay(String(row.DayOfWeek));
    setEditFromTime(minutesToTimeInput(row.StartTime));
    setEditToTime(minutesToTimeInput(row.EndTime));
    setEditFromId(row[fromField] == null ? '' : String(row[fromField]));
    setEditToId(row[toField] == null ? '' : String(row[toField]));
    setStatus({ text: '', cls: '' });
  }

  function cancelEdit() {
    setEditingId(null);
  }

  async function handleSaveEdit(row) {
    if (!editFromId || (toRequired && !editToId)) {
      setStatus({ text: `${fromLabel} required${toRequired ? `, and ${toLabel.toLowerCase()} required` : ''}.`, cls: 'err' });
      return;
    }
    const body = {
      DayOfWeek: Number(editDay),
      StartTime: timeInputToMinutes(editFromTime, 0),
      EndTime: timeInputToMinutes(editToTime, 1439),
      [fromField]: Number(editFromId),
    };
    body[toField] = editToId ? Number(editToId) : null;
    setStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, path, row.Id, body);
    if (result.ok) {
      await onRefresh();
      setEditingId(null);
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleAdd() {
    if (!fromId || (toRequired && !toId)) {
      setStatus({ text: `${fromLabel} required${toRequired ? `, and ${toLabel.toLowerCase()} required` : ''}.`, cls: 'err' });
      return;
    }
    const body = {
      ShopId: shopId,
      DayOfWeek: Number(day),
      StartTime: timeInputToMinutes(fromTime, 0),
      EndTime: timeInputToMinutes(toTime, 1439),
      [fromField]: Number(fromId),
    };
    if (toId) body[toField] = Number(toId);
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, path, body);
    if (result.ok) {
      await onRefresh();
      setFromId('');
      setToId('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(row) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, path, row.Id);
    if (result.ok) {
      await onRefresh();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div className="location-group">
      <div className="location-group-header">{title}</div>
      {mine.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>No {title.toLowerCase()} rows yet.</p>
      ) : (
        <table className="summary-table" style={{ marginTop: 6 }}>
          <thead>
            <tr>
              <th>Day of week</th><th>From time</th><th>To time</th><th>{fromLabel}</th><th>{toLabel}</th><th />
            </tr>
          </thead>
          <tbody>
            {mine.map((row) => {
              const isEditing = editingId === row.Id;
              if (!isEditing) {
                return (
                  <tr key={row.Id}>
                    <td>{dayLabel(row.DayOfWeek)}</td>
                    <td>{minutesToTimeInput(row.StartTime)}</td>
                    <td>{minutesToTimeInput(row.EndTime)}</td>
                    <td>{itemLabel(fromLookup, row[fromField])}</td>
                    <td>{itemLabel(toLookup, row[toField])}</td>
                    <td>
                      <button className="edit-pencil" title="Edit this row" onClick={() => startEdit(row)}>✎</button>
                      <button className="remove-x" title="Remove this row" onClick={() => handleRemove(row)}>×</button>
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={row.Id}>
                  <td>
                    <select value={editDay} onChange={(e) => setEditDay(e.target.value)}>
                      {DAY_OF_WEEK_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </td>
                  <td><input type="time" value={editFromTime} onChange={(e) => setEditFromTime(e.target.value)} /></td>
                  <td><input type="time" value={editToTime} onChange={(e) => setEditToTime(e.target.value)} /></td>
                  <td>
                    <select value={editFromId} onChange={(e) => setEditFromId(e.target.value)}>
                      <option value="">{fromLabel}…</option>
                      {(fromLookup || []).map((it) => <option key={it.Id} value={it.Id}>{itemLabel(fromLookup, it.Id)}</option>)}
                    </select>
                  </td>
                  <td>
                    <select value={editToId} onChange={(e) => setEditToId(e.target.value)}>
                      <option value="">{toRequired ? `${toLabel}…` : `${toLabel} (none)`}</option>
                      {(toLookup || []).map((it) => <option key={it.Id} value={it.Id}>{itemLabel(toLookup, it.Id)}</option>)}
                    </select>
                  </td>
                  <td>
                    <button className="btn secondary tiny" onClick={() => handleSaveEdit(row)}>Save</button>
                    <button className="btn muted tiny" style={{ marginLeft: 4 }} onClick={cancelEdit}>Cancel</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff', flexWrap: 'wrap' }}>
        <select value={day} onChange={(e) => setDay(e.target.value)}>
          {DAY_OF_WEEK_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input type="time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} />
        <span>–</span>
        <input type="time" value={toTime} onChange={(e) => setToTime(e.target.value)} />
        <select className="grow" value={fromId} onChange={(e) => setFromId(e.target.value)}>
          <option value="">{fromLabel}…</option>
          {(fromLookup || []).map((it) => <option key={it.Id} value={it.Id}>{itemLabel(fromLookup, it.Id)}</option>)}
        </select>
        <span>→</span>
        <select className="grow" value={toId} onChange={(e) => setToId(e.target.value)}>
          <option value="">{toRequired ? `${toLabel}…` : `${toLabel} (none)`}</option>
          {(toLookup || []).map((it) => <option key={it.Id} value={it.Id}>{itemLabel(toLookup, it.Id)}</option>)}
        </select>
        <button className="btn secondary tiny" onClick={handleAdd}>Add</button>
      </div>
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

export default function ShopScheduledConversionsTab({ proxyCall, shopId }) {
  const [pricelevels, setPricelevels] = useState([]);
  const [subsidies, setSubsidies] = useState([]);
  const [abcAreas, setAbcAreas] = useState([]);
  const [pricelevelConversions, setPricelevelConversions] = useState([]);
  const [subsidyConversions, setSubsidyConversions] = useState([]);
  const [abcConversions, setAbcConversions] = useState([]);
  const [loaded, setLoaded] = useState(false);

  async function loadPricelevels() {
    const result = await fetchKumoEntities(proxyCall, PRICELEVELS_PATH);
    if (result.ok && Array.isArray(result.data)) setPricelevels(result.data);
  }
  async function loadSubsidies() {
    const result = await fetchKumoEntities(proxyCall, SUBSIDIES_PATH);
    if (result.ok && Array.isArray(result.data)) setSubsidies(result.data);
  }
  async function loadAbc() {
    const result = await fetchKumoEntities(proxyCall, ABC_PATH);
    if (result.ok && Array.isArray(result.data)) setAbcAreas(result.data);
  }
  async function loadPricelevelConversions() {
    const result = await fetchKumoEntities(proxyCall, PRICELEVEL_CONVERSIONS_PATH);
    if (result.ok && Array.isArray(result.data)) setPricelevelConversions(result.data);
  }
  async function loadSubsidyConversions() {
    const result = await fetchKumoEntities(proxyCall, SUBSIDY_CONVERSIONS_PATH);
    if (result.ok && Array.isArray(result.data)) setSubsidyConversions(result.data);
  }
  async function loadAbcConversions() {
    const result = await fetchKumoEntities(proxyCall, ABC_CONVERSIONS_PATH);
    if (result.ok && Array.isArray(result.data)) setAbcConversions(result.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([
      loadPricelevels(), loadSubsidies(), loadAbc(),
      loadPricelevelConversions(), loadSubsidyConversions(), loadAbcConversions(),
    ]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure scheduled conversions.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Pricelevels / Subsidies / Abc…</p>;

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        During the day/time window set on each row, FrontEnd substitutes the "To" value for the "From" one on
        every till in this shop — the transaction itself keeps its original price level, only the looked-up
        value changes. Pricelevels/Subsidies/Abc areas are managed elsewhere in tcPOS Admin; pick an existing
        one here.
      </p>
      <ConversionGrid
        title="Price levels (happy hour)" shopId={shopId} rows={pricelevelConversions}
        fromLookup={pricelevels} toLookup={pricelevels}
        fromField="FromPricelevelId" toField="ToPricelevelId"
        fromLabel="From pricelevel" toLabel="To pricelevel"
        path={PRICELEVEL_CONVERSIONS_PATH} proxyCall={proxyCall} onRefresh={loadPricelevelConversions}
      />
      <ConversionGrid
        title="Subsidies" shopId={shopId} rows={subsidyConversions}
        fromLookup={subsidies} toLookup={subsidies}
        fromField="FromSubsidyId" toField="ToSubsidyId"
        fromLabel="From subsidy" toLabel="To subsidy" toRequired={false}
        path={SUBSIDY_CONVERSIONS_PATH} proxyCall={proxyCall} onRefresh={loadSubsidyConversions}
      />
      <ConversionGrid
        title="ABC" shopId={shopId} rows={abcConversions}
        fromLookup={abcAreas} toLookup={abcAreas}
        fromField="FromAbcId" toField="ToAbcId"
        fromLabel="From abc" toLabel="To abc"
        path={ABC_CONVERSIONS_PATH} proxyCall={proxyCall} onRefresh={loadAbcConversions}
      />
    </div>
  );
}
