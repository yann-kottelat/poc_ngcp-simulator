import { useState } from 'react';
import { medusaCall } from '../api.js';

// One combined call to the custom /admin/ngcp/countries route this app adds
// to the Medusa project (see medusa-custom-routes/ in this app's folder, or
// src/api/admin/ngcp/countries/route.ts in the Medusa.zip this was built
// against) — orchestrating Region + TaxRegion (+ optional province-level
// TaxRegion children) in one call instead of the storefront/wizard making
// three raw admin calls itself, the same reasoning
// region_ownership_structure_own_franchise_jv.md §3.2 gives for the mixed-
// cart tax-preview route: NGCP drives one custom route, not several calls.
export default function MedusaStructureStep({ medusaCallCtx, region, iso2, currency, vats, subRegions, medusaRegion, setMedusaRegion }) {
  const [automaticTaxes, setAutomaticTaxes] = useState(true);
  const [paymentProviders, setPaymentProviders] = useState('pp_system_default');
  const [status, setStatus] = useState({ text: '', cls: '' });

  async function handleCreate() {
    if (!region || !iso2) {
      setStatus({ text: 'Create the tcPOS country Region in step 3 first (its country must resolve to an ISO2 code — see the Country reference table at #/manage/countries).', cls: 'err' });
      return;
    }
    if (!currency) {
      setStatus({ text: 'Create/select a Currency in step 1 first.', cls: 'err' });
      return;
    }
    if (vats.length === 0) {
      setStatus({ text: 'Gather at least one VAT rate in step 2 first — Medusa needs a default_tax_rate.', cls: 'err' });
      return;
    }

    const [defaultVat, ...restVats] = vats;
    const body = {
      name: region.Description,
      currency_code: currency.Code.toLowerCase(),
      countries: [iso2],
      automatic_taxes: automaticTaxes,
      payment_providers: paymentProviders.split(',').map((s) => s.trim()).filter(Boolean),
      default_tax_rate: { code: defaultVat.Code, name: defaultVat.Code, rate: defaultVat.VatPercent },
      additional_tax_rates: restVats.map((v) => ({ code: v.Code, name: v.Code, rate: v.VatPercent })),
      province_tax_regions: subRegions.filter((r) => r.provinceCode).map((r) => ({
        province_code: r.provinceCode,
        default_tax_rate: { code: defaultVat.Code, name: defaultVat.Code, rate: defaultVat.VatPercent },
      })),
    };

    setStatus({ text: 'Creating…', cls: '' });
    // The route is idempotent by country (see route.ts) — re-running this step for a country
    // that's already been fanned out reuses its existing Region/TaxRegion/rates instead of
    // creating duplicates, and reports which pieces were reused vs newly created.
    const result = await medusaCallCtx('POST', '/admin/ngcp/countries', body);
    if (result.ok) {
      setMedusaRegion({
        id: result.data.region?.id,
        taxRegionId: result.data.tax_region?.id,
        additionalTaxRateIds: (result.data.additional_tax_rates || []).map((t) => t.id),
        provinceTaxRegionIds: (result.data.province_tax_regions || []).map((t) => t.id),
        name: body.name,
        currency_code: body.currency_code,
        countries: body.countries,
      });
      const regionNote = result.data.region_already_existed ? 'existing Region reused' : 'Region created';
      const taxRegionNote = result.data.tax_region
        ? (result.data.tax_region_already_existed ? 'existing TaxRegion reused' : 'TaxRegion created')
        : 'no TaxRegion (automatic taxes off)';
      const prefix = result.data.created_something ? '✔' : '✔ (nothing new —';
      const suffix = result.data.created_something ? '' : ')';
      setStatus({
        text: `${prefix} ${regionNote} (${result.data.region?.id}), ${taxRegionNote}${result.data.tax_region ? ` (${result.data.tax_region.id})` : ''}${suffix}`,
        cls: 'ok',
      });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 300)}`, cls: 'err' });
    }
  }

  const badge = medusaRegion ? { text: 'done', cls: 'done' } : { text: 'pending', cls: 'pending' };

  return (
    <div className="card">
      <h2><span className="step-num">6</span> Medusa structure — Region + Tax Region <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">
        Medusa's Region is pure customer geography — no ownership dimension at all
        (<code>region_ownership_structure_own_franchise_jv.md</code> §3.1). One call creates the
        commercial <code>Region</code> and its separately-matched <code>TaxRegion</code> (+ a province
        child per sub-region from step 3b that has a Medusa province code) via this app's custom{' '}
        <code>POST /admin/ngcp/countries</code> route.
      </p>
      <div className="desc">
        Country: <strong>{region ? `${region.Description} (${iso2 || 'no ISO2 mapping — check the Country reference table at #/manage/countries'})` : 'create the tcPOS region in step 3 first'}</strong>
        {' · '}Currency: <strong>{currency ? currency.Code.toLowerCase() : 'none'}</strong>
        {' · '}VAT rate(s) for tax region: <strong>{vats.length ? vats.map((v) => `${v.Code} (${v.VatPercent}%)`).join(', ') : 'none gathered'}</strong>
      </div>
      <div className="row">
        <div>
          <label className="checkbox-line">
            <input type="checkbox" checked={automaticTaxes} onChange={(e) => setAutomaticTaxes(e.target.checked)} /> Automatic taxes at checkout
          </label>
        </div>
        <div><label className="opt">Payment providers (comma-separated)</label><input type="text" value={paymentProviders} onChange={(e) => setPaymentProviders(e.target.value)} placeholder="pp_stripe_stripe" /></div>
      </div>
      <div className="btn-row">
        <button id="createMedusaStructureBtn" className="btn" onClick={handleCreate}>Create Medusa Region + Tax Region</button>
        <span id="medusaStructureStatus" className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
      {medusaRegion && (
        <div className="desc">
          Region <code>{medusaRegion.id}</code> · TaxRegion <code>{medusaRegion.taxRegionId}</code>
          {medusaRegion.provinceTaxRegionIds.length > 0 && <> · province TaxRegions: {medusaRegion.provinceTaxRegionIds.join(', ')}</>}
        </div>
      )}
    </div>
  );
}
