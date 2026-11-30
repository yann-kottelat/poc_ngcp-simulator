import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, deleteKumoEntity } from '../api.js';
import { GST_COUNTRY_CODES } from '../constants.js';

// Added 2026-08-31, per a screenshot of the real Admin "Shop regions definition" screen: for a
// Region whose Country is a GST-management country, Admin shows an extra tab named after the
// country itself (the screenshot shows "United States" for a Region with Country=USA) — sitting
// alongside "Regional parameters override"/"Payment rounding"/"Currency rates"/etc. — containing
// two grids: "Region tax" (the VAT rates that apply in this region — the screenshot shows
// "US1 GST 6%", "US2 GST 10%", "US3 GST 8.875%") and "Tax override" (empty in the screenshot, but
// a real grid with its own "..." add row).
//
// This page (RegionsManagerPage.jsx) doesn't use literal tabs for its detail panel — every other
// sub-feature (currency overrides, state field, etc.) is its own titled section instead — so this
// follows that same convention rather than adding a first tab strip just for this one feature.
//
// The underlying Kumo entities were already half-wired: RegionTaxesStep.jsx (the step-by-step
// wizard's own step 4) already links VATs to a Region via `RegionTaxes` — this component reuses
// the exact same GST_COUNTRY_CODES gate and the same "US only, per the DB's own column comment,
// vs. US/Canada/Singapore per the manual" caveat that step already documents (see its own header
// comment — copied below rather than re-derived, since it's already been through that research).
// What's new here: (1) making this reachable from "Manage Regions" at all, not just the linear
// wizard, (2) a remove/unlink action (the wizard step only ever adds), and (3) the "Tax override"
// grid (`RegionTaxOverrides` -> `TaxOverrides`), which nothing in this app touched before.
//
// `TaxOverrides` (Code/Description/OverridePriority/MinQuantity/MaxAmount/OverrideCompanyId/
// OverridePricelevelId/FromTaxId/ToTaxId, plus its own `TaxOverrideItems` sub-table for per-
// article/group exclusions — kumo_api_reference_full_v2.md's own field table, 11 fields total)
// had no dedicated "Manage" page anywhere in this app as of 2026-08-31 — this tab originally only
// linked/unlinked EXISTING TaxOverrides records, same "assign here, create/edit elsewhere"
// boundary ShopTypesOwnersTab.jsx draws for Shop types/owners.
//
// UPDATED 2026-08-31 (same day, live-testing follow-up): a real mixed-cart Validate against WOND
// came back computing tax as 19%-VAT-inclusive on a Florida (GST) shop — root-caused to exactly
// this gap: `RegionTaxes` registers that GST rates exist for a region, but nothing tells tcPOS to
// actually SWAP an article's base VAT for the region's GST rate at calculation time — that's what
// a `TaxOverrides` record's `FromTaxId`→`ToTaxId` pair does, linked to the region via
// `RegionTaxOverrides`. With the Florida region's "Tax override" grid confirmed empty (no records
// exist AT ALL, not just none linked here), the link-only UI was a dead end — there was nothing to
// link. So inline-create is now supported: per the field table, only `Code`, `Description`, and
// `FromTaxId` are actually required (`Id`/`ConcurrencyCode` are server-assigned; everything else —
// `ToTaxId`, `OverridePriority`, `MinQuantity`, `MaxAmount`, `OverrideCompanyId`,
// `OverridePricelevelId` — is nullable and left out of the payload entirely when blank, same
// omit-if-empty convention PricelevelsManagerPage.jsx's own create form already uses). `FromTaxId`/
// `ToTaxId` aren't FK-annotated in the reference doc but are unmistakably `Vats.Id` values given
// this table's whole purpose (swap one VAT/GST rate for another) — reuses the same `vats` list
// already fetched for the "Region tax" grid above. `OverridePricelevelId` is a real FK → `Pricelevels`
// (optional — restricts the override to one price level; blank = applies regardless of pricelevel),
// so its own list is fetched here too for a proper dropdown rather than a bare numeric-id input.
// `OverrideCompanyId` has no reference-list fetch anywhere in this app to source a dropdown from, so
// it stays a plain optional numeric field. A newly-created override is auto-linked to this Region
// right after creation (via the same `RegionTaxOverrides` call `handleAddOverride` uses below) —
// the whole reason to create one here is almost always to attach it to this region immediately.
const VATS_PATH = '/api/erp/1.0/Vats';
const REGION_TAXES_PATH = '/api/erp/1.0/RegionTaxes';
const TAX_OVERRIDES_PATH = '/api/erp/1.0/TaxOverrides';
const REGION_TAX_OVERRIDES_PATH = '/api/erp/1.0/RegionTaxOverrides';
const PRICELEVELS_PATH = '/api/erp/1.0/Pricelevels';

const EMPTY_CREATE_FORM = {
  code: '',
  description: '',
  fromTaxId: '',
  toTaxId: '',
  overridePriority: '',
  minQuantity: '',
  maxAmount: '',
  overrideCompanyId: '',
  overridePricelevelId: '',
};

function countryLabel(countryReference, code) {
  if (code === null || code === undefined || code === '') return null;
  const match = (countryReference || []).find((c) => String(Number(c.NumericCode)) === String(code));
  return match ? match.Name : `code ${code}`;
}

function vatLabel(vat) {
  if (!vat) return null;
  return [vat.Code, vat.Description].filter(Boolean).join(' ') || `#${vat.Id}`;
}

function taxOverrideLabel(to) {
  if (!to) return null;
  return [to.Code, to.Description].filter(Boolean).join(' — ') || `#${to.Id}`;
}

function pricelevelLabel(pl) {
  if (!pl) return null;
  return [pl.Code, pl.Description].filter(Boolean).join(' — ') || `#${pl.Id}`;
}

export default function RegionTaxTab({ proxyCall, regionId, country, countryReference }) {
  const isGstCountry = country !== '' && country != null && GST_COUNTRY_CODES.includes(String(country));
  const label = countryLabel(countryReference, country);

  const [loaded, setLoaded] = useState(false);
  const [vats, setVats] = useState([]);
  const [pricelevels, setPricelevels] = useState([]);
  const [regionTaxes, setRegionTaxes] = useState([]);
  const [taxOverrides, setTaxOverrides] = useState([]);
  const [regionTaxOverrides, setRegionTaxOverrides] = useState([]);
  const [pickVatId, setPickVatId] = useState('');
  const [pickTaxOverrideId, setPickTaxOverrideId] = useState('');
  const [vatStatus, setVatStatus] = useState({ text: '', cls: '' });
  const [overrideStatus, setOverrideStatus] = useState({ text: '', cls: '' });
  const [showCreateOverride, setShowCreateOverride] = useState(false);
  const [createForm, setCreateForm] = useState(EMPTY_CREATE_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });

  async function refreshLinks() {
    const [rtR, rtoR] = await Promise.all([
      fetchKumoEntities(proxyCall, REGION_TAXES_PATH),
      fetchKumoEntities(proxyCall, REGION_TAX_OVERRIDES_PATH),
    ]);
    if (Array.isArray(rtR?.data)) setRegionTaxes(rtR.data.filter((r) => r.RegionId === regionId));
    if (Array.isArray(rtoR?.data)) setRegionTaxOverrides(rtoR.data.filter((r) => r.RegionId === regionId));
  }

  useEffect(() => {
    if (regionId == null || !isGstCountry) return;
    let cancelled = false;
    setLoaded(false);
    Promise.all([
      fetchKumoEntities(proxyCall, VATS_PATH),
      fetchKumoEntities(proxyCall, REGION_TAXES_PATH),
      fetchKumoEntities(proxyCall, TAX_OVERRIDES_PATH),
      fetchKumoEntities(proxyCall, REGION_TAX_OVERRIDES_PATH),
      fetchKumoEntities(proxyCall, PRICELEVELS_PATH),
    ]).then(([vatsR, rtR, toR, rtoR, plR]) => {
      if (cancelled) return;
      if (Array.isArray(vatsR?.data)) setVats(vatsR.data);
      if (Array.isArray(rtR?.data)) setRegionTaxes(rtR.data.filter((r) => r.RegionId === regionId));
      if (Array.isArray(toR?.data)) setTaxOverrides(toR.data);
      if (Array.isArray(rtoR?.data)) setRegionTaxOverrides(rtoR.data.filter((r) => r.RegionId === regionId));
      if (Array.isArray(plR?.data)) setPricelevels(plR.data);
      setLoaded(true);
    });
    return () => { cancelled = true; };
  }, [regionId, isGstCountry, proxyCall]);

  if (!isGstCountry) return null;

  const header = `${label ?? 'Country'} tax`;

  if (regionId == null) {
    return (
      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">{header}</div>
        <p className="desc" style={{ margin: '4px 0' }}>
          Save this Region first, then reopen it here to link VAT rates ("Region tax") and tax overrides for{' '}
          {label ?? 'this country'}.
        </p>
      </div>
    );
  }

  const linkedVatIds = new Set(regionTaxes.map((rt) => rt.VatId));
  const availableVats = vats.filter((v) => !linkedVatIds.has(v.Id));
  const linkedOverrideIds = new Set(regionTaxOverrides.map((rto) => rto.TaxOverrideId));
  const availableOverrides = taxOverrides.filter((to) => !linkedOverrideIds.has(to.Id));

  async function handleAddVat() {
    if (!pickVatId) return;
    setVatStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, REGION_TAXES_PATH, { RegionId: regionId, VatId: Number(pickVatId) });
    if (result.ok) {
      await refreshLinks();
      setPickVatId('');
      setVatStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setVatStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemoveVat(rt) {
    setVatStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, REGION_TAXES_PATH, rt.Id);
    if (result.ok) {
      await refreshLinks();
      setVatStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setVatStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleAddOverride() {
    if (!pickTaxOverrideId) return;
    setOverrideStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, REGION_TAX_OVERRIDES_PATH, { RegionId: regionId, TaxOverrideId: Number(pickTaxOverrideId) });
    if (result.ok) {
      await refreshLinks();
      setPickTaxOverrideId('');
      setOverrideStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setOverrideStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemoveOverride(rto) {
    setOverrideStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, REGION_TAX_OVERRIDES_PATH, rto.Id);
    if (result.ok) {
      await refreshLinks();
      setOverrideStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setOverrideStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  function setCreateField(key, value) {
    setCreateForm((prev) => ({ ...prev, [key]: value }));
  }

  // Creates a brand new `TaxOverrides` record (Code/Description/FromTaxId required, everything else
  // omitted from the payload when left blank — see the file header comment for why) and immediately
  // links it to this region via `RegionTaxOverrides`, since that's the entire reason to reach this
  // form rather than the "link an existing one" dropdown above.
  async function handleCreateOverride() {
    const code = createForm.code.trim();
    const description = createForm.description.trim();
    if (!code) { setCreateStatus({ text: 'Code is required.', cls: 'err' }); return; }
    if (!description) { setCreateStatus({ text: 'Description is required.', cls: 'err' }); return; }
    if (!createForm.fromTaxId) { setCreateStatus({ text: '"Override from" rate is required.', cls: 'err' }); return; }

    const body = {
      Code: code.slice(0, 20),
      Description: description.slice(0, 40),
      FromTaxId: Number(createForm.fromTaxId),
    };
    if (createForm.toTaxId !== '') body.ToTaxId = Number(createForm.toTaxId);
    if (createForm.overridePriority !== '') body.OverridePriority = Number(createForm.overridePriority);
    if (createForm.minQuantity !== '') body.MinQuantity = Number(createForm.minQuantity);
    if (createForm.maxAmount !== '') body.MaxAmount = Number(createForm.maxAmount);
    if (createForm.overrideCompanyId !== '') body.OverrideCompanyId = Number(createForm.overrideCompanyId);
    if (createForm.overridePricelevelId !== '') body.OverridePricelevelId = Number(createForm.overridePricelevelId);

    setCreateStatus({ text: 'Creating…', cls: '' });
    const created = await createKumoEntity(proxyCall, TAX_OVERRIDES_PATH, body);
    if (!created.ok) {
      setCreateStatus({ text: `✘ ${created.status}: ${JSON.stringify(created.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    const newOverride = created.data;
    setTaxOverrides((prev) => [...prev, newOverride]);

    const linked = await createKumoEntity(proxyCall, REGION_TAX_OVERRIDES_PATH, { RegionId: regionId, TaxOverrideId: newOverride.Id });
    if (linked.ok) {
      await refreshLinks();
      setCreateForm(EMPTY_CREATE_FORM);
      setShowCreateOverride(false);
      setCreateStatus({ text: '', cls: '' });
      setOverrideStatus({ text: `✔ Created "${code}" and linked it to this region.`, cls: 'ok' });
    } else {
      setCreateStatus({
        text: `✔ Created "${code}" (Id ${newOverride.Id}), but linking it to this region failed — pick it from "Link an existing tax override" above instead. ✘ ${linked.status}: ${JSON.stringify(linked.data).slice(0, 200)}`,
        cls: 'err',
      });
    }
  }

  return (
    <div className="location-group" style={{ marginTop: 12 }}>
      <div className="location-group-header">{header}</div>
      <p className="hint" style={{ marginTop: 0 }}>
        ✔ This Region's country{label ? ` (${label})` : ''} is one of the three tcPOS documents as using this
        feature — Admin shows it as this same country-named tab, with "Region tax" and "Tax override" grids.
        {' '}⚠ <strong>Unconfirmed / conflicting sources:</strong> the live tcPOS database's own column comment
        on <code>region_taxes</code> reads "Used only in US" — it doesn't mention Canada or Singapore at all,
        contradicting the User Manual's three-country claim. Treat Canada/Singapore as unverified until
        confirmed against a live system or Zucchetti support; United States is confirmed by both sources.
      </p>

      {!loaded ? (
        <p className="desc" style={{ margin: '4px 0' }}>Loading…</p>
      ) : (
        <>
          <div style={{ fontWeight: 600, fontSize: 13, marginTop: 8 }}>Region tax</div>
          {regionTaxes.length === 0 ? (
            <p className="desc" style={{ margin: '4px 0' }}>No VAT rates linked to this region yet.</p>
          ) : (
            regionTaxes.map((rt) => {
              const vat = vats.find((v) => v.Id === rt.VatId);
              return (
                <div className="list-row" key={rt.Id}>
                  <span className="grow">{vatLabel(vat) ?? `#${rt.VatId}`}{vat?.VatPercent != null ? ` (${vat.VatPercent}%)` : ''}</span>
                  <button className="remove-x" title="Unlink this VAT" onClick={() => handleRemoveVat(rt)}>×</button>
                </div>
              );
            })
          )}
          <div className="list-row" style={{ marginTop: 8, background: '#fff' }}>
            <select className="grow" value={pickVatId} onChange={(e) => setPickVatId(e.target.value)} disabled={availableVats.length === 0}>
              <option value="">{availableVats.length === 0 ? 'No more VATs to add (see "Manage VATs" to create one)' : 'Link an existing VAT…'}</option>
              {availableVats.map((v) => <option key={v.Id} value={v.Id}>{vatLabel(v)}{v.VatPercent != null ? ` (${v.VatPercent}%)` : ''}</option>)}
            </select>
            <button className="btn secondary tiny" disabled={!pickVatId} onClick={handleAddVat}>Add</button>
          </div>
          <div className={`status-line ${vatStatus.cls}`}>{vatStatus.text}</div>

          <div style={{ fontWeight: 600, fontSize: 13, marginTop: 16 }}>Tax override</div>
          {regionTaxOverrides.length === 0 ? (
            <p className="desc" style={{ margin: '4px 0' }}>No tax overrides linked to this region.</p>
          ) : (
            regionTaxOverrides.map((rto) => {
              const to = taxOverrides.find((t) => t.Id === rto.TaxOverrideId);
              return (
                <div className="list-row" key={rto.Id}>
                  <span className="grow">{taxOverrideLabel(to) ?? `#${rto.TaxOverrideId}`}</span>
                  <button className="remove-x" title="Unlink this tax override" onClick={() => handleRemoveOverride(rto)}>×</button>
                </div>
              );
            })
          )}
          <div className="list-row" style={{ marginTop: 8, background: '#fff' }}>
            <select className="grow" value={pickTaxOverrideId} onChange={(e) => setPickTaxOverrideId(e.target.value)} disabled={availableOverrides.length === 0}>
              <option value="">{availableOverrides.length === 0 ? 'No existing Tax overrides to add' : 'Link an existing tax override…'}</option>
              {availableOverrides.map((to) => <option key={to.Id} value={to.Id}>{taxOverrideLabel(to)}</option>)}
            </select>
            <button className="btn secondary tiny" disabled={!pickTaxOverrideId} onClick={handleAddOverride}>Add</button>
          </div>
          <div className={`status-line ${overrideStatus.cls}`}>{overrideStatus.text}</div>

          {!showCreateOverride ? (
            <button
              type="button"
              className="btn secondary tiny"
              style={{ marginTop: 8 }}
              onClick={() => { setShowCreateOverride(true); setCreateStatus({ text: '', cls: '' }); }}
            >
              + Create a new tax override
            </button>
          ) : (
            <div className="location-group" style={{ marginTop: 8, background: '#fff' }}>
              <div className="location-group-header" style={{ fontSize: 12 }}>New tax override</div>
              <p className="desc" style={{ margin: '4px 0' }}>
                Swaps one VAT/GST rate for another when this Region applies — e.g. an article's base 19% VAT
                (its own default rate) overridden to a region's GST rate (US1 6%, etc.) for shops here. Only
                Code, Description, and "Override from" are required; everything else is optional.
              </p>
              <div className="list-row">
                <input
                  className="grow"
                  placeholder="Code (max 20 chars)"
                  maxLength={20}
                  value={createForm.code}
                  onChange={(e) => setCreateField('code', e.target.value)}
                />
              </div>
              <div className="list-row">
                <input
                  className="grow"
                  placeholder="Description (max 40 chars)"
                  maxLength={40}
                  value={createForm.description}
                  onChange={(e) => setCreateField('description', e.target.value)}
                />
              </div>
              <div className="list-row">
                <select className="grow" value={createForm.fromTaxId} onChange={(e) => setCreateField('fromTaxId', e.target.value)}>
                  <option value="">Override from (required) — the base rate to replace…</option>
                  {vats.map((v) => <option key={v.Id} value={v.Id}>{vatLabel(v)}{v.VatPercent != null ? ` (${v.VatPercent}%)` : ''}</option>)}
                </select>
              </div>
              <div className="list-row">
                <select className="grow" value={createForm.toTaxId} onChange={(e) => setCreateField('toTaxId', e.target.value)}>
                  <option value="">Override to (optional) — leave blank to exempt/remove tax…</option>
                  {vats.map((v) => <option key={v.Id} value={v.Id}>{vatLabel(v)}{v.VatPercent != null ? ` (${v.VatPercent}%)` : ''}</option>)}
                </select>
              </div>
              <div className="list-row">
                <select className="grow" value={createForm.overridePricelevelId} onChange={(e) => setCreateField('overridePricelevelId', e.target.value)}>
                  <option value="">Restrict to Pricelevel (optional) — applies to all if blank…</option>
                  {pricelevels.map((pl) => <option key={pl.Id} value={pl.Id}>{pricelevelLabel(pl)}</option>)}
                </select>
              </div>
              <div className="list-row" style={{ gap: 6 }}>
                <input
                  style={{ width: '32%' }}
                  type="number"
                  placeholder="Priority (opt.)"
                  value={createForm.overridePriority}
                  onChange={(e) => setCreateField('overridePriority', e.target.value)}
                />
                <input
                  style={{ width: '32%' }}
                  type="number"
                  placeholder="Min qty (opt.)"
                  value={createForm.minQuantity}
                  onChange={(e) => setCreateField('minQuantity', e.target.value)}
                />
                <input
                  style={{ width: '32%' }}
                  type="number"
                  placeholder="Max amount (opt.)"
                  value={createForm.maxAmount}
                  onChange={(e) => setCreateField('maxAmount', e.target.value)}
                />
              </div>
              <div className="list-row">
                <input
                  className="grow"
                  type="number"
                  placeholder="Override company Id (optional — leave blank for all companies)"
                  value={createForm.overrideCompanyId}
                  onChange={(e) => setCreateField('overrideCompanyId', e.target.value)}
                />
              </div>
              <div className="list-row" style={{ marginTop: 4 }}>
                <button type="button" className="btn tiny" onClick={handleCreateOverride}>Create &amp; link to this region</button>
                <button
                  type="button"
                  className="btn secondary tiny"
                  onClick={() => { setShowCreateOverride(false); setCreateForm(EMPTY_CREATE_FORM); setCreateStatus({ text: '', cls: '' }); }}
                >
                  Cancel
                </button>
              </div>
              <div className={`status-line ${createStatus.cls}`}>{createStatus.text}</div>
            </div>
          )}
          <p className="hint" style={{ marginTop: 6 }}>
            This creates the `TaxOverrides` record itself and its `RegionTaxOverrides` link in one step —
            per-article/group exclusions (`TaxOverrideItems`) still aren't supported here; if you need those,
            add them via Kumo Studio or the real tcPOS Admin after creating the override here.
          </p>
        </>
      )}
    </div>
  );
}
