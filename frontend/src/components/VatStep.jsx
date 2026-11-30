import { useEffect, useState } from 'react';
import { fetchAllPages } from '../api.js';

// Same "Code — Description" clear-name convention every other Visibility
// Criteria combobox in this app uses (see VisibilityCriteriaManagerPage.jsx's
// own labelFor) — falls back to a bare #Id only for the rare row missing
// both fields, and 0 always stays selectable (the same tcPOS-wide "no
// specific criteria" sentinel this step has always defaulted to) even when
// the fetched list has no Id-0 row of its own.
function vcLabel(vc) {
  const parts = [vc.Code, vc.Description].filter(Boolean);
  return parts.length ? parts.join(' — ') : `#${vc.Id}`;
}

export default function VatStep({ proxyCall, vats, setVats, kumoSignedIn }) {
  const [mode, setMode] = useState('new');
  const [code, setCode] = useState('');
  const [vatPercent, setVatPercent] = useState('');
  const [visibilityCriteriaId, setVisibilityCriteriaId] = useState('0');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  // Gated on kumoSignedIn (not fetched unconditionally on mount) since this
  // step renders on the wizard page well before the user has necessarily
  // signed in yet — proxyCall itself throws (after alerting the user) when
  // called before sign-in, so an unconditional mount-fetch would pop that
  // alert immediately on page load. Re-fires once sign-in completes, same
  // gating convention every manager page's own reference-list fetch uses.
  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  useEffect(() => {
    if (!kumoSignedIn) return;
    fetchAllPages(proxyCall, '/api/erp/1.0/VisibilityCriteria').then((result) => {
      if (result.ok && Array.isArray(result.data)) setVisibilityCriteria(result.data);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);
  const visibilityCriteriaOptions = [
    ...(visibilityCriteria.some((vc) => vc.Id === 0) ? [] : [['0', '0 — Default (no specific criteria)']]),
    ...visibilityCriteria.slice().sort((a, b) => a.Id - b.Id).map((vc) => [String(vc.Id), vcLabel(vc)]),
  ];

  const [fetched, setFetched] = useState([]);
  const [existingId, setExistingId] = useState('');
  const [existingStatus, setExistingStatus] = useState({ text: '', cls: '' });

  const num = (v) => (v === '' ? undefined : Number(v));
  const str = (v) => (v === '' ? undefined : v);

  async function handleCreate() {
    const body = {
      Code: str(code), VatPercent: num(vatPercent), VisibilityCriteriaId: num(visibilityCriteriaId),
      Description: str(description), Notes: str(notes),
    };
    if (!body.Code || body.VatPercent === undefined || body.VisibilityCriteriaId === undefined) {
      setStatus({ text: 'Code, VAT % and Visibility criteria are required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Creating…', cls: '' });
    const result = await proxyCall('POST', '/api/erp/1.0/Vats', body);
    if (result.ok) {
      setVats((prev) => [...prev, { id: result.data.Id, Code: body.Code, VatPercent: body.VatPercent, linked: false }]);
      setStatus({ text: `✔ Created — Id ${result.data.Id}`, cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleLoadExisting() {
    const result = await fetchAllPages(proxyCall, '/api/erp/1.0/Vats');
    if (result.ok && Array.isArray(result.data)) {
      setFetched(result.data);
      setExistingId(result.data.length ? String(result.data[0].Id) : '');
    } else {
      setFetched([]);
      setExistingStatus({ text: 'Fetch failed — see log.', cls: 'err' });
    }
  }

  function handleUseExisting() {
    const v = fetched.find((x) => String(x.Id) === String(existingId));
    if (!v) { setExistingStatus({ text: 'Fetch and select a VAT first.', cls: 'err' }); return; }
    if (vats.some((x) => x.id === v.Id)) { setExistingStatus({ text: 'Already gathered.', cls: 'warn' }); return; }
    setVats((prev) => [...prev, { id: v.Id, Code: v.Code, VatPercent: v.VatPercent, linked: false }]);
    setExistingStatus({ text: `✔ Added ${v.Code}`, cls: 'ok' });
  }

  function handleRemove(idx) {
    setVats((prev) => prev.filter((_, i) => i !== idx));
  }

  const badge = vats.length ? { text: `${vats.length} gathered`, cls: 'done' } : { text: 'optional', cls: 'pending' };

  return (
    <div className="card">
      <h2><span className="step-num">2</span> VAT rate(s) <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">A VAT holds the percentage; it's linked to the Region in step 4 via <code>RegionTaxes</code>. Skip this if the region needs no tax rate yet.</p>

      <div className="mode-toggle">
        <label className={mode === 'new' ? 'active' : ''}>
          <input type="radio" name="vatMode" checked={mode === 'new'} onChange={() => setMode('new')} /> Create new
        </label>
        <label className={mode === 'existing' ? 'active' : ''}>
          <input type="radio" name="vatMode" checked={mode === 'existing'} onChange={() => setMode('existing')} /> Use existing
        </label>
      </div>

      <div className={`subpanel ${mode === 'new' ? 'active' : ''}`}>
        <div className="row">
          <div><label>Code</label><input id="vat_Code" type="text" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} placeholder="DE-STD" /></div>
          <div><label>VAT %</label><input id="vat_VatPercent" type="number" step="0.001" value={vatPercent} onChange={(e) => setVatPercent(e.target.value)} placeholder="19.0" /></div>
          <div>
            <label>Visibility criteria</label>
            <select value={visibilityCriteriaId} onChange={(e) => setVisibilityCriteriaId(e.target.value)}>
              {visibilityCriteriaOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
        <div className="row">
          <div><label className="opt">Description</label><input type="text" maxLength={40} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Germany standard rate" /></div>
          <div><label className="opt">Notes</label><input type="text" maxLength={255} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        <div className="btn-row">
          <button id="createVatBtn" className="btn" onClick={handleCreate}>Create VAT rate</button>
          <span id="vatStatus" className={`status-line ${status.cls}`}>{status.text}</span>
        </div>
      </div>

      <div className={`subpanel ${mode === 'existing' ? 'active' : ''}`}>
        <div className="btn-row">
          <button className="btn secondary" onClick={handleLoadExisting}>Fetch existing VATs</button>
        </div>
        <label>Select a VAT</label>
        <select value={existingId} onChange={(e) => setExistingId(e.target.value)}>
          {fetched.length === 0 && <option value="">— fetch first —</option>}
          {fetched.map((v) => <option key={v.Id} value={v.Id}>{`${v.Code} — ${v.VatPercent}% (Id ${v.Id})`}</option>)}
        </select>
        <div className="btn-row">
          <button className="btn" onClick={handleUseExisting}>Add to this region's VATs</button>
          <span className={`status-line ${existingStatus.cls}`}>{existingStatus.text}</span>
        </div>
      </div>

      {vats.length > 0 && (
        <div id="vatList">
          <label style={{ marginTop: 16 }}>Gathered for this region</label>
          {vats.map((v, i) => (
            <div className="list-row" key={`${v.id}-${i}`}>
              <span className="grow">
                {v.Code} — {v.VatPercent}% (Id {v.id}) {v.linked && <span className="pill">linked</span>}
              </span>
              <button className="remove-x" title="Remove from list" onClick={() => handleRemove(i)}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
