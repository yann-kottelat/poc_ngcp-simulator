import { useEffect, useState } from 'react';
import { GST_COUNTRY_CODES } from '../constants.js';
import { ngcpListCountryReference } from '../api.js';

// `countryReference` is NGCP's own pre-populated Country reference table
// (#/manage/countries), not the old hardcoded COUNTRIES array in
// constants.js. Keyed by the *unpadded* numeric string since `region.Country`
// comes back from Kumo as a plain int (e.g. 40, not "040").
function countryLabel(countryReference, code) {
  if (code === null || code === undefined || code === '') return null;
  const match = countryReference.find((c) => String(Number(c.NumericCode)) === String(code));
  return match ? match.Name : `code ${code}`;
}

export default function RegionTaxesStep({ proxyCall, region, vats, setVats }) {
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [countryReference, setCountryReference] = useState([]);

  useEffect(() => {
    ngcpListCountryReference().then((result) => { if (Array.isArray(result)) setCountryReference(result); });
  }, []);

  async function handleLink() {
    if (!region) { setStatus({ text: 'Create the Region in step 3 first.', cls: 'err' }); return; }
    if (vats.length === 0) { setStatus({ text: 'No VATs gathered — add some in step 2.', cls: 'warn' }); return; }

    let okCount = 0;
    let failCount = 0;
    const updated = [...vats];
    for (let i = 0; i < updated.length; i++) {
      if (updated[i].linked) continue;
      const result = await proxyCall('POST', '/api/erp/1.0/RegionTaxes', { RegionId: region.id, VatId: updated[i].id });
      if (result.ok) { updated[i] = { ...updated[i], linked: true }; okCount++; } else { failCount++; }
    }
    setVats(updated);
    setStatus({ text: `Linked ${okCount}${failCount ? `, ${failCount} failed — see log` : ''}.`, cls: failCount ? 'warn' : 'ok' });
  }

  const badge = vats.length && vats.every((v) => v.linked)
    ? { text: 'done', cls: 'done' }
    : { text: 'optional', cls: 'pending' };

  const isGstCountry = region && region.Country !== null && region.Country !== undefined
    && GST_COUNTRY_CODES.includes(String(region.Country));
  const label = region ? countryLabel(countryReference, region.Country) : null;

  return (
    <div className="card">
      <h2><span className="step-num">4</span> Link VAT(s) to the region <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">Creates one <code>RegionTaxes</code> record per VAT gathered in step 2. Needs the region to exist first.</p>

      {region && (
        isGstCountry ? (
          <p className="desc" style={{ color: '#2a7' }}>
            ✔ This region's country ({label ?? region.Country}) is one of the three tcPOS documents as actually
            using this link — Admin shows it as the <strong>"Region tax"</strong> field on the region's
            country-specific tab (visible only for USA / Canada / Singapore, per the TCPOS.net User Manual's
            "Tax overrides (Country Specific)" section). Linking here is the right move.
          </p>
        ) : (
          <p className="desc" style={{ color: '#b80' }}>
            ⚠ Per the TCPOS.net User Manual ("Tax overrides (Country Specific)"), the <code>RegionTaxes</code> /
            "Region tax" feature is documented as functioning only for <strong>GST-management countries — USA,
            Canada, Singapore</strong>; for every other country it's "hidden in the ribbon" and there's no
            corresponding Admin screen. This region's country{label ? ` (${label})` : ''} isn't one of those
            three, so tcPOS likely applies VAT straight from each Article's own VAT rate (via Pricelevel)
            without consulting this link at all. You can still create it below — it's a valid, harmless API
            call — but confirm with tcPOS/Zucchetti support if you're relying on it to actually change what's
            charged at the till.
          </p>
        )
      )}

      <div className="desc">
        {vats.length === 0
          ? 'No VATs gathered yet — add some in step 2.'
          : vats.map((v) => (
            <div key={v.id}>{v.Code} (Id {v.id}) {v.linked ? '— already linked' : '— pending link'}</div>
          ))}
      </div>
      <div className="btn-row">
        <button id="linkVatsBtn" className="btn" onClick={handleLink}>Link gathered VAT(s) to this region</button>
        <span id="regionTaxesStatus" className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
