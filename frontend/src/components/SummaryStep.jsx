import { useEffect, useState } from 'react';
import { ngcpListCountries, ngcpListLounges, ngcpListLocations } from '../api.js';

// The cross-system reconciliation view — mirroring the "consolidated
// sequence" table in ngcp_setup_example_germany.md §5: every system uses a
// different identifier shape (tcPOS: int; Medusa: prefixed string), and two
// of the links are matched by value, not FK (Medusa Region <-> TaxRegion via
// country_code). This app's NGCP ledger is the one place that ties it all
// back together, exactly as that doc says only NGCP does.
export default function SummaryStep({ region, subRegions, medusaRegion, lounges }) {
  const [ledgerCountries, setLedgerCountries] = useState(null);
  const [ledgerLounges, setLedgerLounges] = useState(null);
  const [ledgerLocations, setLedgerLocations] = useState(null);

  async function refresh() {
    setLedgerCountries(await ngcpListCountries());
    setLedgerLounges(await ngcpListLounges());
    // Grouped by kumo_location_id — a Location can have more than one Shop
    // under it, so this is the ledger's own view of that one-to-many
    // relationship (see Program.cs's GET /api/ngcp/locations), not just the
    // flat per-Shop Lounges list below.
    setLedgerLocations(await ngcpListLocations());
  }

  // Load the ledger the moment this step mounts, not only after a manual
  // "Reload" click. The table right below the header used to be the ONLY
  // thing visible by default — and it only ever shows the ONE country the
  // current wizard session happens to have active (`region`/`medusaRegion`
  // props), never every country the ledger actually has. That reads exactly
  // like "the Summary only shows one region" even on a ledger that has
  // several, because the multi-country view (the table further down, built
  // from `ledgerCountries`) previously required an extra click to even
  // appear. Auto-loading it here means every country in the ledger is
  // visible the instant you land on this step.
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One row per ledger Country record — this is the actual "every region,
  // not just the current session's" view. `ledgerLounges` is used (not the
  // in-session `lounges` prop) so a country other than the one currently
  // active in the wizard still shows an accurate Location/Shop count, since
  // `lounges` only ever holds the current session's country.
  const allCountryRows = (ledgerCountries || []).map((c) => {
    const theirLounges = (ledgerLounges || []).filter(
      (l) => (l.country_iso2 || '').toUpperCase() === (c.iso2 || '').toUpperCase()
    );
    const locationCount = new Set(theirLounges.map((l) => l.kumo_location_id)).size;
    return { ...c, shopCount: theirLounges.length, locationCount };
  });

  // Same grouping, but from the live in-session `lounges` prop rather than a
  // ledger reload — this is what renders in the table immediately, before
  // anyone clicks "Reload from the NGCP ledger".
  const locationGroups = [];
  {
    const byId = new Map();
    for (const l of lounges) {
      if (!byId.has(l.locationId)) {
        const entry = { locationId: l.locationId, locDescription: l.locDescription, shops: [] };
        byId.set(l.locationId, entry);
        locationGroups.push(entry);
      }
      byId.get(l.locationId).shops.push(l);
    }
  }

  return (
    <div className="card">
      <h2><span className="step-num">8</span> Summary — what NGCP just fanned out</h2>
      <p className="desc">
        One place to see the whole structure across both systems, the way NGCP's own record does
        (<code>ngcp_usecase_manage_country_1.md</code> §4.2, §4.5) — nothing downstream will tell you
        these records are related if you ask it directly.
      </p>

      <p className="desc" style={{ marginTop: 12 }}>
        Every country in the NGCP ledger — not just the one this wizard session currently has active:
      </p>
      {ledgerCountries === null ? (
        <p className="desc">Loading ledger…</p>
      ) : allCountryRows.length === 0 ? (
        <p className="desc">No countries in the ledger yet.</p>
      ) : (
        <table className="summary-table">
          <thead>
            <tr>
              <th>Country</th><th>tcPOS Region</th><th>Currency</th><th>VATs</th>
              <th>Medusa Region</th><th>Lounges</th><th>Status</th><th>Last updated</th>
            </tr>
          </thead>
          <tbody>
            {allCountryRows.map((c) => (
              <tr key={c.iso2} className={region && c.iso2 && region.Country != null && c.iso2.toUpperCase() === String(region.Code || '').toUpperCase() ? 'current-country-row' : ''}>
                <td>{c.name} ({(c.iso2 || '').toUpperCase()})</td>
                <td>{c.kumo_region_id != null ? `${c.kumo_region_code || c.iso2} (Id ${c.kumo_region_id})` : '—'}</td>
                <td>{c.kumo_currency ? `${c.kumo_currency.Code}` : (c.currency_code ? c.currency_code.toUpperCase() : '—')}</td>
                <td>{Array.isArray(c.vats) && c.vats.length ? c.vats.map((v) => v.Code).join(', ') : 'none'}</td>
                <td>{c.medusa_region_id ? `${c.medusa_region_name || c.name} (${c.medusa_region_id})` : '—'}</td>
                <td>{c.locationCount} location{c.locationCount === 1 ? '' : 's'} / {c.shopCount} shop{c.shopCount === 1 ? '' : 's'}</td>
                <td>{c.status || 'active'}</td>
                <td>{c.updated_at ? new Date(c.updated_at).toLocaleString() : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="desc" style={{ marginTop: 16 }}>This wizard session's currently active country:</p>
      <table className="summary-table">
        <thead><tr><th>Concern</th><th>tcPOS</th><th>Medusa</th></tr></thead>
        <tbody>
          <tr>
            <td>Country region</td>
            <td>{region ? `${region.Code} — ${region.Description} (Id ${region.id})` : '—'}</td>
            <td>{medusaRegion ? `${medusaRegion.name} (${medusaRegion.id})` : '—'}</td>
          </tr>
          <tr>
            <td>Tax linkage</td>
            <td>RegionTaxes (step 4)</td>
            <td>{medusaRegion ? `TaxRegion ${medusaRegion.taxRegionId}` : '—'}</td>
          </tr>
          <tr>
            <td>Sub-regions / province tax nodes</td>
            <td>{subRegions.length ? subRegions.map((r) => `${r.Code} (${r.id})`).join(', ') : 'none'}</td>
            <td>{medusaRegion && medusaRegion.provinceTaxRegionIds.length ? medusaRegion.provinceTaxRegionIds.join(', ') : 'none'}</td>
          </tr>
          <tr>
            <td>Lounges (Location, 1-or-more Shops each)</td>
            <td colSpan={2}>
              {locationGroups.length === 0 ? 'none yet' : (
                <table className="summary-table" style={{ marginTop: 4 }}>
                  <thead><tr><th>Location</th><th>Shop</th><th>Ownership</th><th>Company</th><th>Shop Id</th></tr></thead>
                  <tbody>
                    {/*
                      Flattened into one list with a globally-unique composite
                      key (locationId + shopId), built with a plain loop
                      instead of a nested .map(locs => .map(shops)). The
                      nested version returned an array-of-arrays as JSX
                      children — each inner array (one per Location) had no
                      key of its own, only the <tr>s inside it did — which is
                      exactly the shape React's reconciler can mis-diff
                      across re-renders (e.g. after "Reload from the NGCP
                      ledger", or as a second Location gets added live): it's
                      undefined which of several *sibling* unkeyed arrays a
                      given position's old DOM gets reused for, so rows from
                      one Location's array can end up rendered in another's
                      slot, or a later Location's rows fail to appear at all.
                      A single flat list, each <tr> keyed once and directly
                      (no nesting), removes that ambiguity entirely — this is
                      the fix for "only the first Location is visible".
                    */}
                    {(() => {
                      const seenLocationIds = new Set();
                      const rows = [];
                      for (const loc of locationGroups) {
                        for (const l of loc.shops) {
                          const isFirstRowForLocation = !seenLocationIds.has(loc.locationId);
                          seenLocationIds.add(loc.locationId);
                          rows.push(
                            <tr key={`${loc.locationId}-${l.shopId}`}>
                              <td>{isFirstRowForLocation ? `${loc.locDescription} (Id ${loc.locationId})` : ''}</td>
                              <td>{l.shopDescription}</td>
                              <td>{l.ownershipType}</td>
                              <td>{l.companyName}</td>
                              <td>{l.shopId}</td>
                            </tr>
                          );
                        }
                      }
                      return rows;
                    })()}
                  </tbody>
                </table>
              )}
            </td>
          </tr>
        </tbody>
      </table>

      <div className="btn-row" style={{ marginTop: 16 }}>
        <button className="btn secondary" onClick={refresh}>Reload from the NGCP ledger (this app's backend store)</button>
      </div>
      <p className="desc" style={{ marginTop: 4 }}>
        The tables above already load automatically when this step opens — use this button to pick up a
        change made some other way (another browser tab, another user) without leaving the page.
      </p>

      {(ledgerCountries || ledgerLocations || ledgerLounges) && (
        <details className="advanced" style={{ marginTop: 12 }}>
          <summary>Raw ledger JSON (advanced — the tables above are built from this same data)</summary>
          {ledgerCountries && (
            <>
              <p className="desc">NGCP <code>Countries</code> records (<code>ngcp-store.json</code>):</p>
              <pre className="json-dump">{JSON.stringify(ledgerCountries, null, 2)}</pre>
            </>
          )}
          {ledgerLocations && (
            <>
              <p className="desc">
                NGCP <code>Locations</code> view — the Lounges ledger grouped by <code>kumo_location_id</code>,
                so a Location with more than one Shop under it (e.g. duty-free + F&amp;B at the same lounge) shows up as one group:
              </p>
              <pre className="json-dump">{JSON.stringify(ledgerLocations, null, 2)}</pre>
            </>
          )}
          {ledgerLounges && (
            <>
              <p className="desc">NGCP <code>Lounges</code> records (flat, one per Shop):</p>
              <pre className="json-dump">{JSON.stringify(ledgerLounges, null, 2)}</pre>
            </>
          )}
        </details>
      )}
    </div>
  );
}
