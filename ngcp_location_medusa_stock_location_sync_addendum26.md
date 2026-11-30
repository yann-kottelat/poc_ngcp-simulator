# Addendum 26 — Green flag on Manage Dietary Elements (2026-08-25, thirty-seventh follow-up)

## Request
"add a green flag for the dietary management"

## What changed
Added `completed: true` to the `#/manage/dietary-elements` route entry in `AppRoot.jsx` — same plain
marker already used on 7 other tabs (Countries, Currencies, Regions, Locations, Shipping, Shops,
Articles), putting a green flag in front of its label in the top nav. No other behaviour tied to it.

## Verification
- `npm run build` — clean. Trivial one-line change following an already-established, already-reviewed
  convention, so no separate adversarial review pass was needed.
