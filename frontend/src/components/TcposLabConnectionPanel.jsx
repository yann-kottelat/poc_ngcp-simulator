import { useEffect, useRef, useState } from 'react';
import { tcposLabCall, ngcpGetConnections, ngcpUpsertConnections } from '../api.js';

// TcposLabTillApi — added 2026-08-31, see api.js's tcposLabCall() header comment for the full
// "why this exists" story. Short version: `shops.ond_default_vtill_id` ("default virtual till" —
// the till WOND/online orders route through for a shop) has zero backing in either Kumo's REST API
// (confirmed live: a diagnostic in ShopOrderAndDeliveryTab.jsx showed Kumo's own GET /Shops/{id}
// returns nothing matching "ond"/"till"/"virtual", even on a shop with one genuinely configured) or
// WOND (confirmed by reading its entire method catalog — no shop-configuration write exists at
// all). It only lives in tcPOS's own database, so a small separate read-only service
// (TcposLabTillApi, not part of this project — see its own README.md) reads it straight from
// TCPOS_RU_Lab and exposes it as plain JSON.
//
// Same shape as WondConnectionPanel: no sign-in, just a host to configure, "configured" meaning
// non-empty rather than "signed in". Unlike WOND, "Test connection" hits `/health` — TcposLabTillApi
// doesn't have a getVersion-style richer probe, just a plain liveness check.
//
// Optional by design, same as WOND: ShopsManagerPage.jsx's "Virtual till" list column and
// ShopOrderAndDeliveryTab.jsx's Default Virtual Till pre-selection both fall back to their
// prior (Kumo-sourced, now-confirmed-inaccurate) behavior when this is left unconfigured — this
// app still works without it, just without an accurate answer for this one field.
export default function TcposLabConnectionPanel({ baseUrl, setBaseUrl, addLog, disabled = false }) {
  const [status, setStatus] = useState({ text: '', cls: '' });
  const autoTestAttempted = useRef(false);

  async function performTest(baseUrlValue) {
    if (!baseUrlValue) {
      setStatus({ text: '✘ Enter the TcposLabTillApi host first (including its own port — 5090 by default).', cls: 'err' });
      return;
    }
    setStatus({ text: 'Testing…', cls: '' });
    try {
      const result = await tcposLabCall({ baseUrl: baseUrlValue }, '/health');
      addLog('GET', '/health', result);
      if (!result.ok) {
        setStatus({ text: `✘ Unreachable (${result.status || 0}): ${result.error || result.statusText || 'unknown error'}`, cls: 'err' });
        return;
      }
      if (result.data?.status === 'ok') {
        setStatus({ text: '✔ Reachable', cls: 'ok' });
      } else {
        setStatus({ text: '✔ Host responded, but not with the expected {"status":"ok"} — check the response in the log below.', cls: 'warn' });
      }
    } catch (e) {
      setStatus({ text: `✘ ${e.message}`, cls: 'err' });
    }
  }

  async function handleTest() {
    await performTest(baseUrl);
    ngcpUpsertConnections({ tcposlab: { base_url: baseUrl } });
  }

  useEffect(() => {
    // `disabled` (2026-11-30): TcposLabTillApi reads the tcPOS database — out of NextGen, no startup test, no call.
    if (disabled || autoTestAttempted.current) return;
    autoTestAttempted.current = true;
    (async () => {
      const conns = await ngcpGetConnections().catch(() => null);
      const tcposlab = conns && conns.tcposlab;
      if (!tcposlab) return;
      if (tcposlab.base_url) setBaseUrl(tcposlab.base_url);
      if (tcposlab.base_url) await performTest(tcposlab.base_url);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="card">
      <h2>TcposLabTillApi connection (optional)</h2>
      <p className="desc">
        A small, separate, read-only service (not part of this project) that reads a shop's{' '}
        <strong>Default Virtual Till</strong> straight out of tcPOS's own database — the one field
        confirmed this round to have no path through either Kumo's REST API or WOND at all. No
        sign-in and no per-call token — it isn't meant to be reachable from anywhere but this app's
        own backend. Configuring this host lets "Manage Shops"' Virtual Till column and the "Order
        and delivery" tab show the real, confirmed-accurate value instead of guessing at a Kumo
        field name that turns out not to exist on the wire. It is read-only by design — this app
        still can't <em>save</em> a Default Virtual Till through any confirmed-working path; leave
        this unset and both places fall back to their prior (less reliable) behavior.
      </p>
      <div className="conn-grid">
        <div>
          <label>TcposLabTillApi host (including its own port)</label>
          <input
            id="tcposLabBaseUrl"
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:5090"
          />
          <div className="hint">Not the same host/port as Kumo or WOND — this is its own small service.</div>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button id="tcposLabTestBtn" className="btn secondary" onClick={handleTest}>Test connection</button>
        </div>
      </div>
      <div id="tcposLabConnStatus" className={`status-line ${status.cls}`}>{status.text}</div>
    </div>
  );
}
