import MedusaStoreTab from '../components/MedusaStoreTab.jsx';

// Top-level "Basic Medusa Configuration" tab (see AppRoot.jsx's ROUTES) — a home for settings that
// live directly on Medusa's own entities, as opposed to the tcPOS/Kumo-side Manage pages elsewhere in
// this nav, or the per-country wizard/Quick Create flows that create Medusa Regions as a side effect.
// Used to also hold a "Shipping" sub-tab (MedusaShippingTab.jsx, added 2026-08-24 per "Create a tab to
// manage the Shipping options and shipping profiles in Medusa") behind its own `.tab-strip` — moved out
// to its own top-level "Manage Shipping" route (2026-08-24, sixteenth follow-up, explicit instruction:
// "Move the 'Shipping' tab in the main 'Generic' tab. Make it full screen.") once its flat, store-wide
// tables needed more width than this page's narrower `.card` could give them; see AppRoot.jsx's ROUTES/
// FULL_WIDTH_ROUTES for where it lives now. Only Store is left here for the moment — likely next
// candidates for a future sub-tab (or their own top-level route, following Shipping's lead) are Sales
// Channels and Stock Locations (see
// medusa_store_sales_channel_pattern.md/medusa_store_tcpos_root_region_feasibility.md).
export default function MedusaConfigPage({ medusaCallCtx, medusaSignedIn }) {
  return (
    <div className="card">
      <h2>Basic Medusa Configuration (Vx)</h2>
      <p className="desc">
        Configuration and settings that live directly on Medusa's own entities. Distinct from the
        per-country wizard/Quick Create flows, which create a Medusa Region as one step among several —
        this page is for editing Medusa-side objects on their own.
      </p>

      {!medusaSignedIn ? (
        <p className="desc">Sign in to Medusa (see the connection status at the top of the page) to manage this.</p>
      ) : (
        <MedusaStoreTab medusaCallCtx={medusaCallCtx} medusaSignedIn={medusaSignedIn} />
      )}
    </div>
  );
}
