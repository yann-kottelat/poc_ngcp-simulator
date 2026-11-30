# Emergency order removal — taking a POS order back out of Odoo

Per: *"can I remove an order from Odoo with API? please add a Emergency order removal tab in the Ride
booking. I want to remove it based on the Odoo POS order number."*

## Can you? Yes — within a limit Odoo sets, not this app

`pos.order.unlink` is callable over JSON-2, and `action_pos_order_cancel` alongside it (both confirmed
present on this instance in `odoo_all_methods.csv`). But Odoo's own `unlink` on pos.order refuses
anything that is not in state **draft** or **cancel**:

> "In order to delete a sale, it must be new or cancelled."

So the destructive surface is bounded by Odoo rather than by an allow-list:

| state | what the tab offers |
| --- | --- |
| `draft` — an open order this app pushed | Cancel (keeps the record) **or** Delete |
| `cancel` | Delete |
| `paid` / `done` / `invoiced` | **Neither.** The money was taken and the document is fiscal. Refund it at the till. |

The tab says exactly that, in Odoo's own words, rather than offering a button that fails.

## The tab

New sub-tab on `#/odoo-ride-booking`: **Book a ride** | **Emergency order removal**. A sibling of the
booking flow, not a button inside it — it is what you reach for when something has already gone wrong,
and it should not sit one mis-click from an operator building a cart.

1. **Find it by the number you have.** The POS screen calls `tracking_number` the Order Number and
   `pos_reference` the Receipt Number; the back office lists `name`. All three are searched, across every
   company, so whichever number is in front of you works. Several matches are listed with all three
   numbers rather than one being guessed at.
2. **See what it is** before touching it: state (with what that state means), totals, when it was placed,
   customer, session, company, and its lines.
3. **The bookings sold on it.** Removing the order in Odoo does nothing to BookingEngine — the slots stay
   booked and off sale, which in an emergency is usually the opposite of what is wanted. Each booking
   this app confirms is stamped with `ngcp_odoo_pos_order_id`, so they are found and can be released —
   as a **separate** action with its own button, because "remove the order" and "give the slots back"
   are two decisions. A cancellation refused by the engine's threshold is reported; the
   `ignore_cancelation_threshold` override is only ever sent when the box is ticked.
4. **Remove it.** Cancel is offered first and delete second, on purpose: a cancelled order still answers
   "what happened to order #47" three weeks later. Deletion requires the order number to be typed back.

Finding the bookings is a client-side scan, not a query: the engine's Booking list schema declares
`MetadataKeys = Array.Empty<string>()`, so metadata comes back but cannot be filtered on. The window is
±3 days around the order's own `preset_time` (falling back to `date_order`). Adding
`ngcp_odoo_pos_order_id` to that schema's `MetadataKeys` in BookingEngine turns this into one exact
query, and is the clean fix whenever that project is next touched.

## Backend — the first `unlink` this proxy has ever allowed

`odooAllowedModelMethods["pos.order"]` gains `action_pos_order_cancel` and `unlink`. That is a real
change of posture, so the reasoning sits in the file next to it:

- **Why at all:** this app can now *create* pos.orders, including for future days. An app that writes a
  document and cannot withdraw it pushes people into the back office for a job this tab already has the
  context for — it knows which bookings the order was sold against.
- **Why only here:** a pos.order is the only document this app creates that Odoo will delete at all, and
  Odoo's draft/cancel rule bounds the worst case to an unpaid draft order — which is precisely what the
  tab is for.
- **Still not allowed:** `unlink` on anything else — not sale.order, not res.partner, nothing under
  `account.*`. `pos.order.refund` is also deliberately absent: refunding money is a till operation with
  fiscal consequences and does not belong in a simulator tab.

## Verification

New suite `harness-removal.jsx`, **34 checks**, all on the destructive paths: all three numbers searched
across every company; nothing unlinked until the number is typed back (and a wrong one keeps the button
disabled); the booking scan matching only this order's stamped bookings and ignoring another order's and
an unstamped one; the threshold override absent unless ticked and present when it is; a **paid** order
offering no delete and no cancel button and sending nothing to Odoo; cancel calling
`action_pos_order_cancel` and never `unlink`, then reading the state back rather than assuming it; a
refusal from Odoo reaching the operator verbatim; and the empty and multi-match cases.

All five suites green (46 / 58 / 19 / 185 / 34), frontend bundle clean.
