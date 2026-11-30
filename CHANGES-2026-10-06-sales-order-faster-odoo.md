# 2026-10-06 — "Odoo Ticket Booking — Sales Order": fewer Odoo calls, and no 2-second wait per call

Per: *"booking with a payment online takes quite some time to be pushed to Odoo? There seems to be a lot
of JSON2 API calls. Is there a way to make it faster?"* → option A, *"implement A"*.

## What the log showed

`backend/api-calls.log`, the card-paid booking at 07:24:52–07:25:37 (one seat, S06291): **45 s**.

- **19 Odoo calls, one after another** — 6 by the page, 13 by the payment lib. Only 7 of them write.
- **Every Odoo call took at least ~2.05 s**, a one-record `read` included. Three reads fired together
  all finished together, 2.1 s later. BookingEngine calls on the same machine took ~0.2 s.

## 1. Fewer calls (frontend)

| Card payment, new order | Before | Now |
|---|---|---|
| Odoo calls | 19 | 11 |
| Sequential round trips | 19 | 10 (the last two reads run together) |

What was cut, and why it is safe:

| Removed | Why it was not needed |
|---|---|
| `sale.order/default_get` | `create` applies every default itself, in the same company context |
| `read` of the state before confirming | an order created a moment ago is a quotation. A **reused** order is still read |
| the lib's first `sale.order/read` | the page hands over the read-back it just made (`newOrder`) |
| `account.payment/search_read` by reference, before paying | a payment for an order that did not exist two seconds ago cannot be in Odoo yet. **Kept** for a reused order, the step-6 retry and step 7 |
| `sale.order/read` + `account.move/read` after `create_invoices` | its answer carries the new invoice's id: `{"res_model": "account.move", "res_id": 350890}` (seen in the log). Without a `res_id`, the old reads run |
| `account.move/read` after posting | a freshly posted invoice owes its whole total; the payment wizard is created **without an amount**, so Odoo pays the invoice's own residual (no rounding cent can be left open) |
| `account.payment/search_read` after paying | `action_create_payments` answers `{"res_model": "account.payment", "res_id": 56992}`. Without it, the search runs |

The closing invoice + order reads now run in parallel.

**Seat stamping** (the `PATCH /bookings` that writes the order number into each booking) is cosmetic.
It now runs **after** the result is on screen. A failure is appended to the status line ("could not be
stamped — cosmetic only"), unless the next sale has already started. The step-6 **Retry the card
payment** waits for that stamping first, so its `ngcp_odoo_paid: true` is always the last write.

**Not changed:** seat finalisation stays sequential (~0.2 s per seat in the log, and parallel PATCHes
would race the engine's own locks); the idempotency search by origin; every retry guarantee of
2026-10-05 (draft invoice reused, posted invoice paid for its residual only, reference never paid twice).

Lounge mode: 4 → 3 calls (unconfirmed) or 6 → 4 (confirmed). Payment-link mode: 6 → 5.

## 2. No 2-second wait per call (backend) — restart the backend after updating

A fixed ~2 s on every call, whatever its size, matches Windows' **"localhost" fallback**:

1. `localhost` resolves to `::1` (IPv6) first.
2. An Odoo listening on IPv4 only refuses that connection.
3. Windows retries the refused connection for about 2 s before giving up.
4. Only then is `127.0.0.1` tried.

Odoo's HTTP server closes the connection after every response, so every call pays this again. Kestrel
(BookingEngine) listens on both IPv4 and IPv6, which is why its calls stayed fast.

`Program.cs`: the `odoo` HttpClient now connects **IPv4 addresses first**
(`ConnectIPv4FirstAsync`). The URL and the `Host` header Odoo receives are unchanged, so a dbfilter on
the host name still matches. A remote Odoo (Odoo.sh) is unaffected, and an IPv6-only host still
connects (second).

**To check it worked:** run one card booking and look at the gaps between the `[Odoo]` lines in
`api-calls.log`. A `read` should now take well under a second, not ~2.1 s. If it still takes ~2 s, the
cause is somewhere else. Changing the Odoo URL to `http://127.0.0.1:8069` in the connection panel is a
quick way to tell.

Expected for one paid seat: about 45 s before; about 20 s with the fewer calls alone; a few seconds with
both. What remains is mostly Odoo's own work in `create_invoices`, `action_post` and
`action_create_payments`.

## Files

- `frontend/src/lib/odooSaleOrderPrepayment.js`: `newOrder` option, `actionResId`, fewer reads,
  parallel closing reads
- `frontend/src/pages/OdooSaleOrderBookingPage.jsx`: no `default_get`, no state read on a new order,
  `newOrder` hand-off, background seat stamping, retry waits for it
- `backend/Program.cs`: IPv4-first connect for the Odoo HttpClient

## Verification

- **Lib harness:** 45 checks over 17 scenarios. These include the exact new call sequence, the deposit,
  overpayment refused before any call, a rounding cent, no `res_id` on either action (old reads), and
  the retry paths (already paid, search failure stops, draft reused, posted paid for its residual).
  They also include a failure at each write followed by a retry (one invoice and one payment every
  time), and parallel closing reads. The old lib on the same mock makes 13 calls with the same outcome.
  Mutation-checked: dropping the "new order only" guard, or sending the amount again, makes it fail.
- **Page harness:** 35 checks. It runs the page's own `handleCreateSaleOrder`, `handleRetryResultPayment`,
  `runCardPayment` and `stampPaid` source against a mock Odoo + BookingEngine. Scenarios: card full and
  deposit (2 seats); reused order (confirmed, draft, already paid — no double payment); lounge
  with/without confirm; payment link; payment failure then retry; retry racing the stamping; stamping
  failure appended after the result; next sale left untouched; lost seat (no Odoo write); create
  refused; idempotency check failing; confirm failing; read-back failing.
  - The **old** page on the same mock reproduces the log's 19-call sequence exactly.
  - Mutation-checked: handing `newOrder` over for a reused order double-pays and fails the harness; so
    do a retry that does not wait for the stamping, and stamping before the result.
- **Build and lint:** esbuild bundle of the whole app clean. ESLint (`no-undef`, hooks) shows the same
  4 pre-existing warnings as before and no new ones. `dotnet build` 0 errors; only the existing CS8321
  warning.
- **Backend proxy:** run against a stand-in Odoo listening on 127.0.0.1 only:
  - `localhost` URL answers.
  - `Host` header is still `localhost:<port>`.
  - Allow-list still refuses `account.move/write`.
  - Refused port is reported as a network error as before.
- **Not verified:** the 2-second fix itself. This sandbox has no IPv6 loopback, so the Windows fallback
  cannot be reproduced here. Check it with `api-calls.log` as above.
- **Not verified against a live Odoo:** run one card booking on the test database and compare the log
  with 07:24:52.
