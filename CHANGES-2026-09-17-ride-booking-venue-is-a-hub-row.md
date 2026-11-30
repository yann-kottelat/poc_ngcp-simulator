# Ride Booking — the venue is an Odoo POS, the request goes to its BookingEngine lounge

Per: *"here we should see the lounges (Odoo POS) that are linked to a BookingEngine lounge. Then the
request to the booking engine will be done to the BookingEngine Lounge."*

## What changed

The picker no longer lists BookingEngine lounges. It lists **tcPOS Locations whose `ngcp_location_link`
row carries both `odoo_pos_config_id` and `hapio_location_id`**, labelled by the Odoo Point of Sale:

```
Cham Lounge Till → Cham
```

What is clicked and what goes on the wire are deliberately different things. The option's value is the
tcPOS Location id; `loungeId` is derived from the selected row and is what the slot query
(`?lounge=…`) and `POST /bookings` (`lounge_id`) carry. The selected row states it in plain sight:
*"Slots and the booking go to BookingEngine lounge `<id>`."*

Why this is the right list: the sale happens in Odoo, so the venue an operator recognises is the Point
of Sale — and a lounge no POS points at cannot take the money for the ride it would hold. The two GET
endpoints each return only their own column (that is how the Locations page needed them), so the join
happens in the page on `kumo_location_id`.

A useful consequence: the picker is built from NGCP + Odoo alone, so it still works while the engine's
`/lounges` list is down — only the lounge's display **name** falls back to its id, and the page says so
rather than looking broken.

`pos.config` is read for the names, which also yields each POS's company. A POS in a different company
from the one selected above is still offered and still labelled, with a warning: the sale order would
otherwise be booked in a different company from the venue holding the slot. Not blocked — this is a
simulator — but never silent.

## Review findings fixed in the same pass

An adversarial review of the change turned up six defects worth fixing, four of them variants of the
same mistake this tab was fixed for once already this morning: **a failed read rendered as an empty
list**.

1. **A failed NGCP link read looked like "nothing is paired."** Neither helper throws on a non-2xx —
   `ngcpListLocationOdooLinks` returns an error envelope, `ngcpListLocationHapioLinks` hands back the
   error body — and `Array.isArray(x) ? x : []` swallowed both. The operator would be told to go and
   create a pairing that already exists, with no Retry (it only renders under an error). "Not an array"
   is now the failure test, and the message says the difference.
2. **Same trap in `loadCatalogue`** (pre-existing): `ngcpListArticleMedusaLinks` never checks
   `resp.ok`, and a non-JSON body left the status line on "Loading bookable products…" for ever. Now
   wrapped, with the same array test.
3. **An Odoo that returns no company disabled the venue picker permanently.** The load was gated on
   `companies.length === 0`, which does double duty as "not loaded yet" and "loaded, none" — nothing
   would ever re-trigger it. Now gated on a separate `companiesLoaded` flag, the company scoping is
   omitted rather than blocking when the list is empty, and the missing company is reported where it
   bites (the Company field) instead of as a missing pairing.
4. **"Nothing is paired" was shown before the first load had even been allowed to start.** `venues` is
   now `null` until a load resolves, like `hubLinks` and `slots` in the same file.
5. **A stale slot response could book the wrong lounge.** `loadSlots` had no cancellation: switch venue
   mid-flight and the older response repaints lounge A's slots under lounge B's id — click one and the
   POST carries A's resource with B's `lounge_id`. Since this page holds the slot *before* writing the
   sale order, that wrong hold is real and needs a human to undo it. Both `loadSlots` and `loadVenues`
   now carry a monotonic run token; `loadVenues`' `catch` also clears `venueKey`, which otherwise left
   a disabled select holding a value that matched no option.
6. **A failed `pos.config` read silenced the company-mismatch warning** — the one safety check here —
   precisely when Odoo was the thing that had failed. It now says the names could not be read *and*
   that the company check cannot run.

Also: the "Needs:" hint now names the company and the lounge, and `canConfirm` requires a lounge
explicitly rather than relying on a slot implying one.

## Verification

`harness-ride.jsx` is at 66 checks (was 45). New: only the doubly-linked Location is offered, a POS with
no lounge and a lounge with no POS are both excluded, the option value is the Location while the request
carries the lounge id (and never the Location or POS id), the pairing survives `/lounges` being down,
a failed NGCP read reads as a failure rather than an empty pairing, an Odoo with no company is blamed on
Odoo, and a failed `pos.config` read admits the company check cannot run.

One harness hygiene fix that was hiding coverage: `mount()` never unmounted the previous root, so old
trees stayed live in detached containers and kept appending to the shared call arrays that the negative
assertions ("no slot request is made without a lounge") inspect. It unmounts first now.

All four suites green (46 / 58 / 19 / 66), frontend bundle clean.
