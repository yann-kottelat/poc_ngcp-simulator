import { useEffect, useRef, useState } from 'react';
import { hapioCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';

// Hapio is the venue's availability/booking engine — a genuinely separate API from Kumo/Medusa/WOND,
// owning Resources (simulator rigs), Services (bookable ride types) and Locations (venues), and
// computing bookable slots from them (see hapio_api_reference.md). Unlike Kumo/Medusa there is no
// sign-in step here at all: a project-scoped Bearer API token is created once in the Hapio Portal and
// used as-is on every call (see backend/Program.cs's Hapio proxy section) — closer in spirit to
// WondConnectionPanel.jsx's "no sign-in, just a host" shape, except Hapio DOES need a credential
// (the token), just not an exchange step to get one. So this panel has two fields (base URL + token)
// instead of WOND's one, plus the same "Test connection" pattern (here calling `GET /project`, a
// harmless read that also validates the token) and the same auto-load-from-the-backend-on-startup
// behavior as every other connection panel — the backend already seeds real values into
// Connections.hapio (see EnsureConnectionDefaults in Program.cs), so this normally just shows "already
// connected" the moment the page loads.
export default function HapioConnectionPanel({ baseUrl, setBaseUrl, token, setToken, addLog }) {
  const [status, setStatus] = useState({ text: '', cls: '' });
  const autoTestAttempted = useRef(false);

  async function performTest(baseUrlValue, tokenValue) {
    if (!baseUrlValue || !tokenValue) {
      setStatus({ text: '✘ Enter both the Hapio API base URL and the project API token first.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Testing…', cls: '' });
    try {
      const result = await hapioCall({ baseUrl: baseUrlValue, token: tokenValue }, 'GET', '/project');
      addLog('GET', '/project', result);
      if (!result.ok) {
        setStatus({ text: `✘ Unreachable (${result.status || 0}): ${result.error || result.statusText || 'unknown error'}`, cls: 'err' });
        return;
      }
      // Hapio's single-entity responses are typically wrapped the same way as its list envelope
      // (`{ data: {...} }`) — unwrap defensively rather than assume one shape.
      const project = result.data?.data || result.data;
      setStatus({ text: `✔ Reachable${project?.name ? ` — project "${project.name}"` : ''}`, cls: 'ok' });
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
    }
  }

  async function handleTest() {
    await performTest(baseUrl, token);
    // Persist whatever was just tested, regardless of outcome — same store-what's-in-play principle
    // as every other connection panel.
    ngcpUpsertConnections({ hapio: { base_url: baseUrl, api_token: token } });
  }

  // --- Auto-test at startup ---------------------------------------------------
  useEffect(() => {
    if (autoTestAttempted.current) return;
    autoTestAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const hapio = conns && conns.hapio;
      if (!hapio) return;
      if (hapio.base_url) setBaseUrl(hapio.base_url);
      if (hapio.api_token) setToken(hapio.api_token);
      if (hapio.base_url && hapio.api_token) await performTest(hapio.base_url, hapio.api_token);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>Hapio connection</h2>
      <p className="desc">
        Hapio owns simulator/ride <strong>availability</strong> — Resources (rigs), Services (bookable
        ride types), Locations (venues), and the bookable slots computed from them. There's no sign-in
        step: a project-scoped Bearer API token from the Hapio Portal is used as-is on every call, so
        this panel just holds the base URL and that token (both pre-filled from the backend's stored
        connection at startup) plus a "Test connection" button (<code>GET /project</code>) to confirm
        both are valid.
      </p>
      <div className="conn-grid">
        <div>
          <label>Hapio API base URL</label>
          <input
            id="hapioBaseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://eu-central-1.hapio.net/v1"
          />
        </div>
        <div>
          <label>Project API token</label>
          <input
            id="hapioApiToken"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Bearer token from the Hapio Portal"
          />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="hapioTestBtn" className="btn secondary" onClick={handleTest}>Test connection</button>
        </div>
      </div>
      <div id="hapioConnStatus" className={`status-line ${status.cls}`}>{status.text}</div>
    </div>
  );
}
