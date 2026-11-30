import { useEffect, useState } from 'react';
import { updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Parameters" tab — per a screenshot of the real
// Admin screen: a "Parameters" box (Operator multiple login / TCP Connection
// Timeout / Print transaction barcode / Define extra shared printer as
// backup printer / Activate promotions actions even if total is 0), a
// "Local database parameters" box (Encrypt Local DB / Local DB Encryption
// Key with a show/hide eye button / Partial LocalDB usage days for
// articles+customers), a "Dietary parameters" box (Enable images reminders /
// Disable buttons), and a "Price level blocker" box (Price level blocker
// mode). Every field here is confirmed real on the 94-field `Shops` entity
// (kumo_api_reference_full_v2.md) and every label/purpose/option list is
// confirmed from the manual's own "Admin - Outlets - Parameters" section
// (manual page ~768-771) — same "save the shop first" gate and
// `updateKumoEntity(proxyCall, SHOPS_PATH, shopId, {...})` GET-merge-PUT
// pattern as every other focused Shops-field editor in this app
// (ShopPermanentConversionsTab.jsx's "Approve price change",
// ShopDrawerCountsTab.jsx).
//
// Per explicit instruction, "Encrypt Local DB" is FORCED here: the checkbox
// is always rendered checked and disabled (can't be unchecked in this UI),
// and Save always sends `EncryptLocalDb: true` regardless of whatever the
// live record currently has — this app enforces local-database encryption
// on every Shop it manages, it doesn't offer a way to turn it off.
const SHOPS_PATH = '/api/erp/1.0/Shops';

// Per explicit instruction, the Local DB Encryption Key itself is also
// forced — this app enforces the same fixed password on every Shop it
// manages, hardcoded here for now (not yet read from any per-shop or global
// setting). If this ever needs to vary per Shop/installation, replace this
// constant with a real setting rather than re-hardcoding a different value.
const LOCAL_DB_ENCRYPTION_KEY = 'dDxlseHN';

// `Shops.PricelevelBlockerMode` — enum (0,1,2,3,4,5,6). Unlike the
// Tip-article/Drawer-template filters (see ShopDrawerCountsTab.jsx), this
// enum lives directly on the same `Shops` record being edited — there's no
// other Shop's already-assigned value to "discover" a different meaning
// from; every Shop uses the same fixed set of Admin-defined behaviors. The
// manual's own "§ Options" list has exactly 7 entries (None + 6 named
// behaviors) which maps 1:1 onto the 7 raw values with no gaps — much lower
// guess-risk than the Drawer counts tab's TemplateType case (which had an
// unexplained gap and got this wrong on the first pass). Still flagging this
// as manual-order-inferred, not independently confirmed via a live GET,
// same as `SERVICE_TYPE_OPTIONS`/`CASH_MODE_OPTIONS` in ShopDrawerCountsTab.jsx.
const PRICELEVEL_BLOCKER_MODE_OPTIONS = [
  ['0', 'None'],
  ['1', 'Hide no price'],
  ['2', 'Discard no price'],
  ['3', 'Hide no price only on ABC'],
  ['4', 'Disable no price'],
  ['5', 'Discard Exclamation Mark'],
  ['6', 'Hide Exclamation Mark'],
];

// `Shops.EnableImagesReminders` — nullable `double` (no FK, no enum
// constraint in the swagger reference). The manual describes it as a
// 3-option combo (Use default / Enable / Disable) that OVERRIDES the
// system-level "Enable image reminders" flag for this one shop — a nullable
// field fits "Use default" perfectly (null = no override, defer to system
// parameters). The manual never states raw numbers for Enable/Disable
// though, so 1=Enable/0=Disable here is an explicit, flagged guess (the
// natural boolean-ish mapping) — if this turns out backwards, swap the two
// values in this list, nothing else needs to change.
const IMAGE_REMINDERS_OPTIONS = [
  ['', 'Use default'],
  ['1', 'Enable'],
  ['0', 'Disable'],
];

export default function ShopParametersTab({ proxyCall, shopId }) {
  const [shop, setShop] = useState(null);
  const [loaded, setLoaded] = useState(false);

  const [operatorMultipleLogin, setOperatorMultipleLogin] = useState(false);
  const [tcpConnectionTimeout, setTcpConnectionTimeout] = useState('5');
  const [printTransactionBarcode, setPrintTransactionBarcode] = useState(false);
  const [isBackupPrinterEnabled, setIsBackupPrinterEnabled] = useState(false);
  const [actPromoOnTotZero, setActPromoOnTotZero] = useState(false);

  const [showEncryptionKey, setShowEncryptionKey] = useState(false);
  const [partialLocaldbArtDays, setPartialLocaldbArtDays] = useState('');
  const [partialLocaldbCustDays, setPartialLocaldbCustDays] = useState('');

  const [enableImagesReminders, setEnableImagesReminders] = useState('');
  const [dietaryDisableButtons, setDietaryDisableButtons] = useState(false);

  const [pricelevelBlockerMode, setPricelevelBlockerMode] = useState('0');

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setShop(s);
    setOperatorMultipleLogin(!!s.OperatorMultipleLogin);
    setTcpConnectionTimeout(s.TcpConnectionTimeout == null ? '5' : String(s.TcpConnectionTimeout));
    setPrintTransactionBarcode(!!s.PrintTransactionBarcode);
    setIsBackupPrinterEnabled(!!s.IsBackupPrinterEnabled);
    setActPromoOnTotZero(!!s.ActPromoOnTotZero);
    setPartialLocaldbArtDays(s.PartialLocaldbArtDays == null ? '' : String(s.PartialLocaldbArtDays));
    setPartialLocaldbCustDays(s.PartialLocaldbCustDays == null ? '' : String(s.PartialLocaldbCustDays));
    setEnableImagesReminders(s.EnableImagesReminders == null ? '' : String(s.EnableImagesReminders));
    setDietaryDisableButtons(!!s.DietaryDisableButtons);
    setPricelevelBlockerMode(String(s.PricelevelBlockerMode ?? '0'));
  }

  useEffect(() => {
    if (shopId == null) return;
    loadShop().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure these parameters.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      OperatorMultipleLogin: operatorMultipleLogin,
      TcpConnectionTimeout: tcpConnectionTimeout === '' ? null : Number(tcpConnectionTimeout),
      PrintTransactionBarcode: printTransactionBarcode,
      IsBackupPrinterEnabled: isBackupPrinterEnabled,
      ActPromoOnTotZero: actPromoOnTotZero,
      // Forced per explicit instruction — never sent as anything but true,
      // regardless of the checkbox (which is itself locked to checked).
      EncryptLocalDb: true,
      // Also forced per explicit instruction — always this fixed, hardcoded
      // password regardless of anything in local state or the live record.
      LocalDbEncryptionKey: LOCAL_DB_ENCRYPTION_KEY,
      PartialLocaldbArtDays: partialLocaldbArtDays === '' ? null : Number(partialLocaldbArtDays),
      PartialLocaldbCustDays: partialLocaldbCustDays === '' ? null : Number(partialLocaldbCustDays),
      EnableImagesReminders: enableImagesReminders === '' ? null : Number(enableImagesReminders),
      DietaryDisableButtons: dietaryDisableButtons,
      PricelevelBlockerMode: Number(pricelevelBlockerMode),
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, body);
    if (result.ok) {
      setShop((prev) => ({ ...prev, ...body }));
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against a real Admin screenshot ("Parameters" tab) and against kumo_api_reference_full_v2.md's
        own field list for the <code>Shops</code> entity — every field below is a real, confirmed{' '}
        <code>Shops</code> column.
      </p>

      <div className="location-group">
        <div className="location-group-header">Parameters</div>
        <label className="checkbox-line">
          <input type="checkbox" checked={operatorMultipleLogin} onChange={(e) => setOperatorMultipleLogin(e.target.checked)} />
          <span>Operator multiple login (allows the same operator to be logged in on more than one till at once)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={printTransactionBarcode} onChange={(e) => setPrintTransactionBarcode(e.target.checked)} />
          <span>Print transaction barcode (printed in the ticket footer)</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={isBackupPrinterEnabled} onChange={(e) => setIsBackupPrinterEnabled(e.target.checked)} />
          <span>Define extra shared printer as backup printer</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={actPromoOnTotZero} onChange={(e) => setActPromoOnTotZero(e.target.checked)} />
          <span>Activate promotions actions even if total is 0</span>
        </label>
        <div className="row" style={{ marginTop: 10 }}>
          <div>
            <label className="opt">TCP Connection Timeout (seconds)</label>
            <input type="number" min={-999} max={999} value={tcpConnectionTimeout} onChange={(e) => setTcpConnectionTimeout(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">Local database parameters</div>
        <label className="checkbox-line">
          <input type="checkbox" checked disabled />
          <span>
            Encrypt Local DB — <strong>always enforced by this app</strong> for every shop (GDPR local
            database encryption); it cannot be disabled here regardless of the record's current live value.
          </span>
        </label>
        <div className="row" style={{ marginTop: 10 }}>
          <div className="grow">
            <label className="opt">Local DB Encryption Key — <strong>always enforced by this app</strong> (hardcoded for now)</label>
            <div className="list-row" style={{ background: '#fff' }}>
              <input
                type={showEncryptionKey ? 'text' : 'password'}
                className="grow"
                value={LOCAL_DB_ENCRYPTION_KEY}
                disabled
              />
              <button type="button" className="btn muted tiny" onClick={() => setShowEncryptionKey((v) => !v)}>
                {showEncryptionKey ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <div>
            <label className="opt">Partial LocalDB usage days for articles</label>
            <input type="number" min={0} max={999} placeholder="(blank = no limit)" value={partialLocaldbArtDays} onChange={(e) => setPartialLocaldbArtDays(e.target.value)} />
          </div>
          <div>
            <label className="opt">Partial LocalDB usage days for customers</label>
            <input type="number" min={0} max={999} placeholder="(blank = no limit)" value={partialLocaldbCustDays} onChange={(e) => setPartialLocaldbCustDays(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">Dietary parameters</div>
        <div className="row">
          <div>
            <label className="opt">Enable images reminders</label>
            <select value={enableImagesReminders} onChange={(e) => setEnableImagesReminders(e.target.value)}>
              {IMAGE_REMINDERS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
        <label className="checkbox-line">
          <input type="checkbox" checked={dietaryDisableButtons} onChange={(e) => setDietaryDisableButtons(e.target.checked)} />
          <span>Disable buttons (disables item buttons a linked customer is allergic to)</span>
        </label>
      </div>

      <div className="location-group" style={{ marginTop: 12 }}>
        <div className="location-group-header">Price level blocker</div>
        <div className="row">
          <div>
            <label className="opt">Price level blocker mode</label>
            <select value={pricelevelBlockerMode} onChange={(e) => setPricelevelBlockerMode(e.target.value)}>
              {PRICELEVEL_BLOCKER_MODE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
