import { useEffect, useRef, useState } from 'react';
import { fetchMedusaToken, medusaCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';

export default function MedusaConnectionPanel({ baseUrl, setBaseUrl, setAuth, addLog, publishableKey, setPublishableKey }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });
  const autoConnectAttempted = useRef(false);

  async function performSignIn({ baseUrlValue, emailValue, passwordValue }) {
    if (!baseUrlValue || !emailValue || !passwordValue) {
      setStatus({ text: '✘ Enter the Medusa backend URL, admin email and password first.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Signing in…', cls: '' });
    try {
      const result = await fetchMedusaToken({ baseUrl: baseUrlValue, email: emailValue, password: passwordValue });
      addLog('POST', '/auth/user/emailpass', result);

      if (!result.ok) {
        const detail = result.data && result.data.message ? result.data.message : JSON.stringify(result.data);
        setStatus({ text: `✘ Sign-in failed (${result.status}): ${(detail || '').slice(0, 200)}`, cls: 'err' });
        setAuth(null);
        return;
      }

      const token = result.data && result.data.token;
      if (!token) {
        setStatus({ text: '✘ Sign-in response had no token — check the response in the log below.', cls: 'err' });
        setAuth(null);
        return;
      }

      setAuth({ accessToken: token });

      // Validate with a harmless GET, same pattern as the Kumo panel.
      const check = await medusaCall({ baseUrl: baseUrlValue, token }, 'GET', '/admin/regions?limit=1');
      addLog('GET', '/admin/regions?limit=1', check);
      setStatus(check.ok
        ? { text: '✔ Signed in', cls: 'ok' }
        : { text: `✔ Token obtained, but the test call failed (${check.status}) — check the admin user's permissions.`, cls: 'warn' });
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
      setAuth(null);
    }
  }

  async function handleSignIn() {
    await performSignIn({ baseUrlValue: baseUrl, emailValue: email, passwordValue: password });
    // Persist whatever was just used, regardless of success — see the
    // matching comment in ConnectionPanel.jsx.
    ngcpUpsertConnections({ medusa: { base_url: baseUrl, email, password, publishable_api_key: publishableKey } });
  }

  // Store publishable key has no sign-in/test step of its own (it's a static header, not a session
  // token — see api.js's medusaStoreCall) — just persist it on blur, same "store what's in play"
  // principle as everything else in this panel, without needing a dedicated button.
  function handlePublishableKeyBlur() {
    ngcpUpsertConnections({ medusa: { base_url: baseUrl, email, password, publishable_api_key: publishableKey } });
  }

  // --- Auto-connect at startup -----------------------------------------------
  // Same behavior as ConnectionPanel.jsx's Kumo auto-connect: load whatever
  // the ledger has (real values or backend-backfilled placeholders) and
  // attempt sign-in automatically, so a full page load reconnects to Medusa
  // on its own once real credentials are stored.
  useEffect(() => {
    if (autoConnectAttempted.current) return;
    autoConnectAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const medusa = conns && conns.medusa;
      if (!medusa) return;
      if (medusa.base_url) setBaseUrl(medusa.base_url);
      if (medusa.email) setEmail(medusa.email);
      if (medusa.password) setPassword(medusa.password);
      if (medusa.publishable_api_key) setPublishableKey(medusa.publishable_api_key);
      if (medusa.base_url && medusa.email && medusa.password) {
        await performSignIn({ baseUrlValue: medusa.base_url, emailValue: medusa.email, passwordValue: medusa.password });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>Medusa admin connection</h2>
      <p className="desc">
        These fields are stored in the NGCP ledger (<code>ngcp-store.json</code>) so the app can sign in on
        its own the next time it starts — edit them there directly, or just sign in again below, once you
        have real credentials. Signing in exchanges a Medusa admin user's email/password for a JWT
        (<code>POST /auth/user/emailpass</code>); the token itself is only ever kept in this browser tab,
        never persisted. Point this at the <code>medusa</code> service from the Medusa.zip Docker project
        (default <code>http://localhost:9000</code> when run via <code>docker compose up</code>).
      </p>
      <div className="conn-grid">
        <div>
          <label>Medusa backend URL</label>
          <input
            id="medusaBaseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:9000"
          />
        </div>
        <div>
          <label>Admin email</label>
          <input id="medusaEmail" type="text" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" autoComplete="username" />
        </div>
        <div>
          <label>Admin password</label>
          <input id="medusaPassword" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="password" autoComplete="current-password" />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="medusaSignInBtn" className="btn secondary" onClick={handleSignIn}>Sign in</button>
        </div>
      </div>
      <div id="medusaConnStatus" className={`status-line ${status.cls}`}>{status.text}</div>

      <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
        <label>Store publishable API key <span style={{ fontWeight: 400, color: 'var(--muted)' }}>(for the cart sidebar)</span></label>
        <input
          id="medusaPublishableKey"
          type="text"
          value={publishableKey}
          onChange={(e) => setPublishableKey(e.target.value)}
          onBlur={handlePublishableKeyBlur}
          placeholder="pk_..."
        />
        <div className="hint">
          A separate credential from the admin sign-in above — Medusa's Store API (used by the cart
          sidebar's "add ticket to cart" flow) authenticates with this static key, not the admin JWT.
          Find/create one under Medusa Admin &gt; Settings &gt; Publishable API Keys.
        </div>
      </div>
    </div>
  );
}
