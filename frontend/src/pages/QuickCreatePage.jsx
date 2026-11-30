import { useEffect, useMemo, useState } from 'react';
import { OWNERSHIP_TYPES } from '../constants.js';
import { fetchAllPages, ngcpGetArchived, ngcpUpsertCountry, ngcpListCountryReference } from '../api.js';
import { createLounge } from '../lib/loungeActions.js';

let loungeRowSeq = 0;
function newLoungeRow() {
  loungeRowSeq += 1;
  return {
    key: loungeRowSeq, locCode: '', locDescription: '', shopCode: '', shopDescription: '',
    ownershipType: 'own', companyName: '', tvaNumber: '', iban: '', address: '', city: '', zipCode: '', phoneNumber: '',
  };
}
let vatRowSeq = 0;
function newVatRow() {
  vatRowSeq += 1;
  return { key: vatRowSeq, Code: '', VatPercent: '', Description: '' };
}

// The one-click page: fill every field once, click "Create everything", and
// it runs the same sequence the 8-step wizard does by hand — Currency → VAT →
// Region → link VATs → Medusa structure → one-or-more Lounges — reusing the
// exact same proven logic (loungeActions.js) rather than a second copy.
// Reference data (Currency/VAT/Region) comes from comboboxes backed by
// what's already in tcPOS; full create/edit/archive/delete for those lives
// on the three separate "Manage" pages (linked below), not here — this page
// is about composing them into one country in one click, not curating them.
export default function QuickCreatePage({ proxyCall, medusaCallCtx, kumoSignedIn, medusaSignedIn }) {
  const [regionMode, setRegionMode] = useState('new');
  const [regions, setRegions] = useState([]);
  const [selectedRegionId, setSelectedRegionId] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regDescription, setRegDescription] = useState('');
  const [regCountry, setRegCountry] = useState('');

  const [currencies, setCurrencies] = useState([]);
  const [currencyMode, setCurrencyMode] = useState('existing');
  const [selectedCurrencyId, setSelectedCurrencyId] = useState('');
  const [newCurrencyCode, setNewCurrencyCode] = useState('');
  const [newCurrencyDescription, setNewCurrencyDescription] = useState('');
  const [newCurrencySymbol, setNewCurrencySymbol] = useState('');

  const [vats, setVats] = useState([]);
  const [selectedVatIds, setSelectedVatIds] = useState(() => new Set());
  const [newVatRows, setNewVatRows] = useState([]);

  const [archived, setArchived] = useState({ currencies: new Set(), vats: new Set(), regions: new Set() });
  const [refDataStatus, setRefDataStatus] = useState({ text: '', cls: '' });

  const [medusaEnabled, setMedusaEnabled] = useState(true);

  const [loungeRows, setLoungeRows] = useState(() => [newLoungeRow()]);

  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);

  // Sourced from NGCP's own pre-populated Country reference table
  // (#/manage/countries), not the old hardcoded COUNTRIES/NUMERIC_TO_ALPHA2
  // arrays in constants.js — loaded independently of Kumo sign-in below,
  // since this table lives entirely in this app's own backend.
  const [countryReference, setCountryReference] = useState([]);
  const countryOptions = useMemo(
    () => countryReference.filter((c) => !c.Archived).map((c) => [c.NumericCode, c.Name]).sort((a, b) => a[1].localeCompare(b[1])),
    [countryReference]
  );
  // Keyed by the *unpadded* numeric string (Number(c.NumericCode) round-
  // tripped back through String) since `region.Country` comes back from
  // Kumo as a plain int (e.g. 40, not "040") — matches how `String(code)`
  // is used to look this up below and in RegionsManagerPage/RegionTaxesStep.
  const alpha2ByNumericCode = useMemo(
    () => new Map(countryReference.map((c) => [String(Number(c.NumericCode)), c.Alpha2])),
    [countryReference]
  );

  useEffect(() => {
    ngcpListCountryReference().then((result) => { if (Array.isArray(result)) setCountryReference(result); });
  }, []);

  async function loadReferenceData() {
    if (!kumoSignedIn) return;
    setRefDataStatus({ text: 'Loading Regions/Currencies/VATs from tcPOS…', cls: '' });
    const [regionsResult, currenciesResult, vatsResult, archivedResult] = await Promise.all([
      fetchAllPages(proxyCall, '/api/erp/1.0/Regions'),
      fetchAllPages(proxyCall, '/api/erp/1.0/Currencies'),
      fetchAllPages(proxyCall, '/api/erp/1.0/Vats'),
      ngcpGetArchived(),
    ]);
    if (regionsResult.ok) setRegions(regionsResult.data);
    if (currenciesResult.ok) setCurrencies(currenciesResult.data);
    if (vatsResult.ok) setVats(vatsResult.data);
    setArchived({
      currencies: new Set(archivedResult?.currencies || []),
      vats: new Set(archivedResult?.vats || []),
      regions: new Set(archivedResult?.regions || []),
    });
    setRefDataStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadReferenceData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  const visibleRegions = useMemo(() => regions.filter((r) => !archived.regions.has(r.Id)), [regions, archived]);
  const visibleCurrencies = useMemo(() => currencies.filter((c) => !archived.currencies.has(c.Id)), [currencies, archived]);
  const visibleVats = useMemo(() => vats.filter((v) => !archived.vats.has(v.Id)), [vats, archived]);

  function updateStep(key, text, cls = '') {
    setSteps((prev) => {
      const idx = prev.findIndex((s) => s.key === key);
      const entry = { key, text, cls };
      if (idx >= 0) { const next = [...prev]; next[idx] = entry; return next; }
      return [...prev, entry];
    });
  }

  function toggleVatSelected(id) {
    setSelectedVatIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function addLoungeRow() { setLoungeRows((prev) => [...prev, newLoungeRow()]); }
  function removeLoungeRow(key) { setLoungeRows((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev)); }
  function updateLoungeRow(key, field, value) {
    setLoungeRows((prev) => prev.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  }

  function addNewVatRow() { setNewVatRows((prev) => [...prev, newVatRow()]); }
  function removeNewVatRow(key) { setNewVatRows((prev) => prev.filter((r) => r.key !== key)); }
  function updateNewVatRow(key, field, value) {
    setNewVatRows((prev) => prev.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  }

  async function handleCreateEverything() {
    setSteps([]);
    setBusy(true);
    try {
      if (!kumoSignedIn) { updateStep('overall', 'Not signed in to tcPOS — check the connection status at the top of the page.', 'err'); return; }

      // --- 1. Currency ---
      let currency;
      if (currencyMode === 'existing') {
        if (!selectedCurrencyId) { updateStep('currency', 'Pick an existing currency, or switch to "Create new".', 'err'); return; }
        const c = visibleCurrencies.find((x) => String(x.Id) === String(selectedCurrencyId));
        if (!c) { updateStep('currency', 'Selected currency not found — refresh reference data and try again.', 'err'); return; }
        currency = { id: c.Id, Code: c.Code, Description: c.Description };
        updateStep('currency', `Using existing currency ${c.Code} (Id ${c.Id})`, 'ok');
      } else {
        if (!newCurrencyCode || !newCurrencyDescription) { updateStep('currency', 'New currency needs a Code and Description.', 'err'); return; }
        updateStep('currency', 'Creating currency…');
        const body = {
          Code: newCurrencyCode, Description: newCurrencyDescription, CurrencySymbol: newCurrencySymbol || undefined,
          Decimals: 2, OptionalDecimals: 0, DecimalSeparator: ',', ThousandSeparator: '.',
          DisplayCurrencySymbol: 2, RoundFactor: 0.01, RoundingMethod: 2, PrintOnBill: 0,
          ChangeGiven: true, UseSecondDrawer: false,
          AmountValue1: 100, AmountValue2: 50, AmountValue3: 20, AmountValue4: 10,
          PrepayValue1: 10, PrepayValue2: 20, PrepayValue3: 50, PrepayValue4: 100,
        };
        const result = await proxyCall('POST', '/api/erp/1.0/Currencies', body);
        if (!result.ok) { updateStep('currency', `✘ Currency failed (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, 'err'); return; }
        currency = { id: result.data.Id, Code: body.Code, Description: body.Description };
        updateStep('currency', `✔ Created currency ${currency.Code} (Id ${currency.id})`, 'ok');
      }

      // --- 2. VATs (existing selected + any new ones) ---
      const gatheredVats = [];
      for (const id of selectedVatIds) {
        const v = visibleVats.find((x) => String(x.Id) === String(id));
        if (v) gatheredVats.push({ id: v.Id, Code: v.Code, VatPercent: v.VatPercent });
      }
      for (const row of newVatRows) {
        if (!row.Code || row.VatPercent === '') continue;
        updateStep(`vat-${row.key}`, `Creating VAT ${row.Code}…`);
        const body = { Code: row.Code, VatPercent: Number(row.VatPercent), VisibilityCriteriaId: 0, Description: row.Description || undefined };
        const result = await proxyCall('POST', '/api/erp/1.0/Vats', body);
        if (!result.ok) { updateStep(`vat-${row.key}`, `✘ VAT ${row.Code} failed (${result.status}): ${JSON.stringify(result.data).slice(0, 200)}`, 'err'); continue; }
        gatheredVats.push({ id: result.data.Id, Code: body.Code, VatPercent: body.VatPercent });
        updateStep(`vat-${row.key}`, `✔ Created VAT ${row.Code} (Id ${result.data.Id})`, 'ok');
      }
      if (medusaEnabled && medusaSignedIn && gatheredVats.length === 0) {
        updateStep('vats', 'Medusa needs at least one VAT rate for its default tax rate — select/create one below, or turn off "Also create Medusa structure".', 'err');
        return;
      }

      // --- 3. Region ---
      let region;
      if (regionMode === 'existing') {
        if (!selectedRegionId) { updateStep('region', 'Pick an existing Region, or switch to "Create new".', 'err'); return; }
        const r = visibleRegions.find((x) => String(x.Id) === String(selectedRegionId));
        if (!r) { updateStep('region', 'Selected Region not found — refresh reference data and try again.', 'err'); return; }
        region = { id: r.Id, Code: r.Code, Description: r.Description, Country: r.Country ?? null };
        updateStep('region', `Using existing Region ${r.Code} (Id ${r.Id})`, 'ok');
      } else {
        if (!regCode || !regDescription || !regCountry) { updateStep('region', 'New Region needs Code, Description and Country.', 'err'); return; }
        updateStep('region', 'Creating Region…');
        const body = {
          Code: regCode, Description: regDescription, Country: Number(regCountry),
          RoundingMethod: 1, PayRoundingMethod: 1, PayDiffArticleVatMode: 1, CurrencyId: currency.id,
        };
        const result = await proxyCall('POST', '/api/erp/1.0/Regions', body);
        if (!result.ok) { updateStep('region', `✘ Region failed (${result.status}): ${JSON.stringify(result.data).slice(0, 250)}`, 'err'); return; }
        region = { id: result.data.Id, Code: body.Code, Description: body.Description, Country: body.Country };
        updateStep('region', `✔ Created Region ${region.Code} (Id ${region.id})`, 'ok');
      }

      const iso2 = region.Country != null ? alpha2ByNumericCode.get(String(region.Country)) : undefined;

      // --- 4. Link VATs to Region ---
      for (const v of gatheredVats) {
        updateStep(`link-${v.id}`, `Linking VAT ${v.Code} to Region…`);
        const result = await proxyCall('POST', '/api/erp/1.0/RegionTaxes', { RegionId: region.id, VatId: v.id });
        updateStep(`link-${v.id}`, result.ok ? `✔ Linked VAT ${v.Code} to Region` : `✘ Link failed for VAT ${v.Code} (${result.status})`, result.ok ? 'ok' : 'err');
      }

      // --- 5. Medusa structure ---
      let medusaRegion = null;
      if (medusaEnabled) {
        if (!medusaSignedIn) {
          updateStep('medusa', 'Skipped — Medusa is not connected (see connection status at the top of the page).', 'warn');
        } else if (!iso2) {
          updateStep('medusa', "Skipped — this Region's Country doesn't map to an ISO2 code (see the Country reference table at #/manage/countries).", 'warn');
        } else {
          updateStep('medusa', 'Creating Medusa Region + Tax Region…');
          const [defaultVat, ...restVats] = gatheredVats;
          const body = {
            name: region.Description, currency_code: currency.Code.toLowerCase(), countries: [iso2],
            automatic_taxes: true, payment_providers: ['pp_system_default'],
            default_tax_rate: { code: defaultVat.Code, name: defaultVat.Code, rate: defaultVat.VatPercent },
            additional_tax_rates: restVats.map((v) => ({ code: v.Code, name: v.Code, rate: v.VatPercent })),
            province_tax_regions: [],
          };
          const result = await medusaCallCtx('POST', '/admin/ngcp/countries', body);
          if (result.ok) {
            medusaRegion = {
              id: result.data.region?.id, taxRegionId: result.data.tax_region?.id,
              additionalTaxRateIds: (result.data.additional_tax_rates || []).map((t) => t.id),
              provinceTaxRegionIds: (result.data.province_tax_regions || []).map((t) => t.id),
              name: body.name, currency_code: body.currency_code, countries: body.countries,
            };
            updateStep('medusa', `✔ Medusa Region ${medusaRegion.id}, TaxRegion ${medusaRegion.taxRegionId}`, 'ok');
          } else {
            updateStep('medusa', `✘ Medusa failed (${result.status}): ${JSON.stringify(result.data).slice(0, 250)}`, 'err');
          }
        }
      }

      // --- 6. NGCP ledger — Country record ---
      if (iso2) {
        updateStep('ledger', 'Recording in the NGCP ledger…');
        await ngcpUpsertCountry({
          iso2, name: region.Description, currency_code: currency.Code.toLowerCase(),
          kumo_region_id: region.id, kumo_region_code: region.Code, kumo_region_country: region.Country ?? null,
          kumo_currency_id: currency.id, kumo_currency: currency,
          sub_regions: [], vats: gatheredVats.length ? gatheredVats : undefined,
          medusa_region_id: medusaRegion ? medusaRegion.id : undefined,
          medusa_tax_region_id: medusaRegion ? medusaRegion.taxRegionId : undefined,
          medusa_additional_tax_rate_ids: medusaRegion ? medusaRegion.additionalTaxRateIds : undefined,
          medusa_province_tax_region_ids: medusaRegion ? medusaRegion.provinceTaxRegionIds : undefined,
          medusa_region_name: medusaRegion ? medusaRegion.name : undefined,
          medusa_currency_code: medusaRegion ? medusaRegion.currency_code : undefined,
          medusa_countries: medusaRegion ? medusaRegion.countries : undefined,
        });
        updateStep('ledger', '✔ NGCP Country record saved', 'ok');
      } else {
        updateStep('ledger', "Skipped — no ISO2 code for this Region's Country, so no NGCP Country record was saved (Lounges below were still created directly against tcPOS).", 'warn');
      }

      // --- 7. Lounges — sequential (Kumo's own write path doesn't handle
      // concurrent Location/Shop creates reliably, per loungeActions.js) ---
      for (const row of loungeRows) {
        if (!row.locCode && !row.shopCode) continue; // skip a fully-empty extra row
        const stepKey = `lounge-${row.key}`;
        // eslint-disable-next-line no-await-in-loop
        await createLounge(
          proxyCall,
          {
            regionIdNum: region.id, iso2, region,
            locCode: row.locCode, locDescription: row.locDescription,
            shopCode: row.shopCode, shopDescription: row.shopDescription,
            ownershipType: row.ownershipType, companyName: row.companyName,
            tvaNumber: row.tvaNumber, iban: row.iban, address: row.address, city: row.city,
            zipCode: row.zipCode, phoneNumber: row.phoneNumber,
            odooCompany: row.companyName, adyenBalanceAccount: null,
          },
          (text, cls) => updateStep(stepKey, `Lounge "${row.locCode || row.shopCode}": ${text}`, cls),
        );
      }

      updateStep('overall', '✔ All done.', 'ok');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>Quick Create — one click, whole country</h2>
      <p className="desc">
        Fill in what this country needs, once, then click "Create everything" at the bottom — it runs
        the same Currency → VAT → Region → link VATs → Medusa structure → Lounges sequence the
        step-by-step wizard does by hand, reusing the exact same tested logic. Currency, VAT and Region
        are combobox-driven from what's already in tcPOS — use "Manage…" to create/edit/archive/delete
        those directly if what you need isn't listed yet.
      </p>

      {!kumoSignedIn && (
        <p className="desc" style={{ color: '#b80' }}>
          ⚠ Not signed in to tcPOS yet — see the connection status at the top of the page. Comboboxes
          below will populate automatically once connected.
        </p>
      )}

      <div className="btn-row">
        <button className="btn secondary" onClick={loadReferenceData} disabled={!kumoSignedIn}>Refresh Regions/Currencies/VATs</button>
        <span className={`status-line ${refDataStatus.cls}`}>{refDataStatus.text}</span>
      </div>

      {/* --- Region --- */}
      <h3 style={{ marginTop: 20 }}>Country / Region</h3>
      <div className="mode-toggle">
        <label className={regionMode === 'new' ? 'active' : ''}>
          <input type="radio" name="qcRegionMode" checked={regionMode === 'new'} onChange={() => setRegionMode('new')} /> Create new
        </label>
        <label className={regionMode === 'existing' ? 'active' : ''}>
          <input type="radio" name="qcRegionMode" checked={regionMode === 'existing'} onChange={() => setRegionMode('existing')} /> Use existing (add lounges to a country set up earlier)
        </label>
      </div>
      {regionMode === 'existing' ? (
        <div className="row">
          <div>
            <label>Existing Region</label>
            <select value={selectedRegionId} onChange={(e) => setSelectedRegionId(e.target.value)}>
              <option value="">— select —</option>
              {visibleRegions.map((r) => <option key={r.Id} value={r.Id}>{`${r.Code} — ${r.Description} (Id ${r.Id})`}</option>)}
            </select>
          </div>
          <div style={{ flex: '0 0 auto', alignSelf: 'flex-end' }}>
            <a href="#/manage/regions" className="btn secondary" style={{ display: 'inline-block', marginBottom: 1 }}>Manage regions →</a>
          </div>
        </div>
      ) : (
        <div className="row">
          <div><label>Code</label><input type="text" maxLength={20} value={regCode} onChange={(e) => setRegCode(e.target.value)} placeholder="FR" /></div>
          <div><label>Description</label><input type="text" maxLength={40} value={regDescription} onChange={(e) => setRegDescription(e.target.value)} placeholder="France" /></div>
          <div>
            <label>Country</label>
            <select value={regCountry} onChange={(e) => setRegCountry(e.target.value)}>
              <option value="">— select —</option>
              {countryOptions.map(([v, l]) => <option key={v} value={v}>{`${v} — ${l}`}</option>)}
            </select>
          </div>
        </div>
      )}

      {/* --- Currency --- */}
      <h3 style={{ marginTop: 20 }}>Currency</h3>
      <div className="mode-toggle">
        <label className={currencyMode === 'existing' ? 'active' : ''}>
          <input type="radio" name="qcCurMode" checked={currencyMode === 'existing'} onChange={() => setCurrencyMode('existing')} /> Use existing
        </label>
        <label className={currencyMode === 'new' ? 'active' : ''}>
          <input type="radio" name="qcCurMode" checked={currencyMode === 'new'} onChange={() => setCurrencyMode('new')} /> Create new
        </label>
      </div>
      {currencyMode === 'existing' ? (
        <div className="row">
          <div>
            <label>Currency</label>
            <select value={selectedCurrencyId} onChange={(e) => setSelectedCurrencyId(e.target.value)}>
              <option value="">— select —</option>
              {visibleCurrencies.map((c) => <option key={c.Id} value={c.Id}>{`${c.Code} — ${c.Description} (Id ${c.Id})`}</option>)}
            </select>
          </div>
          <div style={{ flex: '0 0 auto', alignSelf: 'flex-end' }}>
            <a href="#/manage/currency-reference" className="btn secondary" style={{ display: 'inline-block', marginBottom: 1 }}>Manage currencies →</a>
          </div>
        </div>
      ) : (
        <div className="row">
          <div><label>Code</label><input type="text" maxLength={10} value={newCurrencyCode} onChange={(e) => setNewCurrencyCode(e.target.value)} placeholder="EUR" /></div>
          <div><label>Description</label><input type="text" maxLength={40} value={newCurrencyDescription} onChange={(e) => setNewCurrencyDescription(e.target.value)} placeholder="Euro" /></div>
          <div><label className="opt">Symbol</label><input type="text" maxLength={10} value={newCurrencySymbol} onChange={(e) => setNewCurrencySymbol(e.target.value)} placeholder="€" /></div>
        </div>
      )}

      {/* --- VATs --- */}
      <h3 style={{ marginTop: 20 }}>VAT rate(s)</h3>
      <p className="desc">Pick any existing VATs to link to this Region, and/or add brand-new ones below.</p>
      <div className="row">
        <div style={{ flex: '1 1 100%' }}>
          {visibleVats.length === 0 ? (
            <p className="hint">No existing VATs (or none signed in yet).</p>
          ) : (
            visibleVats.map((v) => (
              <label key={v.Id} className="checkbox-line">
                <input type="checkbox" checked={selectedVatIds.has(v.Id)} onChange={() => toggleVatSelected(v.Id)} />
                <span>{v.Code} — {v.VatPercent}% (Id {v.Id})</span>
              </label>
            ))
          )}
        </div>
      </div>
      {newVatRows.map((row) => (
        <div className="row" key={row.key}>
          <div><label className="opt">New VAT code</label><input type="text" maxLength={20} value={row.Code} onChange={(e) => updateNewVatRow(row.key, 'Code', e.target.value)} placeholder="FR-STD" /></div>
          <div><label className="opt">%</label><input type="number" step="0.001" value={row.VatPercent} onChange={(e) => updateNewVatRow(row.key, 'VatPercent', e.target.value)} placeholder="20" /></div>
          <div><label className="opt">Description</label><input type="text" maxLength={40} value={row.Description} onChange={(e) => updateNewVatRow(row.key, 'Description', e.target.value)} /></div>
          <div style={{ flex: '0 0 auto', alignSelf: 'flex-end' }}>
            <button className="remove-x" title="Remove" onClick={() => removeNewVatRow(row.key)}>✕</button>
          </div>
        </div>
      ))}
      <div className="btn-row">
        <button className="btn secondary" onClick={addNewVatRow}>+ Add a new VAT</button>
        <a href="#/manage/vats" className="btn secondary">Manage VATs →</a>
      </div>

      {/* --- Medusa --- */}
      <h3 style={{ marginTop: 20 }}>Medusa</h3>
      <label className="checkbox-line">
        <input type="checkbox" checked={medusaEnabled} onChange={(e) => setMedusaEnabled(e.target.checked)} />
        <span>Also create Medusa Region + Tax Region {!medusaSignedIn && '(Medusa not connected — will be skipped)'}</span>
      </label>

      {/* --- Lounges --- */}
      <h3 style={{ marginTop: 20 }}>Lounges — Location + Shop(s) + ownership</h3>
      <p className="desc">One row per Shop. Add as many as this country needs before clicking "Create everything" below.</p>
      {loungeRows.map((row, idx) => (
        <div key={row.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginTop: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>Lounge #{idx + 1}</strong>
            {loungeRows.length > 1 && <button className="remove-x" title="Remove this lounge" onClick={() => removeLoungeRow(row.key)}>✕</button>}
          </div>
          <div className="row">
            <div><label>Location code</label><input type="text" value={row.locCode} onChange={(e) => updateLoungeRow(row.key, 'locCode', e.target.value)} placeholder="FR-PARIS-01" /></div>
            <div><label>Location name</label><input type="text" value={row.locDescription} onChange={(e) => updateLoungeRow(row.key, 'locDescription', e.target.value)} placeholder="Paris Lounge" /></div>
            <div><label>Shop code</label><input type="text" maxLength={20} value={row.shopCode} onChange={(e) => updateLoungeRow(row.key, 'shopCode', e.target.value)} placeholder="FR-PARIS-01" /></div>
            <div><label>Shop name</label><input type="text" maxLength={40} value={row.shopDescription} onChange={(e) => updateLoungeRow(row.key, 'shopDescription', e.target.value)} placeholder="Paris Lounge" /></div>
          </div>
          <div className="row">
            <div>
              <label>Ownership</label>
              <select value={row.ownershipType} onChange={(e) => updateLoungeRow(row.key, 'ownershipType', e.target.value)}>
                {OWNERSHIP_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div><label>Company name</label><input type="text" maxLength={100} value={row.companyName} onChange={(e) => updateLoungeRow(row.key, 'companyName', e.target.value)} placeholder="Racing-Unleashed AG" /></div>
            <div><label className="opt">VAT / fiscal number</label><input type="text" maxLength={20} value={row.tvaNumber} onChange={(e) => updateLoungeRow(row.key, 'tvaNumber', e.target.value)} /></div>
            <div><label className="opt">IBAN</label><input type="text" maxLength={34} value={row.iban} onChange={(e) => updateLoungeRow(row.key, 'iban', e.target.value)} /></div>
          </div>
          <details className="advanced">
            <summary>Address (optional)</summary>
            <div className="row">
              <div><label className="opt">Address</label><input type="text" maxLength={100} value={row.address} onChange={(e) => updateLoungeRow(row.key, 'address', e.target.value)} /></div>
              <div><label className="opt">City</label><input type="text" maxLength={40} value={row.city} onChange={(e) => updateLoungeRow(row.key, 'city', e.target.value)} /></div>
              <div><label className="opt">Zip code</label><input type="text" maxLength={10} value={row.zipCode} onChange={(e) => updateLoungeRow(row.key, 'zipCode', e.target.value)} /></div>
              <div><label className="opt">Phone</label><input type="text" maxLength={32} value={row.phoneNumber} onChange={(e) => updateLoungeRow(row.key, 'phoneNumber', e.target.value)} /></div>
            </div>
          </details>
        </div>
      ))}
      <div className="btn-row">
        <button className="btn secondary" onClick={addLoungeRow}>+ Add another lounge</button>
      </div>

      {/* --- The one click --- */}
      <div className="btn-row" style={{ marginTop: 24 }}>
        <button className="btn" onClick={handleCreateEverything} disabled={busy || !kumoSignedIn}>
          {busy ? 'Creating…' : '🚀 Create everything'}
        </button>
      </div>

      {steps.length > 0 && (
        <div style={{ marginTop: 14 }}>
          {steps.map((s) => (
            <div key={s.key} className={`status-line ${s.cls}`} style={{ display: 'block', marginTop: 4 }}>{s.text}</div>
          ))}
        </div>
      )}
    </div>
  );
}
