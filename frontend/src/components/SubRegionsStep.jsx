import { useState } from 'react';
import { SUB_REGION_HINTS } from '../constants.js';

// Optional child Regions under the country region — the state/GST-tax nodes
// (region_ownership_structure_own_franchise_jv.md §2.1: US Nevada/California,
// where the tcPOS RegionTaxes "Region tax" feature actually applies) and the
// Basque-territory nodes for Spain (Araba/Bizkaia/Gipuzkoa — the FiscalSpain
// plugin's own, unrelated reason for the same "country needs a state-level
// child Region" shape). Most countries need zero of these — only add one if
// a lounge actually opens in that specific state/province.
export default function SubRegionsStep({ proxyCall, region, currency, subRegions, setSubRegions }) {
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [provinceCode, setProvinceCode] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  const hints = region ? (SUB_REGION_HINTS[String(region.Country)] || []) : [];

  function applyHint(h) {
    setDescription(`${region.Code}-${h.label.split(' ')[0]}`);
    setProvinceCode(h.provinceCode);
  }

  async function handleCreate() {
    if (!region) { setStatus({ text: 'Create the country Region in step 3 first.', cls: 'err' }); return; }
    if (!code || !description) { setStatus({ text: 'Code and Description are required.', cls: 'err' }); return; }

    const body = {
      Code: code,
      Description: description,
      OwnerRegionId: region.id, // this is what makes it a *child* of the country region
      Country: region.Country ?? undefined,
      State: stateCode === '' ? undefined : Number(stateCode),
      // Required-but-always-a-fixed-value fields, same reasoning as the
      // country Region's own create call (ngcp_usecase_manage_country_1.md
      // §4.4): a sub-region doesn't need its own independently-chosen
      // rounding behaviour, it inherits the same intent as its parent.
      RoundingMethod: 1,
      PayRoundingMethod: 1,
      PayDiffArticleVatMode: 1,
      CurrencyId: currency ? currency.id : undefined,
    };

    setStatus({ text: 'Creating…', cls: '' });
    const result = await proxyCall('POST', '/api/erp/1.0/Regions', body);
    if (result.ok) {
      setSubRegions((prev) => [...prev, { id: result.data.Id, Code: code, Description: description, provinceCode: provinceCode || null }]);
      setCode(''); setDescription(''); setStateCode(''); setProvinceCode('');
      setStatus({ text: `✔ Created — Id ${result.data.Id}`, cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 300)}`, cls: 'err' });
    }
  }

  const badge = subRegions.length ? { text: `${subRegions.length} added`, cls: 'done' } : { text: 'optional', cls: 'pending' };

  return (
    <div className="card">
      <h2><span className="step-num">3b</span> Sub-region(s) — state / province <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">
        Only needed if a lounge opens in a US GST state (Nevada, California, ...) or a Basque territory
        of Spain (Araba, Bizkaia, Gipuzkoa) — everywhere else, skip this and attach lounges straight to
        the country region from step 3. See <code>region_ownership_structure_own_franchise_jv.md</code>{' '}
        §2.1.
      </p>

      {hints.length > 0 && (
        <div className="desc">
          Quick-fill for {region.Description}:{' '}
          {hints.map((h) => (
            <button key={h.provinceCode} className="btn secondary" style={{ marginRight: 6, marginBottom: 6 }} onClick={() => applyHint(h)}>
              {h.label}
            </button>
          ))}
        </div>
      )}

      <div className="row">
        <div><label>Code</label><input type="text" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} placeholder="NV" /></div>
        <div><label>Description</label><input type="text" maxLength={40} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="USA-Nevada" /></div>
        <div><label className="opt">State (sub-national code)</label><input type="number" value={stateCode} onChange={(e) => setStateCode(e.target.value)} /></div>
        <div><label className="opt">Medusa province code (for the parallel TaxRegion node)</label><input type="text" value={provinceCode} onChange={(e) => setProvinceCode(e.target.value)} placeholder="us-nv" /></div>
      </div>
      <div className="btn-row">
        <button className="btn" onClick={handleCreate}>Add sub-region</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
      {subRegions.length > 0 && (
        <div>
          {subRegions.map((r) => (
            <div className="list-row" key={r.id}><span className="grow">{r.Code} — {r.Description} (Id {r.id}){r.provinceCode ? ` — province ${r.provinceCode}` : ''}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}
