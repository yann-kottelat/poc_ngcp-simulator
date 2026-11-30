# `internal_note` is JSON, and prose in it crashed the POS — caught live

Reported: the order is there, but a single click gives no **Load Order** button and a double click
throws Odoo into a loop. With Yann unlocking the register so the POS could be driven, the error's own
`cause` was captured inside the running client:

```
SyntaxError: Unexpected token 'B', "Booked exp"... is not valid JSON
    at JSON.parse (<anonymous>)
    at OrderDisplay.getInternalNotes (point_of_sale.assets_prod.min.js)
```

## The cause

`pos.order.internal_note` is a char column server-side, but the POS does not treat it as text. It is a
**tag list**:

```js
getInternalNotes() { return JSON.parse(this.props.order.internal_note || "[]"); }
```
```xml
<TagsList tags="getInternalNotes()"/>
```

Yesterday's "which date is this order for" change wrote prose into it —
`"Booked experiences:\n1× Ride 15 — …"`. `JSON.parse` threw on **every render of the order detail**, so
the pane that carries the Load Order button never drew, and a double click surfaced the Owl error as
"Oops!". Odoo accepted the write without a murmur; only the client ever parses the field.

Note which guard did **not** save us: `getStrNotes()`, used by the preparation display, tolerates a
plain string. `OrderDisplay.getInternalNotes()` does not. One tolerant reader is not evidence that a
field is free text.

## Fixed

`lib/odooPosOrder.js` now builds the note as one tag per experience via `internalNoteTags()`:

```json
[{"text": "2× Ride 15 — 19.09.2026 12:15", "colorIndex": 0},
 {"text": "1× Ride 30 — 19.09.2026 13:00", "colorIndex": 0}]
```

which is exactly what `<TagsList>` consumes, and reads better at the till than a paragraph — one chip
per booking. `last_order_preparation_change.internal_note` goes back to `""`, the value a fresh POS
order carries. `general_customer_note` stays a plain string: the POS renders *that* one with
`.trim().split('\n')`, not JSON — the two neighbouring fields genuinely differ.

**Verified on the live POS, not reasoned about:** after rewriting order 260-7-000006's note into the tag
shape, selecting it in the Orders list threw nothing, the order detail rendered (line, note chip, taxes
CHF 2.62, total CHF 35.00) and the **Load Order** button appeared.

## Repairing the orders already written

The Emergency order removal tab now detects an `internal_note` that is not a JSON array, explains what
the POS does with that field, and offers **Rewrite the note as tags** — it splits the prose into one tag
per line, drops the "Booked experiences:" heading, and writes only that field.

## Verification

`harness-ride.jsx` 192 checks: the note must parse as JSON, be one tag per experience, carry the
`{text, colorIndex}` shape, name each ride and time, contain no prose, and leave
`last_order_preparation_change.internal_note` empty. `harness-removal.jsx` 57 checks: a prose note is
detected and explained, the repair writes only `internal_note` as a tag array, the heading is dropped
while the booking lines are kept, and a note that is already valid JSON raises no warning.

All five suites green (46 / 58 / 19 / 192 / 57), frontend bundle clean.

## The lesson, third time paying for it

Three defects this week came from the same mistake: assuming a POS field means what its name and type
suggest. `preset_time` was half of the preset mechanism; an unnamed tableless draft is the register's
own direct sale; `internal_note` is JSON. **A field's server-side type says nothing about what the
client does with it.** The method that worked — and should be the first move, not the last — is to
diff an order this app wrote against one the POS wrote in the same session, and when something still
misbehaves, catch the error's `cause` inside the running client rather than theorising from the schema.
