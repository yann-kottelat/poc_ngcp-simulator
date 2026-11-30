# Addendum 28 — Fully editable linked Medusa products (2026-08-25, thirty-ninth follow-up)

## Request
"when a medusa product is linked, we should be able to edit it fully (now we can only edit the prices)"

## What changed
A linked Article's "Medusa product" tab previously only let you edit variant prices. Opening it now
loads the full live product and lets you edit everything the last two follow-ups already made settable
at creation time — Title, Description, Status, SKU, EAN, UPC, Barcode, Manage inventory, Sales
channel(s) — plus prices, all in one place, saved with a single "Save changes to Medusa" button. This
reuses the exact same fields UI already built for the "create a Medusa product" flow, now shown a third
time for the "already linked" case.

Saving does two real Medusa calls: one `POST /admin/products/:id` for the product-level fields
(title/description/status/sales channels), then one `POST /admin/products/:id/variants/:variantId` for
the variant-level fields (SKU/EAN/UPC/Barcode/manage inventory/prices) — mirroring how creation already
splits product-level from variant-level data. If a linked product somehow has no variant yet, the
product-level fields still save, but you're told plainly that the variant-level ones (prices included)
couldn't be — no silent "✔ Saved" that actually only saved half of what you asked for.

## Verification
- `npm run build` — clean, before and after every fix below.
- Adversarial subagent review found two real gaps, both fixed:
  - **Stale-data race**: opening linked Article A, then switching to linked Article B before A's fetch
    from Medusa had finished, could let A's slower response land after B was already open and silently
    overwrite B's fields with A's product data — and a "Save changes to Medusa" click on B could then
    push A's title/description/SKU/etc. onto B's real Medusa product. Fixed with the same "only the
    newest request wins" token-guard pattern this app's other list loads already use. A failed fetch also
    now shows an explicit error instead of quietly leaving the fields blank with no explanation.
  - **Misleading guidance text**: the sales-channel checklist's hint ("leave all unchecked for Medusa's
    own default") is only true when creating a brand-new product; saving an *already-linked* product with
    every box unchecked actually removes it from every sales channel. The hint now reads differently
    depending on which of the two contexts it's shown in.
- Second, targeted verification pass confirmed both fixes land exactly where they need to (state-guard
  before every state update; the no-variant warning fires only after the product-level save already
  succeeded, without also silently attempting the variant save) and that the build stayed clean.
