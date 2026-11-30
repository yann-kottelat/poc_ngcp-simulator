# Addendum 40 — Fixed: Validate ("calculateOrder") needs a WOND token too (2026-08-26)

## What you reported
"Validate" failed with "Token not found," even with WOND operator username/password already set in
Connection settings.

## Root cause
`wond_api_reference.md` §5.2 classifies `calculateOrder` as one of the methods that need **no** auth
token — unlike `createOrder`/`confirmOrder` (§5.3). This app built `calculateOrder` accordingly: no token
was ever sent for it. Confirmed live against your real deployment, that's wrong for your WOND setup —
it rejects `calculateOrder` with no token, exactly like the create/confirm methods do. (You'd actually
already flagged this as a live open question earlier in this conversation — this is that same thing,
now confirmed by an actual failure rather than a hypothetical.)

## The fix
- `wondCalculateOrder` (`lib/cart.js`) now takes an optional `token` and sends it when present — same
  shape as `wondCreateOrder`.
- The token-fetch-and-retry-once-on-expiry logic that only `payAtLounge` had (`ensureWondToken` +
  a local `withTokenRetry`) is now a shared `withWondTokenRetry` helper in `useCart.js`, used by
  **both** `validate` and `payAtLounge` — so Validate now gets a token the same way Pay at lounge always
  has, and retries once if the token turns out to be expired (WOND error code 13).
- If Validate still fails with no operator credentials configured, the error message now says so
  explicitly ("this WOND deployment appears to require a token for calculateOrder; set a WOND operator
  username/password in Connection settings first") instead of just relaying WOND's bare "Token not
  found."

Since your username/password are already configured, this should just work now — no other setup needed
on your side.

## Verification
- `npm run build` — clean.
- Please retest Validate on the same 2-ticket cart. If it now returns totals/taxes, this one's confirmed
  end-to-end; if WOND rejects the token itself (as opposed to "no token sent"), that'd be a different,
  new error worth sharing.
