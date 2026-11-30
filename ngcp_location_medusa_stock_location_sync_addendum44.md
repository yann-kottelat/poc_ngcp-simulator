# Addendum 44 — New: Voucher management tab (tcPOS) (2026-08-26)

## What you asked for
"Please create a voucher management tab (tcPOS)."

## What's new
A new **Manage Vouchers** tab (`#/manage/vouchers`, listed under "Generic" in the nav), covering
tcPOS's `Vouchers` entity end to end — create, edit every field, archive/unarchive (hide from this app's
own dropdowns only, same as every other reference-data tab), and delete (a real DELETE against tcPOS).
Same list-on-the-left/detail-panel-on-the-right shape as Manage Subsidies/Manage Price levels. Vouchers
had never been read or touched anywhere in this app before this.

Every field and its own description comes from two sources cross-checked against each other, not a
screenshot (none was available):
- `kumo_api_reference_full_v2.md`'s own `Vouchers` schema (18 fields).
- This installation's own live SQL Server schema dump — its column-level descriptions give an exact,
  first-party sentence for every field (e.g. "Voucher mode, 0 for value, 1 for percent", "When true, a
  cash refund can be given if this voucher is not fully spent"), which the API reference alone doesn't
  provide. Every field's hint text on the new page quotes that description directly.

Fields: Code, Description (translatable, max 20 — shorter than most other entities' Description field,
confirmed from the schema itself, not a typo), Visibility criteria, Payment, Voucher mode (Fixed
value/Percentage — the picked mode shows either the Value or the Percent field, not both), the four
behavior checkboxes (Valid, Cash refund if not fully spent, Use in prepayment, Can pay non-food
articles), and four optional links: Issuing company, Discount, Prepay revaluation, Revaluation, ABC
group.

One thing worth flagging: `PrepayRevaluationId`/`RevaluationId` aren't documented as foreign keys at all
in the Kumo API reference (their FK column is blank there) — but the live SQL schema's own foreign-key
constraints (`fk_voucherreval_discounts`, `fk_voucherreval`) show both actually point at `Discounts`,
the same table `DiscountId` itself points at. Built from that, since it's a real constraint straight
from the database, not a guess — but it's the one place this page goes beyond what the API reference
alone would have supported, so worth double-checking against a real Admin screenshot if you have one.

## A real bug found (and fixed) while wiring this up
Vouchers' Archive/Unarchive needed a new case in the backend's archive bookkeeping — while adding it, two
EXISTING tabs turned out to be missing theirs entirely: **Manage Subsidies** and **Manage Price levels**
have always called this with `"subsidies"`/`"pricelevel"`, but the backend's switch never had matching
cases for either — every Archive/Unarchive click on those two tabs has been silently 400'ing (the
frontend doesn't surface the failure, so the button visually toggles but nothing is actually saved, and
it reverts on your next page reload). Fixed all three — `pricelevel`, `subsidies`, and the new `voucher`
— in the same backend change.

## Disclosure: backend change, not compiled here
This addendum's fix lives entirely in `backend/Program.cs` (C#/.NET 10) — three new `List<int>`
properties on the store class, plus three new `switch` cases in the archive GET/POST endpoints. As with
every backend change in this project, **this sandbox has no `dotnet` SDK**, so it could not be compiled
or run here. The change follows the exact same pattern already used 9 times over in that same file (a
mechanical addition, not new logic), so risk is low, but please run `dotnet build` (or just start the
backend) after unzipping to confirm it compiles clean before relying on it.

## Verification
- `npm run build` (frontend) — clean.
- Backend: **not compiled** — see disclosure above. Please build/run it and try Manage Vouchers'
  Archive button, then reload the page and confirm the archived state actually persisted (that's also
  the right way to confirm the Subsidies/Price levels fix, since both were silently broken before).
