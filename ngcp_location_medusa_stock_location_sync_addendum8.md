# Addendum 8 — Shrunk the New/Edit Shipping Option forms on the full-width Manage Shipping page (2026-08-24, nineteenth follow-up)

## Report
Screenshot of the "New Shipping Option" form on the (recently promoted, full-width) "Manage Shipping"
page: the Currency/Region price table's Price column and the surrounding empty space stretched across
almost the entire, very wide page, leaving a single tiny input surrounded by a huge blank area. "In the
Shipping option, I should see only the shipping options. There is much more around. Make sure that the
table is following this change."

## Root cause
`#/manage/medusa-shipping` was added to `FULL_WIDTH_ROUTES` in addendum 5 (so the flat, 8-column
Shipping Options list — the actual reason it needed extra width — isn't cramped). But the New/Edit
Shipping Option forms (`optionFieldsEditor`'s `.field-overridden` wrapper in both the "New Shipping
Option" creation panel and an existing row's inline edit panel) have no width cap of their own, so they
simply inherit however wide the now-uncapped `.card`/`.wrap` is on a large monitor. Two things inside
them then stretch to fill that whole width with nothing to show for it: `.row > div{flex:1}` (the
Name/Type/Price type/Profile/Provider fields) and `table.summary-table{width:100%}` with its Price
column's `<input>` having no intrinsic size, so the browser gives it almost the entire remaining width.

## Fix
- `MedusaShippingTab.jsx`: added `maxWidth: 900` to both the "New Shipping Option" panel and the
  existing-row edit panel (`optionFieldsEditor`'s two call sites) — keeps the field row and everything
  nested in it (including the price table) at a readable width regardless of how wide the page itself
  gets. Also capped the Currency/Region price table specifically to `maxWidth: 480` with an explicit
  `width: 160` on the Price column header, so the Price input doesn't stretch to fill the rest of the
  900px form either.
- `LocationsManagerPage.jsx`: applied the identical price-table fix (`maxWidth: 480` on the wrapping
  div, `width: 160` on the Price column) to `ServiceZonesEditor`'s per-option price table — same root
  cause (Manage Locations is also a `FULL_WIDTH_ROUTES` entry), fixed for consistency between the two
  "Shipping option" editing UIs even though only the Manage Shipping screenshot was reported. Did NOT
  add a broader panel-level maxWidth there, since that page's zone editor already sits inside a
  narrower split-detail layout and wasn't reported as stretched — only its price table had the bug.

## Verification
`npm run build` — clean, no errors. Purely a CSS/layout change (inline `style` widths only, no markup
restructuring, no data/logic touched), so no adversarial subagent review was run for this one.
