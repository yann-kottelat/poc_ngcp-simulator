// A very small stand-in for an external "fiscalization software" — added 2026-08-27, per explicit
// instruction, to test the mixed-cart split described in commerce_architecture.md §5d ("shipped merch +
// on-site experience together") without building that doc's real production version.
//
// PRICING SOURCE CONTRACT (explicit instruction, 2026-08-27): "when fiscalizing with WOND, we should
// take the tcPOS price of the product, not the Medusa price. Medusa price is only taken for a 'home
// delivery item'." This file is the ONE place in this codebase that reads a line item's Medusa
// `unit_price` (see lineNet below) — and it's only ever called on the HOME leg (homeItems), never the
// lounge leg. The lounge leg is priced entirely by WOND itself: this app's WOND itemList never carries a
// price at all (just `{article: {id, quantity}}` — see buildWondItemList in lib/cart.js), so every
// number shown for a lounge item (per-line amount, VAT, Total) comes straight back out of WOND's own
// calculateOrder/createOrder response, sourced from tcPOS's own price level. Do not add a Medusa-price
// read to anything on the lounge/WOND path — that would violate this contract.
//
// What this is NOT: it is not Avalara, not Medusa's own TaxRegion resolution, not a real fiscal/receipt
// system of any kind. The real architecture doc's §5d has the "ship-to-home" leg taxed by Medusa
// TaxRegion (against the ship-to address) and posted to Avalara as its own committed transaction,
// entirely separately from the "on-site experience" leg, which stays on the existing WOND/tcPOS path
// (F6) untouched. Building that for real needs a real Medusa merch/shipping product, a real ship-to
// address, and a real Avalara account — none of which exist in this project. What was actually asked
// for is much smaller and is exactly what this file does: "a very easy one on which we can simply set a
// tax percentage" — so the "at home" leg here is fiscalized by picking a flat tax rate and computing
// net/tax/gross locally. Nothing here is sent anywhere; the "fiscal receipt" it returns is generated
// entirely client-side and exists only to be shown in the Cart sidebar.
//
// Why the SAME ticket line items can be tagged "home" at all, even though every cart item in this app
// is a Hapio experience ticket, not shippable merch (see lib/cart.js's own header — this cart has never
// had a merch/shipping flow): the ask was specifically to test the SPLIT-FISCALIZATION mechanism (which
// items get priced/fiscalized by which system, in one checkout action, never merged) rather than to
// build a real ship-to-home product line. The checkbox in CartSidebar.jsx is a test toggle on top of the
// existing ticket cart for exactly that purpose — flip it and this module stands in for whatever the
// real external system would have been.

export const DEFAULT_FISCAL_TAX_PERCENT = 20;

// Best-effort per-line net amount: Medusa's own `unit_price` on the line item, as resolved against the
// cart's region/currency when the item was added (see lib/cart.js's msAddLineItem) — the same kind of
// "trust the field Medusa itself already computed" approach the rest of this app uses for WOND's totals.
// Defaults to 0 (never throws) if a line item has no price for some reason, so one odd line can't break
// the whole simulated receipt.
function lineNet(li) {
  const unit = Number(li?.unit_price ?? 0);
  const qty = Number(li?.quantity ?? 0);
  return Number.isFinite(unit) && Number.isFinite(qty) ? unit * qty : 0;
}

export function homeCartSubtotal(items) {
  return (Array.isArray(items) ? items : []).reduce((sum, li) => sum + lineNet(li), 0);
}

// A fake but internally-consistent fiscal receipt for the "at home" leg of a mixed cart. `taxPercent` is
// whatever the operator has set in the Cart sidebar's "Fiscalization simulator" field (defaults to
// DEFAULT_FISCAL_TAX_PERCENT above if blank/invalid). Deterministic apart from the id/timestamp, so
// calling it twice on the same items+rate always agrees on net/tax/gross.
export function simulateFiscalization(items, taxPercent) {
  const list = Array.isArray(items) ? items : [];
  const rate = Number.isFinite(Number(taxPercent)) && Number(taxPercent) >= 0 ? Number(taxPercent) : DEFAULT_FISCAL_TAX_PERCENT;
  const net = homeCartSubtotal(list);
  const tax = net * (rate / 100);
  const gross = net + tax;
  return {
    fiscalId: `SIM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    issuedAt: new Date().toISOString(),
    taxPercent: rate,
    lineCount: list.length,
    net,
    tax,
    gross,
  };
}
