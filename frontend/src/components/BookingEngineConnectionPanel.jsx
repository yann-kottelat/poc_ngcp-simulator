import { useEffect, useRef, useState } from 'react';
import { bookingEngineCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';

// BookingEngine is Racing Unleashed's own availability/booking engine — the in-house replacement for
// the Hapio-derived HapioEngine, with RU's own vocabulary: Lounges (venues), Resources (simulator
// rigs) and Products (bookable ride types), plus the bookable slots computed from them.
//
// Deliberately a SEPARATE panel from HapioConnectionPanel.jsx rather than a reused one, so both
// engines can be configured at once and the two booking tabs compared side by side during the
// migration. Same two-field shape (base URL + static Bearer token, no sign-in exchange) and the same
// auto-load-from-the-backend-at-startup behaviour as every other connection panel here.
//
// One thing to know about the token: BookingEngine's tokens are MACHINE-TO-MACHINE and meant to stay
// server-side (04 §1.2a), which is exactly what happens here — the browser posts the token to this
// app's own /api/bookingengine/proxy and the backend attaches it; it is never sent to the engine from
// the browser. The engine also applies no per-Lounge filtering of its own: it trusts that NGCP has
// already done that upstream.

export default function BookingEngineConnectionPanel({ baseUrl, setBaseUrl, token, setToken, addLog }) {
  const [status, setStatus] = useState({ text: '', cls: '' });
  const autoTestAttempted = useRef(false);

  async function performTest(baseUrlValue, tokenValue) {
    if (!baseUrlValue || !tokenValue) {
      setStatus({ text: '✘ Enter both the BookingEngine API base URL and the API token first.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Testing…', cls: '' });
    try {
      // Hapio's panel tested with `GET /project`. BookingEngine has no such endpoint, and its
      // `GET /health` is deliberately UNAUTHENTICATED (04 §5.1) — so health would pass with a wrong
      // or revoked token and report a connection that cannot actually do anything. `GET /lounges`
      // with per_page=1 is the cheapest read that proves BOTH the base URL and the token: a bad
      // token comes back 401, a token without `lounge:view` comes back 403.
      const result = await bookingEngineCall({ baseUrl: baseUrlValue, token: tokenValue }, 'GET', '/lounges?per_page=1');
      addLog('GET', '/lounges?per_page=1', result);
      if (!result.ok) {
        setStatus({ text: `✘ Unreachable (${result.status || 0}): ${result.error || result.statusText || 'unknown error'}`, cls: 'err' });
        return;
      }
      // The list envelope is fixed (04 §2.2): `{ data: [...], links, meta }`. `meta.total` is the
      // genuinely useful thing to show back — "reachable AND this token can see 3 Lounges" says more
      // than "reachable" alone, and a total of 0 is worth noticing before wondering why the pickers
      // are empty.
      const total = result.data?.meta?.total;
      setStatus({
        text: `✔ Reachable${typeof total === 'number' ? ` — ${total} Lounge(s) visible to this token` : ''}`,
        cls: 'ok',
      });
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
    }
  }

  async function handleTest() {
    await performTest(baseUrl, token);
    // Persist whatever was just tested, regardless of outcome — same store-what's-in-play principle
    // as every other connection panel.
    ngcpUpsertConnections({ bookingengine: { base_url: baseUrl, api_token: token } });
  }

  // --- Auto-test at startup ---------------------------------------------------
  useEffect(() => {
    if (autoTestAttempted.current) return;
    autoTestAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const engine = conns && conns.bookingengine;
      if (!engine) return;
      if (engine.base_url) setBaseUrl(engine.base_url);
      if (engine.api_token) setToken(engine.api_token);
      if (engine.base_url && engine.api_token) await performTest(engine.base_url, engine.api_token);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>BookingEngine connection</h2>
      <p className="desc">
        BookingEngine owns simulator/ride <strong>availability</strong> — Lounges (venues), Resources
        (rigs), Products (bookable ride types) and the bookable slots computed from them. It is the
        in-house replacement for HapioEngine, so the vocabulary differs: Location → Lounge, Service →
        Product. There's no sign-in step: a static Bearer API token is used as-is on every call, so
        this panel just holds the base URL (including its <code>/v1</code>) and that token, plus a
        "Test connection" button (<code>GET /lounges?per_page=1</code>, which validates the token too
        — <code>/health</code> would not, since it needs no token at all).
      </p>
      <div className="conn-grid">
        <div>
          <label>BookingEngine API base URL</label>
          <input
            id="bookingEngineBaseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://10.105.0.4:5080/v1"
          />
        </div>
        <div>
          <label>API token</label>
          <input
            id="bookingEngineApiToken"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Bearer token from dbo.api_tokens"
          />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="bookingEngineTestBtn" className="btn secondary" onClick={handleTest}>Test connection</button>
        </div>
      </div>
      <div id="bookingEngineConnStatus" className={`status-line ${status.cls}`}>{status.text}</div>
    </div>
  );
}
