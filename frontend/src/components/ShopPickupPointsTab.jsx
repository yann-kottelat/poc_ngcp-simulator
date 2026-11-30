// Admin › Outlets › Outlets › "Pickup Points" tab — per a screenshot of the
// real Admin screen: "Pickup points in this shop" / "Defines the pickup
// points in this shop", a single-column grid ("Pickup point"), empty.
//
// **No backing anywhere in Kumo** — no "PickupPoint"-anything entity
// exists anywhere in the raw swagger `paths` (~5223 schemas checked), same
// Web Order & Delivery (WOND) module finding as the sibling tabs in this
// round. Rendered for visual parity only, every control disabled.
export default function ShopPickupPointsTab({ shopId }) {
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
      <div className="location-group" style={{ opacity: 0.55 }}>
        <div className="location-group-header">Pickup points in this shop</div>
        <p className="desc" style={{ marginTop: 0 }}>Defines the pickup points in this shop</p>
        <table className="summary-table">
          <thead><tr><th>Pickup point</th></tr></thead>
          <tbody><tr><td><input type="text" disabled /></td></tr></tbody>
        </table>
      </div>
    </div>
  );
}
