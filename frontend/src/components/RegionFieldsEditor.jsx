import { useEffect, useState } from 'react';
import {
  fetchKumoEntities, updateKumoEntity,
  ngcpListCountryReference, ngcpListCurrencyReference, ngcpListRegionStateRequiredCountries,
  ngcpListLocationHapioLinks,
} from '../api.js';
import { TIMEZONES, WINDOWS_TZ_TO_IANA } from '../constants.js';
import RegionCurrencyFields from './RegionCurrencyFields.jsx';
import {
  ROUNDING_OPTIONS, VAT_FREE_OPTIONS, DATE_FORMAT_OPTIONS, TIME_FORMAT_OPTIONS,
  buildRegionSaveBody, regionEditFormFromRow,
} from '../lib/regionFields.js';

const REGIONS_PATH = '/api/erp/1.0/Regions';
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
const KEYBOARD_LAYOUTS_PATH = '/api/erp/1.0/KeyboardLayouts2';

// Added 2026-08-26 per explicit instruction: "Enable to manage all the tcPOS region fields in the
// Manage location tab." Embedded into LocationsManagerPage.jsx's Location detail panel (inside a
// collapsible, under the Region picker) so a Location's Region can be fully edited without leaving the
// Locations tab — the exact same field set RegionsManagerPage.jsx's own edit panel exposes, built from
// the shared option lists / save-body / edit-form helpers in ../lib/regionFields.js and the same
// RegionCurrencyFields component that page uses, so the two stay byte-for-byte in agreement rather than
// two hand-copied forms drifting apart over time.
//
// Deliberately self-contained: fetches its own copy of every reference list it needs (country
// reference, state-required-countries, tcPOS Currencies, the currency-reference match table, keyboard
// layouts) rather than threading them down from LocationsManagerPage's own state, and fetches the
// Region row itself fresh by id on mount/regionId-change (a direct GET, not a filter over the full
// Regions list) — a few extra requests in exchange for being safely embeddable anywhere without the
// caller needing to know or supply anything about Region internals. Same "fails loud, not silently"
// posture as the rest of this app: a failed fetch/save shows a real error line, never a silent no-op.
export default function RegionFieldsEditor({ proxyCall, kumoSignedIn, engineCallCtx, engineConfigured, regionId }) {
  const [row, setRow] = useState(null);
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });
  const [editForm, setEditForm] = useState(null);

  const [countryReference, setCountryReference] = useState([]);
  const [stateRequiredCountries, setStateRequiredCountries] = useState([]);
  const [currencies, setCurrencies] = useState([]);
  const [currencyReference, setCurrencyReference] = useState([]);
  const [keyboardLayouts, setKeyboardLayouts] = useState([]);
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });

  useEffect(() => {
    ngcpListCountryReference().then((r) => { if (Array.isArray(r)) setCountryReference(r); });
    ngcpListRegionStateRequiredCountries().then((r) => { if (Array.isArray(r)) setStateRequiredCountries(r); });
    ngcpListCurrencyReference().then((r) => { if (Array.isArray(r)) setCurrencyReference(r); });
  }, []);

  useEffect(() => {
    if (!kumoSignedIn) { setCurrencies([]); setKeyboardLayouts([]); return; }
    fetchKumoEntities(proxyCall, CURRENCIES_PATH).then((r) => { if (r.ok && Array.isArray(r.data)) setCurrencies(r.data); });
    fetchKumoEntities(proxyCall, KEYBOARD_LAYOUTS_PATH).then((r) => { if (r.ok && Array.isArray(r.data)) setKeyboardLayouts(r.data); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  useEffect(() => {
    let cancelled = false;
    if (!kumoSignedIn || !regionId) { setRow(null); setEditForm(null); setLoadStatus({ text: '', cls: '' }); return; }
    setLoadStatus({ text: 'Loading region…', cls: '' });
    proxyCall('GET', `${REGIONS_PATH}/${regionId}`).then((result) => {
      if (cancelled) return;
      if (result.ok && result.data) {
        setRow(result.data);
        setEditForm(regionEditFormFromRow(result.data));
        setLoadStatus({ text: '', cls: '' });
      } else {
        setRow(null);
        setEditForm(null);
        setLoadStatus({ text: `Could not load this Region — ${result.status}: see Activity log.`, cls: 'err' });
      }
    });
    return () => { cancelled = true; };
  }, [proxyCall, kumoSignedIn, regionId]);

  const stateRequiredCountryCodes = new Set(stateRequiredCountries.map((c) => String(Number(c.NumericCode))));
  const countryOptions = countryReference
    .filter((c) => !c.Archived)
    .map((c) => [String(Number(c.NumericCode)), `${Number(c.NumericCode)} — ${c.Name}`])
    .sort((a, b) => a[1].localeCompare(b[1]));
  const matchedByTcposId = new Map();
  for (const c of currencyReference) if (c.TcposCurrencyId != null && c.MedusaCode) matchedByTcposId.set(c.TcposCurrencyId, c);
  const matchedCurrencyOptions = currencies
    .filter((c) => matchedByTcposId.has(c.Id))
    .map((c) => {
      const match = matchedByTcposId.get(c.Id);
      return [String(c.Id), `${c.Code} — ${c.Description} (Id ${c.Id}) → Medusa ${match.MedusaCode.toUpperCase()}`];
    })
    .sort((a, b) => a[1].localeCompare(b[1]));
  const keyboardLayoutOptions = keyboardLayouts
    .slice()
    .sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? '')))
    .map((k) => [String(k.Id), k.Description ? `${k.Code} — ${k.Description}` : k.Code]);

  // Same as RegionsManagerPage.jsx's own propagateTimezoneToHapio — kept as its own copy here rather
  // than shared, since that one closes over that page's own engineCallCtx/engineConfigured/proxyCall
  // props exactly like this one does; the logic itself is identical on purpose (same guarantee: "if the
  // region timezone is changed, it is flowing to hapio if there is an Hapio location attached").
  async function propagateTimezoneToHapio(regionIdArg, newWindowsTimezone) {
    if (!engineConfigured) return null;
    const newIana = (newWindowsTimezone && WINDOWS_TZ_TO_IANA[newWindowsTimezone]) || 'Europe/Zurich';
    const locResult = await fetchKumoEntities(proxyCall, LOCATIONS_PATH);
    if (!locResult.ok || !Array.isArray(locResult.data)) {
      return { text: '⚠ Could not look up Locations under this Region — Hapio time zones were NOT propagated; retry from the Manage Regions page if needed.', cls: 'err' };
    }
    const childLocationIds = new Set(
      locResult.data.filter((l) => String(l.RegionId) === String(regionIdArg)).map((l) => l.Id)
    );
    if (childLocationIds.size === 0) return null;
    const hapioLinks = await ngcpListLocationHapioLinks();
    const linkedLocations = (Array.isArray(hapioLinks) ? hapioLinks : []).filter((l) => childLocationIds.has(l.kumo_location_id));
    if (linkedLocations.length === 0) return null;
    let okCount = 0;
    let failCount = 0;
    for (const link of linkedLocations) {
      const result = await engineCallCtx('PATCH', `/lounges/${link.hapio_location_id}`, { time_zone: newIana });
      if (result.ok) okCount += 1; else failCount += 1;
    }
    if (failCount === 0) {
      return { text: `✔ Propagated the new time zone (${newIana}) to ${okCount} Hapio Location${okCount === 1 ? '' : 's'}.`, cls: 'ok' };
    }
    return { text: `⚠ Propagated the new time zone to ${okCount} Hapio Location(s), but ${failCount} failed — see Activity log.`, cls: 'err' };
  }

  async function handleSave() {
    if (!row || !editForm) return;
    const body = buildRegionSaveBody(editForm);
    const timezoneChanged = (row.Timezone ?? null) !== (body.Timezone ?? null);
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, REGIONS_PATH, row.Id, body);
    if (!result.ok) {
      setSaveStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    setRow((prev) => ({ ...prev, ...body }));
    let messageText = '✔ Saved';
    let messageCls = 'ok';
    if (timezoneChanged) {
      const propagation = await propagateTimezoneToHapio(row.Id, body.Timezone);
      if (propagation) {
        messageText = `${messageText} ${propagation.text}`;
        if (propagation.cls === 'err') messageCls = 'err';
      }
    }
    setSaveStatus({ text: messageText, cls: messageCls });
  }

  if (!regionId) return <p className="hint" style={{ marginTop: 8 }}>Pick a Region above first.</p>;
  if (!kumoSignedIn) return <p className="hint" style={{ marginTop: 8 }}>Sign in to Kumo to manage this Region's fields.</p>;
  if (loadStatus.cls === 'err') return <p className={`status-line ${loadStatus.cls}`} style={{ marginTop: 8, display: 'block' }}>{loadStatus.text}</p>;
  if (!row || !editForm) return <p className="hint" style={{ marginTop: 8 }}>{loadStatus.text || 'Loading…'}</p>;

  return (
    <div style={{ marginTop: 8 }}>
      <div className="row">
        <div>
          <label>Code</label>
          <input type="text" maxLength={20} value={editForm.Code} onChange={(e) => setEditForm((f) => ({ ...f, Code: e.target.value }))} />
        </div>
        <div>
          <label>Description</label>
          <input type="text" maxLength={40} value={editForm.Description} onChange={(e) => setEditForm((f) => ({ ...f, Description: e.target.value }))} />
        </div>
        <div>
          <label className="opt">Country</label>
          <select value={editForm.Country} onChange={(e) => setEditForm((f) => ({ ...f, Country: e.target.value }))}>
            <option value="">None</option>
            {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        {(stateRequiredCountryCodes.has(editForm.Country) || editForm.State !== '') && (
          <div>
            <label className="opt">State (sub-national code)</label>
            <input type="number" value={editForm.State} onChange={(e) => setEditForm((f) => ({ ...f, State: e.target.value }))} />
            <p className="hint" style={{ marginTop: 2 }}>
              Per the real TCPOS.net User Manual (v8.2.1, p.1221), only meaningful for France, USA,
              Canada, and Brazil — same null/-1(Default) convention as Country, no published per-state
              lookup table.
            </p>
          </div>
        )}
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label>Rounding method</label>
          <select value={editForm.RoundingMethod} onChange={(e) => setEditForm((f) => ({ ...f, RoundingMethod: e.target.value }))}>
            {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label>Payment rounding</label>
          <select value={editForm.PayRoundingMethod} onChange={(e) => setEditForm((f) => ({ ...f, PayRoundingMethod: e.target.value }))}>
            {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label>VAT Free Article</label>
          <select value={editForm.PayDiffArticleVatMode} onChange={(e) => setEditForm((f) => ({ ...f, PayDiffArticleVatMode: e.target.value }))}>
            {VAT_FREE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Date format</label>
          <select value={editForm.DateFormat} onChange={(e) => setEditForm((f) => ({ ...f, DateFormat: e.target.value }))}>
            <option value="">Default</option>
            {DATE_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div><label className="opt">Date separator</label><input type="text" maxLength={1} value={editForm.DateSeparator} onChange={(e) => setEditForm((f) => ({ ...f, DateSeparator: e.target.value }))} /></div>
        <div>
          <label className="opt">Time format</label>
          <select value={editForm.TimeFormat} onChange={(e) => setEditForm((f) => ({ ...f, TimeFormat: e.target.value }))}>
            <option value="">Default</option>
            {TIME_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div><label className="opt">Time separator</label><input type="text" maxLength={1} value={editForm.TimeSeparator} onChange={(e) => setEditForm((f) => ({ ...f, TimeSeparator: e.target.value }))} /></div>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Time zone</label>
          <select value={editForm.Timezone} onChange={(e) => setEditForm((f) => ({ ...f, Timezone: e.target.value }))}>
            <option value="">Current operating system time zone</option>
            {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <p className="hint" style={{ marginTop: 2 }}>
            Changing this and saving pushes the new time zone to every Hapio Location attached to a
            tcPOS Location under this Region — same guarantee as the Manage Regions page's own Timezone
            field.
          </p>
        </div>
      </div>

      <RegionCurrencyFields
        key={row.Id}
        form={editForm}
        setForm={setEditForm}
        currencies={currencies}
        matchedCurrencyOptions={matchedCurrencyOptions}
        initialCurrencyId={row.CurrencyId ?? null}
      />

      <details className="advanced" style={{ marginTop: 12 }}>
        <summary>Advanced (rarely needed): keyboard layout</summary>
        <div className="row">
          <div>
            <label className="opt">Keyboard layout</label>
            <select value={editForm.Keyboardlayout2Id} onChange={(e) => setEditForm((f) => ({ ...f, Keyboardlayout2Id: e.target.value }))}>
              <option value="">None</option>
              {keyboardLayoutOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
      </details>

      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn tiny" onClick={handleSave}>Save region</button>
        <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
      </div>
    </div>
  );
}
