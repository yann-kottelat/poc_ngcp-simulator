# Addendum 48 — "Pay online" checkout mode (2026-08-27, updated same day — see "Live bug fixed" below)

Per explicit instruction: *"simulate pay online -> the order must flow to the POS through WOND, but the
price should be shown as paid already. Only the part fulfilled in the lounge must be flowing to the POS.
Please also permit the mixed payment (online for the shipped products) and in the lounge for the redeemed
products."*

## What changed

A second checkout button, **"Pay online"**, now sits next to the existing **"Pay at lounge"** button. Both
run the exact same mixed-cart split (lounge leg → WOND, home leg → the fiscalization simulator) — the only
difference is *how the lounge leg is confirmed with WOND*:

- **Pay at lounge** (unchanged): `createOrder` → `confirmOrder(operation="S")`. The order lands on tcPOS as
  **"Ordered"** — printed/queued, but still payable/closeable later from a real till.
- **Pay online** (new): `createOrder` → `confirmOrder(operation="T")`, with a simulated online-card
  `payments[]` entry attached. Per `wond_api_reference.md` §8, `operation="T"` is WOND's own "fully-paid-
  online path" — the order is saved **directly as "Closed"**, with the transaction written to the central
  DB immediately. It still flows through WOND to tcPOS exactly like before, it's just born already paid.
  One real trade-off worth knowing, straight from the doc: a `"T"` order **cannot be managed from any
  till afterwards** — it arrives closed, not reopenable/editable there. That's inherent to what "already
  paid" means in tcPOS, not a bug in this build.

The simulated payment (`buildSimulatedOnlinePayment`, `lib/cart.js`) is a `creditCard` payment entry sized
to **WOND's own total** from the `createOrder` response just made — never a Medusa price, same pricing
rule you set earlier ("tcPOS price for WOND, Medusa price only for home items") applied here too. The
`authorizationNumber` is a fake local stand-in (`SIM-PSP-...`) — in a real deployment this pair
(`authorizationNumber`/`authDate`) would come back from an actual PSP web checkout (Adyen/Stripe) and just
get relayed through; WOND itself never processes cards.

## "Only the lounge part flows to the POS" and "mixed payment"

Both were already true and remain true, unchanged by this addendum:

- `buildWondItemList`/`cartExperienceDate` are still built from the lounge-tagged items only — the home
  leg never reaches WOND, whichever checkout button is pressed.
- The home leg was already conceptually "paid online" — a shipped item has no lounge/till to be paid at,
  so the fiscalization simulator stands in for that online payment/tax step regardless of which button you
  press. "Mixed payment" — shipped items paid online, redeemed items paid in the lounge — is exactly what
  **"Pay at lounge"** already does today (kept as-is); **"Pay online"** additionally lets you take the
  lounge portion online too, in the same single checkout action, rather than forcing an either/or across
  the whole cart.

## Two live rounds of the `payments` field, and why it's parked for now

Round 1 — `payments=[{...}]` (array):
```
errorCode 2, "Unable to cast object of type 'TCPOS.Serialization.JSONs.JsonArray'
to type 'TCPOS.Serialization.JSONs.JsonObject'."
```
The field WAS recognized, but expected a bare object, not an array — so it was changed to a single object
(`buildSimulatedOnlinePayment` now returns `{paymentType, paymentAmount, authorizationNumber, authDate}`
directly, no `[...]` wrapper), matching both the fix for round 1 AND `wond_api_reference.md` §8's own
worked URL example (`payments={...}`, no brackets).

Round 2 — `payments={...}` (bare object, the fix above):
```
errorCode 608, "Invalid field name -> 'payments'"
```
A structurally different error for the exact same field name — 608 isn't even in the doc's shared
error-code table, and reads as "this field name isn't recognized at all," contradicting what the doc
claims exists for `confirmOrder`.

Two genuinely different rejections for the same field, back to back, means a third blind guess at the wire
shape isn't a good use of another live test. **`payments` is dropped entirely for now** — "Pay online"
currently sends bare `operation="T"`, nothing else new. This is a clean, minimal test: it tells us directly
whether your deployment's `confirmOrder` even requires payment info to close an order as paid at all. If it
does, WOND's own next error will say exactly what it wants, the same way the last two rounds did — and
`buildSimulatedOnlinePayment` (`lib/cart.js`) is left in place, unused, ready to wire back in once a
confirmed-working shape/field name is known.

## Round 3 confirmed the mechanism exists — round 4 tries the field name it's actually called

Dropping `payments` entirely (bare `operation=T`) gave a decisive result:
```
errorCode 808, "Unable to close transaction. The new payment 0 is lower than the amount to pay 55."
```
"55" is this order's real total — so this deployment's `confirmOrder` genuinely does track a payment
amount when closing via `operation="T"`, and compares it against what's owed. Round 2's "Invalid field
name -> 'payments'" was specifically about that field's NAME, not about the feature not existing.

**Fix (this round):** the field is now sent as **`payment`** (singular) instead of `payments`. This isn't
a random next guess — `wond_api_reference.md`'s own `resetPrepayBalance` method names its single-payment
object field `payment` (singular), distinct from the `payments[]` notation used elsewhere for
order-item-payment *lists*. Same object shape as before (`paymentType: "creditCard"`, `paymentAmount`
sized to WOND's own order total, a simulated `authorizationNumber`/`authDate`) — only the query-param key
changed.

## Round 5: `paymentDetailId` picker (backend change included — needs a rebuild on your side)

Your next test showed `payment` (singular) IS now accepted with no error — but WOND still reported
`errorCode 808, "The new payment 0 is lower than the amount to pay 55"`. So the object is being silently
ignored rather than parsed. Both of `wond_api_reference.md` §9's example payment shapes include a
`paymentDetailId` field this app had never sent — the missing link, most likely, between a payment entry
and one of this deployment's own Admin-configured payment methods (§9: "Web payment types are mapped to
TCPOS payments in Admin... the mapping is free-form").

You asked whether we should just set the order to 0 instead, since it's "already paid" — worth answering
directly: no, that would make tcPOS record a €0 sale (zero revenue, zero VAT) for something that actually
happened. "Already paid" means the order keeps its real value, settled through a different channel — not
that it cost nothing. That would break your reporting, not fix the checkout.

**What changed instead:**
- `cart.js` — added `wondGetPayments`, calling WOND's `getPayments` (a §5.1 base-data method, no auth
  token) to fetch this deployment's real payment-method catalog.
- `useCart.js` — exposes it as `loadWondPaymentMethods`; `buildSimulatedOnlinePayment` now takes an
  optional second `paymentDetailId` argument, included on the payment object only when supplied.
- `CartSidebar.jsx` — a new "Payment method for 'Pay online'" picker appears once WOND is configured and
  the cart has a lounge item, loading the catalog once (same load-once-via-ref pattern as the product
  combobox — not the state-based guard that caused Addendum 47's stuck-loading bug). Pick one; its id is
  sent as `paymentDetailId`. **`getPayments`'s exact response shape isn't confirmed live yet** — the picker
  reads a `paymentList` field if present, else falls back to the first array-valued field on the response,
  and each entry's id/label are read defensively too (`id`/`paymentDetailId`/`paymentId`,
  `description`/`name`/`paymentType`). If the picker comes back empty or looks wrong, the raw response in
  the Activity log will show the real shape and I can tighten this immediately.
- **`backend/Program.cs`** — `getPayments` had to be added to the WOND method allow-list (`wondAllowedMethods`)
  or the proxy would 400 it before it ever reached WOND. **This is a C# change — I can't compile/run the
  .NET backend in this sandbox, so it hasn't been build-verified. You'll need to rebuild/redeploy the
  backend for this addendum to take effect** (the frontend alone won't be enough this time).

## Round 6 — the real shape, confirmed via a direct Postman/WOND-client test

You tested `confirmOrder` directly against WOND (bypassing this app), and it worked:
```
payments={"payments":[
  {"paymentType":"creditCard","paymentAmount":2.00,"authorizationNumber":"12345"},
  {"paymentType":"cash","paymentAmount":53.00}
]}
```
That's the missing piece: the `payments` query param needs to be a **wrapper object** holding a `payments`
**array** inside it — `{"payments":[...]}` — not a bare array, and not a bare payment object either. This
retroactively explains every earlier round exactly:

- Round 1 (`payments=[{...}]`, bare array) → "cast JsonArray to JsonObject" — the top-level value needed
  to be an object (the wrapper), not an array.
- Round 2 (`payments={"paymentType":...}`, bare object) → "Invalid field name -> 'payments'" — it WAS an
  object, but missing the nested `payments` array field the deserializer was actually looking for inside.
- Rounds 3–5 (dropped, or sent as `payment` singular) → always "new payment 0" — `payment` (singular) was
  simply never a recognized key; only `payments` (plural) is, and it needed this wrapper shape all along.

**Fix:** `wondConfirmOrder` (`lib/cart.js`) now builds this wrapper itself — callers (this app's own
`buildSimulatedOnlinePayment`) still pass a single payment object, and `wondConfirmOrder` wraps it into
`{"payments":[thatObject]}` before sending. No caller-facing change needed in `CartSidebar.jsx` or
`useCart.js` beyond the comment updates. `paymentDetailId` wasn't present in your confirmed-working
example, so it stays optional (the picker still lets you attach one if you want to test that separately —
just not required for this to work).

**This round is frontend-only — no backend change**, so a redeploy of the backend isn't needed for this
particular fix (last round's `getPayments` allow-list addition is still needed if you haven't deployed it
yet, since the picker still depends on it).

## Round 7 — the wrapper fix worked; `paymentDetailId` was the last snag

Your next test confirmed the wrapper shape works completely — no more "new payment 0". A NEW, different
error appeared instead:
```
errorCode 809, "Unable to close transaction. Payment with id = 3 and type = CreditCard  not found."
```
You had picked `id 3` ("Credit Cards") from the payment-method picker. Turns out `getPayments`'s general
catalog isn't necessarily the same list as whatever's actually mapped for *web/online* payments on this
deployment (§14: `ADMIN > Order And Delivery > Web Order and Delivery Parameters` — the "web→TCPOS payment
mapping") — a catalog id that looks right can still be rejected. Your own earlier confirmed-working Postman
test never sent `paymentDetailId` at all, so that's the safe default.

**Fix:** the picker's "none" option is now labeled as the recommended default (it previously, incorrectly,
implied picking one was necessary), with a hint explaining exactly why, including the 809 error as a
concrete example. No functional code change was needed — `paymentDetailId` was already optional; only the
guidance steering you toward using it was wrong.

## Round 8 — the retry sent the exact same rejected id again

Your retry showed the identical `errorCode 809` for `paymentDetailId: 3` again. Not a new bug — the
dropdown simply doesn't reset itself: "Credit Cards" was still selected from the previous attempt, and
clicking "Pay online" again resent that same payload without you needing to re-pick it.

**Fix:** the picker now auto-resets to "none" (the confirmed-working default) after any failed checkout —
so a retry starts clean unless you deliberately pick a specific id again.

## Round 9 — "Pay online" no longer closes the order

Your explicit correction: *"The order must stay 'not closed' so I can recall it in the POS to send to the
kitchen. Even if paid already."* That's a real requirement change, not a bug fix — `operation="T"` (what
"Pay online" used until now) does exactly what the doc says it would: WOND saves the order **directly as
"Closed"**, and per §8, a `"T"` order **"cannot be managed on any FrontEnd"** afterwards. That's
incompatible with recalling it at a till to route to the kitchen.

**Fix:** both checkout buttons now use `operation="S"` ("Ordered" — stays open, recallable, routable to
production) — the doc itself notes payments are optional here ("if omitted, the till takes payment on
pickup/delivery"), which is exactly the mechanism this now relies on. The only remaining difference between
the two buttons:
- **Pay at lounge** — `operation="S"`, no payment attached. Till collects payment on redemption, same as
  always.
- **Pay online** — `operation="S"`, WITH the simulated online payment attached (same wrapper-shape fix from
  round 6). The order stays "Ordered"/recallable — kitchen sees it, till can still pull it up — but it
  already carries a payment, so there's nothing left to collect.

`operation="T"` is no longer used anywhere in this app (kept documented in code comments as a valid WOND
option, in case a future need genuinely wants a hard-closed order — just not this feature).

**Backend note:** `Program.cs` was touched again this round, but only in comments (explaining the "S" vs
"T" history) — the allow-list itself didn't need to change. No redeploy is required for this fix.

## Round 10 — the real reason `paymentDetailId: 3` kept failing (and why the picker was wrong from the start)

Your latest retry (with `operation=S` now correctly in place) still showed `paymentDetailId: 3` in the
payload and the identical `errorCode 809`. You then supplied WOND's own official field docs for
`confirmOrder`'s `payments[]` entries, which settled it precisely:

> `paymentDetailId` — "[OPTIONAL] Internal ID of the detail for the payment used. **Depending on the
> payment type configured on the chosen payment the detail is meant to refer to credit cards, vouchers or
> currencies.**"

That's the missing piece. `paymentDetailId` was never meant to come from `getPayments` at all —
`getPayments` returns tcPOS's **"Payments"** admin table (generic payment *types*: cash/creditCard/voucher/
etc — `ADMIN > Closing transaction (Settlements) > Payments`, "Payments Definition"). `paymentDetailId` for
a credit-card payment instead needs a Code from the **separate "Credit Cards"** table (`ADMIN > Closing
transaction (Settlements) > Credit Cards`, "Credit card Definition" — specific card brands: Visa,
Mastercard, Amex, etc). Two different admin tables, two different id spaces. `getPayments`'s id 3 happens
to be *named* "Credit Cards" — but that's just the payment-type entry meaning "this payment is a credit
card," not a Code in the Credit Cards brand table. The name collision is what made the picker's id 3 look
right when it never could have worked.

There's no WOND API call this app has found that returns the Credit Cards/Vouchers/Currencies tables — those
Codes exist only in tcPOS Admin. So the picker was fundamentally the wrong tool for setting `paymentDetailId`,
not just defaulted wrong.

**Fix:**
- The "Payment method for Pay online" dropdown (sourced from `getPayments`) no longer feeds
  `paymentDetailId` at all — it's now shown as **read-only reference info** only, clearly labeled as not the
  right catalog for this field.
- `paymentDetailId` is now a plain **optional, manually-typed** advanced field, for anyone who wants to
  supply a real Credit Cards/Vouchers/Currencies table Code looked up directly in tcPOS Admin. Defaults to
  blank, matching the confirmed-working live example.
- `wond_api_reference.md` was updated with WOND's official `payments[]` field table (verbatim) plus the
  tcPOS Admin table cross-reference above, so this is documented for good, not just fixed in code.

**Backend note:** no `Program.cs` changes this round — frontend/doc only, no redeploy needed.

## Round 11 — real Credit Cards table pulled, default set to "Digital Wond Payment"

You pulled your deployment's actual tcPOS "Credit Cards" table (`ADMIN > Closing transaction (Settlements)
> Credit Cards`) directly and shared the real rows:

| Id | Code | Description | ManualAuthorization |
|---|---|---|---|
| 2 | 11 | MASTERCARD | true |
| 4 | 12 | VISA | true |
| 5 | 101 | **Digital Wond Payment** | **false** |
| 6 | 13 | AMERICAN EXPRESS | true |

"Digital Wond Payment" stands out immediately: it's the only entry actually named for WOND, and the only
one with `ManualAuthorization: false` — consistent with a payment that arrives pre-authorized through WOND
rather than being picked manually at a till. You first asked to default to MASTERCARD, then corrected to
"Actually WOND payment is better than MASTERCARD" — agreed, and matches the semantic read above.

**Fix:** the "Pay online" `paymentDetailId` field now defaults to `5` — "Digital Wond Payment"'s `Id` column
(WOND's own field docs call this an "Internal ID," which points at `Id` over the separate `Code` column).
The field stays editable: if `5` errors, try `101` (its Code) or `2`/`11` (MASTERCARD) next. The
round-8 auto-reset-on-error behavior now resets back to this new default (`5`) instead of blank, so a retry
after an unrelated failure doesn't lose it. `wond_api_reference.md` now records this real table snapshot and
the reasoning, so it's not just in code comments.

**Backend note:** no `Program.cs` changes this round — frontend/doc only, no redeploy needed.

## Verification (round 11)

- `npm run build` (frontend) — clean.
- Please retry "Pay online" — the paymentDetailId field should show `5` by default. If it confirms
  successfully, we finally have a working, non-blank paymentDetailId for this deployment. If it still
  errors, try `101` next (its Code), then `2`/`11` (MASTERCARD), reporting the exact errorCode/message each
  time.

## Round 12 — order type is now changeable before creating the order

Your request: *"permit to change the ordertype before creating the order."* Until now, `orderTypeId` was
hardcoded (`WOND_ORDER_TYPE_ID = 3`, TakeAway) inside `wondCalculateOrder`/`wondCreateOrder` in `cart.js` —
no way to override it without editing code.

**Fix:**
- `wondCalculateOrder` and `wondCreateOrder` (`cart.js`) now accept an optional `orderTypeId`, defaulting to
  `WOND_ORDER_TYPE_ID` if omitted — every existing caller keeps working unchanged.
- A new `wondGetOrderTypes` (`cart.js`) calls WOND's `getOrderTypes` (a §5.1 base-data method, no auth token
  — same posture as `getPayments`) to fetch this deployment's real, dynamic order-type catalog.
- `useCart.js` now owns `orderTypeId` as shared cart-level state (single source of truth for both Validate
  and checkout, so a previewed total always matches what's actually ordered) — changing it invalidates any
  prior Validate result, same as changing a line item's fulfillment does.
- CartSidebar.jsx has a new **"Order type"** dropdown, shown whenever the cart has a lounge item, right
  above the Validate button. It loads this deployment's live order types once WOND is configured, and
  always falls back to WOND's documented built-ins (`1 None`, `2 DineIn`, `3 TakeAway`, `4
  OrderAndDelivery`, `5 ScanAndPay`) if the live call fails or returns nothing — the picker is never just
  empty. Defaults to TakeAway (3), same as before.

**Backend note:** `Program.cs`'s `wondAllowedMethods` allow-list needed `"getOrderTypes"` added — a real
functional change, **NOT build-verified in this sandbox** (the .NET backend can't be compiled here). Please
`dotnet build`/redeploy before retesting, same as round 4's `getPayments` addition.

## Verification (round 12)

- `npm run build` (frontend) — clean.
- Redeploy the backend first (allow-list change above), then confirm the "Order type" dropdown appears once
  a lounge item is in the cart, that changing it invalidates a prior Validate, and that Validate/"Pay at
  lounge"/"Pay online" all send the selected `orderTypeId` (visible in the Activity log's `calculateOrder`/
  `createOrder` request payloads).

## Round 13 — Manage Regions: parent region is now editable

Your request: *"in manage region, make sure I can set the parent region (tcPOS)."* Kumo's `Regions` record
has a self-referencing `OwnerRegionId` FK — the Create form already let you set this (gated to GST-management
countries, per the "keep Regions minimal" decision), but the detail/edit panel only ever showed it as a
read-only line: *"Parent region (read-only — reassign from the wizard's Region step, not this page)."*

**Fix (`RegionsManagerPage.jsx`):**
- The edit panel's "Parent region" line is now a real `<select>`, bound through the same
  `editForm`/`handleSaveEdit` round-trip every other field on that panel already uses.
- Unlike the Create form's picker, this one isn't restricted to GST-management countries — `OwnerRegionId`
  is a general tcPOS field, so any Region can have its parent reassigned here.
- A new `getDescendantIds` helper excludes a Region's own descendants from its own parent-picker options, so
  you can't accidentally create a cycle (a Region becoming its own child's child).
- The now-dead `regionLabel` helper (only ever used by the removed read-only line) was deleted.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed.

## Round 14 — Hapio time zone: real bug, now a combobox for multi-zone countries

You reported: *"I created one [a Location] with the region USA and it is coming with Zurich. USA might have
more than one timezone as well. Combobox should expose options if more than one. If not stay read-only."*

**Root cause:** a Location's Hapio time zone has always been derived entirely from its own Region's
`Timezone` field (`suggestedHapioTimeZone`, `LocationsManagerPage.jsx`) — a deliberate, explicit decision
from 2026-08-25 ("timezone IANA is also not editable, it flows automatically from the region"). But a flat
Region can only ever carry ONE Windows Timezone value, and your USA Region apparently had none set at all —
`suggestedHapioTimeZone` falls back to `'Europe/Zurich'` whenever the Region's `Timezone` is blank, which is
exactly what you saw. Separately, even with a Timezone set, the US (like several other countries) genuinely
spans more than one real time zone — no single Region-wide value could ever be correct for every Location
under a flat "USA" Region.

**Fix:**
- `constants.js` gained `MULTI_TIMEZONE_COUNTRY_NUMERIC_CODES` — a curated (not tcPOS-sourced; common
  geographic knowledge, e.g. the IANA tz database's own groupings) set of ISO numeric country codes for
  countries that genuinely span more than one time zone (US, Canada, Russia, Australia, Brazil, Mexico,
  Indonesia, Kazakhstan, Mongolia, DR Congo, Chile, Ecuador, Portugal, Spain, France, UK, Denmark, New
  Zealand) — extend this list if another deployment hits the same issue for a country not yet on it.
- `constants.js` also gained `IANA_TIMEZONE_OPTIONS` — every IANA zone this app knows about (derived from
  the existing `WINDOWS_TZ_TO_IANA` map, deduplicated), for the new combobox's option list.
- `LocationsManagerPage.jsx` gained `isMultiTimezoneCountry`/`resolveHapioTimeZone` helpers. Wherever the
  Hapio time zone is shown or sent (the create form, the edit box, and the "Hapio Location sync" orphan
  panel), it's now: a real, editable combobox of every IANA zone — for a Region whose Country is in that
  multi-zone set; otherwise the exact same derived, read-only display as before ("if not stay read-only").
- The edit box's per-row Hapio fetch now seeds the combobox from the Location's actual current Hapio
  `time_zone` (for a multi-zone country only) so reopening an already-corrected Location shows and preserves
  its real value, instead of reverting to the Region's default on the next Save.
- Picking a different Region resets the combobox back to that Region's own suggested default, so a manual
  pick never silently carries over across an unrelated Region change.

**Known limitation, flagged honestly rather than silently left in place:** `RegionsManagerPage.jsx`'s
`propagateTimezoneToHapio` still unconditionally pushes a Region's own derived time zone to every attached
Hapio Location whenever that Region's `Timezone` is changed and saved — for a multi-zone-country Region, this
would still overwrite a per-Location override you'd set here. Not changed in this round (not part of what
was asked) — flag if you'd like that propagation to skip Locations with a manual override instead.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please retest the USA
Location that showed "Europe/Zurich" — the combobox should now appear (Country=USA is in the multi-zone
set) and let you pick the correct real zone.

## Round 15 — Shop Code validation: same bug class as Locations, now caught before it 400s

You pasted a live error creating a Shop ("Miami Lounge") at a new Location: tcPOS rejected it with a raw EF
Core `DbUpdateException`/`SqlException` wall of text — `"970002-DbCheckConstraint"`, constraint
`ck_shops_code`, column `code`, `"The INSERT statement conflicted with the CHECK constraint"`.

This is the exact same bug class LocationsManagerPage.jsx already hit and fixed once before, for
`locations.code`'s own `ck_locations_code` constraint (letters/digits/`_`/`/`/`-` only, no spaces) — that
page validates a Code client-side before ever submitting it. `ShopsManagerPage.jsx` never got the
equivalent check, so a Code with a space ("Miami Lounge") sailed straight through to tcPOS and came back as
this raw, unreadable error instead of a clear message.

**Fix (`ShopsManagerPage.jsx`):** added `SHOP_CODE_PATTERN`/`shopCodeError`/`SHOP_CODE_HINT`, mirroring
`LOCATION_CODE_PATTERN` exactly (same regex: `^[A-Za-z0-9_/-]+$`) — applied in both the create form
(`handleCreate`) and the edit box (`handleSaveEdit`), plus a visible hint under the Code field and a
tooltip on both Code inputs.

**Flagged honestly:** `ck_shops_code`'s exact rule has NOT been independently confirmed against the live
SQL Server schema dump (unlike `ck_locations_code`, which was, against `tcPOS Database Schema.sql`) — this
assumes it's the same constraint shape applied to a different table, based on the byte-identical error
envelope and tcPOS's own `*.code` column convention. If a Code that passes this new check still comes back
with `ck_shops_code`, that's the signal this regex needs adjusting — send me the exact Code and I'll correct
it.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please retry creating
"Miami Lounge" as something like "MIAMI-01" (or "Miami_Lounge") instead — should now be rejected client-side
immediately if it doesn't fit, or succeed if it does, rather than 400ing all the way to tcPOS.

## Round 16 — New tab: Manage Regions (Medusa)

You asked: "Add a tab to manage Medusa regions (or are the medusa regions already set somewhere?"

**Answer to the parenthetical first:** yes, Medusa Regions were already being created — but only ever as a
side effect of the QuickCreate wizard's country step (`MedusaStructureStep.jsx`, via the custom
`POST /admin/ngcp/countries` route, which bundles a Region + a paired TaxRegion + tax rates together in one
call, idempotent per country), and the same logic runs again as a startup auto-heal in `App.jsx`. There was
no page anywhere in the app to list, edit, or delete a Medusa Region directly afterward — if you wanted to
rename one, change its currency, add/remove countries, or delete one outright, there was no UI for it.

**New page (`MedusaRegionsManagerPage.jsx`), new tab "Manage Regions (Medusa)"** (`#/manage/medusa-regions`,
placed right after "Manage Regions (tcPOS)" in the nav): a list + create form + edit detail panel for
Medusa's native `Region` resource, in the same split-layout shape as `RegionsManagerPage.jsx` (tcPOS's own
Manage Regions) and `CountryReferenceManagerPage.jsx`. Fields managed: Name, Currency (dropdown sourced from
your Currency reference table), Countries (a scrollable checklist sourced from your Country reference
table — a Region needs at least one), Automatic taxes (checkbox), and Payment providers (a plain
comma-separated text field, e.g. `pp_system_default`). No Archive concept here — unlike tcPOS Regions,
Medusa's `Region` entity has no archive flag, only a real DELETE (with an inline confirm/cancel, same
pattern as other Delete buttons in this app).

**Deliberate scope boundary:** this page manages the bare Medusa `Region` only. It does **not** create or
manage a paired `TaxRegion` — that stays the QuickCreate wizard's job. If you create a brand-new country's
Region here instead of through the wizard, it will have no TaxRegion/tax rates attached, and Medusa checkout
for that country's storefront may not compute tax correctly until you also run it through the wizard (or the
`/admin/ngcp/countries` route some other way). This page is for adjusting/cleaning up Regions that already
exist, or creating simple ones you don't need tax rules for yet — not a replacement for the wizard's country
onboarding flow.

**Flagged honestly, not yet independently confirmed against a live Medusa deployment:**
- The list query's field-expansion syntax (`?limit=1000&fields=id,name,currency_code,*countries,automatic_taxes,*payment_providers`)
  follows the same `*relation` convention already used (and already flagged unconfirmed) in `cart.js`'s
  `msListRegions` — assumed to work the same way against the Admin API as it does there against the Store
  API, but not independently re-verified here.
- Save (`POST /admin/regions/:id`) sends `countries: [...]` as a plain array of ISO2 codes on every edit,
  assumed to fully replace the Region's country list (not merge/append) — same assumption Medusa's docs
  suggest, but not tested live yet.
- Payment providers are sent as a plain array of provider id strings split from the comma-separated field;
  if your Medusa instance expects a different shape here (e.g. objects, or a separate attach/detach
  endpoint), this field may need adjusting after your first real test.

Please try: opening the new tab, confirming your existing Regions (the ones the wizard already created)
show up correctly with their real countries/currency, then try a small edit (e.g. toggle Automatic taxes on
an existing Region) before trusting it with anything destructive like Delete.

**Verification:** `npm run build` — clean (only the pre-existing "chunk larger than 500 kB" warning,
unrelated). No backend change, no redeploy needed — this talks straight to Medusa's own Admin API through
the existing `medusaCallCtx`, same as every other Medusa-only tab.

## Round 17 — New tab: Manage Tills, and where the till template really lives

Two rounds ago you asked where a Shop's till template is set — the answer was that it isn't a Shop field
at all; it's set per-Till (`Tills.TillTemplateId`, FK → `TillTemplates`). You then asked how to set a till
in a shop, and finally: "Please add a tab to manage the tills." This round adds that tab.

**New page (`TillsManagerPage.jsx`), new tab "Manage Tills (tcPOS)"** (`#/manage/tills`, placed right
after "Manage Shops (tcPOS)"): same "start from the parent" shape as `ShopsManagerPage.jsx` (which starts
from a Location) — pick a Shop below, then create/edit/delete the Till(s) attached to it. No Archive
concept here: a Till's own `Enabled` flag already serves that purpose in the real Admin screen (an
unticked till is kept but inactive), so it's just a normal field rather than a second app-local archive
layer.

Fields exposed: Code, Description, Enabled, Till type (raw value), **Till template** (dropdown sourced
from `TillTemplates`), and Default pricelevel (dropdown sourced from `Pricelevels`). Everything else
`Tills` has — and it has 126 fields across roughly 9 tabs in the real Admin screen (Amounts and flags,
Other parameters, Printer parameters, Table service, Events and custom, Template scheduling, QR Code
Setup, and more) — is out of scope for this first pass, same "narrow the field set to what was actually
asked for" reasoning as `ShopsManagerPage.jsx`'s own Main-definitions-only scope.

**How the ~60 other required fields get satisfied on Create:** a new `TILL_FIXED_DEFAULTS` constant
(`constants.js`) is sent on every create alongside the fields above. Unlike `SHOP_FIXED_DEFAULTS` (whose
values started as guesses, confirmed piecemeal only as real creates were tried), every value in
`TILL_FIXED_DEFAULTS` was read directly off the live SQL Server schema dump's own
`ALTER TABLE [dbo].[tills] ADD DEFAULT (...) FOR [column]` clauses — i.e. exactly what tcPOS's own
database would use if a client omitted the field. Still flagged as not independently confirmed against a
live Tills create yet (the schema default and what the Kumo ERP API's POST validation actually accepts
could still differ) — if a real Create 400s, `TILL_FIXED_DEFAULTS` is the first place to check.

**Two things deliberately left out of `TILL_FIXED_DEFAULTS` rather than guessed**, both explained in its
own header comment: `Guid` (the schema gives it `DEFAULT (newid())`, so — like `Id` itself — it's assumed
not to need a client-supplied value), and every `ond_*`/`wond*`-prefixed column on `dbo.tills` (several
have their own CHECK constraints and DB defaults, but none appear in the Kumo API reference's documented
`Tills` field list, so they're assumed to sit outside the API's writable surface rather than guessed at).

**Nice side effect:** `dbo.tills`'s own `ck_tills_code` CHECK constraint turned out to be
byte-identical to `ck_locations_code` and `ck_shops_code` (`CHECK ((NOT [code] like '%[^a-zA-Z0-9_/-]%'))`)
— confirmed directly against the live schema dump this round. That retroactively confirms last round's
`ck_shops_code` regex (which was only an inferred guess-by-analogy at the time) was exactly right.

**Honestly flagged, not fabricated:** "Till type" is stored as a bare number (`enum (1,2,3,4,5,6,7,9,11,
12,13)` per the Kumo API reference — and unlike most other Till fields, there's no DB CHECK constraint on
`till_type` backing that list, so treat it as documentation, not a guarantee). tcPOS's own Admin screen
shows 8 NAMED categories instead (Touch Screen, Handheld, Card Loader, Kitchen Monitor, Vending Machine,
Info Terminal, Virtual Till, Self Ordering) but never prints which number is which — so rather than invent
a name-to-number mapping and risk mislabeling a till, the dropdown here just offers "Type 1"… "Type 13" as
raw values, with a hint suggesting you create/edit a till of the type you want directly in tcPOS first,
note the number it saves, then reuse it here.

**Not yet built:** a "Manage Till templates" tab for `TillTemplates` itself (Code, Description, Skin,
keyboard layers, etc.) — this round's dropdown only lets you pick an *existing* till template, the same
way it only lets you pick an existing pricelevel. Say the word if you want that tab too.

**Verification:** `npm run build` — clean (only the pre-existing "chunk larger than 500 kB" warning,
unrelated). No backend change, no redeploy needed — this talks straight to tcPOS/Kumo through the existing
`proxyCall`, same as every other tcPOS-only tab. Please try: pick a Shop, create a test Till, confirm it
saves without a 400, then try attaching an existing Till template to it and confirm that sticks too.

## Round 18 — Fix: Code/Description fields losing focus after every keystroke (Manage Tills)

You reported the Code field (and Description has the same issue) dropping focus after each letter typed
in the new "Manage Tills" tab's create/edit form.

**Root cause:** `TillFormFields` — the small component rendering Code/Description/Enabled/Till
type/Till template/Default pricelevel — was defined *inside* `TillsManagerPage`'s own function body
instead of at module scope. Every keystroke calls `setCreateForm`/`setEditForm`, which re-renders
`TillsManagerPage`; because `TillFormFields` was redefined fresh on every render, React saw a brand-new
component type each time and unmounted/remounted its whole DOM subtree — including the very `<input>` you
were typing into — which is what looks like "loses focus after each letter."

**Fix (`TillsManagerPage.jsx`):** hoisted `TillFormFields` out to module scope (a stable, one-time
function declaration, not redefined per render), passing `tillTemplates`/`pricelevels` in as props at both
call sites (the create form and the edit-row detail panel) instead of closing over them. This is the
standard fix for this exact class of React bug — no other page in this app had it, since none of them
defined a sub-component this way.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please retest: typing in
Code/Description in either the "Add till" form or an existing Till's edit panel should now hold focus for
the whole word, not just one character at a time.

## Round 19 — Fix: Till create 400'd on missing Guid ("981400-BatchPayloadValidationError")

You pasted a live error creating a Till: `"981400-BatchPayloadValidationError"`, `"[Guid]:[System.String[]]"`
— Kumo's batch-insert validation rejecting the create because `Guid` was missing from the payload.

**Root cause:** `TILL_FIXED_DEFAULTS`' own header comment (added last round) had already flagged this
exact field as a risk, but guessed wrong — it assumed `Guid` could be safely omitted on create the same way
`Id` is, reasoning from the fact that `dbo.tills.guid` has its own `DEFAULT (newid())` at the DB level. That
reasoning doesn't hold: the DB default only kicks in if SQL Server itself inserts the row without a value
for that column, but Kumo's batch-insert validation layer checks the payload before it ever reaches SQL
Server, and requires a value for `Guid` regardless.

**Fix (`TillsManagerPage.jsx`):** added `generateGuid()` — uses `crypto.randomUUID()` when available (any
modern browser over https or localhost), falling back to a small non-cryptographic v4-shaped generator
otherwise (this is just a per-row identifier, not a security token, so the fallback's weaker randomness is
fine). `handleCreate` now sends `Guid: generateGuid()` explicitly on every create. Deliberately generated
fresh per Till rather than folded into `TILL_FIXED_DEFAULTS` itself — a fixed constant would give every
Till created in one page session the same Guid, which is very likely wrong (it's presumably meant to
uniquely identify a specific till). `constants.js`'s `TILL_FIXED_DEFAULTS` comment is corrected to match.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please retry creating
"Mia-till1" (or any Till) again — should no longer 400 on the missing Guid.

## Round 20 — Fix: Till type field, "Please let me set the till type"

Two things were actually wrong with "Till type" in the Manage Tills form, both fixed this round:

**1. Mislabeled "(optional)" on a required field.** The label used `className="opt"` — the same class
`Till template`/`Default pricelevel` correctly use, since those two really are optional/nullable. A global
style rule (`styles.css`: `label.opt::after { content:" (optional)"; }`) appends that text automatically.
Till type is NOT optional — it's a required field, always sent on every create/save — so it was showing a
misleading "(optional)" tag it should never have had. Label class removed.

**2. The dropdown only offered 11 specific numbers, with no way to enter anything else.** Last round's
`<select>` was hard-restricted to the 11 values the Kumo API reference documents (`1,2,3,4,5,6,7,9,11,12,
13`) — but that documented list was never confirmed to be exhaustive, and if your deployment needs a value
outside it, the dropdown simply had no way to enter it. That's almost certainly what "Please let me set the
till type" meant. Fixed by changing the control from a restricted `<select>` to a plain free-entry number
input (same "raw value" pattern already used elsewhere in this app for undocumented/unconfirmed enum
fields, e.g. Shops' Primary/Secondary closing type) — you can now type any number tcPOS accepts, not just
the 11 this app happens to have documentation for. The hint below the field still lists those 11 as
"known-documented values" for reference, and still notes the 8 named categories tcPOS's own Admin screen
shows (Touch Screen, Handheld, Card Loader, Kitchen Monitor, Vending Machine, Info Terminal, Virtual Till,
Self Ordering) without guessing which number is which name — that mapping still isn't known.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please retest: the "Till
type" field should now be a plain number box (no "(optional)" tag), accepting whatever value you need.

## Round 21 — Root-caused: errorCode 600 "shop-context switch error" on a new Shop

You pasted a live error: `calculateOrder` for a brand-new Shop (Id 37, "Miami Lounge") failed with
`errorCode 600`, `"Error in switch shop context for shop id = 37."`. The WOND API reference's own
error-code table buckets 500–503 and 600 as "Connectivity: server offline, shop connection not set up,
shop timeout, **shop-context switch error**".

**Root cause, found in the live SQL Server schema dump (not the 94-field `kumo_api_reference_full_v2.md`,
which turns out to be missing every OND/WOND-prefixed column on `Shops` entirely — stale/incomplete
relative to the live schema):** `dbo.shops.ond_default_vtill_id` — FK → `tills.id`, with its own extended
property literally describing it as `"Default virtual till for the shop"`. **No Shop-creation path in this
app has ever set this field** — not `SHOP_FIXED_DEFAULTS`, not the QuickCreate wizard, not
`ShopsManagerPage.jsx`. Every Shop this app has ever created has silently left it null. Without a default
virtual till, WOND has no till to route the shop's order through, which is very likely exactly what
"switch shop context" is failing to do. This affects every Shop this app has created so far, not just Shop
37 — it just hadn't been noticed yet because this is the first time a Till existed to even attempt ordering
against one of them.

There's a second, related field found the same way: `dbo.shops.ond_shop_virtual_id` — FK → `shops.id`
(self-referencing), extended property `"The ID of a virtual shop that is connected to a specific shop."`
Also never set anywhere in this app; its exact purpose in a real deployment isn't confirmed, so it's exposed
but left optional/unset by default.

**Fix (`ShopOrderAndDeliveryTab.jsx`):** its "Default Virtual Till"/"Virtual Shop" fields were previously
hardcoded `<select disabled>` placeholders, with a header comment explicitly (and wrongly) claiming neither
had any backing in Kumo. Both are now real, editable, Kumo-backed fields — "Default Virtual Till" is a
dropdown of this Shop's own Tills (from "Manage Tills"), "Virtual Shop" a dropdown of every other Shop; a
Save button PUTs both via the same GET-merge-PUT `updateKumoEntity` pattern every other focused Shop-field
tab in this app already uses. The tab now takes `proxyCall` as a prop (both call sites in
`ShopsManagerPage.jsx` updated).

**Flagged honestly, not confirmed:**
- Whether the live Kumo ERP API actually returns/accepts `OndDefaultVtillId`/`OndShopVirtualId` on
  `GET`/`PUT /api/erp/1.0/Shops` is inferred from the standard column-name-to-PascalCase convention every
  other Shops field here follows — not independently tested, since neither field appears in this app's copy
  of the API reference doc at all. If Save 400s, this mapping is the first thing to check.
- Whether "Default Virtual Till" must point at a Till of a specific type (the WOND admin setup overview's
  own step 9, "POSConnector virtual till", hints that a dedicated virtual-routing till may be expected, not
  just any till) is also not confirmed — which raw `TillType` number means "Virtual Till" still isn't known
  (see `TillsManagerPage.jsx`'s own header comment). The dropdown lists every Till at the Shop regardless of
  type; if setting it to an existing till doesn't clear the error, try a Till created specifically for this.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please try: open Shop 37
("Miami Lounge") in "Manage Shops" → "Order and delivery" tab → set "Default Virtual Till" to the
"Mia-till1" till (or a dedicated virtual till if you have/create one) → Save → retry the same
`calculateOrder` that failed.

## Round 22 — "Do I need to do something to those shops?" — a Virtual till column to check

Direct answer: yes — every Shop this app created before last round's fix has `OndDefaultVtillId` unset
(see Round 21), and any of them will very likely hit the same errorCode 600 the moment a real WOND order is
calculated against them. Rather than have you open every Shop one at a time to check, "Manage Shops"'s list
now has a **Virtual till** column: a "set" pill if `OndDefaultVtillId` is present on that Shop, "missing" if
not — so you can see at a glance, per Location, which Shops still need attention.

To fix one showing "missing": open it → "Order and delivery" tab → pick a Till in "Default Virtual Till"
(create one first via "Manage Tills" if the Shop doesn't have any yet) → Save.

**Flagged honestly:** not confirmed whether the Shops LIST endpoint (`GET /api/erp/1.0/Shops`) always
returns `OndDefaultVtillId` the same way a single Shop's own `GET /api/erp/1.0/Shops/{id}` does — the field
is undocumented in this app's copy of the Kumo API reference for either shape. If a Shop you know already
has one set still shows "missing" here, open it directly (its own GET is what "Order and delivery" reads
from) rather than trusting the list column alone.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please check the Virtual
till column across your existing Shops and work through any showing "missing" the same way you just fixed
Miami Lounge.

## Round 23 — Fix: "Default Virtual Till" not showing the saved selection when editing a Shop

You reported: a Shop with a Default Virtual Till already set shows no selection when you reopen its
"Order and delivery" tab.

**Root cause:** the dropdown was built only from Tills whose own `ShopId` matches the Shop being edited
(`tills.filter(t => t.ShopId === shopId)`). But nothing in the schema actually requires
`Shops.OndDefaultVtillId` to point at a Till belonging to that same Shop — the WOND admin setup overview's
own step 9 ("POSConnector virtual till") reads more like a single shared order-routing till than something
strictly per-Shop. If the Till your Shop's `OndDefaultVtillId` actually points to belongs to a *different*
Shop, the dropdown had no matching `<option>` for it at all — a controlled `<select>` whose `value` matches
no `<option>` shows nothing visibly selected, even though the value was genuinely saved and read back
correctly. That's "the selection isn't appearing."

**Fix (`ShopOrderAndDeliveryTab.jsx`):** the "Default Virtual Till" dropdown now lists every Till
system-wide, not just this Shop's own — each option labeled with its own Shop's Code so it's clear which
is which (e.g. "TILL-01 — Front bar till (ZH-01)"), with this Shop's own Tills sorted to the top for
convenience and everything else marked "— different shop". Whatever Till your Shop's `OndDefaultVtillId`
already points to will now always have a matching option and show up selected, regardless of which Shop it
technically belongs to.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please reopen the Shop
where this was reported — the previously-set Default Virtual Till should now show up selected in the
dropdown.

## Round 24 — Named state list added to "Manage Regions"' State field

You asked whether the list of states for a Region's `State` field could be surfaced, for the countries
where it applies.

The raw numeric `State` field never had a published tcPOS lookup table mapping a number to a name — that's
still true, and still flagged. But the TCPOS.net User Manual (v8.2.1, p.1221 — the same page this field's
France/USA/Canada/Brazil gating already cites) does publish the actual NAMED list the real Admin combo
offers for those four countries: full department/state/province names with their standard abbreviations.
That list is now transcribed into `constants.js`'s new `STATE_OPTIONS_BY_COUNTRY`, and "Manage Regions"'
"State (sub-national code)" field (both the create form and the edit panel) now shows a named dropdown
built from it, alongside — not replacing — the original raw-number input.

**Honest caveat, impossible to avoid:** the manual documents the NAMES tcPOS's combo shows, never the raw
integer each one is stored as internally (the real Admin UI never shows the human a number at all). Each
dropdown option's value is a guess — its 1-based position in the exact order the manual lists it — the same
reasoning already used for `DayOfWeek` elsewhere in this app, flagged the same way. If a live save later
shows the wrong state came out for a name you picked, that just means this deployment's internal numbering
doesn't match the manual's print order — the raw-number input right next to the dropdown is there
specifically so that's never a dead end, and correcting the list afterward only means reordering/renumbering
these arrays, nothing else depends on the exact values.

This follows the same lesson last learned from `TillsManagerPage.jsx`'s "Till type" field: a guessed list
of values is fine to *offer*, but must never be the only way in — the dropdown here always keeps the number
field available, and if a Region's existing `State` value doesn't match any option (a custom value, or the
guess turns out wrong), the dropdown adds a synthetic "current value" option so it still shows selected
rather than appearing blank.

**Verification:** `npm run build` — clean. No backend change, no redeploy needed. Please check: a Region
with Country = United States and a State value already set should now show its matching option (or the
synthetic "current value" one, if the guessed numbering doesn't match) — try picking a different named
state and confirm the number field updates to match, then Save as normal.

## Round 25 — Diagnostic for "Default Virtual Till selection not appearing"

**User clarification:** the round 23 report was refined — "a virtual till is set in the system, but not
shown in the pre-selection in the combo-box." This reads as a different (or additional) bug than round 23's
cross-shop-Till dropdown-filtering issue (which was fixed by listing every Till system-wide, not just this
Shop's own): here the pre-selected *value itself* isn't reflecting what's genuinely set in tcPOS.

**Most likely cause, not yet confirmed:** `ShopOrderAndDeliveryTab.jsx` reads the Default Virtual Till from
`shopResult.data.OndDefaultVtillId` on the live `GET /api/erp/1.0/Shops/{id}` response — a field name that was
always a guess (PascalCase of the DB column `ond_default_vtill_id`), self-flagged as unconfirmed in this
file's own header comment since round 21. If the live API actually returns this data under a different key
(different casing, or not at all), the app would always read `undefined`, always show the dropdown as
"— None —", and this would look exactly like "a till is set but the selection isn't appearing" — regardless
of round 23's fix.

**Fix (diagnostic, not a guess-fix):** rather than guess a third field name, `ShopOrderAndDeliveryTab.jsx` now
fetches the raw Shop record and shows every field whose name contains "ond", "till", or "virtual"
(case-insensitive) in a small always-open "Diagnostic" panel right under the Default Virtual Till / Virtual
Shop fields. This lets you see, for a Shop where you know a virtual till is genuinely set, exactly what field
name and value Kumo is really returning. If `OndDefaultVtillId` isn't among the listed fields, that confirms
the field-name guess is wrong — and whatever real name shows up there is what this tab needs to be pointed
at instead. Once you can see that panel on an affected Shop, send me what it shows and I'll wire up the
correct field name right away.

**Build:** `npm run build` — clean, no new warnings besides the pre-existing single-chunk-size notice.

## Round 26 — Fixed the Lang1hash/Lang2hash casing bug (Manage Shop + Hierarchy quick-create)

Following the full field-by-field audit of every "Manage Shop" field against `kumo_api_reference_full_v2.md`
(requested this round), the one confirmed non-OND issue was a casing mismatch: this app sent/read
`Lang1Hash`/`Lang2Hash` (capital H) while Kumo's documented field names are `Lang1hash`/`Lang2hash`
(lowercase h).

This wasn't only a write-side risk — `ShopsManagerPage.jsx`'s `formFromRow()` also *read* the field back off
the raw Kumo record as `row.Lang1Hash`. Plain JS property access is case-sensitive, so if Kumo really
returns `Lang1hash`, this read was always `undefined`: any shop with a Language 1/2 hash actually set in
tcPOS would show that dropdown as blank when reopened for editing — the exact same "value is set but not
shown" symptom as the Default Virtual Till bug, on a completely different field, just never reported
because this field is rarely touched.

**Fixed**: renamed `Lang1Hash`/`Lang2Hash` to `Lang1hash`/`Lang2hash` everywhere they're used —
`ShopsManagerPage.jsx` (`formFromRow`, `BLANK_FORM`, the `ShopMainDefinitionsExtraFields` dropdowns, both the
create and edit save payloads) and `HierarchyPage.jsx` (its own Shop quick-create form's local state and both
save payloads — same bug, independently duplicated there since it builds its own Shop form rather than
reusing `ShopsManagerPage.jsx`'s).

**Also answered this round**: whether Kumo's API reference documents anything called "OND" at all —
confirmed by grepping the entire 400-entity `kumo_api_reference_full_v2.md` for "ond"/"OND"/"web order"/
"order and delivery"/"wond" (case-insensitive): zero matches, anywhere, in any entity name, field name, or
description. OND/WOND is not part of the documented Kumo REST surface in any form — the only place it's
defined at all is the live SQL Server schema (the `ond_*` columns on `dbo.shops`, confirmed via direct schema
inspection) and the separate WOND protocol document, neither of which this reference doc reflects.

**Build:** `npm run build` — clean.

## Round 27 — Wired up TcposLabTillApi as the real source for Default Virtual Till

User connected a folder containing `TcposLabTillApi` — a small, separate, purpose-built ASP.NET Core 8
service (not part of this project) that reads `shops.ond_default_vtill_id` -> `tills` directly from the
`TCPOS_RU_Lab` SQL Server database (read-only, no auth, meant to be called server-side only). Its README
confirms exactly what this round's earlier findings pointed toward: this field has no path through either
Kumo's REST API (confirmed empty via the round-25 diagnostic) or WOND (confirmed no shop-config write exists
at all) — it only lives in tcPOS's own database. Three endpoints: `GET /health`, `GET
/virtual-tills/defaults` (every shop + its default virtual till, `null` when unset), `GET
/shops/{shopId}/default-virtual-till` (same shape, one shop, 404 if the shop id doesn't exist).

**Backend (`Program.cs`)** — added as a fifth proxied upstream, same shape as the WOND/Hapio proxies:
- `AddHttpClient("tcposlab", ...)`.
- `POST /api/tcposlab/proxy` — GET-only, no auth (matches the real service), allow-listing the exact paths
  `/health` and `/virtual-tills/defaults` plus a regex for `/shops/{id}/default-virtual-till`. Same
  `{ ok, status, statusText, url, data }` response envelope and `LogApiCallAsync` logging as every other
  proxy in this app.
- New `TcposLabProxyRequest(BaseUrl, Path)` record.
- **Not build-verified** — this sandbox has no `dotnet` available (standing limitation all session); the code
  was reviewed carefully against the exact signatures of `TryBuildTarget`/`ParseJsonOrRaw`/`LogApiCallAsync`
  already used by the other proxies, but needs your own build/run to confirm it compiles and actually reaches
  the real service.

**Frontend**:
- `api.js`: new `tcposLabCall({ baseUrl }, path)` wrapper, GET-only, mirrors `wondCall`.
- New `TcposLabConnectionPanel.jsx` — same "optional, host-only, no sign-in" shape as `WondConnectionPanel`,
  "Test connection" hits `/health`. Wired into `AppRoot.jsx` alongside the other connection panels, with its
  own status badge, and threaded down to `ShopsManagerPage.jsx` as `tcposLabCall`/`tcposLabConfigured`.
- `ShopsManagerPage.jsx`: fetches `/virtual-tills/defaults` once per mount (when configured) into a
  `shopId -> defaultVirtualTill` map. The "Virtual till" list column (added round 22, silently wrong since —
  it was reading Kumo's `OndDefaultVtillId`, which never comes back) now reads from this map instead, with a
  fourth state ("can't tell") when TcposLabTillApi isn't configured, instead of falsely claiming "missing".
  Passes the per-row value down to `ShopOrderAndDeliveryTab` as `tcposLabDefaultVirtualTill`.
- `ShopOrderAndDeliveryTab.jsx`: this is the actual fix for the "virtual till is set but not shown in the
  pre-selection" bug (rounds 23-25). The Default Virtual Till dropdown's pre-selection now comes from
  TcposLabTillApi's confirmed-accurate value (via the prop from `ShopsManagerPage`, or its own per-shop fetch
  if that prop isn't supplied) instead of Kumo's `OndDefaultVtillId` read, which is now confirmed to always be
  empty. Added a clear status line showing the confirmed till (code/description/till_type/enabled) or "no
  default set" or "not configured" as appropriate. The Kumo-sourced value is still used as a fallback only
  when TcposLabTillApi isn't configured, and is never allowed to overwrite the TcposLabTillApi-confirmed value
  once that arrives (guarded explicitly — Kumo's read resolves async and would otherwise race and stomp it
  back to blank). The Save button is unchanged (still writes `OndDefaultVtillId`/`OndShopVirtualId` through
  Kumo) but its copy now says plainly that TcposLabTillApi is read-only, so Save is still unverified — re-open
  the shop afterward and check whether the TcposLabTillApi-confirmed value actually changed.

**Build:** `npm run build` — clean. Backend not compiled (no `dotnet` in this sandbox — please build/run it
yourself and let me know if anything doesn't compile or the live calls don't behave as expected).

## Round 28 — Added the country-specific "Region tax" tab to Manage Regions

User shared two screenshots of the real Admin "Shop regions definition" screen for Region "FL" (US):
alongside "Regional parameters override"/"Payment rounding"/"Currency rates"/etc., there's a tab named after
the country itself ("United States") with two grids — "Region tax" (US1 GST 6%, US2 GST 10%, US3 GST 8.875%)
and "Tax override" (empty in the screenshot) — and asked for the equivalent in "Manage Regions".

This turned out to be a smaller lift than expected: the underlying Kumo entities (`RegionTaxes` ->
`Vats`, `RegionTaxOverrides` -> `TaxOverrides`) and the exact "which countries" list (`GST_COUNTRY_CODES` =
USA/Canada/Singapore, constants.js) were already established in this codebase — `RegionTaxesStep.jsx`, a
step-by-step-wizard-only step, already links VATs to a Region this way, complete with the same "manual says
3 countries, the DB's own column comment says US only" caveat. What was missing was this being reachable at
all from "Manage Regions" (only the linear wizard had it), a remove/unlink action (the wizard step only ever
adds), and the "Tax override" grid, which nothing in this app touched before.

**New `RegionTaxTab.jsx`** — a new titled section (this page doesn't use literal tabs for its detail panel;
every other sub-feature, e.g. currency overrides, is its own section, so this follows that convention),
shown only when the Region's Country is a GST-management country, headed with the actual country name (e.g.
"United States tax") to mirror the real Admin tab. Two grids, same "assign existing / remove" pattern as
ShopTypesOwnersTab.jsx's Shop types/owners: **Region tax** (link/unlink existing VATs via `RegionTaxes`, VAT
picked from a dropdown of all VATs not yet linked, showing Code + Description + VatPercent) and **Tax
override** (link/unlink existing `TaxOverrides` records via `RegionTaxOverrides`). Deliberately does NOT
support creating a brand new `TaxOverrides` record inline — its real shape (Code/Description/priority/min
quantity/max amount/company/pricelevel/from-tax/to-tax, plus its own `TaxOverrideItems` sub-table for
per-article/group exclusions) is meaningfully bigger than Vats' simple Code+Description+Percent, and nothing
in this app has a "Manage Tax Overrides" page yet to lean on — flagged plainly in the UI rather than guessed
at. A brand new Region has no Id yet, so this section shows "save the region first" instead, same as every
other "assign after save" boundary already in this app (e.g. ShopTypesOwnersTab).

Wired into both `RegionsManagerPage.jsx` call sites (create form and edit panel), right after
`RegionCurrencyFields`.

**Known gap, not addressed this round:** `HierarchyPage.jsx` has its own separate `RegionPanel` component for
creating/editing Regions inline (it doesn't reuse `RegionCurrencyFields` either — a pre-existing, unrelated
gap) — this new tax tab was NOT added there. If Regions are also created/edited from the Hierarchy view and
need this, that's a follow-up.

**Build:** `npm run build` — clean.

## Round 29 — Fixed the Tax Model (TaxMode) enum mapping on Pricelevels

User shared a screenshot of the real Admin "Tax model" dropdown, open: top to bottom it reads **Not
available, GST Excluded, VAT Included, Any**. `PricelevelsManagerPage.jsx`'s `TAX_MODE_OPTIONS` had this
wrong — it was built by inferring the storable order from the *manual's prose listing order* (VAT included
described before GST excluded), landing on 1 VAT included / 2 GST excluded / 3 Country default. Wrong guess,
now corrected against the live screenshot: following the same "combo lists options in ascending stored-value
order" convention already confirmed for Till Type and others, the real mapping is **1 GST excluded, 2 VAT
included, 3 "Any"** (the real UI's own label for what the manual calls "Country default tax management" — the
label now shows both). `"Not available"` stays a non-storable, unpicked `''` option, unchanged — nothing in
the screenshot contradicted that part.

Fixed in `TAX_MODE_OPTIONS` (`PricelevelsManagerPage.jsx`) plus the file's own top-of-file summary comment,
which described the same wrong mapping. The Code/Description/enum *lookup* logic elsewhere in the file
(`taxModeLabel`) needed no change — it already just looks up by stored value, so swapping the labels fixed
every place it's shown (list column, detail panel dropdown) in one place.

**Practical implication:** any Pricelevel saved through this app before this fix, where you picked a specific
"Tax model" value (not "Any"), was very likely saved with the WRONG value — e.g. picking "VAT included" in
the old dropdown actually sent `TaxMode: 1`, which the real Admin reads as "GST excluded". Worth reopening any
Pricelevel you set this on and confirming it now shows correctly with the fix, and re-saving if it doesn't
match what you originally intended.

**Build:** `npm run build` — clean.

## Round 30 — Removed the "Hapio Booking" tab and its unused dependency

Removed per explicit instruction: the "Hapio Booking (Hapio)" tab (`#/hapio-booking`,
`HapioBookingPage.jsx`) — distinct from "Hapio Ticket Booking", which stays untouched. This was the page
that embedded Hapio's own pre-built `@hapio/hapio-booking-flow-react` `<Flow>` widget directly (calling
Hapio's API straight from the browser, no proxy involved), as opposed to Hapio Ticket Booking's hand-built
flow through this app's own `/api/hapio/proxy`.

Checked first that nothing else in the app depended on any of it before deleting: the page file imported
only React's `useRef` and the widget package itself — no shared components or lib files. Removed:
- `HapioBookingPage.jsx` (deleted).
- Its import, its `ROUTES` entry, its `FULL_WIDTH_ROUTES` entry, and its render line in `AppRoot.jsx`.
- The `@hapio/hapio-booking-flow-react` npm dependency (`npm uninstall`, 113 packages removed transitively —
  it pulled in its own bundled UI-state/Zustand stack). Dropped the built bundle from ~2.56 MB to ~1.05 MB.
- Two stray comment references to the deleted file (in `lib/useCart.js` and `HapioTicketBookingPage.jsx`) —
  reworded rather than left dangling.

`hapioBaseUrl`/`hapioToken`/`hapioCallCtx`/`hapioConfigured`/`HapioConnectionPanel.jsx` and all three Hapio
manager pages (Resources/Resource↔Service links/Schedules) plus Hapio Ticket Booking are all still fully in
use and untouched — only the one tab and its dedicated widget dependency came out.

**Build:** `npm run build` — clean.

---

## Round 31 — GST-vs-VAT mixed-cart bug: root-caused, and `RegionTaxTab.jsx` gets inline TaxOverrides creation

A live mixed-cart Validate ("15min Ride" $55.00, Florida shop) came back from WOND's `calculateOrder` as
`Net @ 19% VAT: 46.22 / VAT (19%): 8.78 / Total: 55.00` — a VAT-*inclusive* 19% calculation, when this shop's
region (Florida, GST country) should compute GST (tax-exclusive) at one of its own configured rates (US1 6%,
US2 10%, US3 8.875%).

**Root cause (architecture-confirmed, not a bug in this app):** `buildWondItemList()` in `lib/cart.js` sends
WOND only `{article: {id, quantity}}` — no price, no tax data — per this app's standing "tcPOS/WOND is the
sole pricing/tax authority" contract. So the VAT-vs-GST outcome is 100% server-side tcPOS configuration. The
19% figure is the giveaway: it's the exact rate used nowhere in this project except as the generic/demo
"DE-STD" VAT created by `region_creation_all_systems.md`'s own worked example — i.e. this article's *base*
VAT slot is still the generic default rate, not a US one. `RegionTaxes` (built round 28) registers that GST
rates *exist* for the Florida region, but doesn't make tcPOS use them for a given article — that's what a
`TaxOverrides` record (`FromTaxId` → `ToTaxId`, linked to a Region via `RegionTaxOverrides`) is for. The
Florida region's "Tax override" grid was confirmed (live, via this app's own round-28 UI) to have **zero**
existing `TaxOverrides` records at all — not just none linked — so there was nothing to swap the base 19%
VAT for the region's GST rate, and tcPOS correctly fell back to the article's own base VAT.

**Fix delivered:** `RegionTaxTab.jsx`'s "Tax override" section, which previously could only link/unlink
*existing* `TaxOverrides` records (real inline-create was explicitly out of scope as of round 28), now
supports creating a new `TaxOverrides` record directly — Code, Description, "Override from" (required,
picked from the same `Vats` list as "Region tax" above), "Override to" (optional — blank exempts the tax
entirely), an optional Pricelevel restriction (new `Pricelevels` fetch added for this dropdown), and optional
Priority/Min quantity/Max amount/Override company Id, all omitted from the create payload when left blank
(same convention `PricelevelsManagerPage.jsx`'s own create form already uses). A newly-created override is
auto-linked to the current Region via `RegionTaxOverrides` in the same action, since that's the entire reason
to reach this form. Per-article/group exclusions (`TaxOverrideItems`) remain unsupported — flagged in a hint,
same as before.

**Not yet confirmed:** which specific Vat record is the article's actual base rate, and which GST rate (US1/
US2/US3) is correct for this specific shop's locality — both need checking in tcPOS Admin/Kumo directly
before creating the real override record through this new form; this fix only removes the "there's nothing
to create it with" blocker.

**Files touched:** `frontend/src/components/RegionTaxTab.jsx` only.

**Build:** `npm run build` — clean (1,052.88 kB / gzip 253.22 kB, in line with the post-Hapio-removal size).

---

## Round 32 — `pricelevelId` now sent to WOND, auto-resolved from the Shop's own settings

Follow-up to Round 31: the actual GST-vs-VAT root cause turned out NOT to be a missing `TaxOverrides`
record — live screenshots showed the Article already had a correct per-region `ArticleVatOverrides` row
(FL Florida → US3 GST 8.875%) and the Pricelevel already had `TaxMode = GST Excluded`. With every piece of
config confirmed correct, and the Shop→Location→Region chain also confirmed correct (MiamiLounge →
MiamiCenter → FL Florida), the remaining gap was in what this app actually sends WOND: `wond_api_reference.md`
§8's own `calculateOrder`/`createOrder` request shape lists `pricelevelId` as a real payload field, and this
app never sent it — leaving tcPOS to resolve a Pricelevel on its own for every Validate/order, regardless of
how correctly the Shop's own Pricelevel was configured.

**Fix:** `pricelevelId` is now sent on both `calculateOrder` and `createOrder`, resolved automatically rather
than left to a manual picker alone (per explicit instruction: "it could be great to choose the right price
level based on the settings"). Chain: the cart's Shop → its default virtual till (via the existing
TcposLabTillApi `/shops/{id}/default-virtual-till` lookup — unchanged, still the only piece Kumo's own API
can't answer) → that Till's own `DefaultPricelevelId` → that Pricelevel's Code/Description/TaxMode for a
readable label. The last two steps turned out to need NO changes to TcposLabTillApi at all — caught directly
by the operator ("but this info is available from KUMO"): `Tills` and `Pricelevels` are both fully GET-exposed
Kumo entities (`Tills.DefaultPricelevelId` is a real, readable field), so this resolves via two plain
`proxyCall('GET', ...)` reads once the till id itself is known.

A manual override remains available in the cart sidebar (mirrors the existing Order-type picker's UX) for
deliberately testing a different Pricelevel, but "Auto" — sourced from the Shop's own configuration — is now
the default, with distinct status messaging when TcposLabTillApi isn't configured, the Shop has no default
virtual till, or that till has no default Pricelevel set.

**Not yet confirmed:** whether `Tills.DefaultPricelevelId` is really what tcPOS falls back to when
`pricelevelId` is omitted (the original hypothesis for *why* this was wrong) — but explicitly sending the
Shop's own configured value is correct regardless of that mechanism, so this closes the gap either way. Live
re-test of the same "15min Ride"/MiamiLounge Validate needed to confirm the GST total now comes back correct.

**Files touched:** `frontend/src/lib/cart.js` (`wondCalculateOrder`/`wondCreateOrder` gain an optional
`pricelevelId`), `frontend/src/lib/useCart.js` (`autoPricelevel` resolution effect + `pricelevelOverride`
state, wired into `validate`/`runCheckout`), `frontend/src/AppRoot.jsx` (threads `tcposLabCall`/
`tcposLabConfigured` into `useCart`), `frontend/src/components/CartSidebar.jsx` (new Pricelevel picker,
mirrors the Order-type picker's UX/loading pattern). No backend (`Program.cs`) or TcposLabTillApi changes.

**Build:** `npm run build` — clean (1,056.27 kB / gzip 254.12 kB).

---

## Round 33 — Cart view now renders GST responses correctly; calendar month view uses the new `availability-days` endpoint

**1. Cart view (GST case).** A live `calculateOrder` response for a GST-mode Pricelevel confirmed WOND uses
a genuinely different response shape for GST than for VAT — not just different numbers, different keys:
`transVats: { vatTotal, vatCodes[] }` (vatCodes carry `netAmount`/`grossAmount` — tax backed OUT of an
inclusive price) becomes `transTaxes: { taxesTotal, taxDetails[] }` (taxDetails carry `taxableAmount`/
`taxAmount` — tax added ON TOP of an exclusive price), and the per-rate field is `taxPercent` instead of
`vatPercent`. `CartSidebar.jsx`'s "Lounge leg" panel only ever read the VAT shape, so a GST order would have
silently shown nothing (or the raw-JSON fallback). Now reads both shapes — whichever one WOND actually
populates — with GST rendered as "Taxable @ X% GST" / "GST (X%)" lines and a "Tax total" row, same visual
pattern as the VAT rendering.

Also surfaced directly rather than silently trusted: the specific live response pasted had FOUR `taxDetails`
entries (19%, 6%, 10%, 8.875%) all on the SAME `taxableAmount` (55), summing to ~44% combined tax on a $55
item. Several DIFFERENT tax jurisdictions stacking on one sale is real-world-normal for US sales tax — but
this specific set (the article's own 19% base VAT alongside three GST rates that read like regional
alternatives, not simultaneous jurisdictions) looks more like a config issue than a real multi-jurisdiction
case. The UI can't tell which it's looking at, so it now shows a warning whenever more than one tax rate
lands on the same taxable amount, rather than rendering it as if nothing's unusual — worth checking in tcPOS
once the Round 32 `pricelevelId` fix is re-tested live.

**2. Calendar month view → Custom Hapio Engine's new `/services/:id/availability-days`.** Per the newly-added
endpoint (day-granularity, computed server-side via the exact same `BookableSlotsService.Compute()` algorithm
`bookable-slots` itself uses — not a separate hand-rolled check): `HapioTicketBookingPage.jsx`'s month view
now calls this directly instead of fetching every slot in the visible month (`fetchAllBookableSlots`) and
bucketing start times by calendar day client-side. Per-day slot fetching (once a date is actually clicked)
is unchanged — still `bookable-slots`, since `availability-days` is a day-level rollup by design and doesn't
carry individual slot start/end/free-resource data. One care point handled: the new endpoint's `date` field
is a bare "YYYY-MM-DD" string (no UTC-offset suffix, unlike a slot's `starts_at`) — read directly into the
day-availability Set rather than round-tripped through `new Date(...)`, since parsing a date-only string as
UTC midnight and re-reading it with local getters can land on the wrong calendar day in a negative-UTC-offset
timezone. No backend (`Program.cs`) change needed — `/services` is already an allowed Hapio proxy path prefix,
and nested paths under it (including this new one) already pass through.

**Files touched:** `frontend/src/components/CartSidebar.jsx` (GST response rendering + stacked-rate warning),
`frontend/src/pages/HapioTicketBookingPage.jsx` (`fetchAvailabilityDays` + month-view effect swap).

**Build:** `npm run build` — clean (1,057.86 kB / gzip 254.51 kB).

---

## Round 34 — no more day-slot caching; fresh-slot recheck immediately before booking

Per explicit instruction: "on every day change, do not use the cache, but request the current state
again. Validate the availability for a selected slot before putting it in the cart. After reaching the
cart, immediately block the slot / number of ticket."

**1. Cache removed entirely.** `HapioTicketBookingPage.jsx`'s `daySlotsCacheRef`/`DAY_SLOTS_CACHE_TTL_MS`
(a 45s per-location/service/date cache, added when this calendar was first built) are gone. `loadDaySlots`
no longer takes a `forceRefresh` flag — every call, from every caller (date selection, re-selecting the
same date, post-booking refresh, the "Refresh availability" button), now always hits Hapio's
`bookable-slots` fresh. No more "is this within the last 45s" judgment call for the operator.

**2. Fresh recheck immediately before booking.** `handleConfirmBooking` used to book straight off
`selectedSlot.freeResourceIds` — a snapshot that could be stale by the time "Confirm" is clicked (the
customer may have spent real time filling in name/email/phone since picking the slot). It now re-fetches
that exact day fresh right before creating any booking, matches the slot by its exact start/end, and
refuses to proceed if fewer than `quantity` resources are still actually free — with a clear "this time
is no longer available" / "only N of Q spots left" message and the day list refreshed, rather than letting
the booking loop discover the shortfall one partial failure at a time.

**3. Blocking stays immediate.** This was already true structurally (real Hapio bookings — tagged
`ngcp_cart_hold: 'true'` — are created BEFORE the cart-add step even runs, not after), and is now
explicitly commented as a deliberate property: no awaits/delays are inserted between the fresh-availability
check passing and the booking-creation loop starting, so the hold is real (Hapio itself excludes a booked
resource from `bookable-slots` the instant the booking exists) before `onAddToCart` is ever reached.

**New shared helpers** (`dayRangeForKey`, `mapAndSortSlots`) factor out the day-range computation and
raw-slots-to-app-shape transform so `loadDaySlots` and the new pre-booking recheck can never quietly
compute a different window or shape from each other — same "one algorithm, not two that could disagree"
posture as the `availability-days` endpoint's own design (Round 33).

**Files touched:** `frontend/src/pages/HapioTicketBookingPage.jsx` only.

**Build:** `npm run build` — clean (1,058.45 kB / gzip 254.74 kB).

## Round 35 — Articles "Prices and units" grid now lists every Pricelevel; Hapio Ticket Booking tab full-width

Two small fixes from a live screenshot and a direct UI request, in the middle of the ongoing GST tax-stacking
investigation (still unresolved — see the conversation; `TaxOverrides`/`RegionTaxOverrides`, `RegionTaxes`, and
`Pricelevels.ApplyVat` have all been checked and ruled out as the cause so far, against a confirmed-fresh order
each time; next step proposed is bumping an existing VAT record's own percent value to test whether the WOND/
BLogic engine at `10.105.0.4:9191` re-reads tax config live at all, or caches it).

**1. `ArticlePricesPanel` (Articles → "Prices and units" tab) rebuilt as a full Pricelevel × Prices left-join.**
Per a screenshot of the real Admin tab: it always lists every Pricelevel defined in the system (22 in the
screenshot, Code order 1, 10, 20…722), not just the ones with an existing `Prices` record for this Article.
This app's version used to do the latter — filter the `Prices` join table by `ArticleId` and render only
those rows, with a separate "pick a Pricelevel + Add" flow below for the rest — so an Article with only one
explicit `Prices` record showed a one-row grid instead of the full list, which is what was reported ("only
showing the first one"). Rewritten so every Pricelevel gets its own row (sorted by numeric `Code`), Price/
Formula prefilled from the matching `Prices` record when one exists, with a per-row "Set price"/"Edit" +
Save that creates the record on first save or updates it after. Rows without an explicit `Prices` record yet
are highlighted light amber — same visual cue the real screenshot's own yellow-highlighted rows use, where
the one non-highlighted row (722 - USA Pricelevel) is the one with an actual saved price. `Formula` (schema
field, string max:10) is now editable too — the screenshot's example had it blank everywhere, but it's a
real field on `Prices` alongside `Price`. The old "pick one and Add" dropdown is gone; every Pricelevel is
already its own row now, so there's nothing left to pick from a list of "not yet priced" levels.

**2. Hapio Ticket Booking tab now full-width.** Per explicit instruction. This app already had a
`FULL_WIDTH_ROUTES` set in `AppRoot.jsx` controlling which routes escape the shared `.wrap` container's
1180px cap (`Articles`, `Shops`, `Locations`, etc. are already in it) — added `#/hapio-ticket-booking` to
that same set rather than building a new mechanism.

**Files touched:** `frontend/src/pages/ArticlesManagerPage.jsx` (`ArticlePricesPanel` rebuilt), `frontend/src/AppRoot.jsx` (`FULL_WIDTH_ROUTES` +1 route).

**Build:** `npm run build` — clean.

## Round 36 — Article prices: unset Pricelevels now inherit the System pricelevel's price

Per explicit instruction, same day as Round 35: "like in the admin, please inherit the system price level
if no price is set for a specific lower level price." In the real Admin screenshot, all 21 unpriced rows
showed the same 55.00 as "1 - System main pricelevel EN" — Round 35's rebuild only showed a bare "—" for
those rows instead.

`ArticlePricesPanel` now identifies the System pricelevel by `Code === '1'` (falls back to the lowest-Code
pricelevel if no deployment has a literal Code "1" — there's no dedicated boolean flag on the `Pricelevels`
schema marking "this is the system one", so this is a heuristic, flagged as such in the file's own header
comment). Any row with no explicit `Prices` record now shows that pricelevel's own saved price in italics
with an "(inherited)" tag, instead of "—" — still amber-highlighted, since it's still not an explicit price
for that specific Pricelevel. Only the System pricelevel's own row falls back to a plain "—" if unset,
since there's nothing above it to inherit from. Clicking "Set price" on an inherited row now prefills the
input with the inherited value (matching the real form's own behavior of showing 55.00 ready to be
overridden) instead of starting blank. The hint text above the grid now names which Pricelevel unset rows
are inheriting from.

**Files touched:** `frontend/src/pages/ArticlesManagerPage.jsx` only (`ArticlePricesPanel`).

**Build:** `npm run build` — clean (1,058.85 kB / gzip 255.16 kB).

## Round 37 — WOND base-data cache: "Check refresh timestamp" / "Force base-data refresh" buttons

Per explicit instruction, directly following confirmation that WOND does cache: wond_api_reference.md
§5.1 documents `getLastRefreshTimestamp` as WOND's own "Cache-invalidation timestamp for base data",
and §5.3 lists `refreshWondServer` ("Force base-data refresh (1.68)") as an "auth token required"
management method, same tier as `createOrder`/`confirmOrder`. This is the leading explanation right now
for why three separate live config edits (`RegionTaxOverrides`, `RegionTaxes`, checking `ApplyVat`) each
showed zero effect on a `calculateOrder` result even against demonstrably fresh orders — WOND's own
in-memory "base data" (Articles, Vats, Pricelevels, Regions — everything the pricing engine reads from)
may simply not have been re-read since those edits.

**`lib/cart.js`** — two new exported functions, same shape as the existing `wondGetPayments`/
`wondGetOrderTypes`: `wondGetLastRefreshTimestamp(wondCallCtx)` (no token, §5.1 base-data method) and
`wondRefreshServer(wondCallCtx, { token })` (optional token sent when available, §5.3 management method
— mirrors `wondCalculateOrder`'s own "send it when we have one" treatment). Neither method's response
shape is documented beyond its one-line "Purpose" description, so both read back defensively.

**`components/WondConnectionPanel.jsx`** — new section below the operator-credentials block, with two
buttons: "Check refresh timestamp" (calls `getLastRefreshTimestamp` directly, no login needed) and
"Force base-data refresh" (logs in first via the operator credentials above if set, same pattern as
`useCart.js`'s own `ensureWondToken`, then calls `refreshWondServer` with that token). This panel already
called WOND directly via `wondCall()` from `api.js` rather than through AppRoot's own `wondCallCtx` (it
needs to act on whatever `baseUrl` is currently typed, even before "Test connection" has persisted it) —
added a small local `(method, params) => …` adapter so the same `wondLogin`/new functions from `cart.js`
could be reused here without duplicating login/unwrap logic. `getLastRefreshTimestamp`'s response is read
via a best-effort field-name guess (`timestamp`/`lastRefreshTimestamp`/`refreshTimestamp`/`date`),
falling back to showing the raw response if none of those match — its exact shape isn't in the reference
doc.

**Backend allow-list** (`Program.cs`'s `wondAllowedMethods`) — both new method names added; the proxy
rejects any WOND method not on this explicit list, so the buttons would otherwise fail with a 400 from
this app's own backend before ever reaching WOND. **Not build-verified** — no `dotnet` available in this
sandbox; this is a two-line `HashSet` addition with no other logic touched, but please build/run once
before relying on it.

**How to use it once deployed:** open "WOND connection" in Connection settings, click "Check refresh
timestamp" to see what WOND currently reports (best-effort — the exact meaning of the returned value
isn't confirmed live yet), make a config edit, click "Force base-data refresh", then re-run Validate on
a cart. If the tax breakdown changes only after the forced refresh (and not from the edit alone), that
confirms the caching theory outright.

**Files touched:** `frontend/src/lib/cart.js`, `frontend/src/components/WondConnectionPanel.jsx`, `backend/Program.cs` (allow-list only, unverified).

**Build:** `npm run build` (frontend) — clean (1,061.83 kB / gzip 256.24 kB). Backend not build-verified.

## Round 38 — Cart tax breakdown now shows the Vat record's own Description, not just a bare percent

Per explicit instruction ("we need to get the description from the tax list"), alongside a live
`calculateOrder` response the operator pasted showing the tax-stacking bug now resolved down to a single
tax line (`vatId 23, 6%, on the same $55 → $58.30 total` — down from the earlier 4-rate/$79.13 result).

`CartSidebar.jsx`'s tax breakdown (both the VAT-mode `vatCodes` rows and the GST-mode `taxDetails` rows)
only ever showed the bare `vatPercent`/`taxPercent` (e.g. "GST (6%)") — nothing that says which actual Vat
record that rate comes from. Added a `Vats` fetch (`fetchKumoEntities`, same load-once-via-ref pattern as
the existing Pricelevels fetch a few lines above it) and a `vatLabel(vats, vatId)` helper (same Code —
Description join convention as `RegionTaxTab.jsx`'s own `vatLabel`) — every row in both the VAT and GST
breakdowns now appends that Vat's own Code/Description in parentheses, e.g. "GST (6%) (US1 GST 6%)". A
missing/unmatched vat id just falls back to the percent-only text this already showed, so this can't
break the breakdown if the Vats fetch fails or a vat id isn't found.

**Files touched:** `frontend/src/components/CartSidebar.jsx` only.

**Build:** `npm run build` — clean (1,062.40 kB / gzip 256.36 kB).

## Round 39 — Tax breakdown simplified to one line per rate ("Sales Tax (X%)"), not a taxable+tax pair

Per a mockup (a simple receipt: item lines, SUBTOTAL, a single "Sales Tax (7.00%)  $2.42" line annotated
"List tax here on its own line", then TOTAL DUE) and, after asking whether this should apply to the tax
line only or the whole cart summary, the follow-up guidance "use the principle, use multiple lines if
needed" — i.e. one line per distinct tax rate, not forced into a single line when several genuinely
different rates are present. Scoped to the tax breakdown only (the rest of the cart's existing look is
unchanged) since the "multiple lines" answer was specifically about the tax-rate principle, not a
confirmed full visual overhaul.

Both the VAT-mode (`vatCodes`) and GST-mode (`taxDetails`) breakdowns used to render TWO lines per
rate — a "Net"/"Taxable" line (the pre-tax base amount) followed by a "VAT"/"GST" line (the tax amount).
Collapsed to ONE line per rate: `VAT (X%) — {vat label}` / `Sales tax (X%) — {vat label}`, amount only —
the taxable base is implicit from the item prices shown elsewhere, matching the mockup's SUBTOTAL-then-
tax-then-TOTAL structure rather than repeating it per rate. The "VAT total"/"Tax total" summary rows
(added Round 33) now only render when more than one rate is present — with a single rate, that row was an
exact duplicate of the one line above it. The Round 33 multi-rate stacking warning is unchanged (still
fires whenever more than one rate lands on the response), since that's a diagnostic aid unrelated to this
formatting change.

**Files touched:** `frontend/src/components/CartSidebar.jsx` only.

**Build:** `npm run build` — clean (1,061.78 kB / gzip 256.28 kB).

## Round 40 — Auto-Gratuity declined (pricing-source contract); fixed a real per-item amount bug instead

Follow-up to a second mockup (same receipt style, this one adding an "Auto-Gratuity/Service Charge (18%)"
line above Sales Tax). Asked whether there's a live `calculateOrder` response with a nonzero Pricelevel
`ServicePercent` to confirm the real field name WOND uses for a service charge, since no response seen so
far (VAT or GST mode) has ever carried one, and this app's whole "pricing source contract" (established
early in the project — WOND/tcPOS is the sole authority on lounge-leg tax/price; this app never computes
its own) argues against inventing client-side gratuity math for money that's actually charged. Explicit
answer: **"Follow what WOND answer, the screenshot is an example... Gratuity is not included"** — no
gratuity line added; the mockup was illustrative of the general per-item + tax + total shape, not a
literal new requirement.

The actual ask distilled from that same answer — "show each product line, the tax line and the tax" —
was already mostly in place (each cart line already shows title/quantity/its own WOND-confirmed amount,
above the Lounge leg tax breakdown Round 39 already covers), but surfaced a real bug in getting there:
`wondItemAmount()` (used to show each line's own confirmed amount) only ever checked
`grossAmount`/`amount`/`total`/`price` — none of which exist on a GST-mode `itemList` entry (see this
file's own module comment for the confirmed shape) — falling all the way through to bare unit `price`.
Every live test so far happened to be quantity 1 with no discount, where `price === linePrice ===
discountedPrice`, so this silently never showed a wrong number — but it would have for quantity > 1 or a
discounted line. Now prefers `discountedPrice`/`linePrice` (the real GST-mode per-item line-total fields)
before falling back to the old VAT-mode-oriented fields, then bare `price` as a last resort.

**Files touched:** `frontend/src/components/CartSidebar.jsx` only.

**Build:** `npm run build` — clean (1,061.81 kB / gzip 256.29 kB).

## Round 41 — Lounge leg tax/totals restyled as an actual receipt (per "it doesn't look good")

Per feedback that Round 39/40's content simplification "doesn't look good," and confirming the ask was
specifically to match the mockups' visual style: the "Lounge leg — taxes/totals" block is now a monospace,
dashed-rule receipt box (background `var(--bg)`, border `var(--border)`, `ui-monospace`/`Consolas`/`Menlo`
font stack) — item lines (from `wondData.itemList`, each via `wondItemAmount`), a dashed rule, an
all-caps SUBTOTAL (a plain sum of those line amounts — still no independent tax math, per the pricing-
source contract), the VAT/GST tax line(s) from Round 39, a dashed rule, and an all-caps TOTAL DUE. The
multi-rate stacking warning (Round 33) and the raw-response `<details>` stay outside the receipt box
below it — they're diagnostic aids for this app's operator, not part of what a real receipt would show.

Verified visually this time rather than just trusting a clean build: rendered the same markup/CSS
variables in a standalone HTML file via a headless-Chromium screenshot (Playwright, already available in
this sandbox) before shipping, using the confirmed live single-rate GST example (1× "15min Ride", 6%,
$58.30 total) as the content.

**Files touched:** `frontend/src/components/CartSidebar.jsx` only.

**Build:** `npm run build` — clean (1,062.72 kB / gzip 256.55 kB). Also screenshot-verified (not just build-verified).

## Round 42 — Tax line label: Vat Description only, no more Code + wrap

Per a live screenshot: "Sales tax (7%) — MI_DA_COUNTY — Sale Tax" wrapped onto two lines in the new
receipt box once a real Vat's Code was long enough. Per explicit instruction ("replace the first 'Sales
tax' by the description, remove the - and what is after"): `vatLabel` (Round 38, joined Code — Description)
is now `vatDescription`, returning the Vat's Description ONLY — used as the line's actual label in place
of the generic "Sales tax"/"VAT" text, with nothing appended after it. `MI_DA_COUNTY — Sale Tax (7%)` is
now just `Sale Tax (7%)`. Falls back to the old generic "Sales tax"/"VAT" text if a vat id isn't found in
the fetched list, same as before. Re-verified with the same screenshot-based approach as Round 41.

**Files touched:** `frontend/src/components/CartSidebar.jsx` only.

**Build:** `npm run build` — clean (1,062.60 kB / gzip 256.51 kB). Screenshot-verified.

## Round 43 — "Unable to resume a order. Not valid format!" on the real POS — inconclusive, likely not this app

A live order created via this app's `createOrder` (Dine In, then re-tested with TakeAway — same result
both times) came back `result: "OK"` with correct totals/tax, but the real POS's own "Resume" screen
refused to open it with "Unable to resume a order. Not valid format!" Investigated in this order:

1. Ruled out a missing `tableId` (Dine In implies table service, and this app has never sent `tableId` in
   `createOrder`'s payload) — the same error showed up with TakeAway too, which doesn't need a table.
2. Suspected `pricelevelId` next — the only other field added to `createOrder`'s payload since orders were
   last known-resumable (Round 32, 2026-08-31), and the only createOrder-vs-calculateOrder difference that
   matters here (calculateOrder never persists anything; createOrder does). Stopped sending it from
   `useCart.js`'s `runCheckout` call site as a live test (kept it in `wondCreateOrder`'s own signature —
   easy to pass again if this turns out to be wrong).
3. **That theory didn't survive a timeline check**: the operator confirmed resuming still worked as of
   Sept 1, 15:00 — which is AFTER every code change delivered today (Rounds 37-42, all ~11:17-12:21 Sept 1)
   and well after `pricelevelId` was added (Aug 31). Nothing in this codebase changed between 15:00 Sept 1
   and the failing order (created 2026-09-02T05:48 per its own log). So whatever broke this almost
   certainly happened on the tcPOS/WOND/Admin side in that window, not in this app.

Left the `pricelevelId` omission in place (harmless — the GST tax-stacking bug it was originally added to
work around has since been root-caused and fixed directly in Admin, confirmed by several clean single-rate
Validates since, so this field is no longer load-bearing for correct tax computation) but it is **not**
presented as a confirmed fix. Next step is on the tcPOS/Admin/WOND side: check what changed there between
15:00 Sept 1 and the failing order — a config edit, a service restart, anything touched while chasing the
tax bug.

**Files touched:** `frontend/src/lib/useCart.js` only (one call site, `pricelevelId` no longer passed to `wondCreateOrder`).

**Build:** `npm run build` — clean (1,062.59 kB / gzip 256.52 kB).

## Round 44 — Resume bug: root-caused and closed. `pricelevelId` restored.

Round 43's "15:00 Sept 1 last known working" turned out to be wrong — corrected afterward to 12:07 Sept 1,
which sits in the middle of that day's Round 37-42 changes rather than after all of them. That reopened the
question, but a real TCPOS.FrontEnd POS log (captioned "trace when trying to load the order") settled it
directly: repeated `System.NullReferenceException` inside tcPOS's own
`TransactionService.TransactionTaxesList.AddArticleToList`, thrown while the POS resumed/deserialized the
stored order and recomputed its fees/taxes (`OnDUtils.DeserializeFromString` → `FeeHelper.ManageFeeInOrder`
→ `CalculateTransTotal` → `CalculateFees` → `DistributeArticlesInTaxes`), ending in
`Warning! Order ... was not deserialized!` and then the "Not valid format!" dialog.

This app's own `createOrder` payload was never a plausible cause: `buildWondItemList` sends only
`{article: {id, quantity}}` per line (cart.js) — no `vatId`/`taxId`/price ever goes out — so whatever
`taxID` `AddArticleToList` choked on was resolved and stamped onto the order entirely by WOND/tcPOS itself
at creation time, from the Article's own Vat linkage at that moment. **Confirmed root cause: the POS
terminal's local base-data cache (Vats/Articles) was stale relative to Admin — restarting the POS (forcing
it to reload current config) fixed resuming.** Same caching behavior this session already surfaced via
`getLastRefreshTimestamp`/`refreshWondServer` (Round 37), just manifesting as a POS-side cache miss rather
than a WOND-side one. Nothing in this app caused or can directly fix this (the crash is inside tcPOS's own
compiled `Plugin.OrderAndDelivery` code) — it was a deployment/ops issue, resolved by restarting the POS.

Since `pricelevelId` is now confirmed unrelated, restored it to the `createOrder` call in
`useCart.js`'s `runCheckout` (undoing Round 43) — no reason to keep sending a less-accurate payload once
the real cause was found elsewhere.

**Files touched:** `frontend/src/lib/useCart.js` only (`pricelevelId` passed to `wondCreateOrder` again).

**Build:** `npm run build` — clean (1,062.60 kB / gzip 256.51 kB).
