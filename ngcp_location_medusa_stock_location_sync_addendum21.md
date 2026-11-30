# Addendum 21 — Subsidy group fix, "Vats and flags" tab, Medusa orphans in the Articles list (2026-08-25, thirty-second follow-up)

## Request
A screenshot of the real tcPOS "Articles definition > Vats and flags" admin screen, with: "subsidy group
must be also showing groups. Upgrade the current VAT tab and call it VAT and Flags. Upgrade the list below
to also get Medusa orphans if any." Three asks.

## 1. Subsidy group — corrected to a plain Groups lookup
The previous round (addendum 19) built `SubsidyGroupId` as a lookup over the schema's own `SubsidyGroups`
join entity (`SubsidyId` / `GroupId` / `SubsidizedPercent`), on the theory that the schema's FK annotation
was authoritative. Per this explicit correction, it now resolves against the plain `Groups` list instead —
exactly like Group A-D and Abc group. All the `SubsidyGroups`-specific machinery from that round
(`SUBSIDY_GROUPS_PATH`, the `subsidyGroups` state, `subsidyGroupLabel`, `subsidyGroupOptions`, and the
`groupsById` helper that existed only to support it) was removed outright rather than left dead.

## 2. "Vats and flags" tab
The old standalone VAT tab is gone; in its place, `TABS` now has `{ key: 'vatflags', label: 'Vats and
flags' }`, matching the screenshot's tab name. It merges:
- Vat 1-4 (unchanged, still real selects backed by the `Vats` entity).
- Twelve flag fields that previously sat in an unconfirmed "Behavior flags (unplaced)" tab, now confirmed
  live against the screenshot: Discount/Supplement behaviour, Non food, Print coupon, Printing behaviour,
  Prompt price, No price override, Excluded from service, Not returnable, Excluded from promotions,
  Approve price change, Allow prepay, Multiple quantities for price barcodes. The remaining "Behavior
  flags" tab now holds only the 8 fields that are still unconfirmed against any screenshot.
- A new per-Region VAT overrides sub-panel — tcPOS's own `ArticleVatOverrides` table (Region, optional
  Country/State, optional Vat 1-4 that take priority over the Article's own Vat 1-4 for that Region),
  rendered as a small add/edit/remove grid under the main Vat 1-4 selects, same shape as the existing
  Article×Pricelevel Prices panel on the "Prices and units" tab.

Two of the twelve flags — "Excluded from promotions" and "Allow prepay" — are declared as `select` fields
in this app's schema (their real values apparently aren't plain booleans), but the screenshot shows them as
plain checkboxes. They're now rendered as checkboxes that write `'1'`/`'0'` under the hood, so the field
still round-trips correctly through this app's existing save/validation logic without changing what's
actually sent to the server.

## 3. Medusa orphans now show in the main Articles list
Previously, a Medusa product with no linked tcPOS Article was only visible by opening the collapsible sync
panel. Now the main list itself appends one row per such orphan, right after the real Article rows —
shown with a "Medusa only — no tcPOS Article" pill and a one-click "Push to tcPOS →" button that jumps
into the sync panel with that product pre-selected (you still pick Visibility criteria/Article unit there,
same as pushing from the panel directly — nothing new was duplicated, it just saves you from hunting the
product out of a dropdown). A hint line under the table also gives a plain count. The underlying Medusa
product list now loads as soon as the page opens (previously only once the sync panel had been opened at
least once), so this works without any extra clicks.

## Bugs found and fixed during review
Two adversarial reviews ran — one for the tab/subsidy-group change, one for the orphan-list change.

- **VAT overrides edit couldn't clear a field.** The add-row and edit-row forms shared one body-builder
  that omits a blank optional field from the request entirely — correct for adding a fresh row, but wrong
  for editing one: clearing a previously-set Country/State/Vat1-4 and saving silently left the old value in
  place server-side (the field was just missing from the PATCH, not nulled). Fixed by giving the
  body-builder an edit-mode flag that sends `null` explicitly for a blank field during edit.
- **Empty list message could vanish.** The "No Articles" placeholder text wasn't aware of Medusa sign-in
  state — if a user had zero Articles and later signed out of Medusa (which doesn't clear the cached orphan
  list), the table area would render nothing at all instead of either the orphan rows or the placeholder
  message. Fixed by gating the placeholder correctly on `medusaSignedIn`.
- **Redundant concurrent fetch possible.** The new eager load-on-mount and the pre-existing
  load-on-panel-open could both fire the same `GET /admin/products` request if they raced before the
  first one's result had been recorded — harmless (idempotent read, same data both times) but wasteful and
  could flicker the status line. Fixed with a synchronous ref-based in-flight guard.

## Verification
- `npm run build` — clean, after every step (the Subsidy-group/tab changes, then the orphan-list addition,
  then each bugfix).
- Two adversarial subagent reviews: one covering the FIELDS reshuffle/Subsidy-group fix/new VAT-overrides
  panel (confirmed no field rendered twice or dropped across the reshuffled tabs, confirmed the
  checkbox-over-select mapping for the two reinterpreted flags is safe end-to-end, confirmed no leftover
  reference to the removed Subsidy-group machinery, found and I fixed the VAT-override edit-clearing bug
  above); one covering the Medusa-orphans list addition (confirmed no key collisions or table-layout issues,
  traced the sync panel's own branch logic to confirm "push a pre-selected orphan" correctly shows the
  push-only UI rather than the two-sided link UI, found and I fixed the two state-timing issues above).
  Rebuilt clean after each fix.
