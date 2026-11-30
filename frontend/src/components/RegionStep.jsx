import { useEffect, useState } from 'react';
import { TIMEZONES } from '../constants.js';
import { fetchAllPages, ngcpListCountryReference } from '../api.js';

function currencyLabel(c) {
  return `${c.Code} — ${c.Description} (Id ${c.id})`;
}

const DEFAULT_OVERRIDES = {
  RoundFactor: '', NumDecimals: '', OptionalDecimals: '',
  DecimalSeparator: '', ThousandSeparator: '', LocalCurrencySymbol: '', DisplayCurrencySymbol: '',
};

export default function RegionStep({ proxyCall, currency, region, setRegion }) {
  const [mode, setMode] = useState('new');

  const [existingId, setExistingId] = useState('');
  const [existingStatus, setExistingStatus] = useState({ text: '', cls: '' });

  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [ownerRegionId, setOwnerRegionId] = useState('');
  const [fetchedRegions, setFetchedRegions] = useState([]);

  const [country, setCountry] = useState('');
  const [countryCustom, setCountryCustom] = useState('');
  const [stateCode, setStateCode] = useState('');
  // Sourced from NGCP's own pre-populated Country reference table
  // (#/manage/countries), not a hardcoded list — see constants.js's comment
  // where COUNTRIES used to live for why this moved.
  const [countryOptions, setCountryOptions] = useState([]);

  useEffect(() => {
    ngcpListCountryReference().then((result) => {
      if (!Array.isArray(result)) return;
      setCountryOptions(
        result
          .filter((c) => !c.Archived)
          .map((c) => [c.NumericCode, c.Name])
          .sort((a, b) => a[1].localeCompare(b[1]))
      );
    });
  }, []);

  const [timezone, setTimezone] = useState('');
  const [timezoneCustom, setTimezoneCustom] = useState('');

  const [dateFormat, setDateFormat] = useState('');
  const [dateSeparator, setDateSeparator] = useState('.');
  const [timeFormat, setTimeFormat] = useState('');
  const [timeSeparator, setTimeSeparator] = useState(':');

  const [roundingMethod, setRoundingMethod] = useState('1');
  const [payRoundingMethod, setPayRoundingMethod] = useState('1');
  const [payDiffArticleVatMode, setPayDiffArticleVatMode] = useState('1');

  const [overrides, setOverrides] = useState(DEFAULT_OVERRIDES);

  const [keyboardlayout2Id, setKeyboardlayout2Id] = useState('');
  const [ratioNum, setRatioNum] = useState('');
  const [ratioDenom, setRatioDenom] = useState('');

  const [skipCurrency, setSkipCurrency] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });

  // The Region's "currency overrides" are sourced from whichever Currency was
  // created/selected in step 1 — mirror its values here whenever it changes.
  useEffect(() => {
    if (!currency) return;
    setOverrides({
      RoundFactor: currency.RoundFactor ?? '',
      NumDecimals: currency.Decimals ?? '',
      OptionalDecimals: currency.OptionalDecimals ?? '',
      DecimalSeparator: currency.DecimalSeparator ?? '',
      ThousandSeparator: currency.ThousandSeparator ?? '',
      LocalCurrencySymbol: currency.CurrencySymbol ?? '',
      DisplayCurrencySymbol: currency.DisplayCurrencySymbol === 1 ? '1' : (currency.DisplayCurrencySymbol === 2 ? '2' : ''),
    });
    if (currency.RoundingMethod && [1, 2, 3].includes(currency.RoundingMethod)) {
      setRoundingMethod(String(currency.RoundingMethod));
    }
  }, [currency]);

  function setOverride(key, value) { setOverrides((o) => ({ ...o, [key]: value })); }

  async function handleLoadRegions() {
    const result = await fetchAllPages(proxyCall, '/api/erp/1.0/Regions');
    if (result.ok && Array.isArray(result.data)) {
      setFetchedRegions(result.data);
    } else {
      setExistingStatus({ text: 'Fetch failed — see log.', cls: 'err' });
    }
  }

  function handleUseExisting() {
    const r = fetchedRegions.find((x) => String(x.Id) === String(existingId));
    if (!r) { setExistingStatus({ text: 'Fetch and select a region first.', cls: 'err' }); return; }
    setRegion({ id: r.Id, Code: r.Code, Description: r.Description, Country: r.Country ?? null });
    setExistingStatus({ text: `✔ Using ${r.Code} — ${r.Description} (Id ${r.Id})`, cls: 'ok' });
  }

  const num = (v) => (v === '' ? undefined : Number(v));
  const str = (v) => (v === '' ? undefined : v);

  async function handleCreate() {
    const body = {
      Code: str(code), Description: str(description),
      RoundingMethod: num(roundingMethod), PayRoundingMethod: num(payRoundingMethod), PayDiffArticleVatMode: num(payDiffArticleVatMode),
    };
    if (!body.Code || !body.Description) {
      setStatus({ text: 'Code and Description are required.', cls: 'err' });
      return;
    }

    if (ownerRegionId !== '') body.OwnerRegionId = Number(ownerRegionId);

    if (countryCustom !== '') body.Country = Number(countryCustom);
    else if (country !== '') body.Country = Number(country);

    const stateVal = num(stateCode);
    if (stateVal !== undefined) body.State = stateVal;

    if (timezoneCustom !== '') body.Timezone = timezoneCustom;
    else if (timezone !== '') body.Timezone = timezone;

    const df = num(dateFormat); if (df !== undefined) body.DateFormat = df;
    const ds = str(dateSeparator); if (ds !== undefined) body.DateSeparator = ds;
    const tf = num(timeFormat); if (tf !== undefined) body.TimeFormat = tf;
    const ts = str(timeSeparator); if (ts !== undefined) body.TimeSeparator = ts;
    const kb = num(keyboardlayout2Id); if (kb !== undefined) body.Keyboardlayout2Id = kb;
    const rn = num(ratioNum); if (rn !== undefined) body.CurrencyRatioNumerator = rn;
    const rd = num(ratioDenom); if (rd !== undefined) body.CurrencyRatioDenumerator = rd;

    const rf = num(overrides.RoundFactor); if (rf !== undefined) body.RoundFactor = rf;
    const ndc = num(overrides.NumDecimals); if (ndc !== undefined) body.NumDecimals = ndc;
    const odc = num(overrides.OptionalDecimals); if (odc !== undefined) body.OptionalDecimals = odc;
    const dsep = str(overrides.DecimalSeparator); if (dsep !== undefined) body.DecimalSeparator = dsep;
    const tsep = str(overrides.ThousandSeparator); if (tsep !== undefined) body.ThousandSeparator = tsep;
    const lcs = str(overrides.LocalCurrencySymbol); if (lcs !== undefined) body.LocalCurrencySymbol = lcs;
    const dcs = num(overrides.DisplayCurrencySymbol); if (dcs !== undefined) body.DisplayCurrencySymbol = dcs;

    if (!skipCurrency) {
      if (!currency) {
        setStatus({ text: 'Create/select a Currency in step 1 first, or tick "create with no currency link".', cls: 'err' });
        return;
      }
      body.CurrencyId = currency.id;
    }

    setStatus({ text: 'Creating…', cls: '' });
    const result = await proxyCall('POST', '/api/erp/1.0/Regions', body);
    if (result.ok) {
      setRegion({ id: result.data.Id, Code: body.Code, Description: body.Description, Country: body.Country ?? null });
      setStatus({ text: `✔ Created — Id ${result.data.Id}`, cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 300)}`, cls: 'err' });
    }
  }

  const badge = region ? { text: 'done', cls: 'done' } : { text: 'pending', cls: 'pending' };

  return (
    <div className="card">
      <h2><span className="step-num">3</span> Region <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">
        Required fields only: Code, Description, RoundingMethod, PayRoundingMethod, PayDiffArticleVatMode.
        Everything else below is the commonly-set set — leave a field blank and tcPOS inherits the HQ
        system-parameter default.
      </p>

      <div style={{ fontSize: 13, marginBottom: 10 }}>
        Active region for steps 4–5: <strong id="activeRegionLabel">{region ? `${region.Code} — ${region.Description} (Id ${region.id})` : 'none yet'}</strong>
      </div>

      <div className="mode-toggle">
        <label className={mode === 'new' ? 'active' : ''}>
          <input type="radio" name="regionMode" checked={mode === 'new'} onChange={() => setMode('new')} /> Create new
        </label>
        <label className={mode === 'existing' ? 'active' : ''}>
          <input type="radio" name="regionMode" checked={mode === 'existing'} onChange={() => setMode('existing')} /> Use existing
        </label>
      </div>

      <div className={`subpanel ${mode === 'existing' ? 'active' : ''}`}>
        <div className="btn-row">
          <button className="btn secondary" onClick={handleLoadRegions}>Fetch existing regions</button>
        </div>
        <label>Select a region</label>
        <select id="reg_ExistingSelect" value={existingId} onChange={(e) => setExistingId(e.target.value)}>
          {fetchedRegions.length === 0 && <option value="">— fetch first —</option>}
          {fetchedRegions.map((r) => <option key={r.Id} value={r.Id}>{`${r.Code} — ${r.Description} (Id ${r.Id})`}</option>)}
        </select>
        <div className="btn-row">
          <button id="useExistingRegionBtn" className="btn" onClick={handleUseExisting}>Use this region</button>
          <span className={`status-line ${existingStatus.cls}`}>{existingStatus.text}</span>
        </div>
      </div>

      <div className={`subpanel ${mode === 'new' ? 'active' : ''}`}>

      <div style={{ fontSize: 13, marginBottom: 6 }}>
        Currency: <strong id="regionCurrencyLabel">{currency ? currencyLabel(currency) : 'none selected yet'}</strong>
        <label className="checkbox-line" style={{ display: 'inline-flex', marginLeft: 14 }}>
          <input id="skipCurrencyCheck" type="checkbox" checked={skipCurrency} onChange={(e) => setSkipCurrency(e.target.checked)} />
          <span style={{ fontWeight: 500 }}>create this region with no currency link</span>
        </label>
      </div>

      <div className="row">
        <div><label>Code</label><input id="reg_Code" type="text" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} placeholder="DE" /></div>
        <div><label>Description</label><input id="reg_Description" type="text" maxLength={40} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Germany" /></div>
      </div>

      <div className="row">
        <div>
          <label className="opt">Belongs to region (parent)</label>
          <select value={ownerRegionId} onChange={(e) => setOwnerRegionId(e.target.value)}>
            <option value="">— top level (no parent) —</option>
            {fetchedRegions.map((r) => <option key={r.Id} value={r.Id}>{`${r.Code} — ${r.Description} (Id ${r.Id})`}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 0 auto', alignSelf: 'flex-end' }}>
          <button className="btn secondary" style={{ marginBottom: 1 }} onClick={handleLoadRegions}>Fetch existing regions</button>
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt">Country</label>
          <select id="reg_Country" value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="">None</option>
            <option value="-1">Default (-1)</option>
            {countryOptions.map(([value, label]) => <option key={value} value={value}>{`${value} — ${label}`}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Custom ISO numeric (overrides dropdown)</label>
          <input type="number" value={countryCustom} onChange={(e) => setCountryCustom(e.target.value)} placeholder="e.g. 276" />
        </div>
        <div>
          <label className="opt">State (sub-national code, e.g. US)</label>
          <input type="number" value={stateCode} onChange={(e) => setStateCode(e.target.value)} placeholder="blank = none" />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt">Time zone</label>
          <select id="reg_Timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            <option value="">Current OS time zone</option>
            {TIMEZONES.map(([value, label]) => <option key={value} value={value}>{`${value} — ${label}`}</option>)}
          </select>
        </div>
        <div>
          <label className="opt">Custom time zone (Windows TZ id, overrides dropdown)</label>
          <input type="text" value={timezoneCustom} onChange={(e) => setTimezoneCustom(e.target.value)} placeholder="e.g. W. Europe Standard Time" />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt">Date format</label>
          <select value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}>
            <option value="">Default</option>
            <option value="1">ddMMyyyy</option>
            <option value="2">MMddyyyy</option>
            <option value="3">yyyyMMdd</option>
          </select>
        </div>
        <div><label className="opt">Date separator</label><input type="text" maxLength={1} value={dateSeparator} onChange={(e) => setDateSeparator(e.target.value)} /></div>
        <div>
          <label className="opt">Time format</label>
          <select value={timeFormat} onChange={(e) => setTimeFormat(e.target.value)}>
            <option value="">Default</option>
            <option value="1">24 hours</option>
            <option value="2">AM/PM</option>
          </select>
        </div>
        <div><label className="opt">Time separator</label><input type="text" maxLength={1} value={timeSeparator} onChange={(e) => setTimeSeparator(e.target.value)} /></div>
      </div>

      <div className="row">
        <div>
          <label>Rounding method (sale)</label>
          <select value={roundingMethod} onChange={(e) => setRoundingMethod(e.target.value)}>
            <option value="1">1 — Mathematical</option>
            <option value="2">2 — Round Up</option>
            <option value="3">3 — Round Down</option>
          </select>
        </div>
        <div>
          <label>Payment rounding method</label>
          <select value={payRoundingMethod} onChange={(e) => setPayRoundingMethod(e.target.value)}>
            <option value="1">1 — Mathematical</option>
            <option value="2">2 — Round Up</option>
            <option value="3">3 — Round Down</option>
          </select>
        </div>
        <div>
          <label>VAT Free Article (PayDiffArticleVatMode)</label>
          <select value={payDiffArticleVatMode} onChange={(e) => setPayDiffArticleVatMode(e.target.value)}>
            <option value="1">1 — Use Default</option>
            <option value="2">2 — Yes</option>
            <option value="3">3 — No</option>
          </select>
        </div>
      </div>

      <p className="desc" style={{ marginTop: 16 }}>
        Currency overrides — sourced from the selected/created Currency; edit only if this region needs to diverge.
      </p>
      <div className="row">
        <div><label className="opt">Round factor</label><input type="number" step="0.01" value={overrides.RoundFactor} onChange={(e) => setOverride('RoundFactor', e.target.value)} /></div>
        <div><label className="opt">Num decimals</label><input type="number" value={overrides.NumDecimals} onChange={(e) => setOverride('NumDecimals', e.target.value)} /></div>
        <div><label className="opt">Optional decimals</label><input type="number" value={overrides.OptionalDecimals} onChange={(e) => setOverride('OptionalDecimals', e.target.value)} /></div>
      </div>
      <div className="row">
        <div><label className="opt">Decimal separator</label><input type="text" maxLength={1} value={overrides.DecimalSeparator} onChange={(e) => setOverride('DecimalSeparator', e.target.value)} /></div>
        <div><label className="opt">Digit grouping symbol</label><input type="text" maxLength={1} value={overrides.ThousandSeparator} onChange={(e) => setOverride('ThousandSeparator', e.target.value)} /></div>
        <div><label className="opt">Local currency symbol</label><input type="text" maxLength={10} value={overrides.LocalCurrencySymbol} onChange={(e) => setOverride('LocalCurrencySymbol', e.target.value)} /></div>
        <div>
          <label className="opt">Display currency</label>
          <select value={overrides.DisplayCurrencySymbol} onChange={(e) => setOverride('DisplayCurrencySymbol', e.target.value)}>
            <option value="">None</option>
            <option value="1">1 — Leading</option>
            <option value="2">2 — Trailing</option>
          </select>
        </div>
      </div>

      <details className="advanced">
        <summary>Advanced (rarely needed): keyboard layout, main-currency ratio</summary>
        <div className="row">
          <div><label className="opt">Keyboard layout Id</label><input type="number" value={keyboardlayout2Id} onChange={(e) => setKeyboardlayout2Id(e.target.value)} /></div>
          <div><label className="opt">Currency ratio numerator</label><input type="number" value={ratioNum} onChange={(e) => setRatioNum(e.target.value)} /></div>
          <div><label className="opt">Currency ratio denominator</label><input type="number" value={ratioDenom} onChange={(e) => setRatioDenom(e.target.value)} /></div>
        </div>
        <p className="hint">
          Difference-handling FKs (payment/article/discount), data-retention days, and cashback fields
          are intentionally left off this form — leaving them unset means tcPOS inherits the HQ
          system-parameter defaults, which is the normal choice for a new region.
        </p>
      </details>

      <div className="btn-row">
        <button id="createRegionBtn" className="btn" onClick={handleCreate}>Create region</button>
        <span id="regionStatus" className={`status-line ${status.cls}`}>{status.text}</span>
      </div>

      </div>
    </div>
  );
}
