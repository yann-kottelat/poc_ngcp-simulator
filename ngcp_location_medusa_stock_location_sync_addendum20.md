# Addendum 20 — Prices and units combobox fixes + push-to-either-side sync (2026-08-25, thirty-first follow-up)

## Request
Three screenshots (Article unit, UOM group, Article type comboboxes on the real "Prices and units" screen)
with: "fix the combobox in price and units as per the screenshots. Please also modify the pairing. It is
not only a matter of pairing but also enabling the possibility to push one article from Medusa or from
tcPOS to the other one."

## Combobox fixes

- **UOM group** (`UomGroupId`) was still a raw numeric-Id input — converted to a real `<select>` backed by
  a new `Groups`-shaped fetch of the Kumo `UomGroups` entity (`Code`/`Description`, same shape as
  `Groups`), confirmed live via the screenshot ("None" / "1 Liter" / "2 Kilograms").
- **Article type** (`ArticleType`) now has all three real, confirmed labels instead of two "unconfirmed"
  placeholders: 1 = Standard, 2 = "No drawer, no turnover", 3 = "In drawer, no turnover".
- **Article unit** (`MeasureUnitId`) was already a real API-backed select (fetches the live `MeasureUnits`
  list) — nothing to change there; the screenshot just confirms it renders correctly against real data.

## Pairing → pairing + push

The manual sync panel (added in addendum 18) only let you link two things that *already* existed on both
sides. Per this request, it now also supports one-directional creation:

- **Push to Medusa →** — pick only an unlinked tcPOS Article, and this creates a new Medusa product from
  it (same `createMedusaProductForArticle` helper the automatic "Create article" flow already uses) and
  links them. No starting prices are set here (this compact panel has no price grid) — set those
  afterward from that Article's own "Medusa product" tab.
- **← Push to tcPOS** — pick only an unlinked Medusa product, and this creates a new tcPOS Article from it
  (Code from the product's SKU or title, Description from its title) and links them. Every other required
  Article field is filled from its FIELDS-declared default except two that genuinely have none anywhere in
  this app — Visibility criteria and Article unit — so this flow surfaces two extra pickers for those,
  same as everywhere else in this app that treats them as a forced explicit choice.

Picking both an Article and a Medusa product still shows the original "Link" button (pair two existing
things, no creation). The panel's intro text and its earlier "Show sync panel" label were updated to match.

## Bug found and fixed during review
An adversarial review of the two new push actions found a real one: neither push button (nor the panel's
own "Link" button) had a busy-guard, so a double-click or a slow network response let a second call fire
before the first had updated state — for "Link" that's a harmless duplicate write, but for the two new push
actions it would create a **second** Medusa product or tcPOS Article, with the second link silently
overwriting the first in the ledger and leaving the first-created object orphaned and invisible. **Fixed**
by adding a shared `syncBusy` flag: all three actions now check it before starting, set it for the duration
of the call (wrapped in `try/finally` so it always clears even on an unexpected error), and their buttons
disable while it's set.

## Verification
- `npm run build` — clean, both before and after the bugfix above.
- Adversarial subagent review of the new push flows: confirmed the required-field body-construction loop
  in `handlePushMedusaToArticle` correctly covers every `required:true` FIELDS entry (four have no
  default — `Code`/`Description`/`VisibilityCriteriaId`/`MeasureUnitId` — all four handled explicitly);
  confirmed the Code-derivation fallback chain can't produce an empty string; confirmed a failed create
  is reported cleanly with no crash on the failure path; confirmed both push flows' `unlinkedArticles`/
  `unlinkedMedusaProducts` pickers correctly drop the just-created pairing without a manual refresh; found
  and I fixed the missing busy-guard described above. Re-verified by re-reading the fixed code path;
  rebuilt cleanly afterward.
