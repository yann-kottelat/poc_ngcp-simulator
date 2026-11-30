import { useEffect, useState } from 'react';

// Hapio's Resource↔Service many-to-many association (hapio_api_reference.md §5.2/§5.3/§6.4) — tells
// Hapio which Resources (simulator rigs) can perform which Services (ride/session types). Neither side
// owns this relationship in Hapio's own data model (it's a pure join table, like SQL's `resource_service`
// — see hapio_api_reference.md's own naming for the ability group), so this is its own flat top-level
// page rather than a sub-tab under Resources or Articles — per explicit instruction, 2026-08-25 ("create
// a tab to connect the resource with the service in hapio"), mirroring why
// HapioResourcesManagerPage.jsx is its own top-level page: Hapio itself is the sole source of truth,
// nothing else to nest this under.
//
// No SQLite table here — same reasoning as HapioResourcesManagerPage.jsx. This page displays/toggles the
// association live against Hapio's own `PUT`/`DELETE /resources/{resource}/services/{service}` endpoints
// (hapio_api_reference.md §6.4 — "no body, creates the many-to-many link"; the mirror endpoints under
// `/services/{service}/resources/{resource}` do the exact same thing, `/resources/...` was picked
// arbitrarily). Rendered as a Resources(rows) × Services(columns) matrix of checkboxes — building that
// matrix needs one `GET /resources/{id}/services` call per Resource (there is no bulk "list every
// association in the project" endpoint), so the initial load fires all of them in parallel rather than
// lazily per row/column.
const RESOURCES_PATH = '/resources';
const SERVICES_PATH = '/products';

function unwrapList(result) {
  if (!result.ok) return null;
  const body = result.data;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body)) return body;
  return null;
}

function cellKey(resourceId, serviceId) {
  return `${resourceId}::${serviceId}`;
}

export default function BookingEngineResourceProductLinksManagerPage({ engineCallCtx, engineConfigured }) {
  const [resources, setResources] = useState(null);
  const [services, setServices] = useState(null);
  const [associations, setAssociations] = useState(new Set()); // Set of "resourceId::serviceId"
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  const [busyCells, setBusyCells] = useState(new Set());
  const [actionStatus, setActionStatus] = useState({ text: '', cls: '' });

  async function loadAll() {
    if (!engineConfigured) { setResources(null); setServices(null); return; }
    setListStatus({ text: 'Loading Resources and Services…', cls: '' });
    const [resResult, svcResult] = await Promise.all([
      engineCallCtx('GET', `${RESOURCES_PATH}?per_page=100`),
      engineCallCtx('GET', `${SERVICES_PATH}?per_page=100`),
    ]);
    const resourceList = unwrapList(resResult);
    const serviceList = unwrapList(svcResult);
    if (!resourceList || !serviceList) {
      setResources(resourceList || []);
      setServices(serviceList || []);
      setListStatus({ text: 'Could not load Resources/Services — see Activity log.', cls: 'err' });
      return;
    }
    setResources(resourceList);
    setServices(serviceList);
    if (resourceList.length === 0 || serviceList.length === 0) {
      setAssociations(new Set());
      setListStatus({ text: '', cls: '' });
      return;
    }
    // One GET /resources/{id}/services call per Resource, in parallel — see the header comment for why
    // there's no cheaper bulk way to learn every existing association up front.
    const perResource = await Promise.all(
      resourceList.map((r) => engineCallCtx('GET', `${RESOURCES_PATH}/${r.id}/services?per_page=100`))
    );
    const next = new Set();
    perResource.forEach((result, idx) => {
      const list = unwrapList(result);
      if (list) {
        const resourceId = resourceList[idx].id;
        for (const svc of list) next.add(cellKey(resourceId, svc.id));
      }
    });
    setAssociations(next);
    setListStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConfigured]);

  // No body on either call (hapio_api_reference.md §6.4) — PUT to associate, DELETE to dissociate.
  async function toggleAssociation(resourceId, serviceId, shouldAssociate) {
    const key = cellKey(resourceId, serviceId);
    setBusyCells((prev) => new Set(prev).add(key));
    setActionStatus({ text: shouldAssociate ? 'Associating…' : 'Dissociating…', cls: '' });
    const method = shouldAssociate ? 'PUT' : 'DELETE';
    const result = await engineCallCtx(method, `${RESOURCES_PATH}/${resourceId}/services/${serviceId}`);
    setBusyCells((prev) => { const next = new Set(prev); next.delete(key); return next; });
    if (result.ok) {
      setAssociations((prev) => {
        const next = new Set(prev);
        if (shouldAssociate) next.add(key); else next.delete(key);
        return next;
      });
      setActionStatus({ text: '', cls: '' });
    } else {
      setActionStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div className="card">
      <h2>Resource ↔ Service — manage (Hapio)</h2>
      <p className="desc">
        Which Hapio <strong>Resources</strong> (simulator rigs) can perform which <strong>Services</strong>{' '}
        (ride/session types) — a many-to-many association Hapio itself owns (hapio_api_reference.md §5.2/
        §6.4). A Booking can only auto-assign a Resource, and a Service can only show bookable slots, once
        at least one Resource is associated with it here.
      </p>

      {!engineConfigured ? (
        <p className="desc">Configure the Hapio connection (see "Connection settings" at the top of the page) to manage associations.</p>
      ) : (
        <>
          <div className="btn-row" style={{ marginTop: 4 }}>
            <button className="btn secondary" onClick={loadAll}>Refresh</button>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
            <span className={`status-line ${actionStatus.cls}`}>{actionStatus.text}</span>
          </div>

          {resources === null || services === null ? null : resources.length === 0 ? (
            <p className="desc" style={{ marginTop: 8 }}>No Hapio Resources yet — create one from "Manage Resource (Hapio)" first.</p>
          ) : services.length === 0 ? (
            <p className="desc" style={{ marginTop: 8 }}>No Hapio Services yet — match a ride product to one from an Article's "Hapio Service" tab first.</p>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: 10 }}>
              <table className="summary-table">
                <thead>
                  <tr>
                    <th>Resource \ Service</th>
                    {services.map((s) => <th key={s.id}>{s.name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {resources.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      {services.map((s) => {
                        const key = cellKey(r.id, s.id);
                        const checked = associations.has(key);
                        const busy = busyCells.has(key);
                        return (
                          <td key={s.id} style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={(e) => toggleAssociation(r.id, s.id, e.target.checked)}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="hint" style={{ marginTop: 8 }}>
            Tick a cell to let that Resource perform that Service; untick to remove it. Changes apply
            immediately in Hapio — there is nothing to "Save" separately.
          </p>
        </>
      )}
    </div>
  );
}
