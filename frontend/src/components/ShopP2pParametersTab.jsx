import { useEffect, useState } from 'react';
import { fetchKumoEntities, updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "P2P Parameters" tab — per a screenshot of the
// real Admin screen: a "P2P Parameters" box (Use P2P protocol type / Chunk
// size for local DB over P2P / Mobile devices send DB / Disable P2P
// transaction search / Auto-refresh table screen on slave devices / Enable
// P2P encryption) followed by a read-only-in-this-app "Generated keys list"
// grid (Code/Description/Valid From/Algorithm) with Generate/Revoke/Import/
// Export buttons. Same "save the shop first" gate and
// `updateKumoEntity(proxyCall, SHOPS_PATH, shopId, {...})` GET-merge-PUT
// pattern as every other focused Shops-field editor in this app
// (ShopParametersTab.jsx, ShopDrawerCountsTab.jsx).
//
// Confirmed real `Shops` fields (kumo_api_reference_full_v2.md +
// KUMO swagger.json, both checked directly): `P2pProtocolType` (enum 1,2,3),
// `LocalDbChunkSize` (int32), `MobileDevicesSendDb` (boolean),
// `DisableP2pTrnSearch` (nullable boolean), `P2pEnableEncrypt` (boolean).
// **`Auto-refresh table screen on slave devices` has NO corresponding field
// anywhere on the 94-field `Shops` entity** (checked both the reference doc
// and the raw swagger schema directly — absent from both), and the manual's
// own "Admin - Outlets - P2P Parameters" section (page ~774-775) doesn't
// mention it either, even though it lists every other control on this tab.
// It's rendered below to match the screenshot visually but as a disabled,
// flagged, non-functional checkbox — most likely a `TCPOS.Admin.ini`-only
// setting (the manual repeatedly notes P2P config partly lives in that INI
// file, not the database) rather than something Kumo exposes at all.
const SHOPS_PATH = '/api/erp/1.0/Shops';
const P2P_ENCRYPT_KEYS_PATH = '/api/erp/1.0/P2pEncryptKeys';

// `Shops.P2pProtocolType` — enum (1,2,3). Same treatment as
// `PricelevelBlockerMode` in ShopParametersTab.jsx: a direct field on the
// same `Shops` record being edited (not a lookup-entity filter), and the
// manual's own "§ Options" list has exactly 3 named entries which map 1:1
// onto the swagger's `enum(1,2,3)` with no gaps — low guess-risk, still
// flagged as manual-order-inferred rather than independently confirmed via
// a live GET.
const P2P_PROTOCOL_TYPE_OPTIONS = [
  ['1', 'Use dynamic addresses IPV4'],
  ['2', 'Use static addresses IPV4'],
  ['3', 'Use static addresses IPV6'],
];

function algoLabel(algo) {
  return algo || '—';
}

export default function ShopP2pParametersTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);

  const [p2pProtocolType, setP2pProtocolType] = useState('1');
  const [localDbChunkSize, setLocalDbChunkSize] = useState('50');
  const [mobileDevicesSendDb, setMobileDevicesSendDb] = useState(false);
  const [disableP2pTrnSearch, setDisableP2pTrnSearch] = useState(false);
  const [enableP2pEncryption, setEnableP2pEncryption] = useState(false);

  const [encryptKeys, setEncryptKeys] = useState([]);

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setP2pProtocolType(String(s.P2pProtocolType ?? '1'));
    setLocalDbChunkSize(s.LocalDbChunkSize == null ? '50' : String(s.LocalDbChunkSize));
    setMobileDevicesSendDb(!!s.MobileDevicesSendDb);
    setDisableP2pTrnSearch(!!s.DisableP2pTrnSearch);
    setEnableP2pEncryption(!!s.P2pEnableEncrypt);
  }

  async function loadEncryptKeys() {
    const result = await fetchKumoEntities(proxyCall, P2P_ENCRYPT_KEYS_PATH);
    if (result.ok && Array.isArray(result.data)) {
      setEncryptKeys(result.data.filter((k) => k.ShopId === shopId));
    }
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([loadShop(), loadEncryptKeys()]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure P2P parameters.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      P2pProtocolType: Number(p2pProtocolType),
      LocalDbChunkSize: localDbChunkSize === '' ? null : Number(localDbChunkSize),
      MobileDevicesSendDb: mobileDevicesSendDb,
      DisableP2pTrnSearch: disableP2pTrnSearch,
      P2pEnableEncrypt: enableP2pEncryption,
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, body);
    if (result.ok) {
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against a real Admin screenshot ("P2P Parameters" tab) and against
        kumo_api_reference_full_v2.md's own field list for the <code>Shops</code> entity.
      </p>

      <div className="location-group">
        <div className="location-group-header">P2P Parameters</div>
        <div className="row">
          <div>
            <label className="opt">Use P2P protocol type</label>
            <select value={p2pProtocolType} onChange={(e) => setP2pProtocolType(e.target.value)}>
              {P2P_PROTOCOL_TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className="opt">Chunk size for local DB over P2P (MB)</label>
            <input type="number" min={-999} max={999} value={localDbChunkSize} onChange={(e) => setLocalDbChunkSize(e.target.value)} />
          </div>
        </div>
        <label className="checkbox-line" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={mobileDevicesSendDb} onChange={(e) => setMobileDevicesSendDb(e.target.checked)} />
          <span>
            Mobile devices send DB — per the manual, <strong>ticked blocks</strong> the server tills from
            sending the DB towards handhelds (unticked = allowed; handhelds can still request an update via
            a specific function).
          </span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={disableP2pTrnSearch} onChange={(e) => setDisableP2pTrnSearch(e.target.checked)} />
          <span>
            Disable P2P transaction search — the real Admin only enables this flag when "Save serialized
            transactions" (System parameters &gt; Main parameters &gt; Central DB) is also on; that
            conditional enable/indeterminate behavior isn't replicated here, this is a plain checkbox.
          </span>
        </label>
        <label className="checkbox-line" style={{ opacity: 0.6 }}>
          <input type="checkbox" checked disabled />
          <span>
            Auto-refresh table screen on slave devices — shown for visual parity with the real screen, but{' '}
            <strong>no corresponding field exists anywhere on the Shops entity in Kumo</strong> (checked
            directly against both the API reference and the raw swagger schema); it's likely a
            <code>TCPOS.Admin.ini</code>-only setting. Not editable or saved from here.
          </span>
        </label>
      </div>

      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">Encryption</div>
        <label className="checkbox-line">
          <input type="checkbox" checked={enableP2pEncryption} onChange={(e) => setEnableP2pEncryption(e.target.checked)} />
          <span>Enable P2P encryption (the manual warns this should not be set without also enabling "Encrypt Local DB" on the Parameters tab — this app forces that on for every Shop already).</span>
        </label>
        <p className="desc" style={{ marginTop: 8 }}>
          Generated keys list — <code>P2pEncryptKeys</code> is a Kumo <strong>read-only</strong> entity (its
          own reference confirms 0 write operations, GET only), so Generate/Revoke/Import/Export cannot be
          wired to Kumo from this app at all — those actions must be done in the real Admin. This grid just
          displays whatever keys already exist for this Shop.
        </p>
        <table className="summary-table">
          <thead>
            <tr><th>Code</th><th>Description</th><th>Valid From</th><th>Algorithm</th></tr>
          </thead>
          <tbody>
            {encryptKeys.length === 0 ? (
              <tr><td colSpan={4}><span className="desc">No keys generated.</span></td></tr>
            ) : (
              encryptKeys.map((k) => (
                <tr key={k.Id}>
                  <td>{k.KeyCode}</td>
                  <td>{k.KeyDescription}</td>
                  <td>{k.ValidFrom ? new Date(k.ValidFrom).toLocaleString() : '—'}</td>
                  <td>{algoLabel(k.Algo)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <div className="btn-row" style={{ marginTop: 10 }}>
          <button className="btn secondary tiny" disabled>Generate</button>
          <button className="btn secondary tiny" disabled>Revoke</button>
          <button className="btn secondary tiny" disabled>Import</button>
          <button className="btn secondary tiny" disabled>Export</button>
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
