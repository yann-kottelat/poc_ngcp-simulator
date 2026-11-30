# The till was adopting our booking as its own open sale

Reported: order **260-7-000006** is there and is draft, but a single click offers no **Load Order**
button and a double click sends the POS into a loop. (The earlier cancelled order was cancelled by hand
before I looked — that one's missing button was simply Odoo refusing to load a cancelled order.)

## What I found, in your database and in the POS client's own code

Zürich City is a **restaurant** Point of Sale (`module_pos_restaurant: true`, three floors,
`default_screen: "tables"`). That changes what an order *is*:

```js
get isDirectSaleCandidate() { return module_pos_restaurant && !this.table_id
                                     && this.state === "draft" && !this.isRefund; }
get isDirectSale()          { return this.isDirectSaleCandidate && !this.floating_order_name; }
get openOrder()             { return models["pos.order"].find(o => o.state === "draft" && o.isDirectSale)
                                     || this.addNewOrder(); }
```

Our order is draft, has no table and had no name — so it matched `isDirectSale`, and I confirmed against
the live client that **`pos.openOrder` returns order 66993**: the register had adopted a booking written
by an external system as the counter sale it is currently ringing up. In the ticket list it also showed
as "Direct Sale" with an empty name, because `getName()` returns `floating_order_name || ""`.

The POS never leaves such an order unnamed itself. Its own `setPartner`:

```js
if (this.isDirectSaleCandidate && (this.isDirectSale || isPreviouslyPartnerName)) {
    this.floating_order_name = newPartner ? newPartner.name : "";
}
```

— a tableless order with a customer is **named after the customer**. Ours always have a customer and
never set that field. That is a real difference from what the POS writes, in the exact field that
decides how a restaurant POS treats the order.

## Fixed

Orders now carry `floating_order_name` = the customer's name (probed, like the other optional fields).
The order gets a name in the ticket list and stops being the register's direct sale.

The **Emergency order removal** tab repairs the ones already written: an order that is draft, tableless
and unnamed is flagged with the explanation above and a one-click *Name it "<customer>"* button that
writes that one field. So 260-7-000006 can be fixed without deleting it.

## What I did not prove

I could not reproduce the loop itself: your POS is PIN-locked (employee mode), so the ProductScreen
never mounted for me, and driving the client store directly produced exactly one navigation and no
error. The mechanism I can point at is the router guard —

```js
const order = pos.models["pos.order"].getBy("uuid", router.state.params.orderUuid);
if (!order || order.finalized !== params.orderFinalized) { pos.navigate(defaultPage.page, defaultPage.params); }
```

— combined with `defaultPage` being **FloorScreen** on this config while the order wants ProductScreen.
An order that the register considers its own open sale is exactly the thing that can keep that
round-trip going. Naming the order removes it from that role, which is why I expect this to fix the
loop as well as the naming — but if it still loops after this build, the console line from that tab
(F12 → Console) will name the component and end the guessing.

## Verification

`harness-ride.jsx` 192 checks, `harness-removal.jsx` 49. New: the order must be named after the
customer; an instance whose `fields_get` lacks the field (or refuses the probe) still gets its order
with the field left out; and in the removal tab, the unnamed-direct-sale shape is detected, explained,
and repaired by a write of that one field, with nothing deleted or cancelled.

All five suites green (46 / 58 / 19 / 192 / 49), frontend bundle clean.
