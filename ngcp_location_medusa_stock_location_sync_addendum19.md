# Addendum 19 — Main definitions: real Behavior options + Group A-D/Subsidy/Abc as real lookups (2026-08-25, thirtieth follow-up)

## Request
A screenshot of the real tcPOS "Behavior" combobox (Sell Article / Addition / Container / Supplement) with:
"on the main definition tab, match the comboboxes with the screenshots and the text here: Group A to Group
D, Subsidy group, abc group: List of the groups (from API)".

## What changed

### "Behavior" is a synthetic control, not the `ArticleType` field
The screenshot revealed that "Behavior"'s real options (Sell Article/Addition/Container/Supplement) don't
fit `ArticleType`'s schema-declared range (`enum(1,2,3)` — only 3 values, but 4 options shown). This
schema already has three real, independent booleans named almost exactly the same as three of those
options: `IsAddition`, `IsContainer`, `IsSupplement`. "Behavior" turns out to be a single-select
*view* over those three booleans, not `ArticleType` at all — "Sell Article" simply means none of the three
is set.

This also resolves the label conflict flagged in the previous addendum (18): "Article type" on the Prices
and units tab genuinely is the real `ArticleType` field (value 1 confirmed live as "Standard" from an
earlier screenshot), and "Behavior" on Main definitions is this separate synthetic control — they were
never the same field, so there's nothing left to reconcile.

Implementation: `ArticleType`'s FIELDS entry moved to tab `'pricesunits'` (label "Article type"), and
`mainDefinitionsSection`'s "Behavior" select is now backed by two small helper functions —
`behaviorValueFromForm(form)` (reads which of the three booleans is set) and `applyBehaviorValue(onChange,
value)` (sets exactly one true, the other two false) — rather than a FIELDS entry. `IsAddition`/
`IsContainer`/`IsSupplement` are still individually editable as checkboxes on the Behavior flags tab too —
same underlying state either way, just two different controls over it.

### Group A-D, Subsidy group, Abc group are now real lookups
Per the explicit instruction, these six fields changed from raw numeric-Id inputs to proper `<select>`s:
- `GroupAId`/`GroupBId`/`GroupCId`/`GroupDId`/`AbcGroupId` — all a direct FK to the Kumo `Groups` entity
  (confirmed by the schema for `AbcGroupId`; assumed the same for `GroupAId-D` given the identical naming
  and the instruction grouping them together), fetched into a new `groups` list and labelled the same way
  `PricelevelsManagerPage.jsx` already labels its own `GroupId` picker (Code — Description).
- `SubsidyGroupId` — the schema's `SubsidyGroups` entity isn't itself a simple Code/Description list (it's
  a join row: `SubsidyId`, `GroupId` → `Groups`, `SubsidizedPercent`), so its dropdown label is assembled
  as "Subsidy {SubsidyId} — {resolved Group label} ({percent}%)", resolving the nested `GroupId` through
  the same `groups` list fetched above.

Both new lists (`Groups`, `SubsidyGroups`) load alongside the page's other reference lookups in
`loadItems`.

## Verification
- `npm run build` — clean.
- Adversarial subagent review of the synthetic Behavior mapping (confirmed the three sequential `onChange`
  calls compose correctly since all three go through functional-updater `setState`, confirmed checkbox
  fields are always genuine booleans through `defaultFormState`/`formStateFromRow` so the synthetic
  read/write never sees a stringified value) and the new Group/Subsidy-group lookups (confirmed the new
  `useMemo` is called unconditionally in hook order, confirmed optional unselected selects still correctly
  omit the field from the create payload rather than sending `0`/`NaN`, confirmed no stale "Behavior =
  ArticleType" reference remains anywhere in the file) — no issues found.
- ⚠️ Still unconfirmed and worth double-checking: whether `GroupAId`/`GroupBId`/`GroupCId`/`GroupDId`
  really reference the same `Groups` entity as `AbcGroupId` (the schema dump has no explicit FK annotation
  for those four specifically) — flagging in case the real admin screen resolves them against a different
  list.
