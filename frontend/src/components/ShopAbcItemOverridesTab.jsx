import { Fragment, useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Abc items overrides" tab — per two
// screenshots of the real Admin screen: a tree grid grouped by "Abc: <code>
// <description>" header rows, each with child rows showing Function / Item
// / Group / Order (146 total rows across all Abc groups in the screenshot).
//
// Confirmed via the manual's own "Admin - Outlets - Abc items override"
// section (manual page ~782): "In this form, at restaurant level, it is
// possible to set a different displaying order of the function keys
// defined in the Abc... Except for the displaying order, the data
// displayed in this mask are not editable, and are retrieved by the table
// [Admin > Outlets > Abc] aside." — i.e. Function/Item/Group are pure
// read-only lookups from the global Abc definition, ONLY Order is a
// per-Shop editable override.
//
// Confirmed real Kumo entities (kumo_api_reference_full_v2.md + raw
// swagger `paths`, full CRUD confirmed on `AbcItemOverrides`):
//  - `Abc` — the global grid definitions (`Code` int32 + `Description`,
//    e.g. Code=10/Description="Appetizers" → header "Abc: 10 Appetizers").
//  - `AbcItems` — each item within an Abc: `{ Id, ConcurrencyCode, AbcId
//    (FK→Abc), FunctionNum (int32), DataId (int32, nullable), GroupId
//    (FK→Groups, nullable), ItemOrder (int32, nullable, the GLOBAL
//    default order), ValidFrom/ValidTo (date), KeyPropertiesId }`.
//  - `AbcItemOverrides` — the per-Shop override: `{ Id, ConcurrencyCode,
//    AbcItemId (FK→AbcItems), ShopId (FK→Shops), ItemOrder (int32,
//    nullable) }`. Editing "Order" in this tab writes here — creating a
//    new override row for this Shop+AbcItem if none exists yet, otherwise
//    updating the existing one's `ItemOrder`. Rows with no override for
//    this Shop show the AbcItem's own global `ItemOrder` as the effective
//    value (editing it always creates/updates a Shop-specific override,
//    never touches the global `AbcItems` row).
//  - `Groups` — used only to label the read-only "Group" column via
//    `AbcItems.GroupId`.
//
// **"Function" column is shown as a raw `FunctionNum` integer, NOT a
// label like "Article"** — `FunctionNum` carries no label metadata
// anywhere in Kumo (same "no label metadata anywhere" issue this app has
// hit before with other raw function/type numbers), and neither the
// reference doc nor this manual edition documents a number→name mapping
// for it. Flagged as an explicit, unconfirmed gap rather than guessing a
// word like "Article" for every row. **"Item" column is left blank for
// every row** — the manual groups Function/Item/Group together as "the
// same data as defined in the Abc table" without singling out a distinct
// field for "Item" beyond `DataId` (whose own meaning is unconfirmed), so
// nothing is rendered there rather than guessing.
const ABC_PATH = '/api/erp/1.0/Abc';
const ABC_ITEMS_PATH = '/api/erp/1.0/AbcItems';
const ABC_ITEM_OVERRIDES_PATH = '/api/erp/1.0/AbcItemOverrides';
const GROUPS_PATH = '/api/erp/1.0/Groups';

function groupLabel(groups, id) {
  if (id === null || id === undefined) return '—';
  const g = (groups || []).find((x) => x.Id === id);
  if (!g) return `#${id}`;
  return [g.Code, g.Description].filter(Boolean).join(' — ') || `#${id}`;
}
function abcLabel(abc) {
  return [abc.Code, abc.Description].filter((v) => v !== null && v !== undefined && v !== '').join(' ');
}

export default function ShopAbcItemOverridesTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);
  const [abcList, setAbcList] = useState([]);
  const [abcItems, setAbcItems] = useState([]);
  const [groups, setGroups] = useState([]);
  const [overrides, setOverrides] = useState([]);
  const [editValues, setEditValues] = useState({});
  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadOverrides() {
    const result = await fetchKumoEntities(proxyCall, ABC_ITEM_OVERRIDES_PATH);
    if (result.ok && Array.isArray(result.data)) setOverrides(result.data.filter((r) => r.ShopId === shopId));
  }

  async function loadAll() {
    const [abcRes, itemsRes, groupsRes] = await Promise.all([
      fetchKumoEntities(proxyCall, ABC_PATH),
      fetchKumoEntities(proxyCall, ABC_ITEMS_PATH),
      fetchKumoEntities(proxyCall, GROUPS_PATH),
    ]);
    if (abcRes.ok && Array.isArray(abcRes.data)) setAbcList(abcRes.data);
    if (itemsRes.ok && Array.isArray(itemsRes.data)) setAbcItems(itemsRes.data);
    if (groupsRes.ok && Array.isArray(groupsRes.data)) setGroups(groupsRes.data);
    await loadOverrides();
  }

  useEffect(() => {
    if (shopId == null) return;
    loadAll().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to override Abc item display
        order.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  function effectiveOrder(item) {
    const ov = overrides.find((o) => o.AbcItemId === item.Id);
    return ov ? ov.ItemOrder : item.ItemOrder;
  }

  async function saveOrder(item, value) {
    const num = value === '' ? null : Number(value);
    setStatus({ text: 'Saving…', cls: '' });
    const existing = overrides.find((o) => o.AbcItemId === item.Id);
    let result;
    if (existing) {
      result = await updateKumoEntity(proxyCall, ABC_ITEM_OVERRIDES_PATH, existing.Id, { ItemOrder: num });
    } else {
      result = await createKumoEntity(proxyCall, ABC_ITEM_OVERRIDES_PATH, { AbcItemId: item.Id, ShopId: shopId, ItemOrder: num });
    }
    if (result.ok) {
      await loadOverrides();
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  const byAbc = new Map();
  abcItems.forEach((it) => {
    if (!byAbc.has(it.AbcId)) byAbc.set(it.AbcId, []);
    byAbc.get(it.AbcId).push(it);
  });

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against two real Admin screenshots ("Abc items overrides" tab) and the manual's own
        "Admin - Outlets - Abc items override" section — only "Order" is editable here (a per-Shop override
        of the global Abc display order); Function/Item/Group are read-only lookups from the global Abc
        definition. "Function" is shown as a raw code (no label metadata exists anywhere in Kumo for it);
        "Item" is left blank (no distinct confirmed field for it).
      </p>
      <div className={`status-line ${status.cls}`} style={{ marginBottom: 8 }}>{status.text}</div>
      <div style={{ maxHeight: 500, overflow: 'auto', border: '1px solid #ccc' }}>
        <table className="summary-table">
          <thead>
            <tr><th>Function</th><th>Item</th><th>Group</th><th>Order</th></tr>
          </thead>
          <tbody>
            {abcList.map((abc) => {
              const items = (byAbc.get(abc.Id) || []).slice().sort((a, b) => (effectiveOrder(a) ?? 0) - (effectiveOrder(b) ?? 0));
              return (
                <Fragment key={`abc-${abc.Id}`}>
                  <tr style={{ background: '#2f4f6f', color: '#fff', fontWeight: 600 }}>
                    <td colSpan={4}>Abc: {abcLabel(abc)}</td>
                  </tr>
                  {items.map((item) => {
                    const key = `item-${item.Id}`;
                    const eff = effectiveOrder(item);
                    const val = key in editValues ? editValues[key] : (eff == null ? '' : String(eff));
                    return (
                      <tr key={key}>
                        <td>#{item.FunctionNum}</td>
                        <td>—</td>
                        <td>{groupLabel(groups, item.GroupId)}</td>
                        <td>
                          <input
                            type="number"
                            value={val}
                            style={{ width: 70 }}
                            onChange={(e) => setEditValues((v) => ({ ...v, [key]: e.target.value }))}
                            onBlur={(e) => saveOrder(item, e.target.value)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
