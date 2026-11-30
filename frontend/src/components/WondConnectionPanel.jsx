import { useEffect, useRef, useState } from 'react';
import { wondCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';
import { wondLogin, wondGetLastRefreshTimestamp, wondRefreshServer } from '../lib/cart.js';

// Best-effort read of whatever field `getLastRefreshTimestamp`'s response actually carries — its exact
// shape isn't documented beyond "Cache-invalidation timestamp for base data" (wond_api_reference.md
// §5.1), so this tries the field names most consistent with the rest of the WOND protocol's own naming
// before falling back to showing the raw envelope.
function extractTimestamp(envelope) {
  const v = envelope?.timestamp ?? envelope?.lastRefreshTimestamp ?? envelope?.refreshTimestamp ?? envelope?.date;
  if (v) return String(v);
  const { result, ...rest } = envelope || {};
  return Object.keys(rest).length ? JSON.stringify(rest) : '(empty response)';
}

// WOND (Web Order aNd Delivery) is a genuinely separate API from Kumo/Medusa
// — see api.js's wondCall() header comment. Unlike the two panels above,
// there is no sign-in here at all: every WOND method this app calls
// (getShops, getVersion) is one of WOND's documented "base data" methods,
// which explicitly require no auth token. So this panel is just a host
// field ("configured" = non-empty, not "signed in") plus a "Test connection"
// button that calls getVersion (a harmless, argument-free base-data method)
// to confirm the host is reachable and answering the WOND protocol at all.
//
// Optional by design: the two tabs this powers
// (ShopOrderDeliveryDepositTab.jsx/ShopOrderAndDeliveryTab.jsx) fall back to
// their original fully-disabled placeholder rendering whenever this is left
// unconfigured — WOND access is a bonus, not a requirement, for this app to
// otherwise function normally against Kumo alone.
export default function WondConnectionPanel({
  baseUrl, setBaseUrl, addLog,
  operatorUsername, setOperatorUsername, operatorPassword, setOperatorPassword,
  disabled = false,
}) {
  const [status, setStatus] = useState({ text: '', cls: '' });
  const autoTestAttempted = useRef(false);
  const [refreshStatus, setRefreshStatus] = useState({ text: '', cls: '' });
  const [checkingTimestamp, setCheckingTimestamp] = useState(false);
  const [forcingRefresh, setForcingRefresh] = useState(false);

  async function performTest(baseUrlValue) {
    if (!baseUrlValue) {
      setStatus({ text: '✘ Enter the WOND host first (including its own port).', cls: 'err' });
      return;
    }
    setStatus({ text: 'Testing…', cls: '' });
    try {
      const result = await wondCall({ baseUrl: baseUrlValue }, 'getVersion', {});
      addLog('GET', 'getVersion', result);
      if (!result.ok) {
        setStatus({ text: `✘ Unreachable (${result.status || 0}): ${result.error || result.statusText || 'unknown error'}`, cls: 'err' });
        return;
      }
      const version = result.data?.getVersion;
      if (version && version.result === 'OK') {
        const parts = [version.pluginVersion && `plugin ${version.pluginVersion}`, version.dbVersion && `DB ${version.dbVersion}`].filter(Boolean);
        setStatus({ text: `✔ Reachable${parts.length ? ' — ' + parts.join(', ') : ''}`, cls: 'ok' });
      } else {
        setStatus({ text: `✔ Host responded, but not with an "OK" getVersion answer — check the response in the log below.`, cls: 'warn' });
      }
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
    }
  }

  async function handleTest() {
    await performTest(baseUrl);
    // Persist whatever was just tested, regardless of outcome — same
    // store-what's-in-play principle as ConnectionPanel/MedusaConnectionPanel.
    ngcpUpsertConnections({ wond: { base_url: baseUrl, operator_username: operatorUsername, operator_password: operatorPassword } });
  }

  // Operator credentials have no test step of their own (they're only exercised by `login`, called
  // lazily by the cart sidebar's "Pay at lounge" — see lib/useCart.js's ensureWondToken) — just persist
  // on blur, same as MedusaConnectionPanel's publishable-key field.
  function handleOperatorCredsBlur() {
    ngcpUpsertConnections({ wond: { base_url: baseUrl, operator_username: operatorUsername, operator_password: operatorPassword } });
  }

  // Small wondCallCtx-shaped adapter so cart.js's wondLogin/wondGetLastRefreshTimestamp/wondRefreshServer
  // (all written against the `(method, params) => result` shape AppRoot.jsx's own wondCallCtx exposes)
  // can be reused here too, against this panel's own `baseUrl` state rather than AppRoot's — this panel
  // intentionally doesn't receive AppRoot's wondCallCtx as a prop (it's always called against whatever
  // `baseUrl` is currently typed, even before "Test connection"/blur has persisted it).
  function localWondCallCtx(method, params) {
    return wondCall({ baseUrl }, method, params).then((result) => { addLog('GET', method, result); return result; });
  }

  async function handleCheckTimestamp() {
    if (!baseUrl) { setRefreshStatus({ text: '✘ Enter the WOND host first.', cls: 'err' }); return; }
    setCheckingTimestamp(true);
    setRefreshStatus({ text: 'Checking…', cls: '' });
    const result = await wondGetLastRefreshTimestamp(localWondCallCtx);
    setCheckingTimestamp(false);
    if (result.ok) {
      setRefreshStatus({ text: `✔ getLastRefreshTimestamp: ${extractTimestamp(result.data)}`, cls: 'ok' });
    } else {
      setRefreshStatus({ text: `✘ ${result.error}`, cls: 'err' });
    }
  }

  // `refreshWondServer` is one of §5.3's "auth token required" management methods (same table as
  // createOrder/confirmOrder) — so this logs in first if operator credentials are set, exactly like
  // useCart.js's ensureWondToken does, just self-contained here rather than sharing that hook's cached
  // token (this is an occasional diagnostic action, not a hot path, so logging in fresh each click is
  // fine — no need to thread this panel through useCart's token cache).
  async function handleForceRefresh() {
    if (!baseUrl) { setRefreshStatus({ text: '✘ Enter the WOND host first.', cls: 'err' }); return; }
    setForcingRefresh(true);
    let token = '';
    if (operatorUsername && operatorPassword) {
      setRefreshStatus({ text: 'Signing in…', cls: '' });
      const loginResult = await wondLogin(localWondCallCtx, { username: operatorUsername, password: operatorPassword });
      if (!loginResult.ok) {
        setForcingRefresh(false);
        setRefreshStatus({ text: `✘ WOND sign-in failed: ${loginResult.error}`, cls: 'err' });
        return;
      }
      token = loginResult.data?.customerProperties?.token || loginResult.data?.token || '';
    }
    setRefreshStatus({ text: 'Forcing base-data refresh…', cls: '' });
    const result = await wondRefreshServer(localWondCallCtx, { token });
    setForcingRefresh(false);
    if (result.ok) {
      setRefreshStatus({ text: '✔ Refresh forced — re-run Validate on your cart now to see if the result changed.', cls: 'ok' });
    } else {
      setRefreshStatus({ text: `✘ ${result.error}${!token ? ' (no operator credentials set below — this method may require one)' : ''}`, cls: 'err' });
    }
  }

  // --- Auto-test at startup ---------------------------------------------------
  useEffect(() => {
    // `disabled` (2026-11-30): WOND is out of NextGen — no startup test, no WOND call at all.
    if (disabled || autoTestAttempted.current) return;
    autoTestAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const wond = conns && conns.wond;
      if (!wond) return;
      if (wond.base_url) setBaseUrl(wond.base_url);
      if (wond.operator_username) setOperatorUsername(wond.operator_username);
      if (wond.operator_password) setOperatorPassword(wond.operator_password);
      if (wond.base_url) await performTest(wond.base_url);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>WOND connection (optional)</h2>
      <p className="desc">
        WOND (Web Order aNd Delivery) is a completely separate API from Kumo — its own host:port, its own
        RPC-style protocol, no OpenAPI spec of its own. It has no sign-in step here: the methods this app
        calls (<code>getShops</code>, <code>getVersion</code>) are documented as requiring no auth token at
        all. Configuring this host lets the "Order Delivery Deposit" and "Order and delivery" Shop tabs show
        live, <strong>read-only</strong> data (deposit parameters, max order days, "Use Local Shop Service",
        delivery date type, per-order-type pricelevel overrides) instead of a fully disabled placeholder —
        WOND itself does not support writing shop configuration, so those fields stay read-only even once
        this is configured; edit them in the real Admin. Leave this unset if you don't have WOND deployed —
        those two tabs work exactly as before, fully disabled.
      </p>
      <div className="conn-grid">
        <div>
          <label>WOND host (including its own port)</label>
          <input
            id="wondBaseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://yourhost.example.com:17777"
          />
          <div className="hint">Not the same host/port as Kumo — WOND is a separate service.</div>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="wondTestBtn" className="btn secondary" onClick={handleTest}>Test connection</button>
        </div>
      </div>
      <div id="wondConnStatus" className={`status-line ${status.cls}`}>{status.text}</div>

      <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
        <p className="desc" style={{ marginTop: 0 }}>
          Optional, only needed for the cart sidebar's "Pay at lounge" button — <code>createOrder</code>/
          <code>confirmOrder</code> are WOND's "auth token required" methods (unlike getShops/getVersion
          above), needing a session token from <code>GET /login</code>. Whether this should be a tcPOS
          <em> operator</em> account or a <em> customer</em> account depends on how your deployment wants
          web/app orders attributed (see wond_api_reference.md §4) — this app can't decide that on its
          own, so use whichever account fits your setup. Leave blank and "Pay at lounge" will show a
          clear "not configured" message instead of attempting checkout.
        </p>
        <div className="conn-grid">
          <div>
            <label className="opt">Username</label>
            <input
              id="wondOperatorUsername" type="text" value={operatorUsername}
              onChange={(e) => setOperatorUsername(e.target.value)} onBlur={handleOperatorCredsBlur}
              autoComplete="username"
            />
          </div>
          <div>
            <label className="opt">Password</label>
            <input
              id="wondOperatorPassword" type="password" value={operatorPassword}
              onChange={(e) => setOperatorPassword(e.target.value)} onBlur={handleOperatorCredsBlur}
              autoComplete="current-password"
            />
          </div>
        </div>
      </div>

      <div style={{ marginTop: 14, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
        <p className="desc" style={{ marginTop: 0 }}>
          Added 2026-09-01: WOND keeps its own cached copy of "base data" (Articles, Vats, Pricelevels,
          Regions and everything <code>calculateOrder</code>/<code>createOrder</code> read pricing and tax
          from) separately from the live ERP database — <code>getLastRefreshTimestamp</code> is documented
          as its "cache-invalidation timestamp for base data", and <code>refreshWondServer</code> as a way
          to "force base-data refresh". Useful if you've just changed Article/Region/Pricelevel tax
          configuration in Kumo (or in real Admin) and a <code>calculateOrder</code> result still doesn't
          reflect it — WOND may simply not have re-read it yet. <code>refreshWondServer</code> needs a
          session token, same "auth token required" tier as createOrder/confirmOrder, so it uses the
          operator credentials above if set.
        </p>
        <div className="conn-grid">
          <div style={{ flex: '0 0 auto' }}>
            <button className="btn secondary" disabled={checkingTimestamp} onClick={handleCheckTimestamp}>
              {checkingTimestamp ? 'Checking…' : 'Check refresh timestamp'}
            </button>
          </div>
          <div style={{ flex: '0 0 auto' }}>
            <button className="btn secondary" disabled={forcingRefresh} onClick={handleForceRefresh}>
              {forcingRefresh ? 'Refreshing…' : 'Force base-data refresh'}
            </button>
          </div>
        </div>
        <div className={`status-line ${refreshStatus.cls}`}>{refreshStatus.text}</div>
      </div>
    </div>
  );
}
