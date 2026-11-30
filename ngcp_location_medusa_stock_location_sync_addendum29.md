# Addendum 29 — Real inventory levels, variant/Inventory-Item SKU sync (2026-08-25, fortieth follow-up)

## Request
"inventory setting is missing from the Medusa part" — clarified: "There is a distinction between the
items that have an inventory and the others (e.g. a ride product doesn't have an inventory, it's
availability is managed in Hapio)" — then, from a real Medusa screenshot showing a variant's SKU and its
linked Inventory Item's own, separate SKU holding two different values: "when editing the SKU, we must
also edit the inventory SKU."

## What "inventory setting" actually meant
Addendum 27 had already added a "Manage inventory" on/off checkbox — but that's just a flag; it never
let you set actual stock quantities. This follow-up adds the real thing: a linked Article's Medusa
product tab now shows an **Inventory levels** grid — one row per Medusa Stock Location, with a quantity
field — but only when "Manage inventory" is switched on. When it's off, the tab explains why: some items
(a bookable/ride/service item, availability managed elsewhere — e.g. Hapio) genuinely have no Medusa
stock to track, and that's expected, not a gap. Saving pushes each entered quantity to Medusa's real
Inventory Item location-levels API (creating a level where none existed yet, updating one where it did).
A location left blank is never touched — this app only ever sets a level, never clears one on its own.

## Variant SKU and Inventory Item SKU are now kept in sync
The screenshot you shared showed something this app didn't know: a variant's own `sku` field and its
linked Inventory Item's own, separate `sku` field can hold two completely different values in real
Medusa (745662222 vs. 6501) — Medusa doesn't keep them in sync itself. Since this app only exposes one
SKU field, every save now pushes that same value to both places, and if the two are already out of sync
when you open a product, a warning shows the live Inventory Item SKU and says plainly that saving will
overwrite it to match.

## Verification
- `npm run build` — clean, before and after every fix below.
- Adversarial subagent review found one real bug: the "which Stock Locations already have a saved
  level" bookkeeping was read live off a shared, mutable reference during the save — so switching to a
  *different* Article while a save was still in flight for the first one could corrupt that first save's
  create-vs-update decision with the second Article's data. Fixed by snapshotting that bookkeeping the
  instant "Save changes to Medusa" is clicked, before any network call, and threading the snapshot
  through explicitly rather than re-reading shared state mid-save; also added a same-row double-click
  guard ("Saving…", button disabled) as a related safety net.
- Second, targeted verification pass confirmed the snapshot is taken before any `await`, the shared
  reference is no longer read anywhere in the save path, the busy-guard can't get stuck even if a
  network call throws outright, and the button never targets the wrong row.
