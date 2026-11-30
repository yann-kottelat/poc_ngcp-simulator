# 2026-11-17 — Product Sync (Odoo → Medusa)

New tab **Generic → Product Sync (Odoo → Medusa)** (`#/manage/odoo-medusa-sync`).

Choices confirmed before building: Odoo → Medusa only · scope = Odoo product categories ·
lives in the simulator · **no prices** (no stock either).

## How it works

| Piece | What it does |
|---|---|
| **Scheduled pull** (backbone) | The backend checks Odoo every N minutes (default 10, 0 = off). It reads only templates/variants whose `write_date` ≥ cursor − 10 min. The overlap exists because `write_date` is the transaction *start* time, so a late commit could otherwise be skipped. Re-reading is free because of the fingerprint. |
| **Full reconcile** | Re-checks every product in scope plus everything synced before. This catches products deleted in Odoo or moved out of scope. It runs automatically when there is no cursor yet or the scope changed. |
| **Fingerprint** | SHA-256 of the exact Medusa payload. Unchanged → no Medusa call. |
| **Webhook** (optional, off by default) | `POST /api/sync/odoo-medusa/webhook/<secret>`. It only queues the id; the product is re-read from Odoo. Odoo 19's webhook action is fire-and-forget (1 s timeout, no retry, read in `ir_actions.py`), so it only speeds things up. |
| **Odoo access** | Read-only: `search`, `read`, `search_read`, `fields_get`, `formatted_read_group`. Nothing is ever written to Odoo. |

The sync runs **server-side**, so it uses the credentials stored in the Odoo and Medusa connection
panels (`ngcp-store.json`), not the browser sign-in. It keeps running while the tab is closed.

## Change source: write_date or Odoo outbox (chosen in the tab, section 3)

| | `write_date` (default) | Odoo outbox |
|---|---|---|
| Odoo side | nothing to install | module **`ru_product_sync_outbox`** (ru-addons) |
| How changes are found | templates/variants with `write_date` ≥ cursor − 10 min | rows of `ru.product.sync.outbox` with `id` > cursor (cursor stored as `outbox:<id>`) |
| Hard deletes | only on a full reconcile | caught immediately (`unlink` rows) |
| Global attribute value renamed | not seen (the products' `write_date` doesn't move) | caught (rows for every template using it) |
| Category renamed | products re-read on the next full reconcile | every product in the category re-read |
| NGCP access to Odoo | read-only | still read-only: no "processed" flag, the cursor lives in NGCP |

The outbox module writes one row per create/write/unlink of product.template, product.product,
product.category, attribute lines and attribute values, in the same transaction as the change.
Rows older than `ru_product_sync_outbox.retention_days` (default 30) are purged daily. If NGCP's
cursor falls behind the oldest kept row, it runs a full reconcile and says so in the run report.
Switching the source resets the cursor, so the next run is a full reconcile.

## Mapping

| Odoo | Medusa |
|---|---|
| product.template | product. `external_id = odoo:product.template:<id>` (match key, survives NGCP data loss) |
| name / description_sale | title / description |
| active ∧ sale_ok | `published`, otherwise `draft` |
| categ_id | product category (tree mirrored, handle `odoo-categ-<id>`), optional |
| active product.product | variant: `metadata.odoo_product_id`, sku = default_code, barcode, `manage_inventory: false`, `prices: []` |
| variant-creating attributes | options (`is_exclusive: true`); no attributes → `Default / Default` |
| archived / deleted / left scope | status `draft`, never deleted |

Medusa 2.16+ specifics, verified on a live 2.17.0:

- `options` is rejected on product update. Options go through `/admin/products/:id/options/batch`, variants through `/variants/batch`.
- A new option value must first be created on the option (`POST /admin/product-options/:id`) and then linked by **id** (`update.add` takes value ids, not strings).
- Every variant needs a value for every option. So when an attribute is added to or removed from an Odoo product, the sync deletes the obsolete variants first, then removes the obsolete options, then creates and updates variants.

## NGCP hub row

The hub row (`ngcp_article_medusa_link`) is keyed by tcPOS Article, so Odoo-only products can't live
there. The sync has its own state tables:

- `ngcp_odoo_medusa_sync_settings`
- `ngcp_odoo_medusa_product_sync`
- `ngcp_odoo_medusa_category_sync`

It still respects the hub:

- A Medusa product already linked to that Odoo template in the hub is **adopted**, not duplicated.
- On an adopted product, prices, inventory flag, handle, foreign options and foreign variants are kept.
- The new Medusa id is written back into a hub row that has none yet.
- A hub row pointing at a different product is reported as a warning and left alone.

**Open decision:** re-key the hub on a system-neutral NGCP product id now that tcPOS is out of the loop.

## Files

- `backend/OdooMedusaProductSync.cs`: new; engine, worker, storage.
- `backend/Program.cs`: §4d, wiring plus `/api/sync/odoo-medusa/*` endpoints (settings, status, test, categories, products, run, webhook).
- `frontend/src/pages/OdooMedusaSyncPage.jsx`: new.
- `frontend/src/api.js`: `sync*` wrappers.
- `frontend/src/AppRoot.jsx`: nav entry plus route.

## Verified (cloud, real Odoo 19.0 Community + demo data, real Medusa 2.17.0, no mocks)

All of these passed, with the backend built on .NET 10 and the frontend built with Vite:

- First full sync of *Furniture* (+ children): 28 products, 3 categories, a 5-variant product with Color × Legs options.
- Second run: 28 unchanged, zero Medusa writes.
- Rename, description edit, variant SKU/barcode edit, variant archived (Medusa variant deleted) and re-activated (re-created).
- New attribute value added (option value created and linked, 4 variants created).
- Attribute added to a single-variant product, then removed again (both directions).
- Moved out of scope (unpublished) and back in (re-published); archived (draft); `sale_ok` off (draft); new product (created); hard delete (draft).
- Category rename (Medusa category renamed).
- Hub adoption: price CHF 49 and `manage_inventory` kept, `external_id` set.
- Real Odoo automation rule (Send Webhook Notification) triggered a webhook run; wrong secret → 404.
- Scheduled run picked up an edit with the webhook off.
- One failing product doesn't stop the run, and it is retried on every incremental run until it succeeds.
- UI rendered headless with no console errors.

- Outbox source: the module's 9 tests pass on Odoo 19.0.
  - NGCP live: create, then hard delete (unpublished from the `unlink` row).
  - Variant barcode change, global value rename "Black" → "Anthracite" (2 templates updated, stale "Black" value unlinked in Medusa).
  - Category rename (products in it re-read).
  - A one-product edit → 1 candidate instead of the whole overlap window.

Not run against your Odoo.sh / Racing Unleashed data or your Medusa project.

## Push from Odoo, with retries and status (same day, follow-up)

Asked for: "push it as the webhooks would, but with retries and reporting whether it is done or not",
with "a trace as well in the simulator (recorded as a push)".

**Odoo, `ru_product_sync_outbox` 19.0.1.1.0** (upgrade with `-u ru_product_sync_outbox`):

- Each outbox row now carries a push status:
  - fields: `push_state`, attempts, next attempt, last error, NGCP result, Medusa product, NGCP run id;
  - states: Not pushed / Pending / Synced / Failed - will retry / Gave up.
- Delivery:
  - Every product change wakes the cron **"Product Sync Outbox: push to NGCP"** right after the commit (`ir.cron._trigger`). Its 5-minute interval is only a safety net.
  - It POSTs pending rows in batches with the `X-Ngcp-Secret` header.
  - Back-off: 1, 5, 15, 60, 240, 720 min. After `push_max_attempts` (8) a row is marked Gave up.
- Configuration: system parameters `ru_product_sync_outbox.push_url` and `.push_secret` (+ optional `push_max_attempts`, `push_batch_size`, `push_timeout`).
  - With no URL set, new rows are "Not pushed" and nothing is sent.
  - Rows from before the upgrade are "Not pushed", so enabling push doesn't flood NGCP with the backlog.
- Outbox list:
  - coloured status badges;
  - **Push now** and **Retry selected** buttons (admins only);
  - filters Not delivered / Failed / Gave up / Synced, and a form view.
- Rows still waiting to be delivered are never purged.
- Tests: 8 new (17 in total), all passing on Odoo 19.0.

**Simulator:**

- `POST /api/sync/odoo-medusa/push`:
  - Checks the secret, which is the same as the webhook secret.
  - Waits up to 25 s if another run is busy.
  - Syncs the pushed templates synchronously, plus the products of any pushed category.
  - Answers one result per template: `ok`, `action`, `medusa_product_id`, `detail`.
  - Error answers: 401 wrong secret, 403 push disabled, 409 no categories selected, 503 busy, 502 run failed.
- **Push port 5081** (`NGCP_PUSH_PORT`, 0 = off):
  - Bound to all interfaces so a Docker Odoo can reach it (`http://host.docker.internal:5081/...`).
  - On that port every other path answers 404, because the rest of the app exposes stored credentials. Port 5080 stays localhost-only.
- **Push trace:** SQLite `ngcp_odoo_medusa_push_log` holds one row per push, accepted or rejected (last 1000).
  - Endpoint: `GET /api/sync/odoo-medusa/push-log`.
  - Shown as the **Push trace (from Odoo)** card in the tab, expandable to per-product results.
  - Runs also appear in the run history with trigger `push`, and in `api-calls.log` as "Odoo push (inbound)".
- Tab section 3: **Accept pushes from Odoo** checkbox, with the two Odoo parameters to paste (URL + secret, copy buttons).

**Verified live** (cloud Odoo 19 cron + Medusa 2.17, no mocks):

- Save in Odoo → pushed, synced and recorded in Odoo with the Medusa id in under 1 s.
- Simulator stopped: row goes to Failed ("NGCP unreachable"). After a restart it is retried at +1 min and Synced (attempt 2).
- Push disabled: HTTP 403, reason stored on the row and in the trace, synced on the next retry once re-enabled.
- Duplicate SKU: Medusa's 400 message stored on the row, retried and synced after the SKU was fixed.
- Product outside the synced categories: synced as "skip". Wrong secret: 401 in the trace.
- Port 5081 answers 404 for anything but the push path.
- Odoo list view and simulator trace rendered headless, no errors.
