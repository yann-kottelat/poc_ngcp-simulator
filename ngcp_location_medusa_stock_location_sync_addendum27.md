# Addendum 27 — Unlink/one-system delete, richer Medusa push fields, split Medusa/Linked columns (2026-08-25, thirty-eighth follow-up)

## Request
"Add a way to unlink products and to remove from one system only" — then, mid-turn: "Add the description
when pushing to medusa, the possiblity to set the status, to define the SKU, to set the sales channel(s)"
— then, mid-turn again: "EAN, UPC, Barcode as well, manage inventory" — then, mid-turn once more: "in the
table, separate the medusa column in 2 (Medusa product and linked)".

## Unlink and single-system removal
This app already tracked Article↔Medusa-product pairs in its own local ledger rather than any real FK, so
all of this builds on that ledger without touching either backend's own delete/relationship model:

- **Unlink** — the existing ledger-only "forget the pairing" action is now clearly labelled "Unlink (both
  stay)" on a linked Article's own Medusa product tab, with a tooltip spelling out that neither the tcPOS
  Article nor the Medusa product is touched — just the pairing.
- **Delete the tcPOS Article only** — the existing row-level Delete button already only ever deleted the
  Article in tcPOS (it never touched Medusa); it's now labelled "Delete (tcPOS only)" with an explanatory
  tooltip whenever the Article is linked, so it's clear the paired Medusa product will survive (now
  unlinked) rather than silently wondering why it's still there afterward.
- **Delete the Medusa product only** — new. From a linked Article's Medusa product tab, "Delete Medusa
  product only" (two-step confirm) sends a real DELETE to Medusa, then drops the now-dangling ledger link —
  the tcPOS Article itself is never touched.
- **Delete an orphan Medusa product** — new. The "unlinked Medusa products" rows at the bottom of the
  Articles list (products with no tcPOS Article at all) previously only offered "Push to tcPOS →"; they now
  also get their own "Delete Medusa product" (two-step confirm), for cleaning up a Medusa product you never
  want paired with anything in tcPOS.

## Richer fields when pushing an Article to Medusa
Creating a Medusa product (both the automatic one on new-Article-save, and the manual "Create Medusa
product" action for an existing, not-yet-linked Article) previously only ever sent a title, a hardcoded
`draft` status, and a SKU defaulted from the Article's Code. It now also lets you set, right there on the
same "Medusa product" tab, before creating:

- **Description** (free text)
- **Status** (Draft / Proposed / Published / Rejected — Medusa's own four Product statuses)
- **SKU** (overrides the automatic Article-Code default)
- **EAN / UPC / Barcode** (the variant's own three identifier fields)
- **Manage inventory** (checkbox — Medusa's own default, tracked, unless unchecked)
- **Sales channel(s)** — a live checklist of every sales channel in your Medusa Store (multi-select); leave
  all unchecked to let Medusa assign its own default sales channel, same as before this change

All of these are create-time only, matching "when pushing to medusa" specifically — once a product is
linked, this app still only lets you edit its prices from here (editing an already-created product's
description/status/identifiers/sales channels would need its own separate save-path against the live
product, which wasn't asked for and is a fair bit more work; happy to add it if wanted).

## Table: separate "Medusa product" and "Linked" columns
The Articles list's single "Medusa product" column (which only ever showed a linked/not-linked pill, never
the product itself) is now two columns: **Medusa product** shows the actual paired product's title (or
`Id N` if the title isn't cached yet), and **Linked** shows the plain yes/no pill. The Medusa-orphan rows at
the bottom of the same list now show their product's title in the new Medusa product column too, instead of
borrowing the Description column for it.

## Verification
- `npm run build` — clean, before and after every fix below.
- Adversarial subagent review (first pass, covering all three original changes together): found one real
  gap — `handleCreate`'s "open the new Article directly" path (which bypasses the normal `selectRow`
  helper on purpose, for a documented timing reason) and `handleForgetMedusaLink` both skipped resetting
  the new description/status/SKU/EAN/UPC/Barcode/sales-channel/manage-inventory fields, so a previously
  open Article's half-filled values could leak into the next Article's "Create Medusa product" panel.
  Fixed in both places. Confirmed clean elsewhere: the new delete/unlink actions never call the tcPOS
  delete endpoint and vice versa; the three separate confirm-step states can't cross-trigger; the
  Medusa-product-creation payload correctly omits every blank optional field while always sending
  `manage_inventory` explicitly (including an explicit `false`).
- Second, targeted verification pass (after the fix): confirmed all 8 newly-added reset calls in both
  functions match real, correctly-defaulted state declarations with no typos, and confirmed the Articles
  table's header/every row branch/both colSpan values were all updated consistently to 8 columns with no
  stale 7-column leftovers.
