# Addendum 13 — Copy/paste a Shop, and Shop/Location description mismatches allowed (2026-08-24, twenty-fourth follow-up)

## Request
"We must be able to duplicate a shop and assign it to another location to speed-up the creation of a new
shop. (Copy a shop, paste it to a location (changing the description and then it become editable for all
the other fields to make some little customizations). in case of a copy, the CODE needs to be added
before being able to save. The original one is not copied. Modify to allow location and shop description
mismatch. Just ask if the mismatch is intentional. If it is accept it."

Two changes, both in `ShopsManagerPage.jsx` (plus one removal in `LocationsManagerPage.jsx`):

## 1. Copy / Paste a Shop
- Each Shop row in the split-list table gets a new "Copy" button (alongside Archive/Delete).
  `handleCopyShop(row)` snapshots the shop's Main-definitions fields into `copiedShop` state via a new
  `formFromRow(row)` helper (factored out of what `selectRow` already built, so both share one mapping)
  — purely local/synchronous, no network call, the source Shop is never touched or mutated ("the
  original one is not copied" — it stays exactly as it was).
- A banner appears near the top of the page whenever a Shop is copied ("Copied X (from Y) — select a
  Location below and click 'Paste shop here'..."), with a "Clear copied shop" button. It persists across
  switching the selected Location on purpose, since pasting into a *different* Location than the copy's
  source is the entire point.
- Once a target Location is selected, a "Paste shop here (from X)" button sits next to "+ Add shop".
  Clicking it opens the create form pre-filled from the copy, except:
  - **Code is blanked** — the pre-existing `!createForm.Code` validation in `handleCreate` already
    requires a Code before Create will succeed, so pasting with no Code just surfaces that same "Code is
    required" error until one is typed, exactly as requested ("the CODE needs to be added before being
    able to save").
  - **Description defaults to the target Location's own Description**, not the copied Shop's old one —
    matching "changing the description" — and, like every other field, is then freely editable ("it
    become editable for all the other fields to make some little customizations").

## 2. Shop/Location Description mismatch allowed, confirmed via a prompt
Addendum 12 made a Shop's Description permanently locked to its Location's Description (no independent
editing at all) and had `LocationsManagerPage.jsx` silently cascade a Location Description edit onto
every child Shop. That got in the way of customizing a pasted/duplicated Shop's Description for its new
Location, so per explicit instruction it's relaxed:
- Both the create form and the edit form's Description field are ordinary editable text inputs again
  (still defaulting to the Location's Description as a starting point — "+ Add shop" and "Paste shop
  here" both pre-fill it that way — but nothing stops it from being changed).
- A new `descriptionMismatchOf(description, location)` helper flags whenever a Description differs from
  its Location's. Clicking "Create shop" or "Save" checks this first: if it's mismatched, an inline
  "This Shop's Description ('X') differs from its Location's Description ('Y'). Is this intentional?"
  box appears instead of saving immediately, with two choices — "Yes, keep it" (re-submits with
  `skipMismatchCheck: true`, saving the typed value as-is — the mismatch is simply accepted) or "No, use
  Location's" (resets the field to the Location's Description, no network call, so the admin can just
  hit Save again cleanly). Editing the Description field again always clears any pending prompt so a
  stale confirmation can never be reused against a changed value.
- `LocationsManagerPage.jsx`'s `syncShopDescriptionsForLocation` cascade (added in addendum 12) and its
  call in `handleSaveEdit`, along with the now-unused `SHOPS_PATH` constant that file had gained, were
  removed entirely — silently overwriting every child Shop's Description whenever a Location's own
  Description changes would blow away an intentionally-confirmed mismatch the moment someone edited the
  Location for an unrelated reason. A Shop's Description now only ever changes from "Manage Shops
  (tcPOS)" itself, each time through the same "is this intentional?" gate.

## Verification
- `npm run build` — clean, no errors.
- Adversarial subagent review of both files (`general-purpose` agent), covering: correct
  `skipMismatchCheck` bypass on all four call sites (Create, its own "Yes, keep it", Save, its own "Yes,
  keep it") with no path where a stale confirm box could be replayed against an edited value, or where a
  failed save could get permanently stuck; `descriptionMismatchOf` always compares against a freshly
  looked-up Location, never a stale one; `createForm.LocationId`/`editForm.LocationId` confirmed unused
  by both handlers (Location comes from `selectedLocationId`/`row.LocationId` directly) so leaving them
  unset after "+ Add shop"/paste is inert, not a bug; `handlePasteShop` guards a null
  `selectedLocationId`, clears stale mismatch/status state, and actually opens the form;
  `handleCopyShop` confirmed 100% local with zero network calls or mutation of the source Shop;
  `formFromRow` checked field-for-field against every field the create/edit bodies actually read — none
  dropped or mis-mapped; the Copy button's `stopPropagation()` confirmed to prevent it from also
  toggling the row's own open/close click handler; `LocationsManagerPage.jsx`'s cascade removal
  confirmed clean (no dangling references, `fetchKumoEntities` still used elsewhere in that file); no
  Description value is ever silently dropped or coerced to `undefined`/`null` on save. No bugs found.
