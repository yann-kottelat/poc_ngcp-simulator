import { useEffect, useState } from 'react';
import { fetchKumoEntities, updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Customers" tab — per a screenshot of the real
// Admin screen: a "Customers parameters" box with several VAT/discount
// dropdowns governing prepaid-card behavior, plus three checkboxes (Deny
// modification of the template customer / Use advanced card number
// generation / Wond Allow negative balance on prepay reset).
//
// Researched via the manual's own "Admin - Outlets - Customers" section
// (manual pages ~784-787, "The parameters that influence the management of
// the prepayment within the outlet are grouped in this form") AND the
// 94-field `Shops` entity (kumo_api_reference_full_v2.md + raw swagger,
// both checked directly). Field mapping:
//  - Cash/Credit card/Voucher prepayment revaluation → `PrepayCashRevalId`/
//    `PrepayCreditCardRevalId`/`PrepayVoucherRevalId` (FK→`Discounts` per
//    the manual's own "ADMIN > Sale items > Discounts" cross-reference).
//  - Prepayment VAT → `PrepayVatId` (FK→`Vats`).
//  - Prepay VAT precollection article → `PrepayVatcollArticleId`
//    (FK→`Articles` — "technical article... used when calculating the
//    VATs on recharge operations").
//  - Prepay recharge VAT → `PrepayRechargeVatId` (FK→`Vats`).
//  - VAT exemption → `PrepayArticleVatId` (FK→`Vats` — manual: "VAT rate
//    (only 0%) which will substitute the one of the article that is paid
//    using a prepaid amount"; matched by elimination against the remaining
//    unassigned Vat FK field on Shops, flagged as inferred from naming
//    since the manual doesn't literally spell out the raw field name).
//  - Prepay article mode → `PrepayArticleMode` (`double`, manual's own
//    "§ Options" lists exactly 2: [Article with VAT below or equal] /
//    [Article with VAT below or equal, except exemptions] — mapped 0/1 in
//    manual order, same manual-order-inferred treatment as other enum
//    fields in this app, flagged rather than independently confirmed).
//  - Voucher invoice VAT → `VoucherInvoiceVatId` (FK→`Vats`).
//  - VAT exemption priority → `VatExemptionPriority` (enum 0,1,2 — manual's
//    own "§ Options" list has exactly 3, in this order: Higher/Lower/
//    Proportional, mapped 1:1 onto the enum with no gaps, same low-risk
//    same-entity-enum treatment as `PricelevelBlockerMode`/`P2pProtocolType`
//    elsewhere in this app).
//  - Prepayment voucher balance VAT → `VoucherBalanceVatId` (FK→`Vats` —
//    manual: "VAT rate to be used for the payment of transactions with the
//    balance of vouchers loaded on a prepaid card").
//  - Deny modification of the template customer → `DenyModificationTemplate`
//    (boolean, nullable).
//  - Use advanced card number generation → `CardAdvancedGeneration`
//    (boolean, nullable).
//  - **"Wond Allow negative balance on prepay reset" has NO corresponding
//    field anywhere on the 94-field `Shops` entity** — checked directly
//    against both the reference doc and the raw swagger schema properties,
//    absent from both, and not documented in this manual edition either
//    ("Wond" strongly suggests a Web-Order-aNd-Delivery-module setting,
//    same family as the several other WOND-related tabs requested in this
//    same round that have zero Kumo backing at all — see
//    `ShopOrderAndDeliveryTab.jsx` and siblings). Rendered as a disabled,
//    explicitly-flagged checkbox for visual parity only.
//
// Same "save the shop first" gate + `updateKumoEntity(proxyCall,
// SHOPS_PATH, shopId, {...})` GET-merge-PUT pattern as every other focused
// Shops-field editor in this app.
const SHOPS_PATH = '/api/erp/1.0/Shops';
const DISCOUNTS_PATH = '/api/erp/1.0/Discounts';
const VATS_PATH = '/api/erp/1.0/Vats';
const ARTICLES_PATH = '/api/erp/1.0/Articles';

const PREPAY_ARTICLE_MODE_OPTIONS = [
  ['0', 'Article with VAT below or equal'],
  ['1', 'Article with VAT below or equal, except exemptions'],
];
const VAT_EXEMPTION_PRIORITY_OPTIONS = [
  ['0', 'Higher'],
  ['1', 'Lower'],
  ['2', 'Proportional'],
];

function labelOf(items, id) {
  if (id === null || id === undefined || id === '') return null;
  const it = (items || []).find((x) => x.Id === Number(id));
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

function Picker({ label, items, value, onChange }) {
  return (
    <div>
      <label className="opt">{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">None</option>
        {(items || []).map((it) => <option key={it.Id} value={it.Id}>{labelOf(items, it.Id)}</option>)}
      </select>
    </div>
  );
}

export default function ShopCustomersTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);
  const [discounts, setDiscounts] = useState([]);
  const [vats, setVats] = useState([]);
  const [articles, setArticles] = useState([]);

  const [prepayCashRevalId, setPrepayCashRevalId] = useState('');
  const [prepayCreditCardRevalId, setPrepayCreditCardRevalId] = useState('');
  const [prepayVoucherRevalId, setPrepayVoucherRevalId] = useState('');
  const [prepayVatId, setPrepayVatId] = useState('');
  const [prepayVatcollArticleId, setPrepayVatcollArticleId] = useState('');
  const [prepayRechargeVatId, setPrepayRechargeVatId] = useState('');
  const [prepayArticleVatId, setPrepayArticleVatId] = useState('');
  const [prepayArticleMode, setPrepayArticleMode] = useState('0');
  const [voucherInvoiceVatId, setVoucherInvoiceVatId] = useState('');
  const [vatExemptionPriority, setVatExemptionPriority] = useState('0');
  const [voucherBalanceVatId, setVoucherBalanceVatId] = useState('');
  const [denyModificationTemplate, setDenyModificationTemplate] = useState(false);
  const [cardAdvancedGeneration, setCardAdvancedGeneration] = useState(false);

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setPrepayCashRevalId(s.PrepayCashRevalId == null ? '' : String(s.PrepayCashRevalId));
    setPrepayCreditCardRevalId(s.PrepayCreditCardRevalId == null ? '' : String(s.PrepayCreditCardRevalId));
    setPrepayVoucherRevalId(s.PrepayVoucherRevalId == null ? '' : String(s.PrepayVoucherRevalId));
    setPrepayVatId(s.PrepayVatId == null ? '' : String(s.PrepayVatId));
    setPrepayVatcollArticleId(s.PrepayVatcollArticleId == null ? '' : String(s.PrepayVatcollArticleId));
    setPrepayRechargeVatId(s.PrepayRechargeVatId == null ? '' : String(s.PrepayRechargeVatId));
    setPrepayArticleVatId(s.PrepayArticleVatId == null ? '' : String(s.PrepayArticleVatId));
    setPrepayArticleMode(String(Math.round(Number(s.PrepayArticleMode ?? 0))));
    setVoucherInvoiceVatId(s.VoucherInvoiceVatId == null ? '' : String(s.VoucherInvoiceVatId));
    setVatExemptionPriority(String(s.VatExemptionPriority ?? '0'));
    setVoucherBalanceVatId(s.VoucherBalanceVatId == null ? '' : String(s.VoucherBalanceVatId));
    setDenyModificationTemplate(!!s.DenyModificationTemplate);
    setCardAdvancedGeneration(!!s.CardAdvancedGeneration);
  }
  async function loadDiscounts() {
    const result = await fetchKumoEntities(proxyCall, DISCOUNTS_PATH);
    if (result.ok && Array.isArray(result.data)) setDiscounts(result.data);
  }
  async function loadVats() {
    const result = await fetchKumoEntities(proxyCall, VATS_PATH);
    if (result.ok && Array.isArray(result.data)) setVats(result.data);
  }
  async function loadArticles() {
    const result = await fetchKumoEntities(proxyCall, ARTICLES_PATH);
    if (result.ok && Array.isArray(result.data)) setArticles(result.data);
  }

  useEffect(() => {
    if (shopId == null) return;
    Promise.all([loadShop(), loadDiscounts(), loadVats(), loadArticles()]).then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure customers
        parameters.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const num = (v) => (v === '' ? null : Number(v));
    const body = {
      PrepayCashRevalId: num(prepayCashRevalId),
      PrepayCreditCardRevalId: num(prepayCreditCardRevalId),
      PrepayVoucherRevalId: num(prepayVoucherRevalId),
      PrepayVatId: num(prepayVatId),
      PrepayVatcollArticleId: num(prepayVatcollArticleId),
      PrepayRechargeVatId: num(prepayRechargeVatId),
      PrepayArticleVatId: num(prepayArticleVatId),
      PrepayArticleMode: Number(prepayArticleMode),
      VoucherInvoiceVatId: num(voucherInvoiceVatId),
      VatExemptionPriority: Number(vatExemptionPriority),
      VoucherBalanceVatId: num(voucherBalanceVatId),
      DenyModificationTemplate: denyModificationTemplate,
      CardAdvancedGeneration: cardAdvancedGeneration,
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
        Confirmed against a real Admin screenshot ("Customers" tab) and the manual's own
        "Admin - Outlets - Customers" section — governs prepaid-card/recharge behavior for this Shop.
      </p>

      <div className="location-group">
        <div className="location-group-header">Customers parameters</div>
        <div className="row">
          <Picker label="Cash prepayment revaluation" items={discounts} value={prepayCashRevalId} onChange={setPrepayCashRevalId} />
          <Picker label="Credit card prepayment revaluation" items={discounts} value={prepayCreditCardRevalId} onChange={setPrepayCreditCardRevalId} />
          <Picker label="Voucher prepayment revaluation" items={discounts} value={prepayVoucherRevalId} onChange={setPrepayVoucherRevalId} />
        </div>
        <div className="row">
          <Picker label="Prepayment VAT" items={vats} value={prepayVatId} onChange={setPrepayVatId} />
          <Picker label="Prepay VAT precollection article" items={articles} value={prepayVatcollArticleId} onChange={setPrepayVatcollArticleId} />
          <Picker label="Prepay recharge VAT" items={vats} value={prepayRechargeVatId} onChange={setPrepayRechargeVatId} />
        </div>
        <div className="row">
          <Picker label="VAT exemption" items={vats} value={prepayArticleVatId} onChange={setPrepayArticleVatId} />
          <div>
            <label className="opt">Prepay article mode</label>
            <select value={prepayArticleMode} onChange={(e) => setPrepayArticleMode(e.target.value)}>
              {PREPAY_ARTICLE_MODE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <Picker label="Voucher invoice VAT" items={vats} value={voucherInvoiceVatId} onChange={setVoucherInvoiceVatId} />
        </div>
        <div className="row">
          <div>
            <label className="opt">VAT exemption priority</label>
            <select value={vatExemptionPriority} onChange={(e) => setVatExemptionPriority(e.target.value)}>
              {VAT_EXEMPTION_PRIORITY_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <Picker label="Prepayment voucher balance VAT" items={vats} value={voucherBalanceVatId} onChange={setVoucherBalanceVatId} />
        </div>

        <label className="checkbox-line" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={denyModificationTemplate} onChange={(e) => setDenyModificationTemplate(e.target.checked)} />
          <span>Deny modification of the template customer</span>
        </label>
        <label className="checkbox-line">
          <input type="checkbox" checked={cardAdvancedGeneration} onChange={(e) => setCardAdvancedGeneration(e.target.checked)} />
          <span>Use advanced card number generation</span>
        </label>
        <label className="checkbox-line" style={{ opacity: 0.6 }}>
          <input type="checkbox" disabled />
          <span>
            Wond Allow negative balance on prepay reset — shown for visual parity only;{' '}
            <strong>no corresponding field exists anywhere on the Shops entity in Kumo</strong> (checked
            directly against the API reference and the raw swagger schema), and this manual edition doesn't
            document it either. Likely a Web Order &amp; Delivery module setting, same as the other
            WOND-related tabs in this round. Not editable or saved from here.
          </span>
        </label>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
