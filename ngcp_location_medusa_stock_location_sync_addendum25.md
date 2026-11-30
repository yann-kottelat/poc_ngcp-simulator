# Addendum 25 — New "Manage Dietary Elements" tab, green flag on Manage Articles (2026-08-25, thirty-sixth follow-up)

## Request
"is the list of the attributes or so editable with KUMO. Please create a tab for the dietary elements
edition" — plus, mid-turn: "add a green flag for the articles tab."

## Is the Dietary attribute list editable via Kumo?
Yes. `CustomAttrCategories` and `CustomAttributes` — the two real Kumo entities addendum 24's Dietary
tab is itself built on — are ordinary Kumo entities like every other one this app manages, so they take
the same generic create/edit/delete every other manager page here already uses. The reference doc's
"in: X · out: Y" notation under each entity's heading looked at first like it might be a read/write
permission marker, but re-reading the doc's own legend ("Rank | Entity | Degree | In | Out | Fields |
Domain" / "...ranked by total degree (in + out connections)") confirmed it's actually just
FK-relationship graph degree — how many other entities reference this one and vice versa — and says
nothing about which HTTP verbs an entity accepts.

## New "Manage Dietary Elements" tab
A new top-level tab, right after Manage Articles, with two inner sub-tabs:

- **Categories** — full create/edit/delete on `CustomAttrCategories` (Code, Description, Printable,
  System category). This is what defines "Properties"/"Other Information"/"Nutritional Values"/
  "Allergens" as categories in the first place, plus lets you add a fifth one if tcPOS is ever
  reconfigured with one.
- **Attributes** — full create/edit/delete on `CustomAttributes` (Attribute name, Category, Attribute
  type, Code, Short name), with Category as a live dropdown fed by whatever Categories exist. This is
  what defines individual attributes like "Gluten-free" or "Calcium" and which category each belongs to.

This is separate from — and feeds — addendum 24's existing Dietary tab on Articles: that tab lets you
set an attribute's *value* for one specific Article; this new tab lets you define what attributes and
categories *exist* in the first place. Create an attribute here, then go give it a value per-Article on
the Articles page's own Dietary tab.

One thing flagged rather than guessed at, carried over from addendum 24: `AttributeType` is a real 0-7
enum, but the tcPOS manual only names 7 labels for those 8 values and never states the numeric mapping —
so this tab leaves it as a plain number field, labeled as unconfirmed, rather than guessing at a
dropdown that might be wrong.

No archive step for either entity, same reasoning `VatOverridesManagerPage.jsx` already uses for
itself: nothing else in this app reads these two entities through the archive ledger (the Dietary tab's
own value-reading panel reads them live), so there's nothing to hide from a picker — just a real
create/edit/delete against tcPOS. This also avoids a Program.cs change to the archive ledger's hardcoded
entity-type switch, which this sandbox has no way to compile-verify.

## Green flag on "Manage Articles"
Added `completed: true` to that route, same plain marker already used on 6 other tabs (Countries,
Currencies, Regions, Locations, Shipping, Shops) — puts a green flag in front of its label in the top
nav, no other behaviour tied to it.

## Verification
- `npm run build` — clean, before and after the fix below.
- Adversarial subagent review: confirmed the checkbox/required-field interaction can't false-reject a
  legitimate unchecked box (moot here since no checkbox field is also required); confirmed the
  Category picker's blank placeholder can't be confused with a genuine Category Id 0; confirmed
  `AttributeType`'s default of 0 is actually sent, not dropped as falsy; confirmed no leftover archive
  references anywhere in the new file; confirmed the AppRoot.jsx wiring (import, route entry, render
  line, the Articles `completed: true` addition) is all correctly formed with no duplicates and no
  effect on unrelated logic (e.g. `FULL_WIDTH_ROUTES`); confirmed a stale/deleted Category can't be
  silently reused when rendering an Attribute's label. It found one real gap: creating, renaming, or
  deleting a Category didn't refresh the Attributes tab's own Category dropdown/label until you
  manually clicked "Refresh list" or revisited the Categories tab — fixed so all three actions
  (create/edit/delete) now refresh that shared picker data immediately. Rebuilt clean after the fix.
