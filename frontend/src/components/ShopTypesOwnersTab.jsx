import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, deleteKumoEntity } from '../api.js';

// Shared by ShopsManagerPage.jsx's create form/detail panel AND
// HierarchyPage.jsx's own ShopPanel — both need the exact same "Shop types"
// sub-tab (per the real tcPOS "Shops definition" screen's own "Shop types"
// tab, which shows a Shop types grid and a Shop owners grid side by side),
// so this lives in one place rather than two divergent copies.
//
// ShopTypes/ShopOwners are their own top-level Kumo entities (Code+
// Description, same shape as Regions/Locations) — a Shop is linked to any
// number of each through a plain many-to-many join table
// (`ShopsShopTypes` / `ShopsShopOwners`, each just `{ Id, ShopId, <Fk>Id }`),
// not a direct FK column on Shops itself. This tab lets you assign/unassign
// existing Shop types/owners to the one Shop currently open, or create a
// brand new Shop type/owner right here and assign it in the same action
// (per explicit instruction: "Enable inline creation of shop owner and shop
// types"). Editing an existing Shop type/owner's own Code/Description (or
// archiving/deleting it) is deliberately NOT done here — per instruction
// ("Edition to be done in the 2 manage") that stays the job of "Manage Shop
// Types"/"Manage Shop Owners", the same read-only-elsewhere boundary
// VisibilityCriteriaManagerPage.jsx already draws for its own four
// association groups.
//
// A brand new Shop has no Id yet, so there's nothing to join to — same
// limitation VisibilityCriteriaManagerPage.jsx already has ("save first,
// then attach"). Pass shopId={null} while still in create mode; this tab
// then just explains that, instead of rendering the two groups.
const SHOP_TYPES_PATH = '/api/erp/1.0/ShopTypes';
const SHOP_OWNERS_PATH = '/api/erp/1.0/ShopOwners';
const SHOPS_SHOP_TYPES_PATH = '/api/erp/1.0/ShopsShopTypes';
const SHOPS_SHOP_OWNERS_PATH = '/api/erp/1.0/ShopsShopOwners';

function labelFor(items, id) {
  const it = (items || []).find((x) => x.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' ') || `#${id}`;
}

// One reusable "assign existing, or create new inline" group — Shop types
// and Shop owners are the same shape, so both groups below share this one
// component rather than being duplicated.
function AssignGroup({
  title, singular, shopId, lookupItems, junctionRows, fkField, lookupPath, junctionPath,
  proxyCall, onJunctionRefresh, onLookupRefresh,
}) {
  const [pickId, setPickId] = useState('');
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [showCreate, setShowCreate] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newDescription, setNewDescription] = useState('');

  const assigned = (junctionRows || []).filter((j) => j.ShopId === shopId);
  const assignedIds = new Set(assigned.map((j) => j[fkField]));
  const available = (lookupItems || []).filter((it) => !assignedIds.has(it.Id));

  async function handleAdd() {
    if (!pickId) return;
    setStatus({ text: 'Adding…', cls: '' });
    const result = await createKumoEntity(proxyCall, junctionPath, { ShopId: shopId, [fkField]: Number(pickId) });
    if (result.ok) {
      await onJunctionRefresh();
      setPickId('');
      setStatus({ text: '✔ Added', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove(junctionRow) {
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, junctionPath, junctionRow.Id);
    if (result.ok) {
      await onJunctionRefresh();
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleCreateAndAssign() {
    if (!newCode || !newDescription) {
      setStatus({ text: 'Code and Description required.', cls: 'err' });
      return;
    }
    setStatus({ text: 'Creating…', cls: '' });
    const createResult = await createKumoEntity(proxyCall, lookupPath, { Code: newCode, Description: newDescription });
    if (!createResult.ok) {
      setStatus({ text: `✘ ${createResult.status}: ${JSON.stringify(createResult.data).slice(0, 200)}`, cls: 'err' });
      return;
    }
    await onLookupRefresh();
    const assignResult = await createKumoEntity(proxyCall, junctionPath, { ShopId: shopId, [fkField]: createResult.data.Id });
    if (assignResult.ok) {
      await onJunctionRefresh();
      setNewCode('');
      setNewDescription('');
      setShowCreate(false);
      setStatus({ text: `✔ Created "${newCode}" and assigned it.`, cls: 'ok' });
    } else {
      setStatus({ text: `✘ Created but could not assign (${assignResult.status}): ${JSON.stringify(assignResult.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div className="location-group">
      <div className="location-group-header">{title}</div>
      {assigned.length === 0 ? (
        <p className="desc" style={{ margin: '4px 0' }}>None assigned.</p>
      ) : (
        assigned.map((j) => (
          <div className="list-row" key={j.Id}>
            <span className="grow">{labelFor(lookupItems, j[fkField])}</span>
            <button className="remove-x" title={`Remove this ${singular.toLowerCase()}`} onClick={() => handleRemove(j)}>×</button>
          </div>
        ))
      )}
      <div className="list-row" style={{ marginTop: 10, background: '#fff' }}>
        <select className="grow" value={pickId} onChange={(e) => setPickId(e.target.value)} disabled={available.length === 0}>
          <option value="">{available.length === 0 ? `No more ${title.toLowerCase()} to add` : `Add existing ${singular.toLowerCase()}…`}</option>
          {available.map((it) => <option key={it.Id} value={it.Id}>{labelFor(lookupItems, it.Id)}</option>)}
        </select>
        <button className="btn secondary tiny" disabled={!pickId} onClick={handleAdd}>Add</button>
      </div>
      {!showCreate ? (
        <button className="btn muted tiny" style={{ marginTop: 8 }} onClick={() => setShowCreate(true)}>+ New {singular.toLowerCase()}</button>
      ) : (
        <div className="list-row" style={{ marginTop: 8, background: '#fff', flexWrap: 'wrap' }}>
          <input type="text" maxLength={20} placeholder="Code" style={{ flex: '0 1 90px' }} value={newCode} onChange={(e) => setNewCode(e.target.value)} />
          <input type="text" maxLength={40} placeholder="Description" className="grow" value={newDescription} onChange={(e) => setNewDescription(e.target.value)} />
          <button className="btn secondary tiny" onClick={handleCreateAndAssign}>Create &amp; assign</button>
          <button className="btn muted tiny" onClick={() => { setShowCreate(false); setNewCode(''); setNewDescription(''); }}>Cancel</button>
        </div>
      )}
      {status.text && <div className={`status-line ${status.cls}`} style={{ marginTop: 6 }}>{status.text}</div>}
    </div>
  );
}

export default function ShopTypesOwnersTab({ proxyCall, shopId }) {
  const [shopTypes, setShopTypes] = useState([]);
  const [shopOwners, setShopOwners] = useState([]);
  const [shopsShopTypes, setShopsShopTypes] = useState([]);
  const [shopsShopOwners, setShopsShopOwners] = useState([]);
  const [loaded, setLoaded] = useState(false);

  async function loadShopTypes() {
    const result = await fetchKumoEntities(proxyCall, SHOP_TYPES_PATH);
    if (result.ok && Array.isArray(result.data)) setShopTypes(result.data);
  }
  async function loadShopOwners() {
    const result = await fetchKumoEntities(proxyCall, SHOP_OWNERS_PATH);
    if (result.ok && Array.isArray(result.data)) setShopOwners(result.data);
  }
  async function loadShopsShopTypes() {
    const result = await fetchKumoEntities(proxyCall, SHOPS_SHOP_TYPES_PATH);
    if (result.ok && Array.isArray(result.data)) setShopsShopTypes(result.data);
  }
  async function loadShopsShopOwners() {
    const result = await fetchKumoEntities(proxyCall, SHOPS_SHOP_OWNERS_PATH);
    if (result.ok && Array.isArray(result.data)) setShopsShopOwners(result.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([loadShopTypes(), loadShopOwners(), loadShopsShopTypes(), loadShopsShopOwners()]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to assign Shop types and Shop owners.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading Shop types / Shop owners…</p>;

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Assign existing Shop types/owners, or create a new one on the spot. Editing an existing one's own
        Code/Description (or archiving/deleting it) is still done from "Manage Shop Types"/"Manage Shop Owners".
      </p>
      <AssignGroup
        title="Shop types" singular="Shop type" shopId={shopId}
        lookupItems={shopTypes} junctionRows={shopsShopTypes} fkField="ShopTypeId"
        lookupPath={SHOP_TYPES_PATH} junctionPath={SHOPS_SHOP_TYPES_PATH}
        proxyCall={proxyCall} onJunctionRefresh={loadShopsShopTypes} onLookupRefresh={loadShopTypes}
      />
      <AssignGroup
        title="Shop owners" singular="Shop owner" shopId={shopId}
        lookupItems={shopOwners} junctionRows={shopsShopOwners} fkField="ShopOwnerId"
        lookupPath={SHOP_OWNERS_PATH} junctionPath={SHOPS_SHOP_OWNERS_PATH}
        proxyCall={proxyCall} onJunctionRefresh={loadShopsShopOwners} onLookupRefresh={loadShopOwners}
      />
    </div>
  );
}
