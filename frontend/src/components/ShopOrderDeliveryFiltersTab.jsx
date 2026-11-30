// Admin › Outlets › Outlets › "Order And Delivery Filters" tab — per a
// screenshot of the real Admin screen: an "Order Filters availability"
// grid (Filter / Sort Number), one default row showing "None".
//
// **No backing anywhere in Kumo** — same Web Order & Delivery (WOND)
// module finding as the sibling tabs in this round. Rendered for visual
// parity only, every control disabled.
export default function ShopOrderDeliveryFiltersTab({ shopId }) {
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
      <p className="opt">Order Filters availability</p>
      <table className="summary-table" style={{ opacity: 0.55 }}>
        <thead><tr><th>Filter</th><th>Sort Number</th></tr></thead>
        <tbody>
          <tr><td>None</td><td></td></tr>
        </tbody>
      </table>
    </div>
  );
}
