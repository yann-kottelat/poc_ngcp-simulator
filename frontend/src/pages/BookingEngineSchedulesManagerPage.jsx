import { Fragment, useEffect, useState } from 'react';

// A Resource's schedule (hapio_api_reference.md §5.2/§6.5-§6.7) — WHEN it's open for booking. This is
// the last missing piece before a Service can show any bookable slots at all (see
// hapio_integration_placement.md's "prerequisite chain": Location → Resource → schedule → Service →
// Resource↔Service association, all required). Per explicit instruction, 2026-08-25 ("build a tab for
// that"), its own flat top-level page — same reasoning as HapioResourcesManagerPage.jsx and
// HapioResourceServiceLinksManagerPage.jsx: nothing else in this app currently owns "pick a Resource,
// manage its time-based rules" well enough to host this as a sub-tab, and Hapio itself is the sole
// source of truth (no local SQLite table here either).
//
// Two independent schedule mechanisms, per §5.2/§6.5-§6.7 — both scoped to ONE Resource, picked at the
// top of this page:
//   1. Recurring schedules (weekly-repeating) — a Resource can have more than one (e.g. different date
//      ranges), each tied to one Hapio Location, each made of weekday+time-span "recurring schedule
//      blocks" (one block = one contiguous open span on one weekday; a lunch break needs two blocks).
//   2. Absolute schedule blocks (one-off spans) — for exceptions outside the recurring pattern: extra
//      one-off availability (`is_available: true`) or a punched-out closure/maintenance window
//      (`is_available: false`).
// Both are pure create/delete lists here (no in-place edit) — a time-span row is naturally replaced, not
// edited, the same way this app treats other pure time-range records.
const RESOURCES_PATH = '/resources';
const LOCATIONS_PATH = '/lounges';

function unwrapList(result) {
  if (!result.ok) return null;
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return null;
}

function unwrapOne(result) {
  if (!result.ok) return null;
  return result.data?.data || result.data || null;
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const EMPTY_RECURRING_FORM = { LocationId: '', StartDate: '', EndDate: '', Interval: '1' };
const EMPTY_BLOCK_FORM = { Weekday: 'monday', StartTime: '09:00', EndTime: '17:00' };
const EMPTY_ABSOLUTE_FORM = { LocationId: '', StartsAt: '', EndsAt: '', IsAvailable: true };

// A plain browser `datetime-local` input has no timezone of its own — treating its value as the
// browser's own local wall-clock time and converting via `Date`/`toISOString()` is the simplest correct
// mapping to the ISO-8601-with-offset string Hapio's `starts_at`/`ends_at` fields require, without
// pulling in a timezone library just for this one admin-facing form. Whoever fills this in should think
// in their own local time, same as any calendar app's "add event" dialog.
function localDateTimeToIso(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export default function BookingEngineSchedulesManagerPage({ engineCallCtx, engineConfigured }) {
  const [resources, setResources] = useState(null);
  const [locations, setLocations] = useState([]);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [selectedResourceId, setSelectedResourceId] = useState('');

  const [recurringSchedules, setRecurringSchedules] = useState(null);
  const [recurringForm, setRecurringForm] = useState(EMPTY_RECURRING_FORM);
  const [recurringStatus, setRecurringStatus] = useState({ text: '', cls: '' });
  const [confirmDeleteScheduleId, setConfirmDeleteScheduleId] = useState(null);

  const [expandedScheduleId, setExpandedScheduleId] = useState(null);
  const [blocksBySchedule, setBlocksBySchedule] = useState({}); // scheduleId -> array of blocks
  const [blockForm, setBlockForm] = useState(EMPTY_BLOCK_FORM);
  const [blockStatus, setBlockStatus] = useState({ text: '', cls: '' });
  const [confirmDeleteBlockId, setConfirmDeleteBlockId] = useState(null);

  const [absoluteBlocks, setAbsoluteBlocks] = useState(null);
  const [absoluteForm, setAbsoluteForm] = useState(EMPTY_ABSOLUTE_FORM);
  const [absoluteStatus, setAbsoluteStatus] = useState({ text: '', cls: '' });
  const [confirmDeleteAbsoluteId, setConfirmDeleteAbsoluteId] = useState(null);

  async function loadResourcesAndLocations() {
    if (!engineConfigured) { setResources(null); setLocations([]); return; }
    setListStatus({ text: 'Loading Resources and Locations…', cls: '' });
    const [resResult, locResult] = await Promise.all([
      engineCallCtx('GET', `${RESOURCES_PATH}?per_page=100`),
      engineCallCtx('GET', `${LOCATIONS_PATH}?per_page=100`),
    ]);
    const resourceList = unwrapList(resResult);
    const locationList = unwrapList(locResult);
    setResources(resourceList || []);
    setLocations(locationList || []);
    setListStatus(
      resourceList && locationList
        ? { text: '', cls: '' }
        : { text: 'Could not load Resources/Locations — see Activity log.', cls: 'err' }
    );
  }

  useEffect(() => {
    loadResourcesAndLocations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

  async function loadRecurringSchedules(resourceId) {
    setRecurringStatus({ text: 'Loading…', cls: '' });
    const result = await engineCallCtx('GET', `${RESOURCES_PATH}/${resourceId}/recurring-schedules?per_page=100`);
    const list = unwrapList(result);
    if (list) {
      setRecurringSchedules(list);
      setRecurringStatus({ text: '', cls: '' });
    } else {
      setRecurringSchedules([]);
      setRecurringStatus({ text: `Could not load recurring schedules (${result.status}).`, cls: 'err' });
    }
  }

  async function loadAbsoluteBlocks(resourceId) {
    setAbsoluteStatus({ text: 'Loading…', cls: '' });
    const result = await engineCallCtx('GET', `${RESOURCES_PATH}/${resourceId}/schedule-blocks?per_page=100`);
    const list = unwrapList(result);
    if (list) {
      setAbsoluteBlocks(list);
      setAbsoluteStatus({ text: '', cls: '' });
    } else {
      setAbsoluteBlocks([]);
      setAbsoluteStatus({ text: `Could not load absolute schedule blocks (${result.status}).`, cls: 'err' });
    }
  }

  function selectResource(resourceId) {
    setSelectedResourceId(resourceId);
    setRecurringForm(EMPTY_RECURRING_FORM);
    setRecurringStatus({ text: '', cls: '' });
    setExpandedScheduleId(null);
    setBlocksBySchedule({});
    setBlockForm(EMPTY_BLOCK_FORM);
    setBlockStatus({ text: '', cls: '' });
    setAbsoluteForm(EMPTY_ABSOLUTE_FORM);
    setAbsoluteStatus({ text: '', cls: '' });
    if (resourceId) {
      loadRecurringSchedules(resourceId);
      loadAbsoluteBlocks(resourceId);
    } else {
      setRecurringSchedules(null);
      setAbsoluteBlocks(null);
    }
  }

  async function handleCreateRecurringSchedule() {
    if (!recurringForm.LocationId) { setRecurringStatus({ text: 'Location is required.', cls: 'err' }); return; }
    if (!recurringForm.StartDate) { setRecurringStatus({ text: 'Start date is required.', cls: 'err' }); return; }
    setRecurringStatus({ text: 'Creating…', cls: '' });
    const body = { lounge_id: recurringForm.LocationId, start_date: recurringForm.StartDate };
    if (recurringForm.EndDate) body.end_date = recurringForm.EndDate;
    const interval = Number(recurringForm.Interval);
    if (Number.isFinite(interval) && interval > 0) body.interval = Math.trunc(interval);
    const result = await engineCallCtx('POST', `${RESOURCES_PATH}/${selectedResourceId}/recurring-schedules`, body);
    const created = unwrapOne(result);
    if (result.ok && created) {
      setRecurringSchedules((prev) => [...(prev || []), created]);
      setRecurringForm(EMPTY_RECURRING_FORM);
      setRecurringStatus({ text: '✔ Created — add weekday blocks below to give it actual open hours.', cls: 'ok' });
    } else {
      setRecurringStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleDeleteRecurringSchedule(schedule) {
    setConfirmDeleteScheduleId(null);
    setRecurringStatus({ text: 'Deleting…', cls: '' });
    const result = await engineCallCtx('DELETE', `${RESOURCES_PATH}/${selectedResourceId}/recurring-schedules/${schedule.id}`);
    if (!result.ok) {
      setRecurringStatus({ text: `✘ Could not delete (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    setRecurringSchedules((prev) => (prev || []).filter((s) => s.id !== schedule.id));
    setBlocksBySchedule((prev) => { const next = { ...prev }; delete next[schedule.id]; return next; });
    if (expandedScheduleId === schedule.id) setExpandedScheduleId(null);
    setRecurringStatus({ text: '✔ Deleted.', cls: 'ok' });
  }

  async function toggleExpandSchedule(schedule) {
    if (expandedScheduleId === schedule.id) { setExpandedScheduleId(null); return; }
    setExpandedScheduleId(schedule.id);
    setBlockForm(EMPTY_BLOCK_FORM);
    setBlockStatus({ text: '', cls: '' });
    if (!blocksBySchedule[schedule.id]) {
      setBlockStatus({ text: 'Loading blocks…', cls: '' });
      const result = await engineCallCtx('GET', `${RESOURCES_PATH}/${selectedResourceId}/recurring-schedules/${schedule.id}/schedule-blocks?per_page=100`);
      const list = unwrapList(result);
      setBlockStatus({ text: '', cls: '' });
      if (list) {
        setBlocksBySchedule((prev) => ({ ...prev, [schedule.id]: list }));
      } else {
        setBlocksBySchedule((prev) => ({ ...prev, [schedule.id]: [] }));
        setBlockStatus({ text: `Could not load blocks (${result.status}).`, cls: 'err' });
      }
    }
  }

  async function handleCreateBlock(schedule) {
    setBlockStatus({ text: 'Adding…', cls: '' });
    const body = {
      weekday: blockForm.Weekday,
      start_time: `${blockForm.StartTime}:00`,
      end_time: `${blockForm.EndTime}:00`,
    };
    const result = await engineCallCtx('POST', `${RESOURCES_PATH}/${selectedResourceId}/recurring-schedules/${schedule.id}/schedule-blocks`, body);
    const created = unwrapOne(result);
    if (result.ok && created) {
      setBlocksBySchedule((prev) => ({ ...prev, [schedule.id]: [...(prev[schedule.id] || []), created] }));
      setBlockStatus({ text: '✔ Added.', cls: 'ok' });
    } else {
      setBlockStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleDeleteBlock(schedule, block) {
    setConfirmDeleteBlockId(null);
    setBlockStatus({ text: 'Deleting…', cls: '' });
    const result = await engineCallCtx('DELETE', `${RESOURCES_PATH}/${selectedResourceId}/recurring-schedules/${schedule.id}/schedule-blocks/${block.id}`);
    if (!result.ok) {
      setBlockStatus({ text: `✘ Could not delete (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    setBlocksBySchedule((prev) => ({ ...prev, [schedule.id]: (prev[schedule.id] || []).filter((b) => b.id !== block.id) }));
    setBlockStatus({ text: '✔ Deleted.', cls: 'ok' });
  }

  async function handleCreateAbsoluteBlock() {
    if (!absoluteForm.LocationId) { setAbsoluteStatus({ text: 'Location is required.', cls: 'err' }); return; }
    const startsAt = localDateTimeToIso(absoluteForm.StartsAt);
    const endsAt = localDateTimeToIso(absoluteForm.EndsAt);
    if (!startsAt || !endsAt) { setAbsoluteStatus({ text: 'Starts at and ends at are both required.', cls: 'err' }); return; }
    setAbsoluteStatus({ text: 'Creating…', cls: '' });
    const body = { lounge_id: absoluteForm.LocationId, starts_at: startsAt, ends_at: endsAt, is_available: absoluteForm.IsAvailable };
    const result = await engineCallCtx('POST', `${RESOURCES_PATH}/${selectedResourceId}/schedule-blocks`, body);
    const created = unwrapOne(result);
    if (result.ok && created) {
      setAbsoluteBlocks((prev) => [...(prev || []), created]);
      setAbsoluteForm(EMPTY_ABSOLUTE_FORM);
      setAbsoluteStatus({ text: '✔ Created.', cls: 'ok' });
    } else {
      setAbsoluteStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleDeleteAbsoluteBlock(block) {
    setConfirmDeleteAbsoluteId(null);
    setAbsoluteStatus({ text: 'Deleting…', cls: '' });
    const result = await engineCallCtx('DELETE', `${RESOURCES_PATH}/${selectedResourceId}/schedule-blocks/${block.id}`);
    if (!result.ok) {
      setAbsoluteStatus({ text: `✘ Could not delete (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    setAbsoluteBlocks((prev) => (prev || []).filter((b) => b.id !== block.id));
    setAbsoluteStatus({ text: '✔ Deleted.', cls: 'ok' });
  }

  function locationName(locationId) {
    return locations.find((l) => l.id === locationId)?.name || `Id ${locationId}`;
  }

  return (
    <div className="card">
      <h2>Resource Schedule — manage (Hapio)</h2>
      <p className="desc">
        When a Resource (simulator rig) is actually open for booking — the last piece needed before any
        Service can show bookable slots (hapio_api_reference.md §5.2/§6.5-§6.7). Pick a Resource below,
        then build its <strong>recurring weekly schedule</strong> (repeating open hours per weekday) and,
        if needed, one-off <strong>absolute blocks</strong> for exceptions (extra availability, or a
        closure/maintenance window).
      </p>

      {!engineConfigured ? (
        <p className="desc">Configure the Hapio connection (see "Connection settings" at the top of the page) to manage schedules.</p>
      ) : (
        <>
          <div className="row" style={{ marginTop: 4 }}>
            <div style={{ minWidth: 260 }}>
              <label>Resource</label>
              <select value={selectedResourceId} onChange={(e) => selectResource(e.target.value)}>
                <option value="">— choose a Resource —</option>
                {(resources || []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
          </div>
          <div className="btn-row" style={{ marginTop: 4 }}>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>
          {resources != null && resources.length === 0 && (
            <p className="desc" style={{ marginTop: 8 }}>No Hapio Resources yet — create one from "Manage Resource (Hapio)" first.</p>
          )}
          {locations.length === 0 && resources != null && resources.length > 0 && (
            <p className="desc" style={{ marginTop: 8 }}>No Hapio Locations yet — create one from the Locations page first (a schedule needs a Location to apply to).</p>
          )}

          {!selectedResourceId ? (
            <p className="placeholder" style={{ marginTop: 12 }}>Pick a Resource above to manage its schedule.</p>
          ) : (
            <>
              <h3 style={{ marginTop: 20 }}>Recurring schedule</h3>
              <p className="desc" style={{ margin: '2px 0 8px' }}>
                One or more weekly-repeating date ranges. Each needs at least one weekday block below to
                actually have open hours — a schedule with no blocks means "never open".
              </p>
              <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div>
                  <label className="opt">Location</label>
                  <select value={recurringForm.LocationId} onChange={(e) => setRecurringForm((f) => ({ ...f, LocationId: e.target.value }))}>
                    <option value="">— choose —</option>
                    {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </div>
                <div>
                  <label>Start date</label>
                  <input type="date" value={recurringForm.StartDate} onChange={(e) => setRecurringForm((f) => ({ ...f, StartDate: e.target.value }))} />
                </div>
                <div>
                  <label className="opt">End date</label>
                  <input type="date" placeholder="Open-ended" value={recurringForm.EndDate} onChange={(e) => setRecurringForm((f) => ({ ...f, EndDate: e.target.value }))} />
                </div>
                <div>
                  <label className="opt">Repeat every (weeks)</label>
                  <input type="number" min={1} step={1} style={{ width: 90 }} value={recurringForm.Interval} onChange={(e) => setRecurringForm((f) => ({ ...f, Interval: e.target.value }))} />
                </div>
              </div>
              <div className="btn-row" style={{ marginTop: 6 }}>
                <button className="btn secondary tiny" onClick={handleCreateRecurringSchedule}>Create recurring schedule</button>
                <span className={`status-line ${recurringStatus.cls}`}>{recurringStatus.text}</span>
              </div>

              {recurringSchedules != null && recurringSchedules.length > 0 && (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr><th>Location</th><th>Start date</th><th>End date</th><th>Repeat</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {recurringSchedules.map((schedule) => {
                      const isExpanded = expandedScheduleId === schedule.id;
                      const blocks = blocksBySchedule[schedule.id];
                      return (
                        <Fragment key={schedule.id}>
                          <tr className="clickable" onClick={() => toggleExpandSchedule(schedule)}>
                            <td><span className="chevron">{isExpanded ? '▾' : '▸'}</span>{locationName(schedule.location_id)}</td>
                            <td>{schedule.start_date}</td>
                            <td>{schedule.end_date || 'Open-ended'}</td>
                            <td>{schedule.interval && schedule.interval > 1 ? `every ${schedule.interval} weeks` : 'every week'}</td>
                            <td>
                              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                                {confirmDeleteScheduleId === schedule.id ? (
                                  <>
                                    <button className="btn danger tiny" onClick={() => handleDeleteRecurringSchedule(schedule)}>Confirm delete</button>
                                    <button className="btn muted tiny" onClick={() => setConfirmDeleteScheduleId(null)}>Cancel</button>
                                  </>
                                ) : (
                                  <button className="btn danger tiny" onClick={() => setConfirmDeleteScheduleId(schedule.id)}>Delete</button>
                                )}
                              </span>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr>
                              <td colSpan={5} style={{ background: 'var(--panel-alt, #f7f8fa)' }}>
                                <div style={{ padding: '8px 4px' }}>
                                  <p className="hint" style={{ margin: '0 0 6px' }}>
                                    Weekday blocks — one contiguous open span per weekday. Add a second block on the
                                    same weekday for a split shift (e.g. a lunch break).
                                  </p>
                                  {blocks && blocks.length > 0 && (
                                    <table className="summary-table" style={{ maxWidth: 420, marginBottom: 8 }}>
                                      <thead><tr><th>Weekday</th><th>Start</th><th>End</th><th></th></tr></thead>
                                      <tbody>
                                        {blocks.map((block) => (
                                          <tr key={block.id}>
                                            <td style={{ textTransform: 'capitalize' }}>{block.weekday}</td>
                                            <td>{String(block.start_time).slice(0, 5)}</td>
                                            <td>{String(block.end_time).slice(0, 5)}</td>
                                            <td>
                                              {confirmDeleteBlockId === block.id ? (
                                                <>
                                                  <button className="btn danger tiny" onClick={() => handleDeleteBlock(schedule, block)}>Confirm</button>
                                                  <button className="btn muted tiny" onClick={() => setConfirmDeleteBlockId(null)}>Cancel</button>
                                                </>
                                              ) : (
                                                <button className="btn danger tiny" onClick={() => setConfirmDeleteBlockId(block.id)}>Delete</button>
                                              )}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  )}
                                  <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
                                    <div>
                                      <label className="opt">Weekday</label>
                                      <select value={blockForm.Weekday} onChange={(e) => setBlockForm((f) => ({ ...f, Weekday: e.target.value }))}>
                                        {WEEKDAYS.map((w) => <option key={w} value={w} style={{ textTransform: 'capitalize' }}>{w}</option>)}
                                      </select>
                                    </div>
                                    <div>
                                      <label className="opt">Start time</label>
                                      <input type="time" value={blockForm.StartTime} onChange={(e) => setBlockForm((f) => ({ ...f, StartTime: e.target.value }))} />
                                    </div>
                                    <div>
                                      <label className="opt">End time</label>
                                      <input type="time" value={blockForm.EndTime} onChange={(e) => setBlockForm((f) => ({ ...f, EndTime: e.target.value }))} />
                                    </div>
                                    <div>
                                      <button className="btn secondary tiny" onClick={() => handleCreateBlock(schedule)}>Add block</button>
                                    </div>
                                  </div>
                                  {blockStatus.text && <div className={`status-line ${blockStatus.cls}`} style={{ marginTop: 6 }}>{blockStatus.text}</div>}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}

              <h3 style={{ marginTop: 24 }}>Absolute schedule blocks (one-off exceptions)</h3>
              <p className="desc" style={{ margin: '2px 0 8px' }}>
                Outside the recurring pattern — extra one-off availability, or a closure/maintenance window
                punched out of the recurring schedule.
              </p>
              <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div>
                  <label className="opt">Location</label>
                  <select value={absoluteForm.LocationId} onChange={(e) => setAbsoluteForm((f) => ({ ...f, LocationId: e.target.value }))}>
                    <option value="">— choose —</option>
                    {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </div>
                <div>
                  <label>Starts at</label>
                  <input type="datetime-local" value={absoluteForm.StartsAt} onChange={(e) => setAbsoluteForm((f) => ({ ...f, StartsAt: e.target.value }))} />
                </div>
                <div>
                  <label>Ends at</label>
                  <input type="datetime-local" value={absoluteForm.EndsAt} onChange={(e) => setAbsoluteForm((f) => ({ ...f, EndsAt: e.target.value }))} />
                </div>
                <div>
                  <label className="checkbox-line" style={{ marginTop: 22 }}>
                    <input type="checkbox" checked={absoluteForm.IsAvailable} onChange={(e) => setAbsoluteForm((f) => ({ ...f, IsAvailable: e.target.checked }))} />
                    <span>Extra availability (untick for a closure/maintenance block)</span>
                  </label>
                </div>
              </div>
              <div className="btn-row" style={{ marginTop: 6 }}>
                <button className="btn secondary tiny" onClick={handleCreateAbsoluteBlock}>Create block</button>
                <span className={`status-line ${absoluteStatus.cls}`}>{absoluteStatus.text}</span>
              </div>

              {absoluteBlocks != null && absoluteBlocks.length > 0 && (
                <table className="summary-table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr><th>Location</th><th>Starts at</th><th>Ends at</th><th>Type</th><th>Actions</th></tr>
                  </thead>
                  <tbody>
                    {absoluteBlocks.map((block) => (
                      <tr key={block.id}>
                        <td>{locationName(block.location_id)}</td>
                        <td>{new Date(block.starts_at).toLocaleString()}</td>
                        <td>{new Date(block.ends_at).toLocaleString()}</td>
                        <td>{block.is_available === false ? <span className="pill archived">closure</span> : <span className="pill">extra availability</span>}</td>
                        <td>
                          {confirmDeleteAbsoluteId === block.id ? (
                            <>
                              <button className="btn danger tiny" onClick={() => handleDeleteAbsoluteBlock(block)}>Confirm</button>
                              <button className="btn muted tiny" onClick={() => setConfirmDeleteAbsoluteId(null)}>Cancel</button>
                            </>
                          ) : (
                            <button className="btn danger tiny" onClick={() => setConfirmDeleteAbsoluteId(block.id)}>Delete</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
