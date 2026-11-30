import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConnectionPanel from './components/ConnectionPanel.jsx';
import MedusaConnectionPanel from './components/MedusaConnectionPanel.jsx';
import CurrencyStep from './components/CurrencyStep.jsx';
import VatStep from './components/VatStep.jsx';
import RegionStep from './components/RegionStep.jsx';
import RegionTaxesStep from './components/RegionTaxesStep.jsx';
import SubRegionsStep from './components/SubRegionsStep.jsx';
import MedusaStructureStep from './components/MedusaStructureStep.jsx';
import LoungesStep from './components/LoungesStep.jsx';
import SummaryStep from './components/SummaryStep.jsx';
import ActivityLog from './components/ActivityLog.jsx';
import { proxyCall as rawProxyCall, medusaCall as rawMedusaCall, ngcpUpsertCountry, ngcpListCountries, ngcpListLounges, ngcpListCountryReference, fetchAllPages } from './api.js';

export default function App() {
  // --- Kumo/tcPOS connection ---
  const [baseUrl, setBaseUrl] = useState('');
  const [auth, setAuth] = useState(null); // { accessToken, tokenType, expiresAt }

  // --- Medusa connection ---
  const [medusaBaseUrl, setMedusaBaseUrl] = useState('http://localhost:9000');
  const [medusaAuth, setMedusaAuth] = useState(null); // { accessToken }

  // --- The structure being built ---
  const [currency, setCurrency] = useState(null);
  const [vats, setVats] = useState([]);
  const [region, setRegion] = useState(null); // the country-level tcPOS Region
  const [subRegions, setSubRegions] = useState([]); // state/GST/Basque child Regions
  const [medusaRegion, setMedusaRegion] = useState(null);
  const [lounges, setLounges] = useState([]);

  // Set once, at startup, if an existing NGCP Country record is restored
  // from the ledger — lets the header explain why the wizard already has
  // data in it instead of the user wondering where it came from.
  const [restoredFrom, setRestoredFrom] = useState(null); // { iso2, name } | null

  const [logEntries, setLogEntries] = useState([]);
  const logIdRef = useRef(0);

  const addLog = useCallback((method, apiPath, result) => {
    logIdRef.current += 1;
    setLogEntries((prev) => [{ id: logIdRef.current, method, apiPath, result }, ...prev]);
  }, []);

  // Every step below calls this instead of api.js's proxyCall directly, so
  // sign-in state and token-expiry checks are enforced in one place.
  const proxyCall = useCallback(async (method, apiPath, body) => {
    if (!baseUrl || !auth?.accessToken) {
      window.alert('Enter the Kumo API base URL and sign in at the top of the page first.');
      throw new Error('missing connection details');
    }
    if (auth.expiresAt && Date.now() > auth.expiresAt) {
      window.alert('Your Kumo access token has expired — sign in again at the top of the page.');
      throw new Error('token expired');
    }
    const result = await rawProxyCall({ baseUrl, token: auth.accessToken }, method, apiPath, body);
    addLog(method, apiPath, result);
    return result;
  }, [baseUrl, auth, addLog]);

  const medusaCallCtx = useCallback(async (method, apiPath, body) => {
    if (!medusaBaseUrl || !medusaAuth?.accessToken) {
      window.alert('Enter the Medusa backend URL and sign in in the Medusa panel first.');
      throw new Error('missing Medusa connection details');
    }
    const result = await rawMedusaCall({ baseUrl: medusaBaseUrl, token: medusaAuth.accessToken }, method, apiPath, body);
    addLog(method, apiPath, result);
    return result;
  }, [medusaBaseUrl, medusaAuth, addLog]);

  // NGCP's own pre-populated Country reference table (#/manage/countries),
  // not the old hardcoded NUMERIC_TO_ALPHA2 object in constants.js — loaded
  // once here since it lives entirely in this app's own backend, not Kumo.
  const [countryReference, setCountryReference] = useState([]);
  useEffect(() => {
    ngcpListCountryReference().then((result) => { if (Array.isArray(result)) setCountryReference(result); });
  }, []);
  // Keyed by the *unpadded* numeric string (Number(...) round-tripped back
  // through String) since `region.Country` comes back from Kumo as a plain
  // int (e.g. 40, not "040").
  const alpha2ByNumericCode = useMemo(
    () => new Map(countryReference.map((c) => [String(Number(c.NumericCode)), c.Alpha2])),
    [countryReference]
  );

  // The ISO2 code the rest of the wizard (Medusa, the NGCP ledger) keys off
  // of, resolved from the tcPOS Region's ISO-numeric Country field the same
  // way ngcp_usecase_manage_country_1.md §4.2 treats iso2 as the natural key
  // shared by every downstream system.
  const iso2 = region ? alpha2ByNumericCode.get(String(region.Country)) : undefined;

  // --- NGCP ledger sync ------------------------------------------------------
  // This is the "NGCP simulator" part: as each downstream id gets captured,
  // upsert it onto NGCP's own canonical Country record (this app's backend
  // store) — mirroring ngcp_usecase_manage_country_1.md §7.1's "every id
  // gets stored, nothing re-derived by lookup after the first create."
  //
  // Every field stored here is stored because something on startup needs to
  // reconstruct the corresponding piece of session state from it (see the
  // restore effect below) — Code/Country alongside the Region's Description,
  // the full Currency record, and each sub-region's Description, none of
  // which were previously persisted, so a browser refresh silently lost them
  // even though the real Kumo Region/Currency/etc. still existed.
  //
  // This is deliberately ONE effect covering region/currency/subRegions/vats/
  // medusaRegion together, not several separate ones each posting their own
  // narrow slice. Splitting them was a real bug: each slice-effect only fires
  // when *its own* dependency changes, so e.g. the Medusa-structure effect
  // firing before the Region effect had ever successfully completed for a
  // given country (a dropped/failed request, a step done out of order, ...)
  // could create that country's ledger record with *only* medusa_* fields —
  // no kumo_region_id at all — which then made the country impossible to
  // fully restore later (no Region to attach a Location/Shop to — see the
  // restore effect below). One combined effect always posts the *entire*
  // currently-known snapshot whenever any piece of it changes, so a country
  // record can never end up with only one slice's fields: as soon as region
  // exists, every subsequent save (triggered by a VAT or Medusa change)
  // re-includes it too.
  useEffect(() => {
    if (!region || !iso2) return;
    ngcpUpsertCountry({
      iso2,
      name: region.Description,
      currency_code: currency ? currency.Code.toLowerCase() : undefined,
      kumo_region_id: region.id,
      kumo_region_code: region.Code,
      kumo_region_country: region.Country ?? null,
      kumo_currency_id: currency ? currency.id : undefined,
      kumo_currency: currency || null,
      sub_regions: subRegions.map((r) => ({ code: r.Code, description: r.Description, kumo_region_id: r.id, province_code: r.provinceCode })),
      vats: vats.length ? vats : undefined,
      medusa_region_id: medusaRegion ? medusaRegion.id : undefined,
      medusa_tax_region_id: medusaRegion ? medusaRegion.taxRegionId : undefined,
      medusa_additional_tax_rate_ids: medusaRegion ? medusaRegion.additionalTaxRateIds : undefined,
      medusa_province_tax_region_ids: medusaRegion ? medusaRegion.provinceTaxRegionIds : undefined,
      medusa_region_name: medusaRegion ? medusaRegion.name : undefined,
      medusa_currency_code: medusaRegion ? medusaRegion.currency_code : undefined,
      medusa_countries: medusaRegion ? medusaRegion.countries : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [region, iso2, currency, subRegions, vats, medusaRegion]);

  // --- Restore from the NGCP ledger at startup --------------------------------
  // A browser refresh (or just opening the app again) used to lose every bit
  // of session state — the wizard, and the Summary step built from it, would
  // show blank/"none yet" even though the Country, Region, Currency, VATs,
  // Medusa structure and Lounges were all still sitting in Kumo/Medusa/the
  // ledger file. This runs once on mount, pulls the most recently touched
  // Country record back out of the ledger, and reconstructs every piece of
  // state whose shape the rest of the app expects — nothing here is
  // re-derived by calling Kumo/Medusa again, it's exactly what was stored.
  useEffect(() => {
    (async () => {
      const countries = await ngcpListCountries();
      if (!Array.isArray(countries) || countries.length === 0) return;
      const latest = [...countries].sort(
        (a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0)
      )[0];
      if (!latest) return;

      // Restore whatever pieces this Country record actually has — NOT
      // gated on kumo_region_id being present. It used to require that
      // (as an "is there anything real to restore" check), but that made
      // restore all-or-nothing: a Country record saved by the bug described
      // above (Medusa/VAT fields written before the Region ever
      // successfully saved) has real Medusa/Lounges data worth restoring
      // even though its Region info is missing — and an old ledger file
      // from before some field was added should degrade gracefully, not
      // silently restore nothing. `hasRegion` tracks whether Region-derived
      // state (and therefore the Lounges step's target-Region dropdown) can
      // actually be rebuilt, so the banner below can tell the user plainly
      // if it can't.
      const hasRegion = !!latest.kumo_region_id;

      if (latest.kumo_currency) setCurrency(latest.kumo_currency);
      if (Array.isArray(latest.vats)) setVats(latest.vats);
      if (hasRegion) {
        setRegion({
          id: latest.kumo_region_id,
          Code: latest.kumo_region_code || latest.iso2,
          Description: latest.name,
          Country: latest.kumo_region_country ?? null,
        });
        if (Array.isArray(latest.sub_regions)) {
          setSubRegions(latest.sub_regions.map((r) => ({
            id: r.kumo_region_id, Code: r.code, Description: r.description || r.code, provinceCode: r.province_code || null,
          })));
        }
      }
      if (latest.medusa_region_id) {
        setMedusaRegion({
          id: latest.medusa_region_id,
          taxRegionId: latest.medusa_tax_region_id,
          additionalTaxRateIds: latest.medusa_additional_tax_rate_ids || [],
          provinceTaxRegionIds: latest.medusa_province_tax_region_ids || [],
          name: latest.medusa_region_name || latest.name,
          currency_code: latest.medusa_currency_code || latest.currency_code,
          countries: latest.medusa_countries || [latest.iso2],
        });
      }

      if (latest.iso2) {
        const allLounges = await ngcpListLounges();
        if (Array.isArray(allLounges)) {
          const mine = allLounges
            .filter((l) => (l.country_iso2 || '').toUpperCase() === latest.iso2.toUpperCase())
            .map((l) => ({
              locationId: l.kumo_location_id, shopId: l.kumo_shop_id,
              locCode: l.location_code, locDescription: l.location_name,
              shopCode: l.shop_code, shopDescription: l.shop_name,
              ownershipType: l.ownership_type, companyName: l.company_name,
              ledgerId: l.id, regionId: l.kumo_region_id, status: l.status || 'active',
            }));
          if (mine.length) setLounges(mine);
        }
      }

      // Only announce a restore if *something* actually got set — an empty
      // ledger record (e.g. a Country upserted with just an iso2 and
      // nothing else) shouldn't show a banner with nothing behind it.
      if (hasRegion || latest.medusa_region_id || latest.kumo_currency || (Array.isArray(latest.vats) && latest.vats.length)) {
        setRestoredFrom({ iso2: latest.iso2, name: latest.name, missingRegion: !hasRegion });
      }
    })();
    // Runs once on mount only — this is a startup restore, not a live sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Auto-heal missing fields at startup, using the real Kumo/Medusa APIs --
  // The ledger-restore effect above degrades gracefully when a Country
  // record is missing pieces (e.g. no kumo_region_id — see the "missing
  // Region info" banner), but it can only reconstruct state from what's
  // already IN the ledger. Once Kumo/Medusa are connected — either via the
  // Connection panels' own auto-connect at startup, or a manual sign-in —
  // there's a better option than waiting for the user to manually redo step
  // 3: ask the real system directly for the record that's missing, the same
  // way "Use existing" in RegionStep already does, and backfill state (and,
  // via the consolidated persist effect above, the ledger record itself)
  // from what comes back.
  //
  // Two INDEPENDENT ref guards, not one shared one — Kumo and Medusa
  // connect at their own pace (each panel auto-connects on its own mount
  // effect), so whichever one is ready first must not block the other from
  // ever getting its turn. An earlier version used a single ref marked
  // "attempted" the moment *either* backend was ready; when that happened to
  // be Kumo, and Kumo's own heal wasn't even needed (Region already
  // restored from the ledger), the whole effect got marked done before
  // Medusa had even finished signing in — so a Medusa-only gap never got a
  // chance to heal. Each concern below only marks itself attempted once its
  // own prerequisites (its backend signed in, plus whatever data it needs)
  // are actually satisfied.
  const kumoHealAttemptedForRef = useRef(null);
  const medusaHealAttemptedForRef = useRef(null);
  useEffect(() => {
    if (!restoredFrom || !restoredFrom.iso2) return;

    const kumoReady = !!(baseUrl && auth?.accessToken);
    const medusaReady = !!(medusaBaseUrl && medusaAuth?.accessToken);

    // --- Kumo: backfill a missing Region (+ its sub-regions) ---
    if (kumoReady && !region && kumoHealAttemptedForRef.current !== restoredFrom.iso2) {
      kumoHealAttemptedForRef.current = restoredFrom.iso2;
      (async () => {
        try {
          const result = await fetchAllPages(proxyCall, '/api/erp/1.0/Regions');
          if (result.ok && Array.isArray(result.data)) {
            const match = result.data.find((r) => String(r.Code).toUpperCase() === restoredFrom.iso2.toUpperCase())
              || result.data.find((r) => r.Description === restoredFrom.name);
            if (match) {
              setRegion({ id: match.Id, Code: match.Code, Description: match.Description, Country: match.Country ?? null });
              const children = result.data.filter((r) => r.OwnerRegionId === match.Id);
              if (children.length) {
                setSubRegions(children.map((r) => ({ id: r.Id, Code: r.Code, Description: r.Description, provinceCode: null })));
              }
              addLog('GET', '/api/erp/1.0/Regions', {
                ok: true, status: 200,
                statusText: `Auto-healed at startup: found Region ${match.Code} (Id ${match.Id}) for ${restoredFrom.iso2} — this ledger record was missing it.`,
              });
            }
          }
        } catch (e) {
          addLog('GET', '/api/erp/1.0/Regions', { ok: false, status: 0, statusText: `Startup auto-heal attempt failed: ${e.message}` });
        }
      })();
    }

    // --- Medusa: backfill a missing Region/TaxRegion ---
    // Re-runs the exact same idempotent POST /admin/ngcp/countries route
    // "Create Medusa Region + Tax Region" (MedusaStructureStep) uses — the
    // route is documented as idempotent by country, so calling it again for
    // a country that already has a Region/TaxRegion just returns and reuses
    // those instead of creating duplicates. Needs the Region, Currency and
    // at least one VAT already known (either restored from the ledger, or
    // just backfilled from Kumo above — this re-fires once the Kumo branch's
    // setRegion lands, since `region` is a dependency) — same prerequisites
    // the manual button enforces.
    if (medusaReady && !medusaRegion && region && currency && vats.length && medusaHealAttemptedForRef.current !== restoredFrom.iso2) {
      medusaHealAttemptedForRef.current = restoredFrom.iso2;
      (async () => {
        try {
          const [defaultVat, ...restVats] = vats;
          const body = {
            name: region.Description,
            currency_code: currency.Code.toLowerCase(),
            countries: [restoredFrom.iso2],
            automatic_taxes: true,
            payment_providers: ['pp_system_default'],
            default_tax_rate: { code: defaultVat.Code, name: defaultVat.Code, rate: defaultVat.VatPercent },
            additional_tax_rates: restVats.map((v) => ({ code: v.Code, name: v.Code, rate: v.VatPercent })),
            province_tax_regions: [],
          };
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
          }
        } catch (e) {
          addLog('POST', '/admin/ngcp/countries', { ok: false, status: 0, statusText: `Startup auto-heal attempt failed: ${e.message}` });
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoredFrom, baseUrl, auth, medusaBaseUrl, medusaAuth, region, currency, vats, medusaRegion]);

  function startNewCountry() {
    setCurrency(null); setVats([]); setRegion(null); setSubRegions([]);
    setMedusaRegion(null); setLounges([]); setRestoredFrom(null);
  }

  return (
    <div className="wrap">
      <header>
        <h1>NGCP Structure Simulator</h1>
        <p>
          Simulates NGCP (Racing Unleashed's Commercial Platform) creating a Country and its lounges
          once, then fanning the result out to tcPOS (Kumo ERP API) and Medusa — including the
          own/franchisee/joint-venture ownership ledger neither system holds natively. Built from{' '}
          <code>ngcp_usecase_manage_country_1.md</code>, <code>ngcp_setup_example_germany.md</code>, and{' '}
          <code>region_ownership_structure_own_franchise_jv.md</code>.
        </p>
      </header>

      {restoredFrom && (
        <div className="card" style={{ background: restoredFrom.missingRegion ? '#fff8e6' : '#eef7ee', borderColor: restoredFrom.missingRegion ? '#e8d090' : '#bfe3bf' }}>
          <span>
            ↻ Restored <strong>{restoredFrom.name}</strong> ({restoredFrom.iso2}) from the NGCP ledger — the
            Currency, VAT(s), Region, sub-regions, Medusa structure and Lounges below are what's already on
            record for it, not freshly re-fetched from Kumo/Medusa.
          </span>{' '}
          <button className="btn secondary" onClick={startNewCountry}>Start a new country instead</button>
          {restoredFrom.missingRegion && (
            <p className="desc" style={{ marginTop: 8, marginBottom: 0, color: '#8a6d1a' }}>
              ⚠ This Country's ledger record has no tcPOS Region info recorded (an older/incomplete save —
              e.g. the Region step never completed before Medusa/VAT data was saved). Lounges can't target a
              Region until that's fixed. The app will try to find and reattach the existing Region on its own
              once you're signed in to Kumo above — if that doesn't resolve this banner, go to step 3 and
              either create the Region again or select it via "Use existing", either of which backfills this
              ledger record with its Region info.
            </p>
          )}
        </div>
      )}

      <ConnectionPanel baseUrl={baseUrl} setBaseUrl={setBaseUrl} setAuth={setAuth} addLog={addLog} />
      <MedusaConnectionPanel baseUrl={medusaBaseUrl} setBaseUrl={setMedusaBaseUrl} setAuth={setMedusaAuth} addLog={addLog} />

      <CurrencyStep proxyCall={proxyCall} currency={currency} setCurrency={setCurrency} />

      <VatStep
        proxyCall={proxyCall}
        vats={vats}
        setVats={setVats}
        kumoSignedIn={!!(baseUrl && auth?.accessToken && !(auth.expiresAt && Date.now() > auth.expiresAt))}
      />

      <RegionStep proxyCall={proxyCall} currency={currency} region={region} setRegion={setRegion} />

      <SubRegionsStep proxyCall={proxyCall} region={region} currency={currency} subRegions={subRegions} setSubRegions={setSubRegions} />

      <RegionTaxesStep proxyCall={proxyCall} region={region} vats={vats} setVats={setVats} />

      <MedusaStructureStep
        medusaCallCtx={medusaCallCtx}
        region={region}
        iso2={iso2}
        currency={currency}
        vats={vats}
        subRegions={subRegions}
        medusaRegion={medusaRegion}
        setMedusaRegion={setMedusaRegion}
      />

      <LoungesStep
        proxyCall={proxyCall}
        iso2={iso2}
        region={region}
        subRegions={subRegions}
        lounges={lounges}
        setLounges={setLounges}
        kumoSignedIn={!!(baseUrl && auth?.accessToken && !(auth.expiresAt && Date.now() > auth.expiresAt))}
      />

      <SummaryStep region={region} subRegions={subRegions} medusaRegion={medusaRegion} lounges={lounges} />

      <ActivityLog entries={logEntries} />

      <p className="footer-note">
        Runs entirely against the Kumo and Medusa hosts you point it at, plus its own local NGCP ledger
        file. This tool sends no data anywhere except those two hosts and its own backend.
      </p>
    </div>
  );
}
