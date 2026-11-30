// Admin › Outlets › Outlets › "Order and Delivery Order Status" tab — per a
// screenshot of the real Admin screen: a grid (Order Status dropdown /
// Timeout Blink / Timeout Sound / Timeout Delete Order / Number of days),
// empty in the screenshot except for a blank insert row.
//
// **No backing anywhere in Kumo** — same Web Order & Delivery (WOND)
// module finding as the sibling tabs in this round (see
// `ShopOrderDeliveryDepositTab.jsx`'s header comment for the full sweep).
// Rendered for visual parity only, every control disabled.
export default function ShopOrderDeliveryOrderStatusTab({ shopId }) {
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
      <table className="summary-table" style={{ opacity: 0.55 }}>
        <thead>
          <tr><th>Order Status</th><th>Timeout Blink</th><th>Timeout Sound</th><th>Timeout Delete Order</th><th>Number of days</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><select disabled><option>—</option></select></td>
            <td><input type="text" disabled /></td>
            <td><input type="text" disabled /></td>
            <td><input type="text" disabled /></td>
            <td><input type="text" disabled /></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
