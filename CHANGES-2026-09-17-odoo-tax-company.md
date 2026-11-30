# 2026-09-17 — the Odoo tab was summing three companies' VAT into one rate

Unrelated to the Hapio removal. Found while reading the Odoo Ticket Booking tab's tax label, which
showed:

```
Ride 15 — 35.00 CHF per ticket, 8.1% (incl.) Sales 8.1% + 21% S (incl.) 21%
          + 19% Umsatzsteuer (inkludiert in Preis) 19% (price includes tax)
```

## What was happening

In a multi-company Odoo a product's `taxes_id` holds **one sales tax per company**, and reading it
over the API without a company in the context returns every one of them. That ticket came back
carrying `Sales 8.1%` (CH), `21% S` and `Umsatzsteuer 19%` (DE) together.

`summariseTaxes` summed all three into a single **48.1%** rate, and `priceLine` handed all three ids
to `account.tax.compute_all`, which applied all three:

| | net | tax |
|---|---|---|
| all three (what happened) | 23.63 | 11.37 |
| Swiss 8.1% alone (correct) | 32.38 | 2.62 |

**8.74 CHF wrong per ticket, on the fiscal record.** `pos.order` stores whatever total it is handed
without rechecking, so this surfaced only later, as a mismatched invoice.

Worth noting what did *not* catch it: the existing guard against a **mix** of price-included and
price-excluded taxes. Three price-included taxes from three companies pass that check cleanly. The
question it never asked was *whose* tax this is.

## The fix

`account.tax` is now read with `company_id`, and `summariseTaxes(records, companyId)` keeps only the
selected Point of Sale's company — both for the on-screen label and, more importantly, for the ids
sent to `compute_all`. The page already knew the company (`companyId`, from the POS config); it just
never used it here, only when posting the order.

Three states it now refuses rather than guesses at:

- **Taxes for other companies but none for this one.** Refused at resolve *and* again in `priceLine`,
  naming the companies whose taxes were found. Booking an untaxed line is worse than stopping.
- **Several companies' taxes and no Point of Sale chosen yet.** No rate is shown at all — until a POS
  is picked, nothing knows which one applies, and showing 48.1% would put the bug back on screen.
- Taxes **set aside** for other companies are listed on screen, so the filtering is visible rather
  than silent.

The resolved-product cache is now keyed by **(template, company)** rather than template alone.
Otherwise switching Point of Sale would serve the previous company's tax — silently, with a
plausible-looking number.

## The label said everything three times

With only the Swiss tax left, the line still read:

```
8.1% (incl.) Sales 8.1% (price includes tax)
```

Odoo tax names very often restate the rate and the inclusivity — `8.1% (incl.) Sales`,
`19% Umsatzsteuer (inkludiert in Preis)` — so echoing the name, appending the rate from `amount`, and
then adding a suffix from `price_include` says the same thing three times.

The label is now composed from the structured fields, with whatever is left of the name after removing
what those fields already say:

| Odoo tax name | amount | label |
|---|---|---|
| `8.1% (incl.) Sales` | 8.1 | `8.1% Sales` |
| `21% S (incl.)` | 21 | `21% S` |
| `19% Umsatzsteuer (inkludiert in Preis)` | 19 | `19% Umsatzsteuer` |
| `Sales Tax` | 7.7 | `7.7% Sales Tax` |
| `TVA 20% (excl.)` | 20 | `20% TVA` |
| `21%` | 21 | `21%` |
| *(empty)* | 8.1 | `8.1%` |

The parenthesis-stripping matches `incl` / `inkl` / `excl` / `exkl`, which covers the languages in
this database; a name that says it some other way keeps it, which is harmless.

So the four states now read:

```
Swiss POS        Ride 15 — 35.00 CHF per ticket, 8.1% Sales (price includes tax)
German POS       Ride 15 — 35.00 CHF per ticket, 19% Umsatzsteuer (price includes tax)
No tax for this company
                 Ride 15 — 35.00 CHF per ticket, no tax for this company
No POS picked    Ride 15 — 35.00 CHF per ticket, tax not yet known — pick a Point of Sale
```

and the set-aside line:

```
Applying this Point of Sale's company tax only. This product also carries
21% S (Racing Unleashed Madrid SL), 19% Umsatzsteuer (RU Deutschland GmbH) — not applied here.
```

The last two states matter: the line previously said *no tax on the product* when the product has
taxes but none for this company, and still listed all three when no POS was picked — contradicting the
warning right beneath it.

## Verified

The real `summariseTaxes`, extracted from the page and run against the exact three-tax shape:

| Case | rate | ids → `compute_all` | |
|---|---|---|---|
| Swiss POS | 8.1% | `[1]` | net 32.38 |
| German POS, same product | 19% | `[3]` | net 29.41 |
| POS in a company the product has no tax for | — | `[]` | refused |
| No POS picked, several companies | — | — | refused |
| No POS picked, one company | 8.1% | `[1]` | unchanged |
| Single-company database | 8.1% | `[1]` | unchanged, no new noise |
| Product with no tax at all | 0% | `[]` | unchanged |

All seven pass. `npx vite build` exit 0.

**Not verified in a browser, and not against your Odoo** — I cannot reach it. Confirm the diagnosis
holds there by reading those three taxes with `company_id`:

```
account.tax → read → ids: [the three], fields: ['name','amount','company_id','price_include']
```

Three different `company_id` values is the signature. If they turn out to belong to the *same*
company, the cause is something else and this fix would mask it — tell me and I will look again.
