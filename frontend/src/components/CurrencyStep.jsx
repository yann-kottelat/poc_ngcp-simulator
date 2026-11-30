import { useState } from 'react';
import { fetchAllPages } from '../api.js';

const DEFAULT_FORM = {
  Code: '', Description: '', CurrencySymbol: '',
  Decimals: '2', OptionalDecimals: '0', DecimalSeparator: ',', ThousandSeparator: '.',
  RoundFactor: '0.01', RoundingMethod: '2', DisplayCurrencySymbol: '2',
  PrintOnBill: '0', ChangeGiven: 'true', UseSecondDrawer: 'false', PaymentId: '',
  AmountValue1: '100', AmountValue2: '50', AmountValue3: '20', AmountValue4: '10',
  PrepayValue1: '10', PrepayValue2: '20', PrepayValue3: '50', PrepayValue4: '100',
};

function currencyLabel(c) {
  return `${c.Code} — ${c.Description} (Id ${c.id})`;
}

export default function CurrencyStep({ proxyCall, currency, setCurrency }) {
  const [mode, setMode] = useState('new');
  const [form, setForm] = useState(DEFAULT_FORM);
  const [status, setStatus] = useState({ text: '', cls: '' });

  const [fetched, setFetched] = useState([]);
  const [existingId, setExistingId] = useState('');
  const [existingStatus, setExistingStatus] = useState({ text: '', cls: '' });

  function set(key, value) { setForm((f) => ({ ...f, [key]: value })); }
  const num = (v) => (v === '' ? undefined : Number(v));
  const str = (v) => (v === '' ? undefined : v);

  async function handleCreate() {
    const body = {
      Code: str(form.Code), Description: str(form.Description), CurrencySymbol: str(form.CurrencySymbol),
      Decimals: num(form.Decimals), OptionalDecimals: num(form.OptionalDecimals),
      DecimalSeparator: str(form.DecimalSeparator), ThousandSeparator: str(form.ThousandSeparator),
      DisplayCurrencySymbol: num(form.DisplayCurrencySymbol),
      RoundFactor: num(form.RoundFactor), RoundingMethod: num(form.RoundingMethod),
      PrintOnBill: num(form.PrintOnBill), ChangeGiven: form.ChangeGiven === 'true', UseSecondDrawer: form.UseSecondDrawer === 'true',
      PaymentId: num(form.PaymentId),
      AmountValue1: num(form.AmountValue1), AmountValue2: num(form.AmountValue2), AmountValue3: num(form.AmountValue3), AmountValue4: num(form.AmountValue4),
      PrepayValue1: num(form.PrepayValue1), PrepayValue2: num(form.PrepayValue2), PrepayValue3: num(form.PrepayValue3), PrepayValue4: num(form.PrepayValue4),
    };
    if (!body.Code || !body.Description) {
      setStatus({ text: 'Code and Description are required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Creating…', cls: '' });
    const result = await proxyCall('POST', '/api/erp/1.0/Currencies', body);
    if (result.ok) {
      const created = { id: result.data.Id, ...body };
      setCurrency(created);
      setStatus({ text: `✔ Created — Id ${created.id}`, cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleLoadExisting() {
    const result = await fetchAllPages(proxyCall, '/api/erp/1.0/Currencies');
    if (result.ok && Array.isArray(result.data)) {
      setFetched(result.data);
      setExistingId(result.data.length ? String(result.data[0].Id) : '');
    } else {
      setFetched([]);
      setExistingStatus({ text: 'Fetch failed — see log.', cls: 'err' });
    }
  }

  function handleUseExisting() {
    const c = fetched.find((x) => String(x.Id) === String(existingId));
    if (!c) { setExistingStatus({ text: 'Fetch and select a currency first.', cls: 'err' }); return; }
    const created = {
      id: c.Id, Code: c.Code, Description: c.Description, Decimals: c.Decimals, OptionalDecimals: c.OptionalDecimals,
      DecimalSeparator: c.DecimalSeparator, ThousandSeparator: c.ThousandSeparator, CurrencySymbol: c.CurrencySymbol,
      DisplayCurrencySymbol: c.DisplayCurrencySymbol, RoundFactor: c.RoundFactor, RoundingMethod: c.RoundingMethod,
    };
    setCurrency(created);
    setExistingStatus({ text: `✔ Using ${currencyLabel(created)}`, cls: 'ok' });
  }

  const badge = currency ? { text: 'done', cls: 'done' } : { text: 'pending', cls: 'pending' };

  return (
    <div className="card">
      <h2><span className="step-num">1</span> Currency <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">The Region's "currency overrides" (rounding, decimals, symbol) are sourced from this Currency and echoed onto the Region at create time.</p>

      <div className="mode-toggle">
        <label className={mode === 'new' ? 'active' : ''}>
          <input type="radio" name="currencyMode" checked={mode === 'new'} onChange={() => setMode('new')} /> Create new
        </label>
        <label className={mode === 'existing' ? 'active' : ''}>
          <input type="radio" name="currencyMode" checked={mode === 'existing'} onChange={() => setMode('existing')} /> Use existing
        </label>
      </div>

      <div className={`subpanel ${mode === 'new' ? 'active' : ''}`}>
        <div className="row">
          <div><label>Code</label><input id="cur_Code" type="text" maxLength={10} value={form.Code} onChange={(e) => set('Code', e.target.value)} placeholder="EUR" /></div>
          <div><label>Description</label><input id="cur_Description" type="text" maxLength={40} value={form.Description} onChange={(e) => set('Description', e.target.value)} placeholder="Euro" /></div>
          <div><label className="opt">Currency symbol</label><input type="text" maxLength={10} value={form.CurrencySymbol} onChange={(e) => set('CurrencySymbol', e.target.value)} placeholder="EUR" /></div>
        </div>
        <div className="row">
          <div><label>Decimals</label><input type="number" min={0} max={3} value={form.Decimals} onChange={(e) => set('Decimals', e.target.value)} /></div>
          <div><label>Optional decimals</label><input type="number" value={form.OptionalDecimals} onChange={(e) => set('OptionalDecimals', e.target.value)} /></div>
          <div><label>Decimal separator</label><input type="text" maxLength={1} value={form.DecimalSeparator} onChange={(e) => set('DecimalSeparator', e.target.value)} /></div>
          <div><label>Digit grouping symbol</label><input type="text" maxLength={1} value={form.ThousandSeparator} onChange={(e) => set('ThousandSeparator', e.target.value)} /></div>
        </div>
        <div className="row">
          <div><label>Round factor</label><input type="number" step="0.01" value={form.RoundFactor} onChange={(e) => set('RoundFactor', e.target.value)} /></div>
          <div>
            <label>Rounding method</label>
            <select value={form.RoundingMethod} onChange={(e) => set('RoundingMethod', e.target.value)}>
              <option value="1">1 — Mathematical</option>
              <option value="2">2 — Round Up (manual default)</option>
              <option value="3">3 — Round Down</option>
            </select>
          </div>
          <div>
            <label>Display currency symbol</label>
            <select value={form.DisplayCurrencySymbol} onChange={(e) => set('DisplayCurrencySymbol', e.target.value)}>
              <option value="1">1 — Leading (manual default)</option>
              <option value="2">2 — Trailing</option>
            </select>
          </div>
        </div>
        <details className="advanced">
          <summary>Till & keypad settings (required by the API — sensible defaults prefilled)</summary>
          <div className="row">
            <div><label>Print on bill</label><input type="number" value={form.PrintOnBill} onChange={(e) => set('PrintOnBill', e.target.value)} /></div>
            <div>
              <label>Change given</label>
              <select value={form.ChangeGiven} onChange={(e) => set('ChangeGiven', e.target.value)}>
                <option value="true">true</option><option value="false">false</option>
              </select>
            </div>
            <div>
              <label>Use second drawer</label>
              <select value={form.UseSecondDrawer} onChange={(e) => set('UseSecondDrawer', e.target.value)}>
                <option value="false">false</option><option value="true">true</option>
              </select>
            </div>
            <div><label className="opt">Payment Id (foreign-currency cash payment)</label><input type="number" value={form.PaymentId} onChange={(e) => set('PaymentId', e.target.value)} placeholder="null" /></div>
          </div>
          <div className="row">
            <div><label>Amount preset 1</label><input type="number" value={form.AmountValue1} onChange={(e) => set('AmountValue1', e.target.value)} /></div>
            <div><label>Amount preset 2</label><input type="number" value={form.AmountValue2} onChange={(e) => set('AmountValue2', e.target.value)} /></div>
            <div><label>Amount preset 3</label><input type="number" value={form.AmountValue3} onChange={(e) => set('AmountValue3', e.target.value)} /></div>
            <div><label>Amount preset 4</label><input type="number" value={form.AmountValue4} onChange={(e) => set('AmountValue4', e.target.value)} /></div>
          </div>
          <div className="row">
            <div><label>Prepay preset 1</label><input type="number" value={form.PrepayValue1} onChange={(e) => set('PrepayValue1', e.target.value)} /></div>
            <div><label>Prepay preset 2</label><input type="number" value={form.PrepayValue2} onChange={(e) => set('PrepayValue2', e.target.value)} /></div>
            <div><label>Prepay preset 3</label><input type="number" value={form.PrepayValue3} onChange={(e) => set('PrepayValue3', e.target.value)} /></div>
            <div><label>Prepay preset 4</label><input type="number" value={form.PrepayValue4} onChange={(e) => set('PrepayValue4', e.target.value)} /></div>
          </div>
        </details>
        <div className="btn-row">
          <button id="createCurrencyBtn" className="btn" onClick={handleCreate}>Create currency</button>
          <span id="currencyStatus" className={`status-line ${status.cls}`}>{status.text}</span>
        </div>
      </div>

      <div className={`subpanel ${mode === 'existing' ? 'active' : ''}`}>
        <div className="btn-row">
          <button className="btn secondary" onClick={handleLoadExisting}>Fetch existing currencies</button>
        </div>
        <label>Select a currency</label>
        <select value={existingId} onChange={(e) => setExistingId(e.target.value)}>
          {fetched.length === 0 && <option value="">— fetch first —</option>}
          {fetched.map((c) => <option key={c.Id} value={c.Id}>{`${c.Code} — ${c.Description} (Id ${c.Id})`}</option>)}
        </select>
        <div className="btn-row">
          <button className="btn" onClick={handleUseExisting}>Use this currency</button>
          <span className={`status-line ${existingStatus.cls}`}>{existingStatus.text}</span>
        </div>
      </div>
    </div>
  );
}
