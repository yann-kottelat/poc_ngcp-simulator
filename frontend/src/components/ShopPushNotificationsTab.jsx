// Admin › Outlets › Outlets › "Push Notifications" tab — per a screenshot
// of the real Admin screen: "Push notifications to be notified" /
// "Defines if the new event has to be notified", a grid (Event type /
// Enabled / Title / Message / Receivers dropdown / Validity).
//
// **No backing anywhere in Kumo** — no "PushNotification"-anything entity
// exists anywhere in the raw swagger `paths` (~5223 schemas checked), same
// Web Order & Delivery (WOND) module finding as the sibling tabs in this
// round. Rendered for visual parity only, every control disabled.
export default function ShopPushNotificationsTab({ shopId }) {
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
        <div className="location-group-header">Push notifications to be notified</div>
        <p className="desc" style={{ marginTop: 0 }}>Defines if the new event has to be notified</p>
        <table className="summary-table">
          <thead><tr><th>Event type</th><th>Enabled</th><th>Title</th><th>Message</th><th>Receivers</th><th>Validity</th></tr></thead>
          <tbody>
            <tr>
              <td><input type="text" disabled /></td>
              <td><input type="checkbox" disabled /></td>
              <td><input type="text" disabled /></td>
              <td><input type="text" disabled /></td>
              <td><select disabled><option>—</option></select></td>
              <td><input type="text" disabled /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
