# Simulating a paid online booking — and where the money parks

Per: *"in the simulator, simulate a Stripe payment when paying online. Check if the current tax is
taxed with a call to the POS (it should, if not fix)."*

## The tax was already Odoo's, and stays Odoo's

Nothing needed fixing. Both existing paths take the number from Odoo, not from arithmetic here:

- **Pay at the lounge** prices every line through `priceLine()` → `account.tax.compute_all` on the
  product's own `taxes_id`, filtered to the Point of Sale's company (`summariseTaxes`). The local
  percentage fallback exists only for a *failed* call, is tagged `source: 'local'`, and the result panel
  says so — a locally-computed total is a guess that Odoo would nonetheless store verbatim.
- **Pay online** writes `sale.order` lines and then **reads `amount_total` back**, so the payment link
  carries Odoo's figure. If that read fails, no link is generated rather than one for a guessed amount.

The new simulated payment inherits this rather than working around it: the payment amount is the sum of
the **already-rounded line totals `compute_all` returned**, so `amount_paid == amount_total` to the cent
by construction. The harness pins it — 90 × 1.081 = **97.29** is the mock's own `compute_all` result, a
number locally-recomputed code could not produce.

## The new mode: "Simulate a paid online booking"

A third payment mode beside *Pay at the lounge* and *Pay online*. It pushes the document a real prepaid
booking produces on the service day: a **PAID `pos.order` carrying a `pos.payment` row**.

| | writes | state | settles |
| --- | --- | --- | --- |
| Pay at the lounge | `pos.order` | `draft` | at the till |
| Pay online | `sale.order` + `payment.link.wizard` | — | customer opens the link |
| **Simulate a paid online booking** | `pos.order` + `pos.payment` | **`paid`** | already done |

It reuses the lounge path entirely — same session check, same `resolvePosProduct`, same `priceLine`,
same `buildDraftPosOrder`, same idempotent order uuid. The only difference is a `payments` array, which
is what flips `state` to `paid` and fills `amount_paid`.

### Why a payment row and not a gift card

This was the original design and it was tested to destruction against the live database on 2026-09-18.
A `pos.order.line` carrying `is_reward_line` + `coupon_id` **does not survive the POS client**:

```js
_updateRewardLines(){
  for (const line of rewardLines) { …collect…; line.delete(); }        // ALL of them, unconditionally
  for (const claimedReward of allRewardsMerged) {
    if (!this._code_activated_coupon_ids.find(c => c.id === claimedReward.coupon_id)
        && !this.uiState.couponPointChanges[claimedReward.coupon_id]) { continue; }   // ← ours fails
```

Both of those sources are client-only state (`_code_activated_coupon_ids` is declared `local: true` and
never persisted) that an order written over the API cannot carry, and it fires on **selection** in the
ticket screen, before anything is loaded. Order 66995 went in with a −35 reward line and came back out
`paid` at 35 with the line gone and the card untouched. A `pos.payment` row has no such machinery behind
it and survived recall and validation intact (66998, 66999).

### Where the money parks, and why the tab shows two accounts

The mode makes the operator pick which payment method settles the order, and prints the two account
fields side by side, because they read as interchangeable and are not:

- **Intermediary Account** (`receivable_account_id`) — what the **session closing entry debits**. Read
  off a real posted entry, `P$CHA/2026/09/0009`:
  `1112221 Cash in Transit POS | POS/06045 - Prepaid | D 120` against
  `3114114 Sales: Rides: 45 Min | C 346.90`.
- **Outstanding Account** (`outstanding_account_id`) — the bank-matching side, later. Validation never
  touches it.

Point the Intermediary Account at a `liability_current` account and the prepayment sits parked there
from the moment the customer pays until the session containing the ride closes — the deferral, with no
voucher contra-entry on an income account. This database already has `2141024 Deferred income — Prepaid
Rides` sitting on the *outstanding* field of the "Prepaid" method, which is why it never moved.

Cash methods are offered but flagged: money taken online did not arrive in a drawer, and settling on one
makes the till's cash count disagree with what is physically there at closing.

### Honest about being a simulation

Nothing contacts Stripe or any acquirer. The reference is generated here as `pi_sim_…` — and because
`pos.payment.payment_date` is **readonly** (Odoo stamps it at creation), the acquirer timestamp would
otherwise be silently lost, so `ticket` carries `SIMULATED online payment — no acquirer was contacted`
plus the time. A reference that looks real in a ledger a year from now is worse than no reference.

The result panel also states the consequence people forget: a non-draft order **cannot be edited or
deleted at the till** (Odoo unlinks only draft/cancel), so anything bought on the day is its own order.

## Backend

**No change.** `pos.order.sync_from_ui` is already allow-listed, and `pos.config` / `pos.payment.method`
reads fall under the global read-only methods. No loyalty model was added, because none is used.

## Verification

`harness-ride.jsx` is at **215 checks** (was 192). The 23 new ones cover the paths worth doubting: only
*this* till's methods are read (the mock now filters `pos.config/read` by id — without that it handed
back the wrong till's methods and nothing failed); the prepaid-looking method is preselected over cash;
the order is `paid` not `draft`; exactly one payment row, on the method that was *picked* rather than the
first; the amount is Odoo's 97.29; `amount_paid == amount_total`; the reference travels as
`transaction_id`; `payment_date` is never sent; no reward line and no loyalty call anywhere; no payment
link for a booking already paid; the bookings stamped `paid` rather than `open`; and confirm blocked,
with the reason naming the payment method, when the till changes underneath the selection.

All five suites green (46 / 58 / 19 / 57 / 215), frontend bundle clean at 2.7 MB.
