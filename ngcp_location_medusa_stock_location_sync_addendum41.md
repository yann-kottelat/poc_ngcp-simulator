# Addendum 41 — Real WOND totals in the Cart sidebar, not a raw JSON dump (2026-08-26)

## What you reported
Validate now works (Addendum 40's token fix confirmed live!) but the "Taxes/totals (from WOND)" section
just showed a raw, unformatted JSON blob instead of an actual breakdown — you asked for "a perfect
shopping cart view."

## The bug this also uncovered
The old code was guessing at WOND's response field names (`netTotal`, `vatTotal`, `total`, ...) and
looking for them directly on `validation.data`. Your screenshot's raw dump revealed why none of those
guesses ever matched: `unwrapWond` (`lib/cart.js`) returns the WHOLE method envelope as `data` —

```json
{ "result": "OK", "data": { "total": 35, "transactionTotal": 35,
  "transVats": { "vatTotal": 2.59, "vatCodes": [
    { "vatId": 1, "vatPercent": 8, "vatAmount": 2.59, "netAmount": 32.41, "grossAmount": 35 }
  ] }, "shopId": 10, "priceLevelId": 11, "itemList": [ { "article": { "id": 97, ... } } ] } }
```

— so the real totals live one level deeper, under `validation.data.data`, not `validation.data` itself.
Every labeled row was being looked up in the wrong place and silently never rendering, leaving only the
raw dump as a fallback.

## The fix
`components/CartSidebar.jsx` now reads the confirmed, real shape from your own live response instead of
guessing:
- Each VAT rate present in the order (`transVats.vatCodes[]`) gets its own Net / VAT line, using the
  real field names (`vatPercent`, `vatAmount`, `netAmount`).
- A VAT total line (`transVats.vatTotal`) and a bold grand Total line (`total`, falling back to
  `transactionTotal`) at the bottom, formatted as a proper 2-decimal amount with the cart's currency.
- Each ticket line in the cart itself now also shows its own price when WOND's `itemList` includes a
  matching entry for that article — best-effort (the exact per-item price field name wasn't visible in
  your screenshot before it got cut off, so a few likely names are tried and it's simply omitted if none
  match; nothing breaks either way).
- The raw "Full WOND response" JSON is kept as a collapsed fallback underneath, for whenever you want to
  see everything WOND actually sent back.

## Verification
- `npm run build` — clean.
- Built directly from the real response shape in your screenshot, not the vague wording in
  `wond_api_reference.md` ("returns the recomputed transaction: totals... " with no field names) — so
  the Net/VAT/Total lines should now show real numbers immediately on your next Validate, no further
  fixing needed there. Only the optional per-line price is still a best-effort guess; if it doesn't show
  up next to a ticket, that's expected until the real field name is confirmed (share a fuller copy of one
  `itemList` entry if you want that nailed down properly too).
