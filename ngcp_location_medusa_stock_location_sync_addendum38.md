# Addendum 38 — Region resolution now asks Medusa directly, not this app's own ledger (2026-08-26)

## What you said
"Still the same region not found message. Actually, you need the Medusa region, not the tcPOS region.
So the Medusa region is linked to the tcPOS Location. by looking at the Medusa entity attached to the
Medusa location, you will be in the Medusa region."

## Why this is the better fix
Addenda 36 and 37 kept patching the SAME underlying weakness: this app's own Region↔Medusa bookkeeping
(first the dead `region-medusa-links` table, then the Countries ledger, then the Countries ledger's
nested `sub_regions`) turned out to have another gap every time — because it's this app's own ledger,
built up incrementally across several different flows (Quick Create, the full Wizard, direct Manage
Shops/Locations edits) that don't all agree on where a link gets recorded. That's the same root shape of
bug as the Shop lookup fixed in Addenda 35 — the fix there was to stop trusting local bookkeeping and ask
the authoritative system directly. This does the same thing for Region:

- Medusa's `Region` model doesn't literally attach to a Stock Location — but it does own a list of
  countries (`region.countries[].iso_2`). A Region genuinely, natively "contains" whichever countries are
  in that list — that's the real link, live from Medusa itself.
- A tcPOS Location's own Region resolves to a country (directly, if it's a top-level Region; via its
  parent, if it's a state/province sub-region like Ticino under Switzerland).
- So: resolve the Location's Region → country (live from Kumo, walking up `OwnerRegionId` as needed) →
  find which Medusa Region actually contains that country (live from Medusa's Store API,
  `GET /store/regions`, which needs no admin login — same publishable-key auth the cart already uses).

No ledger bookkeeping involved at all for the common case — this can't drift out of sync with either
system, because it's reading both of them directly, every time.

## What changed
- New `msListRegions()` in `lib/cart.js` — the Store API's public Region list (`GET /store/regions`,
  requesting each Region's `countries`).
- New `resolveIso2ForKumoRegion()` in `useCart.js` — walks a Kumo Region's `OwnerRegionId` chain until it
  finds one with a `Country` set, then converts that numeric Kumo country code to ISO2 via the existing
  `ngcp_country_reference` table (the same lookup `QuickCreatePage.jsx` already uses for this exact
  conversion).
- `addTicket` now tries this live path FIRST: Location → Region → country → matching Medusa Region. Only
  if that can't resolve anything (no Country anywhere in the Region's chain, or genuinely no Medusa
  Region for that country yet) does it fall back to the Countries-ledger/region-medusa-links checks from
  Addenda 36/37, kept only as a safety net.
- The "not linked" error message is now more specific: it says which country it resolved (if any) and
  that no Medusa Region contains it, rather than a generic "isn't linked" — so if this still doesn't
  work, the message itself should say why.

## What's still unverified
This is the first time this app has ever called `/store/regions` — the exact response shape (in
particular, whether `fields=id,name,currency_code,*countries` is the right syntax to get `countries`
included, since Medusa's Store API doesn't always include list relations by default) is unconfirmed
against a real deployment. If this doesn't work, the Activity log will show the raw `/store/regions`
response — worth checking whether `countries` actually came back on each Region object.

## Verification
- `npm run build` — clean.
- Please retest Location 3/Manno once more. If the error changes shape (e.g. "No Medusa Region contains
  country CH"), that's a different, more specific problem than before — share it and I'll dig into
  whether the `fields` syntax needs adjusting.
