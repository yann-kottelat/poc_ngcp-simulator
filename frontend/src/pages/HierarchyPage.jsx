import { useEffect, useMemo, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, ngcpGetArchived, ngcpListCountryReference, ngcpListLanguages } from '../api.js';
import { findLocationByCode, isLocationFkNotYetVisible, isDuplicateKeyViolation, describeError, sleep, hoursOffsetToClock, clockToHoursOffset } from '../lib/loungeActions.js';
import { SHOP_FIXED_DEFAULTS, TIMEZONES } from '../constants.js';
import { displayLanguageName } from './SystemParametersPage.jsx';
import { ShopMainDefinitionsExtraFields } from './ShopsManagerPage.jsx';
import ShopTypesOwnersTab from '../components/ShopTypesOwnersTab.jsx';
import ShopScheduledConversionsTab from '../components/ShopScheduledConversionsTab.jsx';
import ShopPermanentConversionsTab from '../components/ShopPermanentConversionsTab.jsx';
import ShopDrawerCountsTab from '../components/ShopDrawerCountsTab.jsx';
import ShopParametersTab from '../components/ShopParametersTab.jsx';
import ShopP2pParametersTab from '../components/ShopP2pParametersTab.jsx';
import ShopAdditionalParametersTab from '../components/ShopAdditionalParametersTab.jsx';
import ShopPricelevelFallbackChainTab from '../components/ShopPricelevelFallbackChainTab.jsx';
import ShopAddressTab from '../components/ShopAddressTab.jsx';
import ShopOrderDeliveryDepositTab from '../components/ShopOrderDeliveryDepositTab.jsx';
import ShopOrderAndDeliveryTab from '../components/ShopOrderAndDeliveryTab.jsx';
import ShopOrderDeliveryOrderStatusTab from '../components/ShopOrderDeliveryOrderStatusTab.jsx';
import ShopOndTimeslotManagerTab from '../components/ShopOndTimeslotManagerTab.jsx';
import ShopOrderDeliveryFiltersTab from '../components/ShopOrderDeliveryFiltersTab.jsx';
import ShopPickupPointsTab from '../components/ShopPickupPointsTab.jsx';
import ShopPushNotificationsTab from '../components/ShopPushNotificationsTab.jsx';
import ShopAbcItemOverridesTab from '../components/ShopAbcItemOverridesTab.jsx';
import ShopAdditionalDefinitionsTab from '../components/ShopAdditionalDefinitionsTab.jsx';
import ShopCustomersTab from '../components/ShopCustomersTab.jsx';
import ShopImageTab from '../components/ShopImageTab.jsx';
import ShopLicensedModulesTab from '../components/ShopLicensedModulesTab.jsx';
import ShopDrawerContentCheckTab from '../components/ShopDrawerContentCheckTab.jsx';

const REGIONS_PATH = '/api/erp/1.0/Regions';
const LOCATIONS_PATH = '/api/erp/1.0/Locations';
const SHOPS_PATH = '/api/erp/1.0/Shops';
const CURRENCIES_PATH = '/api/erp/1.0/Currencies';
const KEYBOARD_LAYOUTS_PATH = '/api/erp/1.0/KeyboardLayouts2';
// Fetched purely to gate "New shop" creation: a Shop must eventually get at
// least one Shop Type and one Shop Owner assigned (in the "Shop types" tab),
// but that tab can only assign an EXISTING one — it can't create the very
// first Shop Type/Owner in the whole system without an already-saved Shop to
// attach it to (see ShopTypesOwnersTab.jsx). So if either global list is
// completely empty, block "Create shop" up front rather than letting the
// user create a Shop that can never be assigned one.
const SHOP_TYPES_PATH = '/api/erp/1.0/ShopTypes';
const SHOP_OWNERS_PATH = '/api/erp/1.0/ShopOwners';

const ROUNDING_OPTIONS = [['1', '1 — Mathematical'], ['2', '2 — Round Up'], ['3', '3 — Round Down']];
const VAT_FREE_OPTIONS = [['1', '1 — Use Default'], ['2', '2 — Yes'], ['3', '3 — No']];
// Same option sets RegionStep.jsx's wizard form already uses for these two
// enums — Kumo's own reference doc types them as a bare `double` with no
// enum annotation (unlike RoundingMethod's documented enum(1,2,3)), so these
// mappings were worked out once for that form and are reused verbatim here
// rather than re-guessed.
const DATE_FORMAT_OPTIONS = [['1', 'ddMMyyyy'], ['2', 'MMddyyyy'], ['3', 'yyyyMMdd']];
const TIME_FORMAT_OPTIONS = [['1', '24 hours'], ['2', 'AM/PM']];
const DISPLAY_CURRENCY_OPTIONS = [['1', '1 — Leading'], ['2', '2 — Trailing']];
// The `Regions` "Currency overrides" fields this app auto-fills from a
// selected Currency (RegionStep.jsx's own DEFAULT_OVERRIDES) — kept as one
// list so RegionPanel's auto-fill and "differs from currency default"
// highlight logic can loop over them instead of repeating each field name.
const CURRENCY_OVERRIDE_FIELDS = ['RoundFactor', 'NumDecimals', 'OptionalDecimals', 'DecimalSeparator', 'ThousandSeparator', 'LocalCurrencySymbol', 'DisplayCurrencySymbol'];

function num(v) { return (v === '' || v === undefined || v === null) ? undefined : Number(v); }
function str(v) { return (v === '' || v === undefined || v === null) ? undefined : v; }

// Snapshot of a Currency's own values, in the same shape/format as the
// override form fields (all strings, matching how <input>/<select> values
// are stored) — used both to auto-fill the override fields when a Currency
// is picked, and afterwards to detect whether the user has since diverged
// any of them from that currency's own default (RegionPanel's highlight).
function currencyOverrideSnapshot(currency) {
  if (!currency) return null;
  return {
    RoundFactor: currency.RoundFactor != null ? String(currency.RoundFactor) : '',
    NumDecimals: currency.Decimals != null ? String(currency.Decimals) : '',
    OptionalDecimals: currency.OptionalDecimals != null ? String(currency.OptionalDecimals) : '',
    DecimalSeparator: currency.DecimalSeparator ?? '',
    ThousandSeparator: currency.ThousandSeparator ?? '',
    LocalCurrencySymbol: currency.CurrencySymbol ?? '',
    DisplayCurrencySymbol: currency.DisplayCurrencySymbol === 1 ? '1' : (currency.DisplayCurrencySymbol === 2 ? '2' : ''),
    // Not itself in CURRENCY_OVERRIDE_FIELDS (RoundingMethod lives with the
    // Region's other rounding fields, not inside the visual "Currency
    // overrides" box) but still worth auto-filling/highlighting the same way
    // — same reasoning RegionStep.jsx's own useEffect already applies.
    RoundingMethod: (currency.RoundingMethod != null && [1, 2, 3].includes(currency.RoundingMethod)) ? String(currency.RoundingMethod) : null,
  };
}

// A browsable AND now-editable view of how every Region, Location, and Shop
// in this tcPOS deployment nests together. Originally a read-only page (see
// the git history / README for that version); per explicit instruction it's
// now interactive too, but deliberately narrower than the wizard's Lounges
// step: right-clicking a Region offers "New sub-region here" / "New location
// here", right-clicking a Location offers "New shop here", and left-clicking
// any existing Region/Location/Shop opens the same side panel pre-filled
// with its current details, editable, with a Save button. What this page
// does NOT do — per explicit instruction ("for now only create tcPOS
// version") — is the ownership-aware Lounge flow LoungesStep.jsx/
// loungeActions.js's createLounge() runs: no forced Company name, no NGCP
// ownership-ledger entry (ngcpUpsertLounge), no Medusa sync. It only ever
// writes the raw Region/Location/Shop record straight to tcPOS via
// createKumoEntity/updateKumoEntity — exactly the "the fields are stored in
// tcPOS, only a reference is stored at NGCP level" boundary this app already
// draws for reference data (see ngcpGetArchived/ngcpSetArchived — NGCP-side
// bookkeeping about a tcPOS record, never a copy of its business fields).
//
// The three levels chain through two plain FKs, not a single combined
// entity: `Locations.RegionId` -> `Regions.Id`, `Shops.LocationId` ->
// `Locations.Id`. Regions can additionally nest under each other via
// `OwnerRegionId` — this page folds that in too, so a Location shows up
// under whichever Region/sub-region it actually belongs to.
//
// Loads all three lists once, then everything below (grouping, the tree,
// the side panel's dropdowns) is pure client-side computation — no per-node
// fetch. After a create/edit, only the three lists are refreshed/patched in
// place, not a full page reload.
//
// Collapsible at every level that actually has children (Region and
// Location — Shop is always a leaf); collapse state is a *collapsed* set,
// not an expanded one, so the default renders fully expanded. A Location
// with zero Shops (or a Region with zero Locations/sub-regions) renders no
// children at all and no chevron — same as a real folder tree.
//
// Selecting a row (click anywhere on it except the ▾/▸ chevron) opens the
// side panel in view/edit mode for that record — replacing the old purely-
// decorative selection highlight from the read-only version. The chevron
// still only ever toggles expand/collapse (it stops the click from bubbling
// up to the row's onClick), same separation as before.
function countryLabel(countryReference, code) {
  if (code === null || code === undefined || code === '') return null;
  const match = countryReference.find((c) => String(Number(c.NumericCode)) === String(code));
  return match ? match.Name : null;
}

// Same approach as RegionsManagerPage.jsx's own groupByParent — a Region
// whose OwnerRegionId isn't in the currently visible set (archived-and-
// hidden, or genuinely absent) becomes a root itself rather than silently
// disappearing from the tree.
function groupRegionsByParent(regions) {
  const ids = new Set(regions.map((r) => r.Id));
  const byParent = new Map();
  for (const r of regions) {
    const parent = r.OwnerRegionId != null && ids.has(r.OwnerRegionId) ? r.OwnerRegionId : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(r);
  }
  for (const list of byParent.values()) list.sort((a, b) => String(a.Code).localeCompare(String(b.Code)));
  return byParent;
}

function groupBy(items, key) {
  const map = new Map();
  for (const it of items) {
    const k = it[key];
    if (k === null || k === undefined) continue;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  }
  for (const list of map.values()) list.sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? '')));
  return map;
}

// Every key (region-<id> / location-<id>) that actually has children to
// toggle — used by "Collapse all" (there's nothing to expand-all compute:
// that's just clearing the collapsed set).
function collectExpandableKeys(byParent, locationsByRegion, roots, unassignedLocations, shopsByLocation) {
  const keys = [];
  function visitRegion(region) {
    const locations = locationsByRegion.get(region.Id) || [];
    const children = byParent.get(region.Id) || [];
    if (locations.length > 0 || children.length > 0) keys.push(`region-${region.Id}`);
    children.forEach(visitRegion);
  }
  roots.forEach(visitRegion);
  const allLocations = [...locationsByRegion.values()].flat().concat(unassignedLocations);
  for (const l of allLocations) {
    if ((shopsByLocation.get(l.Id) || []).length > 0) keys.push(`location-${l.Id}`);
  }
  return keys;
}

function Chevron({ expanded, hasChildren, onClick }) {
  // stopPropagation so clicking the chevron only ever toggles expand/collapse
  // — it never also fires the row's own onClick (open the side panel).
  return (
    <span className="chevron" onClick={hasChildren ? (e) => { e.stopPropagation(); onClick(); } : undefined}>
      {hasChildren ? (expanded ? '▾' : '▸') : ''}
    </span>
  );
}

function ShopRow({ shop, depth, selectedKey, onSelect }) {
  const key = `shop-${shop.Id}`;
  return (
    <div
      className={`tree-row${selectedKey === key ? ' selected' : ''}`}
      style={{ paddingLeft: depth * 18 + 8, cursor: 'pointer' }}
      onClick={() => onSelect('shop', shop.Id)}
    >
      <Chevron expanded={false} hasChildren={false} onClick={() => {}} />
      <span className="pill">Shop</span>
      <span className="tree-code">{shop.Code}</span>
      <span className="tree-desc">{shop.Description}</span>
      {shop.IsOpen === false ? <span className="pill archived">closed</span> : <span className="pill">open</span>}
    </div>
  );
}

function LocationNode({ location, shopsByLocation, depth, collapsed, onToggle, selectedKey, onSelect, onContextMenu }) {
  const shops = shopsByLocation.get(location.Id) || [];
  const hasChildren = shops.length > 0;
  const key = `location-${location.Id}`;
  const isExpanded = hasChildren && !collapsed.has(key);
  return (
    <>
      <div
        className={`tree-row${selectedKey === key ? ' selected' : ''}`}
        style={{ paddingLeft: depth * 18 + 8, cursor: 'pointer' }}
        onClick={() => onSelect('location', location.Id)}
        onContextMenu={(e) => { e.preventDefault(); onContextMenu('location', location.Id, e.clientX, e.clientY); }}
      >
        <Chevron expanded={isExpanded} hasChildren={hasChildren} onClick={() => onToggle(key)} />
        <span className="pill">Location</span>
        <span className="tree-code">{location.Code}</span>
        <span className="tree-desc">{location.Description}</span>
        <span className="hint" style={{ margin: 0 }}>{shops.length} shop{shops.length === 1 ? '' : 's'}</span>
      </div>
      {isExpanded && shops.map((s) => (
        <ShopRow key={s.Id} shop={s} depth={depth + 1} selectedKey={selectedKey} onSelect={onSelect} />
      ))}
    </>
  );
}

function RegionNode({ region, byParent, locationsByRegion, shopsByLocation, depth, archivedIds, countryReference, collapsed, onToggle, selectedKey, onSelect, onContextMenu }) {
  const children = byParent.get(region.Id) || [];
  const locations = locationsByRegion.get(region.Id) || [];
  const hasChildren = children.length > 0 || locations.length > 0;
  const key = `region-${region.Id}`;
  const isExpanded = hasChildren && !collapsed.has(key);
  const isArchived = archivedIds.has(region.Id);
  // Only a top-level (no OwnerRegionId) Region carries its own Country code
  // directly — a sub-region (state/province) inherits it from the parent,
  // same convention RegionStep.jsx/RegionsManagerPage.jsx already use.
  const country = region.OwnerRegionId == null ? countryLabel(countryReference, region.Country) : null;
  return (
    <>
      <div
        className={`tree-row${isArchived ? ' archived' : ''}${selectedKey === key ? ' selected' : ''}`}
        style={{ paddingLeft: depth * 18 + 8, cursor: 'pointer' }}
        onClick={() => onSelect('region', region.Id)}
        onContextMenu={(e) => { e.preventDefault(); onContextMenu('region', region.Id, e.clientX, e.clientY); }}
      >
        <Chevron expanded={isExpanded} hasChildren={hasChildren} onClick={() => onToggle(key)} />
        <span className="pill">Region</span>
        <span className="tree-code">{region.Code}</span>
        <span className="tree-desc">{region.Description}{country ? ` (${country})` : ''}</span>
        {isArchived && <span className="pill archived">archived</span>}
      </div>
      {isExpanded && locations.map((l) => (
        <LocationNode
          key={l.Id}
          location={l}
          shopsByLocation={shopsByLocation}
          depth={depth + 1}
          collapsed={collapsed}
          onToggle={onToggle}
          selectedKey={selectedKey}
          onSelect={onSelect}
          onContextMenu={onContextMenu}
        />
      ))}
      {isExpanded && children.map((c) => (
        <RegionNode
          key={c.Id}
          region={c}
          byParent={byParent}
          locationsByRegion={locationsByRegion}
          shopsByLocation={shopsByLocation}
          depth={depth + 1}
          archivedIds={archivedIds}
          countryReference={countryReference}
          collapsed={collapsed}
          onToggle={onToggle}
          selectedKey={selectedKey}
          onSelect={onSelect}
          onContextMenu={onContextMenu}
        />
      ))}
    </>
  );
}

function ContextMenu({ menu, onPick, onClose }) {
  if (!menu) return null;
  const items = menu.type === 'region'
    ? [
        { key: 'sub-region', label: '+ New sub-region here', type: 'region' },
        { key: 'location', label: '+ New location here', type: 'location' },
      ]
    : [
        { key: 'shop', label: '+ New shop here', type: 'shop' },
      ];
  return (
    <>
      <div className="context-menu-overlay" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div className="context-menu" style={{ top: menu.y, left: menu.x }}>
        {items.map((it) => (
          <div key={it.key} className="context-menu-item" onClick={() => onPick(it.type, menu.id)}>{it.label}</div>
        ))}
      </div>
    </>
  );
}

// --- Side panel: three field-sets (Region/Location/Shop), each usable in
// both 'create' (opened from a right-click, pre-filled with the parent
// context) and 'view' (opened by left-clicking an existing row, editable,
// with a Save button) mode. Each is keyed by DetailPanel below on the
// panel's identity, so React remounts it fresh (and its local form state
// resets) every time the user opens a different node or switches which
// parent they're creating under — no separate effect needed to sync state.
// Every region this one could legally be reassigned under: everyone else,
// minus itself (no self-parenting) and minus its own descendants (picking a
// descendant as the new parent would create a cycle the tree can't render).
// Top-level regions (no OwnerRegionId at all) are unaffected by this — they
// simply have no ancestor chain to walk.
function regionParentOptions(regions, regionOptions, selfId) {
  if (selfId == null) return regionOptions;
  const excluded = new Set([selfId]);
  let frontier = [selfId];
  while (frontier.length) {
    const children = regions.filter((r) => frontier.includes(r.OwnerRegionId)).map((r) => r.Id);
    const fresh = children.filter((id) => !excluded.has(id));
    fresh.forEach((id) => excluded.add(id));
    frontier = fresh;
  }
  return regionOptions.filter(([v]) => !excluded.has(Number(v)));
}

function RegionPanel({ panel, regions, regionOptions, countryOptions, currencies, currencyOptions, keyboardLayoutOptions, onClose, onCreateRegion, onSaveRegion }) {
  const isCreate = panel.mode === 'create';
  const existing = isCreate ? null : regions.find((r) => r.Id === panel.id);
  const parentId = isCreate ? panel.ownerRegionId : (existing ? existing.OwnerRegionId : null);
  const parentOptions = useMemo(
    () => regionParentOptions(regions, regionOptions, existing ? existing.Id : null),
    [regions, regionOptions, existing]
  );
  const [form, setForm] = useState(() => ({
    Code: existing?.Code ?? '',
    Description: existing?.Description ?? '',
    OwnerRegionId: parentId != null ? String(parentId) : '',
    Country: existing?.Country != null ? String(existing.Country) : '',
    Timezone: existing?.Timezone ?? '',
    DateFormat: existing?.DateFormat != null ? String(existing.DateFormat) : '',
    DateSeparator: existing?.DateSeparator ?? '.',
    TimeFormat: existing?.TimeFormat != null ? String(existing.TimeFormat) : '',
    TimeSeparator: existing?.TimeSeparator ?? ':',
    Keyboardlayout2Id: existing?.Keyboardlayout2Id != null ? String(existing.Keyboardlayout2Id) : '',
    RoundingMethod: existing?.RoundingMethod != null ? String(existing.RoundingMethod) : '1',
    PayRoundingMethod: existing?.PayRoundingMethod != null ? String(existing.PayRoundingMethod) : '1',
    PayDiffArticleVatMode: existing?.PayDiffArticleVatMode != null ? String(existing.PayDiffArticleVatMode) : '1',
    CurrencyId: existing?.CurrencyId != null ? String(existing.CurrencyId) : '',
    RoundFactor: existing?.RoundFactor != null ? String(existing.RoundFactor) : '',
    NumDecimals: existing?.NumDecimals != null ? String(existing.NumDecimals) : '',
    OptionalDecimals: existing?.OptionalDecimals != null ? String(existing.OptionalDecimals) : '',
    DecimalSeparator: existing?.DecimalSeparator ?? '',
    ThousandSeparator: existing?.ThousandSeparator ?? '',
    LocalCurrencySymbol: existing?.LocalCurrencySymbol ?? '',
    DisplayCurrencySymbol: existing?.DisplayCurrencySymbol != null ? String(existing.DisplayCurrencySymbol) : '',
    CurrencyRatioNumerator: existing?.CurrencyRatioNumerator != null ? String(existing.CurrencyRatioNumerator) : '',
    CurrencyRatioDenumerator: existing?.CurrencyRatioDenumerator != null ? String(existing.CurrencyRatioDenumerator) : '',
  }));
  const [status, setStatus] = useState({ text: '', cls: '' });
  // The currently-selected Currency's own values, in the same shape as the
  // override fields — set on mount (from the region's existing CurrencyId,
  // purely so "differs from default" highlighting has something to compare
  // against) and replaced every time the Currency dropdown changes (which is
  // also when the override fields themselves get auto-filled from it).
  const [currencySnapshot, setCurrencySnapshot] = useState(
    () => currencyOverrideSnapshot(currencies.find((c) => c.Id === existing?.CurrencyId))
  );
  // A Currency the user just picked from the dropdown while one or more
  // override fields were already diverged — held here rather than applied
  // immediately, so the switch (which would auto-fill over those diverged
  // values) can be confirmed first. Null when there's nothing pending; the
  // <select> itself stays showing the *current* CurrencyId the whole time,
  // same "don't touch the real state until confirmed" shape as the inline
  // delete-confirmation buttons elsewhere in this app.
  const [pendingCurrencyId, setPendingCurrencyId] = useState(null);
  // True while "Reset changes" has been clicked and is waiting on its own
  // inline confirm/cancel, same pattern as pendingCurrencyId above.
  const [resetConfirmPending, setResetConfirmPending] = useState(false);

  if (!isCreate && !existing) {
    return <p className="placeholder">This region is no longer in the loaded list — click Refresh and try again.</p>;
  }

  // True when this override field's current value no longer matches the
  // selected Currency's own value for it — i.e. this Region has genuinely
  // diverged from the currency default rather than just inheriting it.
  function isOverridden(field) {
    if (!currencySnapshot) return false;
    const def = currencySnapshot[field];
    if (def === null || def === undefined) return false;
    return String(form[field] ?? '') !== String(def);
  }
  function overrideCls(field) { return isOverridden(field) ? ' field-overridden' : ''; }
  function anyOverridden() { return CURRENCY_OVERRIDE_FIELDS.some((field) => isOverridden(field)); }

  // Actually performs the Currency switch: records its Id AND auto-fills
  // every "Currency overrides" field (+ RoundingMethod) from its current
  // values — same fields, same source values, RegionStep.jsx's own wizard
  // step already auto-fills from a selected Currency this same way.
  // Re-picking a different Currency re-fills from scratch (overwriting
  // anything typed); picking "None" leaves the override fields as they are
  // (there's no Currency left to inherit from) but does clear the highlight,
  // since there's no longer a default to have diverged from.
  function applyCurrencyChange(newId) {
    const currency = currencies.find((c) => String(c.Id) === newId);
    const snap = currencyOverrideSnapshot(currency);
    setCurrencySnapshot(snap);
    setResetConfirmPending(false);
    setForm((f) => ({
      ...f,
      CurrencyId: newId,
      ...(snap ? {
        RoundFactor: snap.RoundFactor,
        NumDecimals: snap.NumDecimals,
        OptionalDecimals: snap.OptionalDecimals,
        DecimalSeparator: snap.DecimalSeparator,
        ThousandSeparator: snap.ThousandSeparator,
        LocalCurrencySymbol: snap.LocalCurrencySymbol,
        DisplayCurrencySymbol: snap.DisplayCurrencySymbol,
        RoundingMethod: snap.RoundingMethod ?? f.RoundingMethod,
      } : {}),
    }));
    setPendingCurrencyId(null);
  }

  // The <select>'s onChange: picking "None" never overwrites any override
  // field (there's nothing to auto-fill from), so it applies straight away.
  // Picking an actual Currency while nothing is diverged is equally safe to
  // apply immediately. Only when there's something to actually lose — a real
  // Currency picked while one or more override fields are diverged from the
  // *current* Currency — does this hold off and ask for confirmation first.
  function handleCurrencySelect(newId) {
    if (newId === form.CurrencyId) return;
    if (newId !== '' && anyOverridden()) {
      setPendingCurrencyId(newId);
    } else {
      applyCurrencyChange(newId);
    }
  }
  function confirmCurrencyChange() { applyCurrencyChange(pendingCurrencyId); }
  function cancelCurrencyChange() { setPendingCurrencyId(null); }

  // "Reset changes": snaps every override field straight back to the
  // currently-selected Currency's own values, discarding whatever divergence
  // prompted the amber highlight — also behind its own inline confirm/cancel.
  function handleResetOverrides() {
    if (!currencySnapshot) { setResetConfirmPending(false); return; }
    setForm((f) => ({
      ...f,
      RoundFactor: currencySnapshot.RoundFactor,
      NumDecimals: currencySnapshot.NumDecimals,
      OptionalDecimals: currencySnapshot.OptionalDecimals,
      DecimalSeparator: currencySnapshot.DecimalSeparator,
      ThousandSeparator: currencySnapshot.ThousandSeparator,
      LocalCurrencySymbol: currencySnapshot.LocalCurrencySymbol,
      DisplayCurrencySymbol: currencySnapshot.DisplayCurrencySymbol,
    }));
    setResetConfirmPending(false);
  }

  async function handleSubmit() {
    if (!form.Code || !form.Description) { setStatus({ text: 'Code and Description are required.', cls: 'err' }); return; }
    setStatus({ text: isCreate ? 'Creating…' : 'Saving…', cls: '' });
    const ownerRegionId = form.OwnerRegionId === '' ? null : Number(form.OwnerRegionId);
    const result = isCreate ? await onCreateRegion(form, ownerRegionId) : await onSaveRegion(existing, form);
    if (!result.ok) { setStatus({ text: `✘ ${result.error}`, cls: 'err' }); return; }
    setStatus({ text: isCreate ? '' : '✔ Saved', cls: 'ok' });
  }

  return (
    <div className="detail-panel">
      <h3>
        <span><span className="pill" style={{ marginRight: 6 }}>Region</span>{isCreate ? 'New sub-region' : `Editing ${existing.Code} — Id ${existing.Id}`}</span>
        <button className="btn muted tiny" onClick={onClose}>Close</button>
      </h3>
      <div className="row">
        <div>
          <label>Code</label>
          <input type="text" maxLength={20} placeholder="BAV" value={form.Code} onChange={(e) => setForm((f) => ({ ...f, Code: e.target.value }))} />
        </div>
        <div>
          <label>Description</label>
          <input type="text" maxLength={40} placeholder="Bavaria" value={form.Description} onChange={(e) => setForm((f) => ({ ...f, Description: e.target.value }))} />
        </div>
        <div>
          <label className="opt">Country</label>
          <select value={form.Country} onChange={(e) => setForm((f) => ({ ...f, Country: e.target.value }))}>
            <option value="">None</option>
            {countryOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Belongs to region</label>
          <select value={form.OwnerRegionId} onChange={(e) => setForm((f) => ({ ...f, OwnerRegionId: e.target.value }))}>
            <option value="">— top level, no parent —</option>
            {parentOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <p className="hint" style={{ marginTop: 22 }}>
            {isCreate
              ? 'Pre-filled from the region you right-clicked; change it here if needed.'
              : "Reassigning moves this region (and everything under it) to a new parent."}
          </p>
        </div>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Date format</label>
          <select value={form.DateFormat} onChange={(e) => setForm((f) => ({ ...f, DateFormat: e.target.value }))}>
            <option value="">Default</option>
            {DATE_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div><label className="opt">Date separator</label><input type="text" maxLength={1} value={form.DateSeparator} onChange={(e) => setForm((f) => ({ ...f, DateSeparator: e.target.value }))} /></div>
        <div>
          <label className="opt">Time format</label>
          <select value={form.TimeFormat} onChange={(e) => setForm((f) => ({ ...f, TimeFormat: e.target.value }))}>
            <option value="">Default</option>
            {TIME_FORMAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div><label className="opt">Time separator</label><input type="text" maxLength={1} value={form.TimeSeparator} onChange={(e) => setForm((f) => ({ ...f, TimeSeparator: e.target.value }))} /></div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Time zone</label>
          <select value={form.Timezone} onChange={(e) => setForm((f) => ({ ...f, Timezone: e.target.value }))}>
            <option value="">Current operating system time zone</option>
            {TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <div className={overrideCls('RoundingMethod')}>
          <label>Rounding method</label>
          <select value={form.RoundingMethod} onChange={(e) => setForm((f) => ({ ...f, RoundingMethod: e.target.value }))}>
            {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label>Payment rounding</label>
          <select value={form.PayRoundingMethod} onChange={(e) => setForm((f) => ({ ...f, PayRoundingMethod: e.target.value }))}>
            {ROUNDING_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label>VAT Free Article</label>
          <select value={form.PayDiffArticleVatMode} onChange={(e) => setForm((f) => ({ ...f, PayDiffArticleVatMode: e.target.value }))}>
            {VAT_FREE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>

      <div style={{ marginTop: 16 }}>
        <div>
          <label className="opt">Region currency</label>
          <select value={form.CurrencyId} onChange={(e) => handleCurrencySelect(e.target.value)}>
            <option value="">None</option>
            {currencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        {pendingCurrencyId !== null && (
          <p className="desc field-overridden-note" style={{ margin: '8px 0' }}>
            Switching currency will overwrite the override field(s) you've changed from the current
            currency's values. Switch anyway?
            {' '}
            <button className="btn danger tiny" onClick={confirmCurrencyChange}>Switch and overwrite</button>
            {' '}
            <button className="btn muted tiny" onClick={cancelCurrencyChange}>Cancel</button>
          </p>
        )}
        <details className="advanced" open style={{ marginTop: 10 }}>
          <summary>Currency overrides</summary>
          <p className="desc" style={{ margin: '10px 0 6px' }}>
            Auto-filled from the selected currency above; fields highlighted{' '}
            <span className="field-overridden-note">amber</span> have been edited away from that
            currency's own value. Editable regardless — a region is allowed to diverge from its
            currency's defaults.
            {anyOverridden() && !resetConfirmPending && (
              <>
                {' '}
                <button className="btn muted tiny" onClick={() => setResetConfirmPending(true)}>Reset changes</button>
              </>
            )}
            {resetConfirmPending && (
              <>
                {' '}Discard the changed field(s) and restore the currency's own values?
                {' '}
                <button className="btn danger tiny" onClick={handleResetOverrides}>Confirm reset</button>
                {' '}
                <button className="btn muted tiny" onClick={() => setResetConfirmPending(false)}>Cancel</button>
              </>
            )}
          </p>
          <div className="row">
            <div className={overrideCls('RoundFactor')}>
              <label className="opt">Round factor</label>
              <input type="number" step="0.01" value={form.RoundFactor} onChange={(e) => setForm((f) => ({ ...f, RoundFactor: e.target.value }))} />
            </div>
            <div className={overrideCls('NumDecimals')}>
              <label className="opt">Decimal digits</label>
              <input type="number" value={form.NumDecimals} onChange={(e) => setForm((f) => ({ ...f, NumDecimals: e.target.value }))} />
            </div>
            <div className={overrideCls('OptionalDecimals')}>
              <label className="opt">Optional decimals</label>
              <input type="number" value={form.OptionalDecimals} onChange={(e) => setForm((f) => ({ ...f, OptionalDecimals: e.target.value }))} />
            </div>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <div className={overrideCls('DecimalSeparator')}>
              <label className="opt">Decimal symbol</label>
              <input type="text" maxLength={1} value={form.DecimalSeparator} onChange={(e) => setForm((f) => ({ ...f, DecimalSeparator: e.target.value }))} />
            </div>
            <div className={overrideCls('ThousandSeparator')}>
              <label className="opt">Digit grouping symbol</label>
              <input type="text" maxLength={1} value={form.ThousandSeparator} onChange={(e) => setForm((f) => ({ ...f, ThousandSeparator: e.target.value }))} />
            </div>
            <div className={overrideCls('LocalCurrencySymbol')}>
              <label className="opt">Currency symbol</label>
              <input type="text" maxLength={10} value={form.LocalCurrencySymbol} onChange={(e) => setForm((f) => ({ ...f, LocalCurrencySymbol: e.target.value }))} />
            </div>
            <div className={overrideCls('DisplayCurrencySymbol')}>
              <label className="opt">Display currency</label>
              <select value={form.DisplayCurrencySymbol} onChange={(e) => setForm((f) => ({ ...f, DisplayCurrencySymbol: e.target.value }))}>
                <option value="">None</option>
                {DISPLAY_CURRENCY_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <div>
              <label className="opt">Main currency ratio</label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="number" value={form.CurrencyRatioNumerator} onChange={(e) => setForm((f) => ({ ...f, CurrencyRatioNumerator: e.target.value }))} />
                <span>/</span>
                <input type="number" value={form.CurrencyRatioDenumerator} onChange={(e) => setForm((f) => ({ ...f, CurrencyRatioDenumerator: e.target.value }))} />
              </div>
            </div>
          </div>
        </details>
      </div>

      <details className="advanced" style={{ marginTop: 12 }}>
        <summary>Advanced (rarely needed): keyboard layout</summary>
        <div className="row">
          <div>
            <label className="opt">Keyboard layout</label>
            <select value={form.Keyboardlayout2Id} onChange={(e) => setForm((f) => ({ ...f, Keyboardlayout2Id: e.target.value }))}>
              <option value="">None</option>
              {keyboardLayoutOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
      </details>

      <div className="btn-row">
        <button className="btn tiny" onClick={handleSubmit}>{isCreate ? 'Create sub-region' : 'Save'}</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}

function LocationPanel({ panel, locations, regionOptions, onClose, onCreateLocation, onSaveLocation }) {
  const isCreate = panel.mode === 'create';
  const existing = isCreate ? null : locations.find((l) => l.Id === panel.id);
  const [form, setForm] = useState(() => ({
    Code: existing?.Code ?? '',
    Description: existing?.Description ?? '',
    RegionId: existing ? String(existing.RegionId ?? '') : String(panel.regionId ?? ''),
  }));
  const [status, setStatus] = useState({ text: '', cls: '' });

  if (!isCreate && !existing) {
    return <p className="placeholder">This location is no longer in the loaded list — click Refresh and try again.</p>;
  }

  async function handleSubmit() {
    if (!form.Code || !form.Description || !form.RegionId) { setStatus({ text: 'Code, Description, and Region are required.', cls: 'err' }); return; }
    setStatus({ text: isCreate ? 'Creating…' : 'Saving…', cls: '' });
    const result = isCreate ? await onCreateLocation(form, panel.regionId) : await onSaveLocation(existing, form);
    if (!result.ok) { setStatus({ text: `✘ ${result.error}`, cls: 'err' }); return; }
    setStatus({ text: isCreate ? '' : '✔ Saved', cls: 'ok' });
  }

  return (
    <div className="detail-panel">
      <h3>
        <span><span className="pill" style={{ marginRight: 6 }}>Location</span>{isCreate ? 'New location' : `Editing ${existing.Code} — Id ${existing.Id}`}</span>
        <button className="btn muted tiny" onClick={onClose}>Close</button>
      </h3>
      <div className="row">
        <div>
          <label>Code</label>
          <input type="text" maxLength={20} placeholder="ZH-01" value={form.Code} onChange={(e) => setForm((f) => ({ ...f, Code: e.target.value }))} />
        </div>
        <div>
          <label>Description</label>
          <input type="text" maxLength={40} placeholder="Zurich Lounge" value={form.Description} onChange={(e) => setForm((f) => ({ ...f, Description: e.target.value }))} />
        </div>
        <div>
          <label>Region</label>
          <select value={form.RegionId} onChange={(e) => setForm((f) => ({ ...f, RegionId: e.target.value }))}>
            <option value="">— select —</option>
            {regionOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      </div>
      <div className="btn-row">
        <button className="btn tiny" onClick={handleSubmit}>{isCreate ? 'Create location' : 'Save'}</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}

function ShopPanel({ panel, shops, shopTypes, shopOwners, languageOptions, locationOptions, proxyCall, wondCall, onClose, onCreateShop, onSaveShop }) {
  const isCreate = panel.mode === 'create';
  const existing = isCreate ? null : shops.find((s) => s.Id === panel.id);
  const canCreateShop = (shopTypes || []).length > 0 && (shopOwners || []).length > 0;
  const [form, setForm] = useState(() => ({
    Code: existing?.Code ?? '',
    Description: existing?.Description ?? '',
    LocationId: existing ? String(existing.LocationId ?? '') : String(panel.locationId ?? ''),
    IsOpen: existing ? existing.IsOpen !== false : true,
    CompanyName: existing?.CompanyName ?? '',
    TvaNumber: existing?.TvaNumber ?? '',
    Address: existing?.Address ?? '',
    City: existing?.City ?? '',
    ZipCode: existing?.ZipCode ?? '',
    Country: existing?.Country ?? '',
    CountryIsoCode: existing?.CountryIsoCode ?? '',
    PhoneNumber: existing?.PhoneNumber ?? '',
    Iban: existing?.Iban ?? '',
    // "Main definitions" fields confirmed 1:1 against a screenshot of the
    // real Admin screen — see ShopsManagerPage.jsx's BLANK_FORM/
    // ShopMainDefinitionsExtraFields for the full rationale (same fields,
    // shared component, kept in sync between both Shop panels per this
    // project's own convention).
    Notes1: existing?.Notes1 ?? '',
    Notes2: existing?.Notes2 ?? '',
    PrimaryClosingType: existing?.PrimaryClosingType != null ? String(existing.PrimaryClosingType) : '0',
    SecondaryClosingType: existing?.SecondaryClosingType != null ? String(existing.SecondaryClosingType) : '0',
    AllowNoNetworkClosings: existing?.AllowNoNetworkClosings != null ? String(existing.AllowNoNetworkClosings) : '0',
    OperatorClosingsPeriod: existing?.OperatorClosingsPeriod != null ? String(existing.OperatorClosingsPeriod) : '0',
    EndOfDayHour: hoursOffsetToClock(existing?.EndOfDayOffset),
    // CORRECTION 2026-08-31: was `Lang1Hash`/`Lang2Hash` (capital H) — casing mismatch against Kumo's
    // actual documented field names `Lang1hash`/`Lang2hash` (lowercase h); see the same fix and full
    // explanation in ShopsManagerPage.jsx (formFromRow / BLANK_FORM).
    Lang1hash: existing?.Lang1hash != null ? String(existing.Lang1hash) : '',
    Lang2hash: existing?.Lang2hash != null ? String(existing.Lang2hash) : '',
  }));
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [activeTab, setActiveTab] = useState('main');

  if (!isCreate && !existing) {
    return <p className="placeholder">This shop is no longer in the loaded list — click Refresh and try again.</p>;
  }

  async function handleSubmit() {
    if (!form.Code || !form.Description || !form.LocationId) { setStatus({ text: 'Code, Description, and Location are required.', cls: 'err' }); return; }
    if (isCreate && !canCreateShop) {
      setStatus({ text: 'At least one Shop Type and one Shop Owner must exist before a Shop can be created — see "Manage Shop Types" / "Manage Shop Owners".', cls: 'err' });
      return;
    }
    setStatus({ text: isCreate ? 'Creating…' : 'Saving…', cls: '' });
    const result = isCreate ? await onCreateShop(form, panel.locationId) : await onSaveShop(existing, form);
    if (!result.ok) { setStatus({ text: `✘ ${result.error}`, cls: 'err' }); return; }
    setStatus({ text: isCreate ? '' : '✔ Saved', cls: 'ok' });
  }

  return (
    <div className="detail-panel">
      <h3>
        <span><span className="pill" style={{ marginRight: 6 }}>Shop</span>{isCreate ? 'New shop' : `Editing ${existing.Code} — Id ${existing.Id}`}</span>
        <button className="btn muted tiny" onClick={onClose}>Close</button>
      </h3>
      <div className="tab-strip">
        <button type="button" className={activeTab === 'main' ? 'active' : ''} onClick={() => setActiveTab('main')}>Main definitions</button>
        <button type="button" className={activeTab === 'shoptypes' ? 'active' : ''} onClick={() => setActiveTab('shoptypes')}>Shop types</button>
        <button type="button" className={activeTab === 'scheduled' ? 'active' : ''} onClick={() => setActiveTab('scheduled')}>Scheduled conversions</button>
        <button type="button" className={activeTab === 'permanent' ? 'active' : ''} onClick={() => setActiveTab('permanent')}>Permanent conversions</button>
        <button type="button" className={activeTab === 'drawercounts' ? 'active' : ''} onClick={() => setActiveTab('drawercounts')}>Drawer counts and services</button>
        <button type="button" className={activeTab === 'parameters' ? 'active' : ''} onClick={() => setActiveTab('parameters')}>Parameters</button>
        <button type="button" className={activeTab === 'p2pparameters' ? 'active' : ''} onClick={() => setActiveTab('p2pparameters')}>P2P Parameters</button>
        <button type="button" className={activeTab === 'additionalparameters' ? 'active' : ''} onClick={() => setActiveTab('additionalparameters')}>Additional parameters</button>
        <button type="button" className={activeTab === 'pricelevelfallback' ? 'active' : ''} onClick={() => setActiveTab('pricelevelfallback')}>Pricelevel fallback chain</button>
        <button type="button" className={activeTab === 'address' ? 'active' : ''} onClick={() => setActiveTab('address')}>Address</button>
        <button type="button" className={activeTab === 'orderdeliverydeposit' ? 'active' : ''} onClick={() => setActiveTab('orderdeliverydeposit')}>Order Delivery Deposit</button>
        <button type="button" className={activeTab === 'orderanddelivery' ? 'active' : ''} onClick={() => setActiveTab('orderanddelivery')}>Order and delivery</button>
        <button type="button" className={activeTab === 'orderdeliveryorderstatus' ? 'active' : ''} onClick={() => setActiveTab('orderdeliveryorderstatus')}>Order and Delivery Order Status</button>
        <button type="button" className={activeTab === 'ondtimeslotmanager' ? 'active' : ''} onClick={() => setActiveTab('ondtimeslotmanager')}>OND Order Statuses Timeslot Manager</button>
        <button type="button" className={activeTab === 'orderdeliveryfilters' ? 'active' : ''} onClick={() => setActiveTab('orderdeliveryfilters')}>Order And Delivery Filters</button>
        <button type="button" className={activeTab === 'pickuppoints' ? 'active' : ''} onClick={() => setActiveTab('pickuppoints')}>Pickup Points</button>
        <button type="button" className={activeTab === 'pushnotifications' ? 'active' : ''} onClick={() => setActiveTab('pushnotifications')}>Push Notifications</button>
        <button type="button" className={activeTab === 'abcitemoverrides' ? 'active' : ''} onClick={() => setActiveTab('abcitemoverrides')}>Abc items overrides</button>
        <button type="button" className={activeTab === 'additionaldefinitions' ? 'active' : ''} onClick={() => setActiveTab('additionaldefinitions')}>Additional definitions</button>
        <button type="button" className={activeTab === 'customers' ? 'active' : ''} onClick={() => setActiveTab('customers')}>Customers</button>
        <button type="button" className={activeTab === 'image' ? 'active' : ''} onClick={() => setActiveTab('image')}>Image</button>
        <button type="button" className={activeTab === 'licensedmodules' ? 'active' : ''} onClick={() => setActiveTab('licensedmodules')}>Licensed modules</button>
        <button type="button" className={activeTab === 'drawercontentcheck' ? 'active' : ''} onClick={() => setActiveTab('drawercontentcheck')}>Drawer content check</button>
      </div>
      {isCreate && !canCreateShop && (
        <p className="desc" style={{ color: '#b00020' }}>
          At least one <strong>Shop Type</strong> and one <strong>Shop Owner</strong> must exist before a Shop
          can be created — see <a href="#/manage/shop-types">Manage Shop Types</a> /{' '}
          <a href="#/manage/shop-owners">Manage Shop Owners</a> to add one, then come back here.
        </p>
      )}
      {activeTab === 'main' ? (
        <>
          <div className="row">
            <div>
              <label>Code</label>
              <input type="text" maxLength={20} placeholder="ZH-01" value={form.Code} onChange={(e) => setForm((f) => ({ ...f, Code: e.target.value }))} />
            </div>
            <div>
              <label>Description</label>
              <input type="text" maxLength={40} placeholder="Zurich Lounge" value={form.Description} onChange={(e) => setForm((f) => ({ ...f, Description: e.target.value }))} />
            </div>
            <div>
              <label>Location</label>
              <select value={form.LocationId} onChange={(e) => setForm((f) => ({ ...f, LocationId: e.target.value }))}>
                <option value="">— select —</option>
                {locationOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          <label className="checkbox-line">
            <input type="checkbox" checked={form.IsOpen} onChange={(e) => setForm((f) => ({ ...f, IsOpen: e.target.checked }))} />
            <span>Open (unticked = closed — every till reports this Shop as shut)</span>
          </label>
          <ShopMainDefinitionsExtraFields
            form={form}
            setField={(key, value) => setForm((f) => ({ ...f, [key]: value }))}
            languageOptions={languageOptions}
          />
          <p className="desc" style={{ marginTop: 12 }}>
            Optional fiscal/contact identity — none of this is required by tcPOS itself; this tab only
            creates the raw tcPOS Shop record (no NGCP ownership-ledger entry — that's still the wizard's
            Lounges step).
          </p>
          <div className="row">
            <div><label className="opt">Company name</label><input type="text" maxLength={100} value={form.CompanyName} onChange={(e) => setForm((f) => ({ ...f, CompanyName: e.target.value }))} /></div>
            <div><label className="opt">VAT / fiscal number</label><input type="text" maxLength={20} value={form.TvaNumber} onChange={(e) => setForm((f) => ({ ...f, TvaNumber: e.target.value }))} /></div>
            <div><label className="opt">IBAN</label><input type="text" maxLength={34} value={form.Iban} onChange={(e) => setForm((f) => ({ ...f, Iban: e.target.value }))} /></div>
          </div>
          <div className="row">
            <div><label className="opt">Address</label><input type="text" maxLength={100} value={form.Address} onChange={(e) => setForm((f) => ({ ...f, Address: e.target.value }))} /></div>
            <div><label className="opt">City</label><input type="text" maxLength={40} value={form.City} onChange={(e) => setForm((f) => ({ ...f, City: e.target.value }))} /></div>
            <div><label className="opt">Zip code</label><input type="text" maxLength={10} value={form.ZipCode} onChange={(e) => setForm((f) => ({ ...f, ZipCode: e.target.value }))} /></div>
          </div>
          <div className="row">
            <div><label className="opt">Country (free text)</label><input type="text" maxLength={40} value={form.Country} onChange={(e) => setForm((f) => ({ ...f, Country: e.target.value }))} /></div>
            <div><label className="opt">Country ISO code</label><input type="text" maxLength={2} value={form.CountryIsoCode} onChange={(e) => setForm((f) => ({ ...f, CountryIsoCode: e.target.value.toUpperCase() }))} /></div>
            <div><label className="opt">Phone</label><input type="text" maxLength={32} value={form.PhoneNumber} onChange={(e) => setForm((f) => ({ ...f, PhoneNumber: e.target.value }))} /></div>
          </div>
        </>
      ) : activeTab === 'shoptypes' ? (
        <ShopTypesOwnersTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'scheduled' ? (
        <ShopScheduledConversionsTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'permanent' ? (
        <ShopPermanentConversionsTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'drawercounts' ? (
        <ShopDrawerCountsTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'parameters' ? (
        <ShopParametersTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'p2pparameters' ? (
        <ShopP2pParametersTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'additionalparameters' ? (
        <ShopAdditionalParametersTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'pricelevelfallback' ? (
        <ShopPricelevelFallbackChainTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'address' ? (
        <ShopAddressTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'orderdeliverydeposit' ? (
        <ShopOrderDeliveryDepositTab shopId={existing ? existing.Id : null} shopCode={existing ? existing.Code : null} wondCall={wondCall} />
      ) : activeTab === 'orderanddelivery' ? (
        <ShopOrderAndDeliveryTab shopId={existing ? existing.Id : null} shopCode={existing ? existing.Code : null} wondCall={wondCall} />
      ) : activeTab === 'orderdeliveryorderstatus' ? (
        <ShopOrderDeliveryOrderStatusTab shopId={existing ? existing.Id : null} />
      ) : activeTab === 'ondtimeslotmanager' ? (
        <ShopOndTimeslotManagerTab shopId={existing ? existing.Id : null} />
      ) : activeTab === 'orderdeliveryfilters' ? (
        <ShopOrderDeliveryFiltersTab shopId={existing ? existing.Id : null} />
      ) : activeTab === 'pickuppoints' ? (
        <ShopPickupPointsTab shopId={existing ? existing.Id : null} />
      ) : activeTab === 'pushnotifications' ? (
        <ShopPushNotificationsTab shopId={existing ? existing.Id : null} />
      ) : activeTab === 'abcitemoverrides' ? (
        <ShopAbcItemOverridesTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'additionaldefinitions' ? (
        <ShopAdditionalDefinitionsTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'customers' ? (
        <ShopCustomersTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'image' ? (
        <ShopImageTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : activeTab === 'licensedmodules' ? (
        <ShopLicensedModulesTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      ) : (
        <ShopDrawerContentCheckTab proxyCall={proxyCall} shopId={existing ? existing.Id : null} />
      )}
      <div className="btn-row">
        <button className="btn tiny" onClick={handleSubmit} disabled={isCreate && !canCreateShop}>{isCreate ? 'Create shop' : 'Save'}</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}

function DetailPanel({ panel, regions, locations, shops, shopTypes, shopOwners, languageOptions, countryOptions, currencies, currencyOptions, keyboardLayoutOptions, regionOptions, locationOptions, proxyCall, wondCall, onClose, actions }) {
  if (!panel) {
    return (
      <p className="placeholder">
        Click a region, location, or shop to view or edit it. Right-click a region for "new sub-region" /
        "new location"; right-click a location for "new shop".
      </p>
    );
  }
  const panelKey = panel.mode === 'view'
    ? `view-${panel.type}-${panel.id}`
    : `create-${panel.type}-${panel.ownerRegionId ?? ''}-${panel.regionId ?? ''}-${panel.locationId ?? ''}`;
  if (panel.type === 'region') {
    return (
      <RegionPanel
        key={panelKey}
        panel={panel}
        regions={regions}
        regionOptions={regionOptions}
        countryOptions={countryOptions}
        currencies={currencies}
        currencyOptions={currencyOptions}
        keyboardLayoutOptions={keyboardLayoutOptions}
        onClose={onClose}
        onCreateRegion={actions.createRegion}
        onSaveRegion={actions.saveRegion}
      />
    );
  }
  if (panel.type === 'location') {
    return (
      <LocationPanel
        key={panelKey}
        panel={panel}
        locations={locations}
        regionOptions={regionOptions}
        onClose={onClose}
        onCreateLocation={actions.createLocation}
        onSaveLocation={actions.saveLocation}
      />
    );
  }
  return (
    <ShopPanel
      key={panelKey}
      panel={panel}
      shops={shops}
      shopTypes={shopTypes}
      shopOwners={shopOwners}
      languageOptions={languageOptions}
      locationOptions={locationOptions}
      proxyCall={proxyCall}
      wondCall={wondCall}
      onClose={onClose}
      onCreateShop={actions.createShop}
      onSaveShop={actions.saveShop}
    />
  );
}

export default function HierarchyPage({ proxyCall, kumoSignedIn, wondCall }) {
  const [regions, setRegions] = useState(null);
  const [locations, setLocations] = useState([]);
  const [shops, setShops] = useState([]);
  // Fetched purely so the Region panel's "Region currency" picker has
  // something to offer, and so picking one can auto-fill the Currency
  // overrides fields from its actual values (see currencyOverrideSnapshot).
  const [currencies, setCurrencies] = useState([]);
  // Fetched purely so the Region panel's "Keyboard layout" picker (tucked
  // into Advanced) can show tcPOS's own named layouts instead of a bare
  // numeric Id — same real Kumo entity (`KeyboardLayouts2`, Code+Description)
  // the `Keyboardlayout2Id` FK on Regions points at, even though the Kumo
  // reference doc doesn't itself annotate that field as an FK.
  const [keyboardLayouts, setKeyboardLayouts] = useState([]);
  // Global Shop Types / Shop Owners lists — fetched purely to gate "New shop"
  // creation (see the constants above): if either is completely empty, a new
  // Shop could never be assigned one, so creation is blocked up front.
  const [shopTypes, setShopTypes] = useState([]);
  const [shopOwners, setShopOwners] = useState([]);
  const [archivedRegionIds, setArchivedRegionIds] = useState(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  const [actionStatus, setActionStatus] = useState({ text: '', cls: '' });
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [panel, setPanel] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);

  // Loaded independently of Kumo sign-in — this table lives entirely in
  // this app's own backend, never Kumo.
  const [countryReference, setCountryReference] = useState([]);
  useEffect(() => {
    ngcpListCountryReference().then((result) => { if (Array.isArray(result)) setCountryReference(result); });
  }, []);
  const countryOptions = useMemo(
    () => countryReference
      .filter((c) => !c.Archived)
      .map((c) => [String(Number(c.NumericCode)), `${Number(c.NumericCode)} — ${c.Name}`])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [countryReference]
  );

  // Backs the Shop "Main definitions" tab's "Language 1"/"Language 2"
  // dropdowns — same NGCP-local list ShopsManagerPage.jsx uses (see
  // api.js/SystemParametersPage.jsx: no Languages entity in the Kumo API at
  // all), loaded independently of Kumo sign-in same as countryReference above.
  const [languages, setLanguages] = useState([]);
  useEffect(() => {
    ngcpListLanguages().then((result) => setLanguages(Array.isArray(result) ? result : []));
  }, []);
  const languageOptions = useMemo(
    () => languages
      .filter((l) => l.kumoLanguageId != null)
      .map((l) => [String(l.kumoLanguageId), displayLanguageName(l.name)])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [languages]
  );

  async function loadArchived() {
    const result = await ngcpGetArchived();
    setArchivedRegionIds(new Set(result?.regions || []));
  }

  async function loadAll() {
    if (!kumoSignedIn) { setRegions(null); return; }
    setListStatus({ text: 'Loading Regions, Locations, and Shops…', cls: '' });
    const [rRes, lRes, sRes, cRes, kRes, stRes, soRes] = await Promise.all([
      fetchKumoEntities(proxyCall, REGIONS_PATH),
      fetchKumoEntities(proxyCall, LOCATIONS_PATH),
      fetchKumoEntities(proxyCall, SHOPS_PATH),
      fetchKumoEntities(proxyCall, CURRENCIES_PATH),
      fetchKumoEntities(proxyCall, KEYBOARD_LAYOUTS_PATH),
      fetchKumoEntities(proxyCall, SHOP_TYPES_PATH),
      fetchKumoEntities(proxyCall, SHOP_OWNERS_PATH),
    ]);
    setRegions(rRes.ok && Array.isArray(rRes.data) ? rRes.data : []);
    setLocations(lRes.ok && Array.isArray(lRes.data) ? lRes.data : []);
    setShops(sRes.ok && Array.isArray(sRes.data) ? sRes.data : []);
    setCurrencies(cRes.ok && Array.isArray(cRes.data) ? cRes.data : []);
    setKeyboardLayouts(kRes.ok && Array.isArray(kRes.data) ? kRes.data : []);
    setShopTypes(stRes.ok && Array.isArray(stRes.data) ? stRes.data : []);
    setShopOwners(soRes.ok && Array.isArray(soRes.data) ? soRes.data : []);
    if (!rRes.ok || !lRes.ok || !sRes.ok || !cRes.ok || !kRes.ok) {
      setListStatus({ text: 'Could not load one or more of Regions/Locations/Shops/Currencies/Keyboard layouts — see Activity log.', cls: 'err' });
    } else {
      setListStatus({ text: '', cls: '' });
    }
  }

  useEffect(() => {
    loadArchived();
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  function toggle(key) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  // Left-click on a row: open (or, if already open on this exact row, close)
  // the side panel in view mode — same toggle-on-reclick convention every
  // other manager page's list/detail split already uses.
  function openView(type, id) {
    setContextMenu(null);
    setPanel((prev) => (prev && prev.mode === 'view' && prev.type === type && prev.id === id ? null : { mode: 'view', type, id }));
  }

  function openCreate(type, parentId) {
    setContextMenu(null);
    if (type === 'region') setPanel({ mode: 'create', type: 'region', ownerRegionId: parentId });
    else if (type === 'location') setPanel({ mode: 'create', type: 'location', regionId: parentId });
    else setPanel({ mode: 'create', type: 'shop', locationId: parentId });
  }

  function handleContextMenu(type, id, x, y) {
    setContextMenu({ type, id, x, y });
  }

  // --- Create/Save actions — plain tcPOS CRUD only, no NGCP ownership
  // ledger writes (see the module comment above). ------------------------
  async function createRegion(form, ownerRegionId) {
    const body = {
      Code: form.Code,
      Description: form.Description,
      OwnerRegionId: ownerRegionId,
      RoundingMethod: Number(form.RoundingMethod),
      PayRoundingMethod: Number(form.PayRoundingMethod),
      PayDiffArticleVatMode: Number(form.PayDiffArticleVatMode),
    };
    if (form.Country !== '') body.Country = Number(form.Country);
    if (form.CurrencyId !== '') body.CurrencyId = Number(form.CurrencyId);
    if (form.Timezone !== '') body.Timezone = form.Timezone;
    const df = num(form.DateFormat); if (df !== undefined) body.DateFormat = df;
    const ds = str(form.DateSeparator); if (ds !== undefined) body.DateSeparator = ds;
    const tf = num(form.TimeFormat); if (tf !== undefined) body.TimeFormat = tf;
    const ts = str(form.TimeSeparator); if (ts !== undefined) body.TimeSeparator = ts;
    const kb = num(form.Keyboardlayout2Id); if (kb !== undefined) body.Keyboardlayout2Id = kb;
    const rf = num(form.RoundFactor); if (rf !== undefined) body.RoundFactor = rf;
    const ndc = num(form.NumDecimals); if (ndc !== undefined) body.NumDecimals = ndc;
    const odc = num(form.OptionalDecimals); if (odc !== undefined) body.OptionalDecimals = odc;
    const dsep = str(form.DecimalSeparator); if (dsep !== undefined) body.DecimalSeparator = dsep;
    const tsep = str(form.ThousandSeparator); if (tsep !== undefined) body.ThousandSeparator = tsep;
    const lcs = str(form.LocalCurrencySymbol); if (lcs !== undefined) body.LocalCurrencySymbol = lcs;
    const dcs = num(form.DisplayCurrencySymbol); if (dcs !== undefined) body.DisplayCurrencySymbol = dcs;
    const crn = num(form.CurrencyRatioNumerator); if (crn !== undefined) body.CurrencyRatioNumerator = crn;
    const crd = num(form.CurrencyRatioDenumerator); if (crd !== undefined) body.CurrencyRatioDenumerator = crd;
    const result = await createKumoEntity(proxyCall, REGIONS_PATH, body);
    if (!result.ok) {
      return { ok: false, error: isDuplicateKeyViolation(result) ? `A Region with Code "${form.Code}" already exists.` : `${result.status}: ${describeError(result.data)}` };
    }
    // Merge the submitted body over whatever Kumo's own POST response
    // echoes back, rather than trusting the response verbatim: a real tcPOS
    // server's create response isn't guaranteed to echo every submitted
    // field (OwnerRegionId in particular), and groupRegionsByParent needs a
    // correctly-typed OwnerRegionId right away to place this region in the
    // tree — otherwise it renders as a root until the next full reload
    // re-fetches the authoritative record from the API.
    setRegions((prev) => [...(prev || []), { ...result.data, ...body }]);
    setActionStatus({ text: `✔ Sub-region "${form.Code}" created — Id ${result.data.Id}.`, cls: 'ok' });
    setPanel({ mode: 'view', type: 'region', id: result.data.Id });
    return { ok: true };
  }

  async function saveRegion(row, form) {
    // Unlike createRegion (where an unset field can just be omitted from the
    // POST body), Save explicitly sends `null` for a blanked field — the
    // same pattern the existing Country handling already used — since
    // updateKumoEntity's GET-then-merge-then-PUT would otherwise leave a
    // previously-set value untouched forever once it's in the record.
    const body = {
      Code: form.Code,
      Description: form.Description,
      OwnerRegionId: form.OwnerRegionId === '' ? null : Number(form.OwnerRegionId),
      Country: form.Country === '' ? null : Number(form.Country),
      RoundingMethod: Number(form.RoundingMethod),
      PayRoundingMethod: Number(form.PayRoundingMethod),
      PayDiffArticleVatMode: Number(form.PayDiffArticleVatMode),
      CurrencyId: form.CurrencyId === '' ? null : Number(form.CurrencyId),
      Timezone: form.Timezone === '' ? null : form.Timezone,
      DateFormat: form.DateFormat === '' ? null : Number(form.DateFormat),
      DateSeparator: form.DateSeparator === '' ? null : form.DateSeparator,
      TimeFormat: form.TimeFormat === '' ? null : Number(form.TimeFormat),
      TimeSeparator: form.TimeSeparator === '' ? null : form.TimeSeparator,
      Keyboardlayout2Id: form.Keyboardlayout2Id === '' ? null : Number(form.Keyboardlayout2Id),
      RoundFactor: form.RoundFactor === '' ? null : Number(form.RoundFactor),
      NumDecimals: form.NumDecimals === '' ? null : Number(form.NumDecimals),
      OptionalDecimals: form.OptionalDecimals === '' ? null : Number(form.OptionalDecimals),
      DecimalSeparator: form.DecimalSeparator === '' ? null : form.DecimalSeparator,
      ThousandSeparator: form.ThousandSeparator === '' ? null : form.ThousandSeparator,
      LocalCurrencySymbol: form.LocalCurrencySymbol === '' ? null : form.LocalCurrencySymbol,
      DisplayCurrencySymbol: form.DisplayCurrencySymbol === '' ? null : Number(form.DisplayCurrencySymbol),
      CurrencyRatioNumerator: form.CurrencyRatioNumerator === '' ? null : Number(form.CurrencyRatioNumerator),
      CurrencyRatioDenumerator: form.CurrencyRatioDenumerator === '' ? null : Number(form.CurrencyRatioDenumerator),
    };
    const result = await updateKumoEntity(proxyCall, REGIONS_PATH, row.Id, body);
    if (!result.ok) return { ok: false, error: `${result.status}: ${describeError(result.data)}` };
    setRegions((prev) => prev.map((r) => (r.Id === row.Id ? { ...r, ...body } : r)));
    return { ok: true };
  }

  async function createLocation(form, regionId) {
    const regionIdNum = Number(form.RegionId ?? regionId);
    if (!Number.isFinite(regionIdNum)) return { ok: false, error: 'Pick a Region.' };
    const body = { Code: form.Code, Description: form.Description, RegionId: regionIdNum };
    const result = await createKumoEntity(proxyCall, LOCATIONS_PATH, body);
    if (!result.ok) {
      return { ok: false, error: isDuplicateKeyViolation(result) ? `A Location with Code "${form.Code}" already exists.` : `${result.status}: ${describeError(result.data)}` };
    }
    // Same reasoning as createRegion above: merge the submitted body (a
    // correctly-typed RegionId) over the raw POST response so this Location
    // groups under the right Region immediately, without needing a reload.
    setLocations((prev) => [...prev, { ...result.data, ...body }]);
    setActionStatus({ text: `✔ Location "${form.Code}" created — Id ${result.data.Id}.`, cls: 'ok' });
    setPanel({ mode: 'view', type: 'location', id: result.data.Id });
    return { ok: true };
  }

  async function saveLocation(row, form) {
    const regionIdNum = Number(form.RegionId);
    if (!Number.isFinite(regionIdNum)) return { ok: false, error: 'Pick a Region.' };
    const body = { Code: form.Code, Description: form.Description, RegionId: regionIdNum };
    const result = await updateKumoEntity(proxyCall, LOCATIONS_PATH, row.Id, body);
    if (!result.ok) return { ok: false, error: `${result.status}: ${describeError(result.data)}` };
    setLocations((prev) => prev.map((l) => (l.Id === row.Id ? { ...l, ...body } : l)));
    return { ok: true };
  }

  // Same live-confirmed race this app already hit and fixed once
  // (loungeActions.js's createLounge): a Location's POST response Id can be
  // provisional, and a Shop create against it can 400 on fk_shops_locations
  // even though the Location genuinely exists. If that happens here, look
  // the Location up by Code (a plain GET, not a guess) and retry with
  // whatever Id that confirms, with a short backoff as a second safety net.
  async function createShop(form, locationId) {
    const locIdNum = Number(form.LocationId ?? locationId);
    if (!Number.isFinite(locIdNum)) return { ok: false, error: 'Pick a Location.' };
    const body = {
      ...SHOP_FIXED_DEFAULTS,
      Code: form.Code,
      Description: form.Description,
      LocationId: locIdNum,
      IsOpen: !!form.IsOpen,
      CompanyName: form.CompanyName || undefined,
      TvaNumber: form.TvaNumber || undefined,
      Address: form.Address || undefined,
      City: form.City || undefined,
      ZipCode: form.ZipCode || undefined,
      Country: form.Country || undefined,
      CountryIsoCode: (form.CountryIsoCode || '').toUpperCase() || undefined,
      PhoneNumber: form.PhoneNumber || undefined,
      Iban: form.Iban || undefined,
      // Overrides SHOP_FIXED_DEFAULTS' own 0s for these same fields with
      // whatever the "Main definitions" fields were actually set to — see
      // ShopsManagerPage.jsx's handleCreate for the identical mapping.
      Notes1: form.Notes1 || undefined,
      Notes2: form.Notes2 || undefined,
      PrimaryClosingType: Number(form.PrimaryClosingType) || 0,
      SecondaryClosingType: Number(form.SecondaryClosingType) || 0,
      AllowNoNetworkClosings: Number(form.AllowNoNetworkClosings) || 0,
      OperatorClosingsPeriod: Number(form.OperatorClosingsPeriod) || 0,
      EndOfDayOffset: clockToHoursOffset(form.EndOfDayHour),
      Lang1hash: form.Lang1hash === '' ? undefined : Number(form.Lang1hash),
      Lang2hash: form.Lang2hash === '' ? undefined : Number(form.Lang2hash),
    };
    let result = await createKumoEntity(proxyCall, SHOPS_PATH, body);
    let finalLocationId = locIdNum;
    if (!result.ok && isLocationFkNotYetVisible(result)) {
      const locRecord = locations.find((l) => l.Id === locIdNum);
      if (locRecord) {
        const { location: confirmed } = await findLocationByCode(proxyCall, locRecord.Code);
        if (confirmed && confirmed.Id !== locIdNum) {
          finalLocationId = confirmed.Id;
          result = await createKumoEntity(proxyCall, SHOPS_PATH, { ...body, LocationId: confirmed.Id });
        }
      }
      const retryDelaysMs = [300, 700, 1500];
      for (let attempt = 0; !result.ok && isLocationFkNotYetVisible(result) && attempt < retryDelaysMs.length; attempt++) {
        await sleep(retryDelaysMs[attempt]);
        result = await createKumoEntity(proxyCall, SHOPS_PATH, { ...body, LocationId: finalLocationId });
      }
    }
    if (!result.ok) {
      return { ok: false, error: isDuplicateKeyViolation(result) ? `A Shop with Code "${form.Code}" already exists.` : `${result.status}: ${describeError(result.data)}` };
    }
    // Same reasoning as createRegion/createLocation above: merge the
    // submitted (and, if the FK race retried, corrected) body over the raw
    // POST response so this Shop groups under the right Location
    // immediately, without needing a reload.
    setShops((prev) => [...prev, { ...result.data, ...body, LocationId: finalLocationId }]);
    setActionStatus({ text: `✔ Shop "${form.Code}" created — Id ${result.data.Id}.`, cls: 'ok' });
    setPanel({ mode: 'view', type: 'shop', id: result.data.Id });
    return { ok: true };
  }

  async function saveShop(row, form) {
    const locationIdNum = Number(form.LocationId);
    if (!Number.isFinite(locationIdNum)) return { ok: false, error: 'Pick a Location.' };
    const body = {
      Code: form.Code,
      Description: form.Description,
      LocationId: locationIdNum,
      IsOpen: !!form.IsOpen,
      CompanyName: form.CompanyName || null,
      TvaNumber: form.TvaNumber || null,
      Address: form.Address || null,
      City: form.City || null,
      ZipCode: form.ZipCode || null,
      Country: form.Country || null,
      CountryIsoCode: form.CountryIsoCode || null,
      PhoneNumber: form.PhoneNumber || null,
      Iban: form.Iban || null,
      Notes1: form.Notes1 || null,
      Notes2: form.Notes2 || null,
      PrimaryClosingType: Number(form.PrimaryClosingType) || 0,
      SecondaryClosingType: Number(form.SecondaryClosingType) || 0,
      AllowNoNetworkClosings: Number(form.AllowNoNetworkClosings) || 0,
      OperatorClosingsPeriod: Number(form.OperatorClosingsPeriod) || 0,
      EndOfDayOffset: clockToHoursOffset(form.EndOfDayHour),
      Lang1hash: form.Lang1hash === '' ? null : Number(form.Lang1hash),
      Lang2hash: form.Lang2hash === '' ? null : Number(form.Lang2hash),
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, row.Id, body);
    if (!result.ok) return { ok: false, error: `${result.status}: ${describeError(result.data)}` };
    setShops((prev) => prev.map((s) => (s.Id === row.Id ? { ...s, ...body } : s)));
    return { ok: true };
  }

  const actions = { createRegion, saveRegion, createLocation, saveLocation, createShop, saveShop };

  const visibleRegions = useMemo(
    () => (regions || []).filter((r) => showArchived || !archivedRegionIds.has(r.Id)),
    [regions, showArchived, archivedRegionIds]
  );
  const byParent = useMemo(() => groupRegionsByParent(visibleRegions), [visibleRegions]);
  const roots = byParent.get(null) || [];
  const locationsByRegion = useMemo(() => groupBy(locations, 'RegionId'), [locations]);
  const shopsByLocation = useMemo(() => groupBy(shops, 'LocationId'), [shops]);

  const visibleRegionIds = useMemo(() => new Set(visibleRegions.map((r) => r.Id)), [visibleRegions]);
  const unassignedLocations = useMemo(
    () => locations.filter((l) => l.RegionId == null || !visibleRegionIds.has(l.RegionId)),
    [locations, visibleRegionIds]
  );
  const locationIds = useMemo(() => new Set(locations.map((l) => l.Id)), [locations]);
  const unassignedShops = useMemo(
    () => shops.filter((s) => s.LocationId == null || !locationIds.has(s.LocationId)),
    [shops, locationIds]
  );

  const expandableKeys = useMemo(
    () => collectExpandableKeys(byParent, locationsByRegion, roots, unassignedLocations, shopsByLocation),
    [byParent, locationsByRegion, roots, unassignedLocations, shopsByLocation]
  );

  const regionOptions = useMemo(
    () => (regions || []).slice().sort((a, b) => String(a.Code).localeCompare(String(b.Code))).map((r) => [String(r.Id), `${r.Code} — ${r.Description}`]),
    [regions]
  );
  const locationOptions = useMemo(
    () => locations.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((l) => [String(l.Id), `${l.Code} — ${l.Description}`]),
    [locations]
  );
  const currencyOptions = useMemo(
    () => currencies.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((c) => [String(c.Id), `${c.Code} — ${c.Description}`]),
    [currencies]
  );
  const keyboardLayoutOptions = useMemo(
    () => keyboardLayouts.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((k) => [String(k.Id), k.Description ? `${k.Code} — ${k.Description}` : k.Code]),
    [keyboardLayouts]
  );

  // Highlight the row a "view" panel is showing, or — while a "create" panel
  // is open — the parent row it's being created under, so it's obvious at a
  // glance which node the open panel belongs to.
  const selectedKey = (() => {
    if (!panel) return null;
    if (panel.mode === 'view') return `${panel.type}-${panel.id}`;
    if (panel.type === 'region') return panel.ownerRegionId != null ? `region-${panel.ownerRegionId}` : null;
    if (panel.type === 'location') return panel.regionId != null ? `region-${panel.regionId}` : null;
    return panel.locationId != null ? `location-${panel.locationId}` : null;
  })();

  return (
    <div className="card">
      <h2>Region ▸ Location ▸ Shop — hierarchy</h2>
      <p className="desc">
        How every Region, Location, and Shop in your tcPOS deployment nests together — Regions (and
        their sub-regions, via <code>OwnerRegionId</code>) at the top, each Region's Locations
        underneath it, and each Location's Shops underneath that. Right-click a Region to add a
        sub-region or a location under it; right-click a Location to add a shop under it. Click any
        row to view or edit its details in the panel on the right. This tab only creates/edits the raw
        tcPOS record — no NGCP ownership-ledger entry, no Medusa sync (that's still the wizard's
        Lounges step); the fields themselves live in tcPOS, NGCP only keeps its own bookkeeping
        references (e.g. archived-region state) about them.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to view the hierarchy.</p>
      ) : (
        <>
          <div className="btn-row" style={{ marginTop: 4 }}>
            <button className="btn secondary" onClick={loadAll}>Refresh</button>
            <button className="btn secondary" onClick={() => setCollapsed(new Set())}>Expand all</button>
            <button className="btn secondary" onClick={() => setCollapsed(new Set(expandableKeys))}>Collapse all</button>
            <label className="checkbox-line" style={{ marginTop: 0 }}>
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              <span>Show archived regions</span>
            </label>
            <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
          </div>
          <p className="hint">
            {visibleRegions.length} region{visibleRegions.length === 1 ? '' : 's'}, {locations.length} location{locations.length === 1 ? '' : 's'}, {shops.length} shop{shops.length === 1 ? '' : 's'}.
            Click a row to view/edit it; click a Region/Location's ▾/▸ to collapse/expand it; right-click a Region or Location to add a child.
          </p>
          {actionStatus.text && <p className={`status-line ${actionStatus.cls}`} style={{ margin: '4px 0 0' }}>{actionStatus.text}</p>}

          <div className="split-layout">
            <div className="split-list">
              <div className="tree-view">
                {regions === null ? null : roots.length === 0 && unassignedLocations.length === 0 && unassignedShops.length === 0 ? (
                  <p className="desc" style={{ margin: 6 }}>
                    No regions{showArchived ? '' : ' (or all are archived — tick "Show archived regions" above)'}, and no
                    unassigned locations or shops either.
                  </p>
                ) : (
                  <>
                    {roots.map((r) => (
                      <RegionNode
                        key={r.Id}
                        region={r}
                        byParent={byParent}
                        locationsByRegion={locationsByRegion}
                        shopsByLocation={shopsByLocation}
                        depth={0}
                        archivedIds={archivedRegionIds}
                        countryReference={countryReference}
                        collapsed={collapsed}
                        onToggle={toggle}
                        selectedKey={selectedKey}
                        onSelect={openView}
                        onContextMenu={handleContextMenu}
                      />
                    ))}
                    {unassignedLocations.length > 0 && (
                      <>
                        <div className="tree-row" style={{ paddingLeft: 8, fontStyle: 'italic', cursor: 'default' }}>
                          Locations with no visible Region above ({unassignedLocations.length}) — its Region may be
                          archived (tick "Show archived regions") or genuinely absent:
                        </div>
                        {unassignedLocations.map((l) => (
                          <LocationNode
                            key={l.Id}
                            location={l}
                            shopsByLocation={shopsByLocation}
                            depth={1}
                            collapsed={collapsed}
                            onToggle={toggle}
                            selectedKey={selectedKey}
                            onSelect={openView}
                            onContextMenu={handleContextMenu}
                          />
                        ))}
                      </>
                    )}
                    {unassignedShops.length > 0 && (
                      <>
                        <div className="tree-row" style={{ paddingLeft: 8, fontStyle: 'italic', cursor: 'default' }}>
                          Shops with no matching Location at all ({unassignedShops.length}):
                        </div>
                        {unassignedShops.map((s) => (
                          <ShopRow key={s.Id} shop={s} depth={1} selectedKey={selectedKey} onSelect={openView} />
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="split-detail">
              <DetailPanel
                panel={panel}
                regions={regions || []}
                locations={locations}
                shops={shops}
                shopTypes={shopTypes}
                shopOwners={shopOwners}
                languageOptions={languageOptions}
                countryOptions={countryOptions}
                currencies={currencies}
                currencyOptions={currencyOptions}
                keyboardLayoutOptions={keyboardLayoutOptions}
                regionOptions={regionOptions}
                locationOptions={locationOptions}
                proxyCall={proxyCall}
                wondCall={wondCall}
                onClose={() => setPanel(null)}
                actions={actions}
              />
            </div>
          </div>

          <ContextMenu
            menu={contextMenu}
            onClose={() => setContextMenu(null)}
            onPick={(type, id) => openCreate(type, id)}
          />
        </>
      )}
    </div>
  );
}
