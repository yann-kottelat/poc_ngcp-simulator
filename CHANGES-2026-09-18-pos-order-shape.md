# Why the POS shows no "Load Order" — read out of Odoo's own code and your own records

Reported: the order is visible again, but a single click offers no **Load Order** button and a double
click sends Odoo into a loop.

## What I actually checked this time

Rather than reason from the field list, I read the live database and the POS client's own JavaScript
(`point_of_sale.assets_prod.js`), comparing an order this app pushed (`id 66991`) with orders the POS
itself wrote seconds earlier in the same session.

## Finding 1 — that order is CANCELLED, and that alone explains both symptoms

`pos.order 66991` is in state **`cancel`**. In the POS client:

```js
get finalized() { return this.state !== "draft"; }

onDblClickOrder(order) {
    if (!order.finalized) { this.setOrder(order); }   // cancelled → does nothing
}

initState() { ... displayed: this.state !== "cancel", ... }   // cancelled → hidden from the active list
```

and the button itself is `t-if="!isOrderSynced"` with `t-att-disabled="!_selectedSyncedOrder"`.

So for a cancelled order there is **no Load Order button and the double click is a no-op, by design**.
If the order under test is the one the Emergency tab cancelled, there is nothing wrong with it — a
cancelled order is not loadable, in Odoo as in life.

## Finding 2 — the loop has a plausible mechanism, and I have NOT reproduced it

The POS router guards every screen against the order it is asked to show:

```js
const order = pos.models["pos.order"].getBy("uuid", router.state.params.orderUuid);
if (!order || order.finalized !== params.orderFinalized) {
    const defaultPage = pos.defaultPage;
    pos.navigate(defaultPage...)
}
```

A page that asks for an order whose `finalized` no longer matches the route bounces to the default page
— and if that page asks for the same order again, it bounces back. That is the shape of the loop, but I
could not confirm it is the one being hit: the POS is PIN-locked, so I could not drive the UI, and the
only draft order in the database is one the POS wrote itself.

**What would settle it:** the console error from the tab where it loops (F12 → Console). One line of it
names the component and the property, which turns this from a plausible mechanism into the mechanism.

## What was fixed anyway — the remaining differences from a POS-written order

| field | POS writes | we wrote | now |
| --- | --- | --- | --- |
| `pos.order.line.uuid` | a uuid | `8e5958dd-…-252\|2026-09-18T10:00:00+02:00\|1789722312756` | a real uuid per line |
| `pos.order.line.note` | `""` | `false` | `""` |
| `general_customer_note` | `""` | `false` | `""` |
| `last_order_preparation_change` | `{"lines":{},"metadata":{},…,"sittingMode":0}` | `false` | the same JSON |

The line uuid is the one that was actually wrong rather than merely different: the POS **indexes
`pos.order.line` by that field** (`getBy("uuid", …)`) and uses it verbatim as the preparation key
(`get preparationKey() { return this.uuid; }`), which is also the key of each entry in
`last_order_preparation_change.lines`. A composite string that happens to be unique is not what any of
that expects. It is now a uuid generated once when the line enters the cart — so it is still stable
across confirm retries, which is what the idempotency depends on.

The other three the client does tolerate (`vals.general_customer_note || ""`, and it rebuilds
`last_order_preparation_change` when falsy — both verified in the bundle). They were aligned anyway:
every difference from what the POS writes is a thing that has to be re-verified against the next Odoo
version, and this app has now been bitten twice by exactly that.

`employee_id` is left empty. The POS sets it from whoever is logged in at the till; this app has no
cashier, and attributing a sale to a named employee it picked itself is not something it should do.

## Verification

`harness-ride.jsx` is at **191 checks**: every line uuid and the order uuid must match a real uuid
pattern, lines carry `note: ''`, the order carries `general_customer_note: ''` and the POS's own
`last_order_preparation_change` JSON with the booking list inside it, and the removed-line retry test
now asserts the surviving line keeps its own uuid rather than inheriting position 0's.

All five suites green (46 / 58 / 19 / 191 / 43), frontend bundle clean.
