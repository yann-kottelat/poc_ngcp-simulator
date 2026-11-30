// Admin › Outlets › Outlets › "OND Order Statuses Timeslot Manager" tab —
// per a screenshot of the real Admin screen: a "Use configuration at
// system level" checkbox (checked) and a fixed 15-row grid of order
// statuses (Draft/Ordered/ReadyToBePrepared/Prepared/ReadyToBeDelivered/
// InDelivery/Delivered/Contested/Closed/PendingCreditNote/
// ClosedAndTransaction/Deleted/DeletedAndReplaced/AutomaticallyDeleted/
// ClosedNotDelivered) with a "Statuses excluded for timeslot capacity"
// checkbox column (Deleted/DeletedAndReplaced/AutomaticallyDeleted ticked
// in the screenshot).
//
// **No backing anywhere in Kumo** — same Web Order & Delivery (WOND)
// module finding as the sibling tabs in this round. The 15 status names
// and which three are pre-ticked are copied verbatim from the screenshot
// for visual accuracy, but this is purely a static display — not fetched
// from anywhere, not editable, not saved (matches the screenshot's own
// greyed-out row styling, which suggests even the real screen only enables
// editing once "Use configuration at system level" is unticked).
const ORDER_STATUSES = [
  'Draft', 'Ordered', 'ReadyToBePrepared', 'Prepared', 'ReadyToBeDelivered', 'InDelivery', 'Delivered',
  'Contested', 'Closed', 'PendingCreditNote', 'ClosedAndTransaction', 'Deleted', 'DeletedAndReplaced',
  'AutomaticallyDeleted', 'ClosedNotDelivered',
];
const EXCLUDED_BY_DEFAULT = new Set(['Deleted', 'DeletedAndReplaced', 'AutomaticallyDeleted']);

export default function ShopOndTimeslotManagerTab({ shopId }) {
  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here.
      </p>
    );
  }

  return (
    <div style={{ marginTop: 4 }}>
      <p className="desc" style={{ color: '#b00020' }}>
        Not backed by Kumo — no matching field or entity exists anywhere in the API this app talks to, and
        the manual doesn't document this screen either. Shown disabled for visual parity only; likely a Web
        Order &amp; Delivery (WOND) module setting outside this app's data source.
      </p>
      <label className="checkbox-line"><input type="checkbox" checked disabled /><span>Use configuration at system level</span></label>
      <table className="summary-table" style={{ opacity: 0.55, marginTop: 8 }}>
        <thead><tr><th>Order Status</th><th>Statuses excluded for timeslot capacity</th></tr></thead>
        <tbody>
          {ORDER_STATUSES.map((s) => (
            <tr key={s}><td>{s}</td><td><input type="checkbox" checked={EXCLUDED_BY_DEFAULT.has(s)} disabled /></td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
