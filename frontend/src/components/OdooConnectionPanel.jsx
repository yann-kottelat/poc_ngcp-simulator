import { useEffect, useRef, useState } from 'react';
import { odooCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';

// Odoo — the FIFTH upstream in this app, added 2026-09-15. Same "one static credential, no sign-in
// step" shape as HapioConnectionPanel.jsx above, with one extra optional field (the database name),
// but the credential behaves differently in one way that matters operationally: an Odoo API key
// EXPIRES. Odoo caps key lifetime at three months and shows the value exactly once at creation, so
// unlike Hapio's effectively-permanent project token this one has to be re-pasted here on a schedule.
// That's stated in the panel text rather than left to be discovered the day the products tab starts
// returning 401s.
//
// Unlike the wond/hapio panels, nothing is pre-seeded from the backend's connection defaults (they're
// deliberately blank in Program.cs — a short-lived per-user ERP credential doesn't belong in source),
// so on a fresh store this panel starts empty and the Products tab shows "not configured" until it's
// filled in. Once saved it behaves like every other connection: auto-loaded and auto-tested at startup.
//
// Test connection calls `product.template/search_count` with an empty domain. That one call proves all
// three things at once — the URL resolves and the instance actually exposes /json/2 (a pre-19 instance,
// or a non-Custom pricing plan, will 404 here), the API key is valid, and the key's user can actually
// READ products — and it proves them against the very model the Products tab uses, rather than against
// some unrelated model that might be readable when product.template isn't.
export default function OdooConnectionPanel({ baseUrl, setBaseUrl, apiKey, setApiKey, database, setDatabase, addLog }) {
  const [status, setStatus] = useState({ text: '', cls: '' });
  const autoTestAttempted = useRef(false);

  async function performTest(baseUrlValue, apiKeyValue, databaseValue) {
    if (!baseUrlValue || !apiKeyValue) {
      setStatus({ text: '✘ Enter both the Odoo base URL and an API key first.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Testing…', cls: '' });
    try {
      const ctx = { baseUrl: baseUrlValue, apiKey: apiKeyValue, database: databaseValue };
      const result = await odooCall(ctx, 'product.template', 'search_count', { domain: [] });
      addLog('POST', '/json/2/product.template/search_count', result);
      if (!result.ok) {
        // JSON-2 returns real status codes plus a structured error body, so the failure can be named
        // precisely instead of shown as a generic "unreachable". These three are the ones worth
        // separating: they have completely different fixes and are easy to mistake for each other.
        const odooName = result.data?.name || '';
        const odooMessage = result.data?.message || result.error || result.statusText || 'unknown error';
        let hint = '';
        if (result.status === 404) {
          hint = ' — no /json/2 endpoint here. That means the instance is older than Odoo 19, or the external API is not enabled on this pricing plan (it requires a Custom plan).';
        } else if (result.status === 401 || /Unauthorized/i.test(odooName)) {
          hint = ' — the API key was rejected. Odoo keys expire after at most three months; generate a fresh one under Preferences > Account Security.';
        } else if (result.status === 403 || /AccessError/i.test(odooName)) {
          hint = ' — the key is valid but its user cannot read product.template. Grant that user product read access (a dedicated bot user with minimal rights is the recommended setup).';
        }
        setStatus({ text: `✘ ${result.status || 0}: ${odooMessage}${hint}`, cls: 'err' });
        return;
      }
      // search_count returns a bare integer, not an object — no envelope to unwrap here, unlike every
      // other upstream in this app.
      const count = typeof result.data === 'number' ? result.data : null;
      setStatus({ text: `✔ Reachable${count !== null ? ` — ${count} product template${count === 1 ? '' : 's'} visible to this key` : ''}`, cls: 'ok' });
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
    }
  }

  async function handleTest() {
    await performTest(baseUrl, apiKey, database);
    // Persist whatever was just tested, regardless of outcome — same store-what's-in-play principle as
    // every other connection panel.
    ngcpUpsertConnections({ odoo: { base_url: baseUrl, api_key: apiKey, database } });
  }

  // --- Auto-test at startup ---------------------------------------------------
  useEffect(() => {
    if (autoTestAttempted.current) return;
    autoTestAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const odoo = conns && conns.odoo;
      if (!odoo) return;
      if (odoo.base_url) setBaseUrl(odoo.base_url);
      if (odoo.api_key) setApiKey(odoo.api_key);
      if (odoo.database) setDatabase(odoo.database);
      if (odoo.base_url && odoo.api_key) await performTest(odoo.base_url, odoo.api_key, odoo.database || '');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>Odoo connection</h2>
      <p className="desc">
        Odoo's <strong>External JSON-2 API</strong> (Odoo 19+, <code>POST /json/2/&lt;model&gt;/&lt;method&gt;</code>).
        There's no sign-in step — an API key is used as-is as a bearer credential. Create one in Odoo
        under <em>Preferences → Account Security → New API Key</em>; it's shown only once, and{' '}
        <strong>Odoo will not let it live longer than three months</strong>, so expect to re-paste it
        here periodically. This app only ever <strong>reads</strong> from Odoo — the backend proxy
        rejects <code>create</code>/<code>write</code>/<code>unlink</code> outright.
      </p>
      <div className="conn-grid">
        <div>
          <label>Odoo base URL</label>
          <input
            id="odooBaseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://mycompany.odoo.com"
          />
        </div>
        <div>
          <label>API key</label>
          <input
            id="odooApiKey"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="from Preferences > Account Security"
          />
        </div>
        <div>
          <label>Database (optional)</label>
          <input
            id="odooDatabase"
            type="text"
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder="mycompany"
          />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="odooTestBtn" className="btn secondary" onClick={handleTest}>Test connection</button>
        </div>
      </div>
      <p className="desc" style={{ marginTop: 6, fontSize: 12 }}>
        Leave <em>Database</em> blank only if the instance serves a single database or resolves one via
        <code> dbfilter</code>. Odoo Online hosts are multi-database and need it — it's sent as the
        <code> X-Odoo-Database</code> header.
      </p>
      <div id="odooConnStatus" className={`status-line ${status.cls}`}>{status.text}</div>
    </div>
  );
}
