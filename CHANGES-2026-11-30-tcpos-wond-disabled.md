# 2026-11-30 — tcPOS (Kumo), WOND and TcposLabTillApi disabled

tcPOS and WOND are no longer part of the NextGen architecture. Yann: "grey out KUMO and WOND connection (disable
them). Grey out all tabs that are talking to KUMO or WOND", then "grey out usage of TcposLabTillApi connection
(optional) (disable it as well)".

## What changed
- **Connection panels**: the Kumo API, WOND and TcposLabTillApi panels are greyed out, every field and button in
  them is disabled, and they no longer auto-connect / auto-test at startup (new `disabled` prop on
  `ConnectionPanel.jsx`, `WondConnectionPanel.jsx` and `TcposLabConnectionPanel.jsx`). The status line shows
  "tcPOS: ⊘ Disabled", "WOND: ⊘ Disabled" and "TcposLabTillApi: ⊘ Disabled".
- **Tabs**: every route that talks to Kumo or WOND is flagged `tcpos: true` in `ROUTES` (`AppRoot.jsx`). It stays
  in the menu, greyed and struck through, with a tooltip, and cannot be opened; typing its address shows
  "Manage Countries" instead. The 20 tabs:
  - Generic: Step-by-step wizard, Quick Create, Manage Currencies, Manage Regions (tcPOS), Manage Locations,
    Ticket Booking (BookingEngine — its cart checks out through WOND and reads tcPOS shops), Manage Shops,
    Manage Tills, Manage Till Templates, Manage Articles, Manage Dietary Elements, Manage VATs,
    Manage VAT Overrides, Manage Price levels, Manage Visibility Criteria, Manage Shop Owners, Manage Shop Types,
    Manage Subsidies, Manage Vouchers, View Hierarchy.
  - IT NGCP Administration: tcPOS System Management.
  TcposLabTillApi was only used by Manage Shops (and its Order and Delivery sub-tab) and the cart — all already off.
- **Cart sidebar** hidden: it is only filled by the disabled Ticket Booking tab and pays through WOND.
- Default page is now the first enabled tab (Manage Countries); the section buttons jump to their first enabled tab.

## Not changed
- Manage Countries stays on: its "tcPOS" part is the simulator's own country list, it makes no Kumo call.
- No code was deleted: to bring a tab back, remove `tcpos: true` from its route; to bring a panel back, remove its
  `<DisabledPanel>` wrapper and `disabled` prop in `AppRoot.jsx`.
- Backend unchanged (the /api/proxy, /api/wond/proxy and /api/tcposlab/proxy routes still exist but nothing calls them).

## Tested (cloud build + headless browser)
20 tabs greyed, the three panels inert, 0 calls to /api/token, /api/proxy, /api/wond or /api/tcposlab on load
(with a TcposLabTillApi URL stored, so the old auto-test would have fired), disabled addresses (#/manage/shops,
#/wizard, #/hierarchy) land on #/manage/countries, no page errors.
