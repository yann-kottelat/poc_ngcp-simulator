# Addendum 12 — Manage Shops restructured to start from the Location (2026-08-24, twenty-third follow-up)

## Request
"Modify the manage shops tab. rename it to Manage Shops (tcPOS). The edition must start from the
location. Use the same structure as already defined. We must enable the addition of more than one shop
attached to a single location. In our case until further notice we will just have a 1-1 relation. The
shop description must follow the location description. For the migration, please ask if the description
differs from the location description."

Resolved three structural ambiguities via AskUserQuestion before writing any code:
1. Where Shop editing lives — user corrected the recommended option ("move it into the Location tab")
   with: "Actually I want to keep the tab for the edition, I want to select a location and then add the
   shop under". So editing stays in "Manage Shops (tcPOS)" itself, restructured around a Location picker
   rather than moved into `LocationsManagerPage.jsx`.
2. Description sync tightness — "Always synced, not independently editable" (the recommended option).
3. Migration UI shape — "One-time reconciliation screen listing every mismatch" (the recommended
   option).

## Changes

### 1. Nav label
`AppRoot.jsx`: `#/manage/shops` label "Manage Shops" → "Manage Shops (tcPOS)".

### 2. `ShopsManagerPage.jsx` — Location-scoped editing
Replaced the old flat "every Shop across every Location" list with a two-step flow:
- A searchable Location picker (Code/Description/Shop-count table, click to select) now sits at the top
  of the page. Nothing else — no create form, no shop list — renders until a Location is picked
  (`selectedLocationId` state).
- Once a Location is selected, the existing create-shop flow (the full ~25-tab "Main definitions" +
  Shop-types + Scheduled/Permanent conversions + ... surface, unchanged) and the existing
  list-then-select `.split-layout` detail panel are both scoped to that Location's own Shops
  (`locationShops = visibleItems.filter(it => it.LocationId === selectedLocationId)`) instead of every
  Shop in the deployment. The create form's Location field is now a locked, disabled display (no
  dropdown) — a Shop's Location is fixed at creation and can't be changed from this page afterward
  (deliberate: "the edition must start from the location" reads as Location-scoped editing, not
  Location-reassignment; moving a Shop to a different Location isn't a use case that came up).
- "+ Add shop" reveals the create form (`showCreateForm` state) scoped to the selected Location, with a
  "Cancel" button next to "Create shop" to dismiss it without creating anything. Nothing in the data
  model or this UI caps a Location at one Shop — `Shop.LocationId` was already a plain FK with no
  uniqueness constraint — so "more than one shop attached to a single location" already works; a hint
  line above "+ Add shop" surfaces the current count once a Location already has at least one Shop, per
  the user's own framing that real deployments should stay 1-1 "until further notice" without this page
  enforcing it.
- The list/detail table's "Location" column was dropped (redundant now that the whole list is scoped to
  one Location); "Id" through "Actions" otherwise unchanged.

### 3. Description always follows the Location's Description
Per "Always synced, not independently editable":
- Both the create form and the edit form's Description field became a disabled, read-only display —
  pre-filled from the selected/parent Location's own Description, never a typed input. `handleCreate`
  sends `Description: selectedLocation?.Description`; `handleSaveEdit` recomputes it fresh from
  `locations.find(l => l.Id === row.LocationId)?.Description` rather than trusting `editForm`, so even a
  stale open panel writes the currently-correct value on Save.
- The other half: `LocationsManagerPage.jsx`'s own `handleSaveEdit` (editing a Location) now calls a new
  `syncShopDescriptionsForLocation(locationId, description)` whenever the Location's Description
  actually changed — it fetches every Shop, updates every one already attached to that Location whose
  Description doesn't match yet, and reports how many were synced (or failed) alongside the Location's
  own save status. This means a Shop's Description stays correct even if "Manage Shops (tcPOS)" is never
  reopened after a Location's Description changes.

### 4. One-time "Shop description migration" panel
New section at the very top of `ShopsManagerPage.jsx` (above the Location picker), visible only while at
least one mismatch exists and shrinking as each is resolved: lists every Shop whose stored Description
doesn't match its own Location's Description (almost entirely pre-existing data, from before this rule
existed) with, per row, "Use Location's" (overwrite the Shop) or "Use Shop's" (overwrite the Location,
then cascade that same Description to every OTHER Shop already under that Location too, so they don't
just become the next round's mismatches).

### 5. Bug caught by adversarial subagent review, fixed before delivery
`createShopWithRetry`'s existing Location-FK-not-yet-visible race (a documented, previously-harmless
edge case — see this file's own comment above that function) can occasionally confirm a different
`LocationId` than the one this page had selected when creating a Shop. Pre-refactor (flat list) this
didn't matter; post-refactor, the newly Location-scoped list/detail view would have silently hidden the
just-created Shop (it'd exist correctly in tcPOS, but `locationShops` still filtered by the old,
now-wrong `selectedLocationId`). Fixed by following `finalLocationId` — `setSelectedLocationId` is
called if it differs from what was selected, so the new Shop stays visible. Every other angle the
reviewer checked (Code/canCreateShop validation still intact, no stale `editForm.Description` ever sent,
`editForm.LocationId` unused now but harmless, no leftover `visibleItems` references, JSX
fragment/ternary nesting balanced, migration-panel sibling cascade excludes its own source shop and uses
fresh state, `syncShopDescriptionsForLocation` compares against the correct pre-edit row, no artificial
1-shop-per-Location cap) came back clean.

## Verification
- `npm run build` — clean, no errors, both before and after the fix above.
- Adversarial subagent review (`general-purpose` agent) of both `ShopsManagerPage.jsx` and
  `LocationsManagerPage.jsx` in full — found and this session fixed the one bug described in section 5;
  no other issues reported after a second pass covering every specific risk called out in the review
  brief (create validation, stale Description leakage, dead `editForm.LocationId`, stale `visibleItems`
  references, JSX nesting, cascade stale-closure risk, Location-sync raciness, multi-shop capping,
  `locationLabel` correctness).
