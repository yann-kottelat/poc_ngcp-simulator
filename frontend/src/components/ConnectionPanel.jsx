import { useEffect, useRef, useState } from 'react';
import { fetchToken, proxyCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';

function fmtExpiry(ms) {
  return new Date(ms).toLocaleString();
}

export default function ConnectionPanel({ baseUrl, setBaseUrl, setAuth, addLog, disabled = false }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [scope, setScope] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  // Credentials used to come from nothing but in-memory state, entered
  // fresh every session. They're now stored in the NGCP ledger (see
  // Program.cs's /api/ngcp/connections) precisely so the app can attempt
  // this sign-in automatically at startup instead of waiting for a manual
  // click — this ref just keeps handleSignIn's persist-on-use logic from
  // firing a redundant write during the mount-time auto-connect attempt.
  const autoConnectAttempted = useRef(false);

  async function performSignIn({ baseUrlValue, usernameValue, passwordValue, clientIdValue, clientSecretValue, scopeValue }) {
    if (!baseUrlValue || !usernameValue || !passwordValue) {
      setStatus({ text: '✘ Enter the base URL, username and password first.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Signing in…', cls: '' });
    try {
      const result = await fetchToken({ baseUrl: baseUrlValue, username: usernameValue, password: passwordValue, clientId: clientIdValue, clientSecret: clientSecretValue, scope: scopeValue });
      addLog('POST', '/connect/token', result);

      if (!result.ok) {
        const detail = result.data && result.data.error_description
          ? result.data.error_description
          : (typeof result.data === 'string' ? result.data : JSON.stringify(result.data));
        setStatus({ text: `✘ Sign-in failed (${result.status}): ${(detail || '').slice(0, 200)}`, cls: 'err' });
        setAuth(null);
        return;
      }

      const data = result.data || {};
      if (!data.access_token) {
        setStatus({ text: '✘ Sign-in response had no access_token — check the response in the log below.', cls: 'err' });
        setAuth(null);
        return;
      }

      const auth = {
        accessToken: data.access_token,
        tokenType: data.token_type || 'Bearer',
        expiresAt: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : null,
      };
      setAuth(auth);

      // Validate the token with a harmless GET, same as the old "Test connection" step.
      const check = await proxyCall({ baseUrl: baseUrlValue, token: auth.accessToken }, 'GET', '/api/erp/1.0/Currencies');
      addLog('GET', '/api/erp/1.0/Currencies', check);
      if (check.ok) {
        const expiryText = auth.expiresAt ? ` — token valid until ${fmtExpiry(auth.expiresAt)}` : '';
        setStatus({ text: `✔ Signed in${expiryText}`, cls: 'ok' });
      } else {
        setStatus({ text: `✔ Token obtained, but the test call failed (${check.status}) — check permissions.`, cls: 'warn' });
      }
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
      setAuth(null);
    }
  }

  async function handleSignIn() {
    await performSignIn({
      baseUrlValue: baseUrl, usernameValue: username, passwordValue: password,
      clientIdValue: clientId, clientSecretValue: clientSecret, scopeValue: scope,
    });
    // Persist whatever was just used, regardless of whether sign-in
    // succeeded — these are the credentials currently in play for this
    // host, and storing them is what makes the next startup's auto-connect
    // able to use them (or lets the user see exactly what's stored and fix
    // it directly in ngcp-store.json).
    ngcpUpsertConnections({ kumo: { base_url: baseUrl, username, password, client_id: clientId, client_secret: clientSecret, scope } });
  }

  // --- Auto-connect at startup -----------------------------------------------
  // Loads whatever's stored in the ledger (real values, or the placeholders
  // the backend backfills for a fresh store) into the form, then attempts to
  // sign in with them automatically — same as if the user had just clicked
  // "Sign in" themselves. Against placeholder values this simply fails
  // gracefully (a network/DNS error, surfaced in the status line below) the
  // same way a manual sign-in with a bad host would; once real credentials
  // are stored, this is what makes the app connect on its own at startup.
  useEffect(() => {
    // `disabled` (2026-11-30): tcPOS is out of NextGen — no startup sign-in, no Kumo call at all.
    if (disabled || autoConnectAttempted.current) return;
    autoConnectAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const kumo = conns && conns.kumo;
      if (!kumo) return;
      if (kumo.base_url) setBaseUrl(kumo.base_url);
      if (kumo.username) setUsername(kumo.username);
      if (kumo.password) setPassword(kumo.password);
      if (kumo.client_id) setClientId(kumo.client_id);
      if (kumo.client_secret) setClientSecret(kumo.client_secret);
      if (kumo.scope) setScope(kumo.scope);
      if (kumo.base_url && kumo.username && kumo.password) {
        await performSignIn({
          baseUrlValue: kumo.base_url, usernameValue: kumo.username, passwordValue: kumo.password,
          clientIdValue: kumo.client_id, clientSecretValue: kumo.client_secret, scopeValue: kumo.scope,
        });
      }
    })();
    // Runs once on mount only — this is startup auto-connect, not a live sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>Kumo API connection</h2>
      <p className="desc">
        These fields (and whatever's typed into them) are stored in the NGCP ledger (<code>ngcp-store.json</code>,
        same file as the Country/Lounge records) so the app can sign in on its own the next time it starts —
        edit them there directly, or just sign in again below, once you have real credentials. Signing in
        exchanges the username/password for a Kumo access token (<code>POST /connect/token</code>, OAuth2
        password grant); the token itself is only ever kept in this browser tab, never persisted.
      </p>
      <div className="conn-grid">
        <div>
          <label>Kumo API base URL</label>
          <input
            id="baseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://yourhost.example.com"
          />
          <div className="hint">Just the host (scheme + domain). Any trailing path is ignored — the app adds the API paths itself.</div>
        </div>
        <div>
          <label>Username</label>
          <input id="username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="operator code" autoComplete="username" />
        </div>
        <div>
          <label>Password</label>
          <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="password" autoComplete="current-password" />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="signInBtn" className="btn secondary" onClick={handleSignIn}>Sign in</button>
        </div>
      </div>
      <details className="advanced">
        <summary>Advanced (only if your Kumo deployment requires an OAuth client)</summary>
        <div className="row">
          <div><label className="opt">Client Id</label><input id="clientId" type="text" value={clientId} onChange={(e) => setClientId(e.target.value)} /></div>
          <div><label className="opt">Client secret</label><input id="clientSecret" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} /></div>
          <div><label className="opt">Scope</label><input id="scope" type="text" value={scope} onChange={(e) => setScope(e.target.value)} /></div>
        </div>
      </details>
      <div id="connStatus" className={`status-line ${status.cls}`}>{status.text}</div>
    </div>
  );
}
