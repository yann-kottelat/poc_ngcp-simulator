# Addendum 31 — Hapio Service buffer time on the Articles tab (2026-08-26)

## Request
"in the artical tab, when editing Hapio service, make sure to gather the pre and post buffer"

## What was added
The "Hapio Service" tab on the Articles page (create-new and already-matched/edit forms alike) now
has two new fields: **Buffer before (minutes)** and **Buffer after (minutes)**. These map to Hapio's
own per-Service `buffer_time_before`/`buffer_time_after` fields — extra time Hapio automatically
blocks immediately before/after every booked slot on that Service (e.g. simulator rig reset/cleanup
time), so back-to-back bookings can't start right on top of one another. Reads and writes go through
the same `POST /services` / `GET /services/:id` / `PATCH /services/:id` calls this tab already makes,
via `hapioCallCtx`.

- **Creating** a new Hapio Service: both fields are optional — left blank, neither is sent at all (no
  buffer, matching how an optional Price already behaves on this same form).
- **Editing** an already-matched Hapio Service: both fields are always sent on Save — an emptied field
  explicitly clears an existing buffer back to none (`null`), same treatment Price already gets here.
- Values are entered in minutes and converted to/from Hapio's ISO-8601 duration format (e.g. "PT10M"),
  reusing this file's existing `minutesToIsoDuration`/`isoDurationToMinutes` helpers — the same ones
  already used for this Service's own `duration` field.
- A non-empty but invalid entry (negative, non-numeric) is now rejected with a clear message before
  Create/Save proceeds, rather than silently being discarded as "no buffer."

## What's confirmed vs. inferred (please double-check against a live Hapio account)
- **Confirmed**: the field names themselves, `buffer_time_before` and `buffer_time_after`, straight
  from Hapio's own public PHP SDK source (`Hapio\Sdk\Models\Service`'s property list, on GitHub) — not
  from Hapio's docs site, which is a JS-only single-page app this sandbox can't render (the same
  obstacle noted throughout this app's other Hapio work).
- **Inferred, not independently confirmed**: that these two fields take the same ISO-8601 duration
  STRING format as `duration`/`min_duration`/`max_duration` on the same Service — reasonable by
  analogy (they're duration-shaped values on the same resource), but the SDK source itself doesn't
  settle this; its base model class passes every property through untouched, with no special casting
  beyond `created_at`/`updated_at`. If Hapio actually expects something else (e.g. a plain integer of
  seconds), Create/Save will surface a clear `✘ {status}: ...` error from the real Hapio response
  rather than silently failing or corrupting the Service — so this is safe to try against a real
  account and easy to spot if the format assumption is wrong.

## Verification
- `npm run build` — clean, before and after every fix below.
- Adversarial subagent review: confirmed all three places these fields need resetting alongside the
  tab's other edit fields (opening a different Article's row, forgetting a Medusa link, unmatching a
  Hapio Service) do reset both new fields — no site missed; confirmed loading an already-matched
  Service correctly populates both fields (and handles an unset buffer — `null`/`undefined` — without
  producing "NaN"); confirmed the create-form's optional-inclusion and the edit-form's null-to-clear
  logic are each wired correctly; confirmed a real Hapio-side rejection of the value format would
  surface as a visible error, not a silent no-op. One gap it did flag: typing something invalid (e.g.
  "abc" or "-5") into either buffer field would have been silently clamped to "no buffer" with zero
  feedback, since only the Duration field had explicit validation — fixed by adding the same kind of
  blocking validation message to both buffer fields before Create/Save proceeds.
