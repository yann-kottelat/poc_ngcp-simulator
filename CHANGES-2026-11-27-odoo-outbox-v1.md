# 2026-11-27 — Product Sync receives the generic Odoo outbox (wire contract v1)

The product-only push of the Odoo module `ru_product_sync_outbox` is retired. Odoo now sends changes
through the **generic outbox** (Odoo modules `ru_outbox` + `ru_outbox_product`, ru-addons), as designed
in `Odoo Analysis\Generic Odoo Outbox - principle and design (ADR base).md`.

## What changed in the simulator

| Area | Before | Now |
|---|---|---|
| Receiver path (push port 5081) | `POST /api/sync/odoo-medusa/push` | `POST /api/outbox/v1` (the only route on port 5081) |
| Authentication | `X-Ngcp-Secret` header (plain secret) | `X-RU-Signature: t=<unix>,v1=<HMAC-SHA256(secret, t + "." + raw body)>`, ±5 min |
| Answer | after syncing Medusa, per product (synchronous) | at once, per event: `accepted` (stored in the inbox) or `rejected` (`unknown_entity`) |
| Processing | inside the request | background worker: inbox → read Odoo → Medusa, per-event result, own retries (1, 5, 15, 60, 240, 720 min; gives up after 12 attempts) |
| Where Medusa outcome is shown | on the Odoo outbox row | **Inbox** card in this tab (Odoo only shows "delivered") |
| Request log | Push trace | **Receipts** card (same table `ngcp_odoo_medusa_push_log`; columns reused: event uids, product ids, category ids) |
| Pull change source "Odoo outbox" | model `ru.product.sync.outbox` | model `ru.outbox.event` (entities `product`, `product_category`), re-reads a 500-id window behind the cursor because event ids commit out of order |
| New setting | — | *Only accept Odoo database* (`outbox_expected_database`): any other database is refused with 403 |

New: table `ngcp_outbox_inbox`, endpoints `GET /api/sync/odoo-medusa/inbox`, `POST /api/sync/odoo-medusa/inbox/requeue`.
Ping: a signed request with `"ping": true` (Odoo's *Test connection* button) answers 200 and stores nothing.

## Odoo side

Settings → Technical → Outbox → Subscribers → New (developer mode): code `ngcp`, URL
`http://host.docker.internal:5081/api/outbox/v1`, secret from the Product Sync tab, tick *Allow plain HTTP*,
entities `product, product_category`, *Test connection*, *Activate*. Uninstall `ru_product_sync_outbox` first.

## Verified (cloud, 2026-11-27)

Odoo 19 + ru_outbox/ru_outbox_product (33 module tests green) + this simulator + Medusa 2.17:
create (2 variants) → created in Medusa; variant barcode/SKU → updated; category rename → category synced;
new product → created; archive → draft; delete → `deleted` with tombstone → draft; wrong secret → 401 →
Odoo failed + auth alert, fixed secret → retried at the exact back-off time → delivered, alert resolved;
simulator down → Odoo "unreachable" → re-queue → delivered; wrong expected database → 403; pull source on
`ru.outbox.event` → full then incremental run OK; tab renders without console errors.
