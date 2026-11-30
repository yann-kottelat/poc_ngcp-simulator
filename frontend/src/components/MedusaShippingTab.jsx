import { useEffect, useMemo, useState } from 'react';

// "Manage Shipping" top-level page (2026-08-24, per explicit instruction: "Create a tab to manage the
// Shipping options and shipping profiles in Medusa"; moved out of Basic Medusa Configuration's own
// "Shipping" sub-tab into its own top-level "Generic"-section route the same day, per the follow-up
// instruction "Move the 'Shipping' tab in the main 'Generic' tab. Make it full screen." — see
// AppRoot.jsx's ROUTES/FULL_WIDTH_ROUTES; also repositioned right after Manage Locations and flagged
// `completed: true` there, twenty-first follow-up). Rendered directly by AppRoot.jsx (no more
// MedusaConfigPage.jsx wrapper/tab-strip), so it wraps itself in its own `.card` + `<h2>`, same as every
// other top-level page.
//
// 2026-08-24 (twentieth/twenty-first follow-up, explicit instructions: "Please only create the shipping
// option type in that tab" then "in this screen, replace the Shipping option by the shipping type" /
// "Add a shipping type section and remove the shipping option section") — this page used to ALSO host a
// flat, store-wide table of every individual Shipping Option (across every Stock Location/Service Zone)
// with its own create/edit/delete. That's gone now: individual Shipping/Return Options are edited only
// per-Location, in LocationsManagerPage.jsx's own Service Zone editor ("Manage Locations") — this page
// is for the two STORE-WIDE, shared resources every option references: Shipping Profiles (their own
// top-level Medusa resource) and Shipping Option Types (the categorization Medusa options are tagged
// with — "Standard", "Express", etc.). Both get the same list + create + rename + delete treatment. The
// per-Profile/per-Type "Options using it" counts still need to see every option across every Location to
// compute, so the Stock Location tree is still fetched and flattened for that — just no longer rendered
// as its own editable table.
//
// Per this codebase's own established convention (every *ManagerPage.jsx/*.Tab.jsx here is
// self-contained rather than importing shared business logic from another page), the small set of
// Medusa Shipping Option Type helpers this tab needs are duplicated here rather than imported from
// LocationsManagerPage.jsx — same functions, verified the same way (see that file's own module comments
// for the full @medusajs/medusa v2.19.0 source citations backing each one).

// Every Stock Location's fulfillment tree, trimmed to just the ids needed to COUNT how many Shipping
// Options use each Shipping Profile / Shipping Option Type — this page no longer edits individual
// options itself (see the module comment above), so unlike LocationsManagerPage.jsx's own
// STOCK_LOCATIONS_QUERY this doesn't need prices, rules, or provider/type-label fields.
const STOCK_LOCATIONS_QUERY = '/admin/stock-locations?limit=1000&fields=id,fulfillment_sets.service_zones.shipping_options.id,fulfillment_sets.service_zones.shipping_options.shipping_profile_id,fulfillment_sets.service_zones.shipping_options.shipping_option_type_id';

function slugifyTypeCode(label) {
  return String(label || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-+|-+$)/g, '') || 'standard';
}
// Creates a real, standalone `shipping_option_type` — 2026-08-24 (sixteenth follow-up, "the create
// Shipping option is based on the screenshot" — a "Create Shipping Option Type" panel with exactly
// Label/Code/Description(Optional) fields, matching Medusa's own admin dashboard's create-type modal).
// See LocationsManagerPage.jsx's copy of this same function for the full @medusajs/medusa v2.19.0
// `AdminCreateShippingOptionType` zod-schema citation backing the field list. `updateShippingOptionType`/
// `deleteShippingOptionType` below are new (twenty-first follow-up, this page's own first-class
// Shipping Option Types section) — verified against the same package's
// `api/admin/shipping-option-types/[id]/route.js`: `POST` (rename/re-describe, runs
// `updateShippingOptionTypesWorkflow`) and `DELETE` (runs `deleteShippingOptionTypesWorkflow`), both
// `@since 2.10.0`, same shape as the Shipping Profile CRUD calls already on this page.
async function createShippingOptionType(medusaCallCtx, { label, code, description }) {
  return medusaCallCtx('POST', '/admin/shipping-option-types', {
    label,
    code,
    ...(description ? { description } : {}),
  });
}
async function updateShippingOptionType(medusaCallCtx, id, { label, code, description }) {
  return medusaCallCtx('POST', `/admin/shipping-option-types/${id}`, {
    label,
    code,
    ...(description !== undefined ? { description } : {}),
  });
}
async function deleteShippingOptionType(medusaCallCtx, id) {
  return medusaCallCtx('DELETE', `/admin/shipping-option-types/${id}`);
}

// Every Stock Location's fulfillment tree flattened into per-option rows, just for the Profile/Type
// "Options using it" counts below — see the module comment above on why this walks the Stock Location
// tree rather than querying `/admin/shipping-options` directly (no top-level list route exists).
function flattenOptions(stockLocations) {
  const options = [];
  for (const loc of stockLocations || []) {
    for (const fset of loc.fulfillment_sets || []) {
      for (const zone of fset.service_zones || []) {
        for (const opt of zone.shipping_options || []) options.push(opt);
      }
    }
  }
  return options;
}

export default function MedusaShippingTab({ medusaCallCtx, medusaSignedIn }) {
  const [shippingProfiles, setShippingProfiles] = useState([]);
  const [shippingOptionTypes, setShippingOptionTypes] = useState([]);
  const [stockLocations, setStockLocations] = useState([]);
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });

  async function loadEverything() {
    if (!medusaSignedIn) {
      setShippingProfiles([]); setShippingOptionTypes([]); setStockLocations([]);
      return;
    }
    setLoadStatus({ text: 'Loading…', cls: '' });
    const [spResult, sotResult, slResult] = await Promise.all([
      medusaCallCtx('GET', '/admin/shipping-profiles?limit=200'),
      medusaCallCtx('GET', '/admin/shipping-option-types?limit=200&fields=id,label,code,description'),
      medusaCallCtx('GET', STOCK_LOCATIONS_QUERY),
    ]);
    if (spResult.ok) setShippingProfiles(spResult.data?.shipping_profiles || []);
    if (sotResult.ok) setShippingOptionTypes(sotResult.data?.shipping_option_types || []);
    if (slResult.ok) setStockLocations(slResult.data?.stock_locations || []);
    setLoadStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadEverything();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [medusaSignedIn]);

  const flatOptions = useMemo(() => flattenOptions(stockLocations), [stockLocations]);

  const optionCountByProfile = useMemo(() => {
    const m = new Map();
    for (const opt of flatOptions) {
      const id = opt.shipping_profile_id;
      if (id) m.set(id, (m.get(id) || 0) + 1);
    }
    return m;
  }, [flatOptions]);
  const optionCountByType = useMemo(() => {
    const m = new Map();
    for (const opt of flatOptions) {
      const id = opt.shipping_option_type_id;
      if (id) m.set(id, (m.get(id) || 0) + 1);
    }
    return m;
  }, [flatOptions]);

  // ---- Shipping Profiles: list + create + rename + delete -------------------------------------
  const [newProfile, setNewProfile] = useState({ Name: '', Type: 'custom' });
  const [profileStatus, setProfileStatus] = useState({ text: '', cls: '' });
  const [editingProfileId, setEditingProfileId] = useState(null);
  const [profileEditForm, setProfileEditForm] = useState({ Name: '', Type: '' });
  const [confirmDeleteProfileId, setConfirmDeleteProfileId] = useState(null);

  async function handleCreateProfile() {
    if (!newProfile.Name.trim()) { setProfileStatus({ text: '✘ Enter a name.', cls: 'err' }); return; }
    setProfileStatus({ text: 'Creating…', cls: '' });
    const result = await medusaCallCtx('POST', '/admin/shipping-profiles', { name: newProfile.Name.trim(), type: newProfile.Type.trim() || 'custom' });
    if (result.ok) {
      setNewProfile({ Name: '', Type: 'custom' });
      setProfileStatus({ text: '✔ Created.', cls: 'ok' });
      await loadEverything();
    } else {
      setProfileStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  function startEditProfile(p) {
    // Clear any pending "Confirm delete" on this row — otherwise, since Rename and Delete share the
    // same non-editing branch of this row's action cell, finishing (or cancelling) the rename would
    // drop straight back into a still-armed "Confirm delete" state with no fresh Delete click, one
    // misclick away from deleting a profile the admin just renamed.
    setConfirmDeleteProfileId(null);
    setEditingProfileId(p.id);
    setProfileEditForm({ Name: p.name || '', Type: p.type || '' });
  }
  async function handleSaveProfile(p) {
    if (!profileEditForm.Name.trim()) { setProfileStatus({ text: '✘ Enter a name.', cls: 'err' }); return; }
    setProfileStatus({ text: 'Saving…', cls: '' });
    const result = await medusaCallCtx('POST', `/admin/shipping-profiles/${p.id}`, {
      name: profileEditForm.Name.trim(), type: profileEditForm.Type.trim() || p.type,
    });
    if (result.ok) {
      setEditingProfileId(null);
      setProfileStatus({ text: '✔ Saved.', cls: 'ok' });
      await loadEverything();
    } else {
      setProfileStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  async function handleDeleteProfile(p) {
    setConfirmDeleteProfileId(null);
    setProfileStatus({ text: 'Deleting…', cls: '' });
    const result = await medusaCallCtx('DELETE', `/admin/shipping-profiles/${p.id}`);
    if (result.ok) {
      setProfileStatus({ text: '✔ Deleted.', cls: 'ok' });
      await loadEverything();
    } else {
      // Medusa's own deleteShippingProfileWorkflow may refuse a profile that still has Shipping
      // Options attached to it — surface whatever it says rather than assuming why.
      setProfileStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  // ---- Shipping Option Types: list + create + rename + delete ---------------------------------
  // 2026-08-24 (twenty-first follow-up) — replaces the old approach of only ever being able to create a
  // type from inside a Shipping Option's own create/edit form (removed along with that form, per
  // "Please only create the shipping option type in that tab" then "replace the Shipping option [section]
  // by the shipping type [section]"). Same list+create+rename+delete shape as Shipping Profiles above.
  const [newType, setNewType] = useState({ Label: '', Code: '', Description: '', CodeTouched: false });
  const [typeStatus, setTypeStatus] = useState({ text: '', cls: '' });
  const [editingTypeId, setEditingTypeId] = useState(null);
  const [typeEditForm, setTypeEditForm] = useState({ Label: '', Code: '', Description: '' });
  const [confirmDeleteTypeId, setConfirmDeleteTypeId] = useState(null);

  function updateNewType(patch) {
    setNewType((f) => ({
      ...f, ...patch,
      // Auto-fill Code from Label until the admin edits Code by hand — same behavior the removed
      // per-option "Create Shipping Option Type" panel had.
      ...('Label' in patch && !f.CodeTouched ? { Code: slugifyTypeCode(patch.Label) } : {}),
    }));
  }
  async function handleCreateType() {
    const label = newType.Label.trim();
    if (!label) { setTypeStatus({ text: '✘ Enter a label.', cls: 'err' }); return; }
    setTypeStatus({ text: 'Creating…', cls: '' });
    const result = await createShippingOptionType(medusaCallCtx, {
      label, code: newType.Code.trim() || slugifyTypeCode(label), description: newType.Description.trim() || undefined,
    });
    if (result.ok) {
      setNewType({ Label: '', Code: '', Description: '', CodeTouched: false });
      setTypeStatus({ text: '✔ Created.', cls: 'ok' });
      await loadEverything();
    } else {
      setTypeStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  function startEditType(t) {
    setConfirmDeleteTypeId(null);
    setEditingTypeId(t.id);
    setTypeEditForm({ Label: t.label || '', Code: t.code || '', Description: t.description || '' });
  }
  async function handleSaveType(t) {
    if (!typeEditForm.Label.trim()) { setTypeStatus({ text: '✘ Enter a label.', cls: 'err' }); return; }
    if (!typeEditForm.Code.trim()) { setTypeStatus({ text: '✘ Enter a code.', cls: 'err' }); return; }
    setTypeStatus({ text: 'Saving…', cls: '' });
    const result = await updateShippingOptionType(medusaCallCtx, t.id, {
      // `AdminUpdateShippingOptionType`'s zod schema types `description` as `string().optional()` — NOT
      // `.nullable()` — so `null` would fail validation; omitting the key (`undefined`) is the only way
      // to send "leave it as-is" here. That means an admin can set/replace a description but can't
      // explicitly blank out an existing one from this form — a real limitation of Medusa's own schema,
      // not a gap in this UI.
      label: typeEditForm.Label.trim(), code: typeEditForm.Code.trim(), description: typeEditForm.Description.trim() || undefined,
    });
    if (result.ok) {
      setEditingTypeId(null);
      setTypeStatus({ text: '✔ Saved.', cls: 'ok' });
      await loadEverything();
    } else {
      setTypeStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }
  async function handleDeleteType(t) {
    setConfirmDeleteTypeId(null);
    setTypeStatus({ text: 'Deleting…', cls: '' });
    const result = await deleteShippingOptionType(medusaCallCtx, t.id);
    if (result.ok) {
      setTypeStatus({ text: '✔ Deleted.', cls: 'ok' });
      await loadEverything();
    } else {
      // Medusa may refuse to delete a type still referenced by existing Shipping Options — surface
      // whatever it says rather than assuming why, same as handleDeleteProfile above.
      setTypeStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
    }
  }

  if (!medusaSignedIn) {
    return (
      <div className="card">
        <h2>Manage Shipping</h2>
        <p className="desc">Sign in to Medusa (see the connection status at the top of the page) to manage Shipping.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Manage Shipping</h2>
      <p className="desc">
        Shipping Profiles and Shipping Option Types — the store-wide, shared resources every Shipping/
        Return Option references. Distinct from "Manage Locations", where individual Shipping/Return
        Options themselves are created and edited, one Location's Service Zones at a time.
      </p>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button className="btn secondary" onClick={loadEverything}>Reload from Medusa</button>
        <span className={`status-line ${loadStatus.cls}`}>{loadStatus.text}</span>
      </div>

      <h3 style={{ marginTop: 20 }}>Shipping Profiles</h3>
      <table className="summary-table" style={{ maxWidth: 900 }}>
        <thead><tr><th>Name</th><th>Type</th><th>Options using it</th><th></th></tr></thead>
        <tbody>
          {shippingProfiles.length === 0 && (
            <tr><td colSpan={4} className="desc">No Shipping Profiles yet.</td></tr>
          )}
          {shippingProfiles.map((p) => (
            <tr key={p.id}>
              {editingProfileId === p.id ? (
                <>
                  <td><input type="text" value={profileEditForm.Name} onChange={(e) => setProfileEditForm((f) => ({ ...f, Name: e.target.value }))} /></td>
                  <td><input type="text" value={profileEditForm.Type} onChange={(e) => setProfileEditForm((f) => ({ ...f, Type: e.target.value }))} /></td>
                  <td>{optionCountByProfile.get(p.id) || 0}</td>
                  <td>
                    <div className="btn-row" style={{ marginTop: 0 }}>
                      <button className="btn tiny" onClick={() => handleSaveProfile(p)}>Save</button>
                      <button className="btn muted tiny" onClick={() => setEditingProfileId(null)}>Cancel</button>
                    </div>
                  </td>
                </>
              ) : (
                <>
                  <td>{p.name}</td>
                  <td>{p.type}</td>
                  <td>{optionCountByProfile.get(p.id) || 0}</td>
                  <td>
                    <div className="btn-row" style={{ marginTop: 0 }}>
                      <button className="btn secondary tiny" onClick={() => startEditProfile(p)}>Rename</button>
                      {confirmDeleteProfileId === p.id ? (
                        <>
                          <button className="btn danger tiny" onClick={() => handleDeleteProfile(p)}>Confirm delete</button>
                          <button className="btn muted tiny" onClick={() => setConfirmDeleteProfileId(null)}>Cancel</button>
                        </>
                      ) : (
                        <button className="btn danger tiny" onClick={() => setConfirmDeleteProfileId(p.id)}>Delete</button>
                      )}
                    </div>
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 10, maxWidth: 900 }}>
        <div>
          <label>New profile name</label>
          <input type="text" value={newProfile.Name} onChange={(e) => setNewProfile((f) => ({ ...f, Name: e.target.value }))} />
        </div>
        <div>
          <label>Type</label>
          <input type="text" value={newProfile.Type} onChange={(e) => setNewProfile((f) => ({ ...f, Type: e.target.value }))} placeholder="custom" />
        </div>
      </div>
      <div className="btn-row" style={{ marginTop: 6 }}>
        <button className="btn" onClick={handleCreateProfile}>+ Create Shipping Profile</button>
        <span className={`status-line ${profileStatus.cls}`}>{profileStatus.text}</span>
      </div>

      <h3 style={{ marginTop: 24 }}>Shipping Option Types</h3>
      <table className="summary-table" style={{ maxWidth: 900 }}>
        <thead><tr><th>Label</th><th>Code</th><th>Description</th><th>Options using it</th><th></th></tr></thead>
        <tbody>
          {shippingOptionTypes.length === 0 && (
            <tr><td colSpan={5} className="desc">No Shipping Option Types yet.</td></tr>
          )}
          {shippingOptionTypes.map((t) => (
            <tr key={t.id}>
              {editingTypeId === t.id ? (
                <>
                  <td><input type="text" value={typeEditForm.Label} onChange={(e) => setTypeEditForm((f) => ({ ...f, Label: e.target.value }))} /></td>
                  <td><input type="text" value={typeEditForm.Code} onChange={(e) => setTypeEditForm((f) => ({ ...f, Code: e.target.value }))} /></td>
                  <td><input type="text" value={typeEditForm.Description} onChange={(e) => setTypeEditForm((f) => ({ ...f, Description: e.target.value }))} /></td>
                  <td>{optionCountByType.get(t.id) || 0}</td>
                  <td>
                    <div className="btn-row" style={{ marginTop: 0 }}>
                      <button className="btn tiny" onClick={() => handleSaveType(t)}>Save</button>
                      <button className="btn muted tiny" onClick={() => setEditingTypeId(null)}>Cancel</button>
                    </div>
                  </td>
                </>
              ) : (
                <>
                  <td>{t.label}</td>
                  <td>{t.code}</td>
                  <td>{t.description || '—'}</td>
                  <td>{optionCountByType.get(t.id) || 0}</td>
                  <td>
                    <div className="btn-row" style={{ marginTop: 0 }}>
                      <button className="btn secondary tiny" onClick={() => startEditType(t)}>Rename</button>
                      {confirmDeleteTypeId === t.id ? (
                        <>
                          <button className="btn danger tiny" onClick={() => handleDeleteType(t)}>Confirm delete</button>
                          <button className="btn muted tiny" onClick={() => setConfirmDeleteTypeId(null)}>Cancel</button>
                        </>
                      ) : (
                        <button className="btn danger tiny" onClick={() => setConfirmDeleteTypeId(t.id)}>Delete</button>
                      )}
                    </div>
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {/* 2026-08-24 (twenty-first follow-up) — matches the screenshot's "Create Shipping Option Type"
          layout (bold title, muted subtitle, roomy Label/Code/Description fields) that the removed
          per-option panel used, now as this section's own standalone create form. */}
      <div style={{ marginTop: 10, padding: '20px 24px', background: '#fff', border: '1px solid var(--border)', borderRadius: 'var(--radius)', maxWidth: 480 }}>
        <p style={{ margin: '0 0 4px 0', fontWeight: 700, fontSize: 18 }}>Create Shipping Option Type</p>
        <p className="hint" style={{ margin: '0 0 20px 0', fontSize: 13 }}>
          Create a new shipping option type to categorize your shipping options.
        </p>
        <div>
          <label style={{ fontSize: 13, margin: '0 0 6px' }}>Label</label>
          <input
            style={{ padding: '10px 12px', fontSize: 14, borderRadius: 8 }}
            type="text" value={newType.Label} placeholder="e.g. Express"
            onChange={(e) => updateNewType({ Label: e.target.value })}
          />
        </div>
        <div style={{ marginTop: 18 }}>
          <label style={{ fontSize: 13, margin: '0 0 6px' }}>Code</label>
          <input
            style={{ padding: '10px 12px', fontSize: 14, borderRadius: 8 }}
            type="text" value={newType.Code} placeholder="e.g. express"
            onChange={(e) => updateNewType({ Code: e.target.value, CodeTouched: true })}
          />
        </div>
        <div style={{ marginTop: 18 }}>
          <label style={{ fontSize: 13, margin: '0 0 6px' }}>Description <span className="hint" style={{ fontWeight: 400 }}>(Optional)</span></label>
          <input
            style={{ padding: '10px 12px', fontSize: 14, borderRadius: 8 }}
            type="text" value={newType.Description}
            onChange={(e) => updateNewType({ Description: e.target.value })}
          />
        </div>
        <div className="btn-row" style={{ marginTop: 20 }}>
          <button type="button" className="btn" onClick={handleCreateType}>Create type</button>
          <span className={`status-line ${typeStatus.cls}`}>{typeStatus.text}</span>
        </div>
      </div>
    </div>
  );
}
