import { useEffect, useRef, useState } from 'react';
import { OWNERSHIP_TYPES } from '../constants.js';
import { ngcpUpsertLounge, ngcpDeleteLounge } from '../api.js';
import { fetchAllPages } from '../api.js';
import { createLounge, deleteKumoRecord, describeError } from '../lib/loungeActions.js';

// A physical lounge is one tcPOS Location and one-or-more Shops underneath it
// (Shop.LocationId is a plain FK, not 1:1 — e.g. a duty-free Shop and an F&B
// Shop can share a Location), with each Shop's inline fiscal-identity fields
// stamped to whichever entity actually operates *that* Shop — this is the
// ownership boundary, never the Region and not even the Location
// (region_ownership_structure_own_franchise_jv.md §1/§2.2). "own/franchisee/
// JV" as a category, and the Odoo Company / Adyen balance account it maps to,
// is NGCP's own metadata (§2.2/§3.3) — tcPOS has no native field for it,
// which is exactly why it's recorded in the NGCP ledger (this app's own
// backend store) rather than anywhere inside the Shop body.
export default function LoungesStep({ proxyCall, iso2, region, subRegions, lounges, setLounges, kumoSignedIn }) {
  const [targetRegionId, setTargetRegionId] = useState('');

  // --- Live Region list, straight from Kumo — ALL of them, not just this
  // session's current country ----------------------------------------------
  // The picker used to be built only from the `region`/`subRegions` props —
  // this app's own in-session state for whatever ONE country the wizard
  // currently has active. That was both too narrow (a Lounge can only ever
  // target the region the current session happens to be holding, even
  // though other Regions already exist in Kumo — e.g. from an earlier
  // country) and the direct cause of the RegionId:null bug: if that state's
  // `id` was ever missing or stale, the dropdown would silently offer a
  // broken option. Now it fetches the *entire* live Region list from Kumo
  // (`GET /api/erp/1.0/Regions` — the same call "Fetch existing regions" in
  // step 3 already makes) and offers every one of them — ids straight from
  // the source of truth (the actual tcPOS database), not from whatever this
  // session happens to be holding onto, and not scoped to just one country.
  const [fetchedRegions, setFetchedRegions] = useState(null); // null = not fetched yet (or not signed in)
  const [regionsFetchStatus, setRegionsFetchStatus] = useState('');
  // Tracks which region.id we've already auto-selected for, so a later
  // re-fetch (e.g. after creating a Lounge, which re-renders this component)
  // doesn't stomp on a selection the user has since changed by hand.
  const autoSelectedForRef = useRef(null);

  async function loadRegionsFromKumo() {
    if (!kumoSignedIn) { setFetchedRegions(null); return; }
    setRegionsFetchStatus('Loading regions from tcPOS…');
    const result = await fetchAllPages(proxyCall, '/api/erp/1.0/Regions');
    if (result.ok && Array.isArray(result.data)) {
      setFetchedRegions(result.data);
      setRegionsFetchStatus('');
      // Auto-select the CURRENT session's country Region as soon as it's
      // found in the live list, so the picker doesn't sit on "— select —"
      // waiting for a manual click right after creating/attaching to it —
      // the rest of the (now much longer) list is still there to pick from.
      if (region && region.id != null && autoSelectedForRef.current !== region.id) {
        const match = result.data.find((r) => r.Id === region.id)
          || result.data.find((r) => String(r.Code || '').toUpperCase() === String(region.Code || '').toUpperCase());
        if (match) {
          autoSelectedForRef.current = region.id;
          setTargetRegionId(String(match.Id));
        }
      }
    } else {
      setFetchedRegions(null);
      setRegionsFetchStatus('Could not load the live Region list from tcPOS — falling back to this session\'s own data below.');
    }
  }

  // Re-fetches whenever the current session's Region changes (covers "a
  // Region just got created/attached — go get the up-to-date list,
  // including this new one"). It does NOT catch a Region created by some
  // other means while this step stays mounted with no change to `region`
  // itself — the "Refresh" button next to the dropdown below covers that.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (cancelled) return;
      await loadRegionsFromKumo();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn, region?.id, region?.Code, proxyCall]);

  // Filtered to only entries with a real, numeric id. A Region/sub-region
  // object missing its id (e.g. from a state-restore or auto-heal path that
  // came back short a field) would otherwise render as
  // <option value={undefined}>, which the browser silently falls back to
  // treating as "no value attribute at all" — selecting it then reports the
  // option's *label text* as e.target.value instead of an id. That flows
  // straight into `Number(targetRegionId)` below, which turns a text label
  // into NaN, which JSON.stringify then serializes as a bare `null` — this
  // is exactly how a real Kumo deployment ended up receiving a POST
  // /Locations body with "RegionId": null and 500'd trying to deserialize
  // it. Filtering here means a broken Region can never even be selected;
  // the guard in handleCreate below is the second line of defense in case
  // one still slips through some other way.
  //
  // Every Region Kumo has is offered — a plain Region (no OwnerRegionId) is
  // labeled "(country)", one with an OwnerRegionId (a state/province child)
  // is labeled "(sub-region)" — sorted so they're easy to scan rather than
  // however Kumo happened to return them.
  const regionOptions = fetchedRegions
    ? fetchedRegions
        .filter((r) => r.Id != null)
        .map((r) => ({
          id: r.Id,
          label: r.OwnerRegionId != null ? `${r.Code} — ${r.Description} (sub-region)` : `${r.Code} — ${r.Description} (country)`,
        }))
        .sort((a, b) => a.label.localeCompare(b.label))
    : [
        ...(region && region.id != null ? [{ id: region.id, label: `${region.Code} — ${region.Description} (country)` }] : []),
        ...subRegions.filter((r) => r.id != null).map((r) => ({ id: r.id, label: `${r.Code} — ${r.Description} (sub-region)` })),
      ];
  const [locCode, setLocCode] = useState('');
  const [locDescription, setLocDescription] = useState('');
  const [shopCode, setShopCode] = useState('');
  const [shopDescription, setShopDescription] = useState('');
  const [ownershipType, setOwnershipType] = useState('own');
  const [companyName, setCompanyName] = useState('');
  const [tvaNumber, setTvaNumber] = useState('');
  const [iban, setIban] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [zipCode, setZipCode] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [odooCompany, setOdooCompany] = useState('');
  const [adyenBalanceAccount, setAdyenBalanceAccount] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });

  // A tcPOS Location can have more than one Shop under it (Shop.LocationId is
  // a plain FK, not a 1:1) — e.g. a duty-free Shop and an F&B Shop at the
  // same physical lounge. `lounges` already has one entry per Shop, each
  // carrying its own locationId, so the Location <-> Shops grouping is
  // derived here rather than tracked separately — there's only one source of
  // truth for it. `selectedLocationId` drives both the "assign to an
  // existing Location" picker below and the grouped list at the bottom.
  const [selectedLocationId, setSelectedLocationId] = useState('');

  // Per-row/per-group status for archive/delete actions — separate from
  // `status` (the create form's own status line) since several of these can
  // be in flight/finished independently of whatever the create form is
  // doing. Keyed by `shop-<ledgerId>` or `loc-<locationId>`.
  const [rowStatus, setRowStatus] = useState({});
  // Two-click "are you sure" for delete (real tcPOS DELETE calls, not just a
  // ledger edit) — sameKey clicked twice within the session confirms it;
  // avoids a blocking window.confirm() dialog.
  const [confirmDeleteKey, setConfirmDeleteKey] = useState(null);

  const existingLocations = [];
  {
    const byId = new Map();
    for (const l of lounges) {
      if (!byId.has(l.locationId)) {
        const entry = { locationId: l.locationId, locCode: l.locCode, locDescription: l.locDescription, regionId: l.regionId, shopCount: 0, activeShopCount: 0, shops: [] };
        byId.set(l.locationId, entry);
        existingLocations.push(entry);
      }
      const entry = byId.get(l.locationId);
      entry.shopCount += 1;
      if (l.status !== 'archived') entry.activeShopCount += 1;
      entry.shops.push(l);
    }
    // A Location reads as archived once every Shop under it is archived —
    // it isn't its own ledger record, so this is derived the same way its
    // existence in this list is derived (from having any Shop rows at all).
    for (const entry of existingLocations) entry.isArchived = entry.shopCount > 0 && entry.activeShopCount === 0;
  }
  // Don't offer archived Locations in the "assign this shop to" picker — if
  // every Shop under it was archived, that Location reads as closed; the
  // read-only grouped list below still shows it (with an unarchive option).
  const assignableLocations = existingLocations.filter((l) => !l.isArchived);

  async function setShopStatus(l, newStatus) {
    const key = `shop-${l.ledgerId}`;
    setRowStatus((prev) => ({ ...prev, [key]: { text: newStatus === 'archived' ? 'Archiving…' : 'Restoring…', cls: '' } }));
    await ngcpUpsertLounge({ id: l.ledgerId, status: newStatus });
    setLounges((prev) => prev.map((x) => (x.ledgerId === l.ledgerId ? { ...x, status: newStatus } : x)));
    setRowStatus((prev) => ({ ...prev, [key]: { text: newStatus === 'archived' ? '✔ Archived' : '✔ Restored', cls: 'ok' } }));
  }

  async function setLocationStatus(loc, newStatus) {
    const key = `loc-${loc.locationId}`;
    setRowStatus((prev) => ({ ...prev, [key]: { text: newStatus === 'archived' ? 'Archiving all shops…' : 'Restoring all shops…', cls: '' } }));
    for (const l of loc.shops) {
      await ngcpUpsertLounge({ id: l.ledgerId, status: newStatus });
    }
    setLounges((prev) => prev.map((x) => (x.locationId === loc.locationId ? { ...x, status: newStatus } : x)));
    setRowStatus((prev) => ({ ...prev, [key]: { text: newStatus === 'archived' ? '✔ Archived' : '✔ Restored', cls: 'ok' } }));
  }

  // Deletes the real tcPOS Shop first (this is the destructive, hard-to-undo
  // part) and only removes the ledger entry once that succeeds — a Shop
  // with real transactions/tills referencing it will likely 400/409 on
  // delete (same FK-shaped protection as the create side's fk_shops_locations),
  // in which case the ledger entry is deliberately kept, since the real
  // record is still there and NGCP should keep tracking it.
  async function handleDeleteShop(l) {
    const key = `shop-${l.ledgerId}`;
    setConfirmDeleteKey(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Shop ${l.shopId} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoRecord(proxyCall, 'Shops', l.shopId);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete Shop ${l.shopId} in tcPOS (${result.status}) — ledger entry kept since the real Shop still exists. ${describeError(result.data)}`, cls: 'err' },
      }));
      return;
    }
    await ngcpDeleteLounge(l.ledgerId);
    setLounges((prev) => prev.filter((x) => x.ledgerId !== l.ledgerId));
  }

  // Cascades: deletes every Shop under the Location first (stopping at the
  // first one that fails — the Location itself would just 400 on
  // fk_shops_locations if any Shop still references it, so there's no point
  // attempting it), then deletes the Location. Whatever succeeded before a
  // failure stays deleted — this mirrors the rest of the app's "always show
  // real, partial state rather than pretending an all-or-nothing rollback
  // happened" approach.
  async function handleDeleteLocation(loc) {
    const key = `loc-${loc.locationId}`;
    setConfirmDeleteKey(null);
    for (const l of loc.shops) {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Shop ${l.shopId} (${l.shopCode})…`, cls: '' } }));
      const result = await deleteKumoRecord(proxyCall, 'Shops', l.shopId);
      if (!result.ok) {
        setRowStatus((prev) => ({
          ...prev,
          [key]: {
            text: `✘ Stopped — could not delete Shop ${l.shopId} (${l.shopCode}) in tcPOS (${result.status}). The Location was NOT deleted (remaining Shops still reference it). ${describeError(result.data)}`,
            cls: 'err',
          },
        }));
        return;
      }
      await ngcpDeleteLounge(l.ledgerId);
      setLounges((prev) => prev.filter((x) => x.ledgerId !== l.ledgerId));
    }
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Location ${loc.locationId} in tcPOS…`, cls: '' } }));
    const locResult = await deleteKumoRecord(proxyCall, 'Locations', loc.locationId);
    if (!locResult.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `⚠ All Shops deleted, but Location ${loc.locationId} itself could not be deleted (${locResult.status}). ${describeError(locResult.data)}`, cls: 'warn' },
      }));
      return;
    }
    setRowStatus((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function handleSelectLocation(e) {
    const val = e.target.value;
    setSelectedLocationId(val);
    if (val) {
      const loc = assignableLocations.find((l) => String(l.locationId) === val);
      if (loc) {
        setLocCode(loc.locCode);
        setLocDescription(loc.locDescription);
        if (loc.regionId != null) setTargetRegionId(String(loc.regionId));
      }
    } else {
      setLocCode('');
      setLocDescription('');
    }
  }

  async function handleCreate() {
    if (!targetRegionId) { setStatus({ text: 'Pick which tcPOS region this lounge belongs to.', cls: 'err' }); return; }
    // Second line of defense against the RegionId-becomes-null bug (see the
    // comment on regionOptions above): if targetRegionId somehow isn't a
    // clean number — a stale selection from before this fix, browser
    // autofill, anything — catch it here with a clear message instead of
    // sending Number(targetRegionId) (NaN) into JSON.stringify, which
    // would silently serialize it as "RegionId": null and only surface as
    // an opaque 500 from the real Kumo deployment.
    const regionIdNum = Number(targetRegionId);
    if (!Number.isFinite(regionIdNum)) {
      setStatus({ text: `Selected region ("${targetRegionId}") doesn't have a valid numeric Id — reselect it from the dropdown above (or recreate the Region in step 3 if it's not listed).`, cls: 'err' });
      return;
    }

    // All the actual Location/Shop-creation logic (dup-key reuse, FK-not-
    // yet-visible retry, trusting the confirmed GET over the POST response's
    // Id) lives in lib/loungeActions.js now — shared with QuickCreatePage's
    // one-click flow. This step just wires its own status line up to it.
    const result = await createLounge(
      proxyCall,
      {
        regionIdNum, iso2, region,
        locCode, locDescription, shopCode, shopDescription,
        ownershipType, companyName, tvaNumber, iban, address, city, zipCode, phoneNumber,
        odooCompany, adyenBalanceAccount,
      },
      (text, cls) => setStatus({ text, cls }),
    );
    if (!result.ok) return;

    const { created } = result;
    setLounges((prev) => [...prev, created]);
    // Keep the Location selected (rather than resetting to "+ New location")
    // so the common case — adding a second/third Shop under the lounge you
    // just set up — doesn't require re-typing the same Location code/name
    // again. Only clear the Shop-specific and fiscal fields.
    setSelectedLocationId(String(created.locationId));
    setShopCode(''); setShopDescription('');
    setCompanyName(''); setTvaNumber(''); setIban(''); setAddress(''); setCity(''); setZipCode('');
    setPhoneNumber(''); setOdooCompany(''); setAdyenBalanceAccount('');
  }

  const badge = lounges.length ? { text: `${lounges.length} created`, cls: 'done' } : { text: 'pending', cls: 'pending' };

  return (
    <div className="card">
      <h2><span className="step-num">7</span> Lounges — Location + Shop(s) + ownership <span className={`badge ${badge.cls}`}>{badge.text}</span></h2>
      <p className="desc">
        One entry per Shop, and a Location can have more than one Shop under it (e.g. a duty-free
        Shop and an F&amp;B Shop at the same physical lounge) — use "Assign this shop to" below to add
        another Shop to a Location you already created instead of typing its code/name again. Region
        tells tcPOS <em>where</em>; each Shop's fiscal fields tell it <em>who</em> — two Shops at the
        same Location (or in the same region) can have completely different owners
        (<code>region_ownership_structure_own_franchise_jv.md</code> §2.2). Ownership type + the
        Odoo/Adyen placeholders are recorded in this app's own NGCP ledger, not on the Shop itself —
        tcPOS has no native "ownership" field. Each Shop/Location below can be <strong>archived</strong>{' '}
        (hidden from the active picker/ledger view, but the real tcPOS record and the ledger entry are
        both left alone — reversible any time) or <strong>deleted</strong> (a real <code>DELETE</code>{' '}
        against tcPOS, only removed from the ledger once that succeeds — a Shop with real activity
        against it will likely refuse to delete, the same way creating one can hit a constraint).
      </p>

      {assignableLocations.length > 0 && (
        <div className="row">
          <div>
            <label>Assign this shop to</label>
            <select id="lounge_LocationPicker" value={selectedLocationId} onChange={handleSelectLocation}>
              <option value="">+ New location</option>
              {assignableLocations.map((l) => (
                <option key={l.locationId} value={l.locationId}>
                  {l.locCode} — {l.locDescription} (Location {l.locationId}) — {l.shopCount} shop{l.shopCount > 1 ? 's' : ''} already
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="row">
        <div>
          <label>tcPOS region for this lounge</label>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <select id="lounge_RegionSelect" value={targetRegionId} onChange={(e) => setTargetRegionId(e.target.value)} disabled={!!selectedLocationId} style={{ flex: 1 }}>
              <option value="">— select —</option>
              {regionOptions.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
            <button
              type="button"
              id="lounge_RefreshRegionsBtn"
              className="btn secondary tiny"
              onClick={loadRegionsFromKumo}
              disabled={!kumoSignedIn}
              title={kumoSignedIn ? 'Re-fetch the live Region list from tcPOS' : 'Sign in to tcPOS to fetch live regions'}
            >
              ⟳ Refresh
            </button>
          </div>
          {regionsFetchStatus && <div className="hint">{regionsFetchStatus}</div>}
        </div>
        <div>
          <label>Ownership</label>
          <select id="lounge_Ownership" value={ownershipType} onChange={(e) => setOwnershipType(e.target.value)}>
            {OWNERSHIP_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>

      <div className="row">
        <div><label>Location code{selectedLocationId ? ' (existing location)' : ''}</label><input id="lounge_LocCode" type="text" value={locCode} onChange={(e) => setLocCode(e.target.value)} placeholder="ZH-01" disabled={!!selectedLocationId} /></div>
        <div><label>Location name{selectedLocationId ? ' (existing location)' : ''}</label><input id="lounge_LocDescription" type="text" value={locDescription} onChange={(e) => setLocDescription(e.target.value)} placeholder="Zurich Lounge" disabled={!!selectedLocationId} /></div>
        <div><label>Shop code</label><input type="text" maxLength={20} value={shopCode} onChange={(e) => setShopCode(e.target.value)} placeholder="ZH-01" /></div>
        <div><label>Shop name</label><input type="text" maxLength={40} value={shopDescription} onChange={(e) => setShopDescription(e.target.value)} placeholder="Zurich Lounge" /></div>
      </div>

      <p className="desc" style={{ marginTop: 12 }}>Fiscal identity — the fields that make ownership real on the Shop record:</p>
      <div className="row">
        <div><label id="lounge_CompanyNameLabel">Company name</label><input id="lounge_CompanyName" type="text" maxLength={100} value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Racing-Unleashed AG" /></div>
        <div><label className="opt">VAT / fiscal number</label><input type="text" maxLength={20} value={tvaNumber} onChange={(e) => setTvaNumber(e.target.value)} /></div>
        <div><label className="opt">IBAN (settlement account)</label><input type="text" maxLength={34} value={iban} onChange={(e) => setIban(e.target.value)} /></div>
      </div>
      <div className="row">
        <div><label className="opt">Address</label><input type="text" maxLength={100} value={address} onChange={(e) => setAddress(e.target.value)} /></div>
        <div><label className="opt">City</label><input type="text" maxLength={40} value={city} onChange={(e) => setCity(e.target.value)} /></div>
        <div><label className="opt">Zip code</label><input type="text" maxLength={10} value={zipCode} onChange={(e) => setZipCode(e.target.value)} /></div>
        <div><label className="opt">Phone</label><input type="text" maxLength={32} value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} /></div>
      </div>

      <details className="advanced">
        <summary>NGCP-only metadata (no real integration in this simulator — §3.3 of the ownership design doc)</summary>
        <div className="row">
          <div><label className="opt">Odoo Company (placeholder)</label><input type="text" value={odooCompany} onChange={(e) => setOdooCompany(e.target.value)} placeholder="defaults to Company name" /></div>
          <div><label className="opt">Adyen balance account id (placeholder)</label><input type="text" value={adyenBalanceAccount} onChange={(e) => setAdyenBalanceAccount(e.target.value)} placeholder="BA_racing_unleashed_ag" /></div>
        </div>
      </details>

      <div className="btn-row">
        <button id="createLoungeBtn" className="btn" onClick={handleCreate}>Create lounge</button>
        <span id="loungeStatus" className={`status-line ${status.cls}`}>{status.text}</span>
      </div>

      {existingLocations.length > 0 && (
        <div>
          {existingLocations.map((loc) => {
            const locKey = `loc-${loc.locationId}`;
            const locStatus = rowStatus[locKey];
            return (
              <div className={`location-group ${loc.isArchived ? 'archived' : ''}`} key={loc.locationId}>
                <div className="location-group-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span>
                    {loc.locCode} — {loc.locDescription}{' '}
                    <span className="opt">
                      (Location {loc.locationId} — {loc.activeShopCount}/{loc.shopCount} shop{loc.shopCount > 1 ? 's' : ''} active)
                    </span>
                    {loc.isArchived && <span className="pill archived">archived</span>}
                  </span>
                  <span className="row-actions">
                    {loc.isArchived ? (
                      <button className="btn secondary tiny" onClick={() => setLocationStatus(loc, 'active')}>Unarchive all</button>
                    ) : (
                      <button className="btn muted tiny" onClick={() => setLocationStatus(loc, 'archived')}>Archive all</button>
                    )}
                    {confirmDeleteKey === locKey ? (
                      <>
                        <span className="status-line warn">Delete the Location + all {loc.shopCount} Shop(s) in tcPOS?</span>
                        <button className="btn danger tiny" onClick={() => handleDeleteLocation(loc)}>Confirm delete</button>
                        <button className="btn muted tiny" onClick={() => setConfirmDeleteKey(null)}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn danger tiny" onClick={() => setConfirmDeleteKey(locKey)}>Delete location</button>
                    )}
                  </span>
                </div>
                {locStatus && <div className={`status-line ${locStatus.cls}`}>{locStatus.text}</div>}

                {loc.shops.map((l) => {
                  const shopKey = `shop-${l.ledgerId}`;
                  const shopStatus = rowStatus[shopKey];
                  return (
                    <div key={l.shopId}>
                      <div className={`list-row ${l.status === 'archived' ? 'archived' : ''}`}>
                        <span className="grow">
                          {l.shopDescription} — Shop {l.shopId} — <span className="pill">{l.ownershipType}</span> — {l.companyName}
                          {l.status === 'archived' && <span className="pill archived">archived</span>}
                        </span>
                        <span className="row-actions">
                          {l.status === 'archived' ? (
                            <button className="btn secondary tiny" onClick={() => setShopStatus(l, 'active')}>Unarchive</button>
                          ) : (
                            <button className="btn muted tiny" onClick={() => setShopStatus(l, 'archived')}>Archive</button>
                          )}
                          {confirmDeleteKey === shopKey ? (
                            <>
                              <button className="btn danger tiny" onClick={() => handleDeleteShop(l)}>Confirm delete</button>
                              <button className="btn muted tiny" onClick={() => setConfirmDeleteKey(null)}>Cancel</button>
                            </>
                          ) : (
                            <button className="btn danger tiny" onClick={() => setConfirmDeleteKey(shopKey)}>Delete</button>
                          )}
                        </span>
                      </div>
                      {shopStatus && <div className={`status-line ${shopStatus.cls}`} style={{ marginLeft: 12 }}>{shopStatus.text}</div>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
