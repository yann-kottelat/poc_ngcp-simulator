# Addendum 23 — Discount/Print behaviour labels confirmed, new "Price approvals" tab (2026-08-25, thirty-fourth follow-up)

## Request
Two screenshots of the real "Discount/Supplement behaviour" and "Printing behaviour" dropdowns, plus a
screenshot of the real "Price approvals" tab, with: "Fix the VAT and Flags with these. Create the price
approval tab (in between the Prices and units and VAT and Flags)."

## Discount/Supplement behaviour and Printing behaviour — fully confirmed
Both dropdowns on "Vats and flags" previously had only their first value confirmed, with 1-3 (or 1-2)
shown as raw "unconfirmed" placeholders. Both are now fully labelled:
- Discount/Supplement behaviour: 0 = Discounts and supplements allowed, 1 = No discounts, 2 = No
  supplements, 3 = No discounts No supplements.
- Printing behaviour: 0 = NoForcePrinted, 1 = PrintOnlyNonFiscalDocument, 2 = AlwaysPrint.

## New "Price approvals" tab
Added between "Prices and units" and "Vats and flags", matching the real screenshot: a grid of Target
shop / Pricelevel / Old price / Valid from / Valid to / Approved / Approved on, backed by the real
`PriceChangeApprovals` Kumo entity. Target shop, Pricelevel, Old price, Valid from and Valid to are all
required (matches the schema); add/edit/remove works the same way as the existing VAT-overrides and
production-center-overrides grids elsewhere on this page.

"Approved" itself isn't a separate field in the schema — there's just one optional `ApprovalTimestamp`. So
the checkbox shown in the grid is directly clickable without opening the row for editing (matching how the
real screen's own checkbox appears to work): checking it stamps the current date/time as
`ApprovalTimestamp`; unchecking it clears that back to nothing. "Approved on" just displays that timestamp.

## Verification
- `npm run build` — clean.
- Adversarial subagent review: confirmed both relabelled option lists still wire correctly into
  `fieldOptions` with no duplicate keys; confirmed the new Price-approvals panel's required-field check
  correctly accepts a genuine `0` price instead of rejecting it as "missing"; confirmed its save-edit path
  strips only `ArticleId` before the PATCH, leaving every other required field intact; confirmed the
  directly-clickable "Approved" checkbox can't corrupt an in-progress row edit (worst case is a stale
  display until the list next refreshes — not data corruption); confirmed both tab-dispatch branches use
  the correct entity Id and don't collide with the existing tabs. No issues found.
