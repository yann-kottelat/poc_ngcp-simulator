# `preset_time` broke the POS order list — cause, fix, and a repair that keeps the order

Reported: after pushing an order, opening the orders list in the Point of Sale shows **"Oops!"** with

```
Error: An error occured in the owl lifecycle
    at handleError (…/point_of_sale.assets_prod.js:12245:35)
```

Yann's guess — *"maybe the order date thing"* — was right.

## Cause

Yesterday's change set **`pos.order.preset_time`** to the earliest slot, to record what day the order is
*for*. The field looks exactly right: label "Hour", datetime, stored, writable. It is not a free-standing
scheduled time. The schema dump says what it actually belongs to:

```
pos.order,preset_id,many2one,…,pos.preset,Preset
pos.order,preset_time,datetime,…,Hour
pos.preset,use_timing,boolean          pos.config,use_presets,boolean
pos.preset,slots_per_interval,integer  pos.config,default_preset_id,many2one
pos.preset,interval_time,integer       pos.config,available_preset_ids,many2many
```

`preset_time` is one half of Odoo's **preset** mechanism. The POS client renders an order's hour
*through* its preset — so an order with an hour and no `preset_id` is a shape that front end does not
expect, and its order list throws in the Owl lifecycle. Note the blast radius: the crash is in the list,
so it takes out the view for **every** order in it, not only the bad one. The back office is unaffected
(different asset bundle), which is why the order looks fine there.

Odoo accepted the write without complaint. Nothing was wrong with the *data* — only with pairing a
field with the mechanism it belongs to.

## Fix

`preset_time` is no longer sent, and no preset is invented to go with it — assigning a preset is a till
configuration decision, not one a booking tab should make on someone's behalf. The service date stays
where it cannot break a screen:

- **`internal_note`** — the full list, one line per experience (`2× Ride 15 — 20.09.2026 10:00`).
- each line's **`full_product_name`** — its own ride and slot time, which is what the receipt prints.
- **`sale.order.commitment_date`** on the online path is untouched: it is a back-office field.

## Repairing the orders already in Odoo

Deleting a real order to fix a screen is a bad trade when customers are booked on it, so the Emergency
order removal tab now **detects and repairs** the condition instead. An order carrying `preset_time`
with no `preset_id` gets a banner explaining what it is, and a button that writes `{preset_time: false}`
— that one key, nothing else. Reload the POS and the list renders again; the order is otherwise
untouched.

That needed `write` on `pos.order` in the proxy allow-list, which follows `unlink` from earlier today.
The reasoning sits next to it in `Program.cs`: the alternative was deleting orders, and `write` is the
narrower of the two powers this model already has.

## Verification

`harness-removal.jsx` is at **43 checks** (was 34): an order with the bad shape is flagged with its
reason, the repair writes only `preset_time: false`, nothing is unlinked to fix a screen, the warning
clears once the field is gone, and a refused write is reported rather than claimed as a fix.
`harness-ride.jsx` now asserts the opposite of what it asserted yesterday — that `preset_time` is
**never** sent and no `preset_id` invented.

All five suites green (46 / 58 / 19 / 186 / 43), frontend bundle clean.

## The lesson worth keeping

A field whose name and label describe what you want is not evidence that it is unattached to a
mechanism. `preset_time` sat next to `preset_id` in the very dump that was used to find it, and the
connection was not followed. When a field turns out to be half of a pair, either write both halves or
neither — and prefer a plain text field that no client renders conditionally.
