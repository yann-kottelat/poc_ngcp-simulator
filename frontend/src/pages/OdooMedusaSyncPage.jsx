import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  syncGetSettings, syncSaveSettings, syncRotateSecret, syncResetCursor, syncStatus, syncTest,
  syncCategories, syncProducts, syncRun, syncPushLog, syncInbox, syncInboxRequeue, syncProductDetail, syncRemoveProduct,
} from '../api.js';

// Product sync (Odoo → Medusa) — added 2026-11-17, per "build a small sync app to sync product between
// Medusa and Odoo … select which product kinds I want to keep in sync". Choices confirmed up front:
// Odoo → Medusa only, scope = Odoo product categories, lives in this simulator, NO prices.
//
// All the work happens in the BACKEND (backend/OdooMedusaProductSync.cs): a scheduled pull job using the
// credentials stored in the Odoo and Medusa connection panels. This page only configures it, starts runs
// and shows what happened — so it keeps working (on its schedule) when this tab is closed.
//
// Strategy, as agreed in the conversation: the scheduled job reading Odoo's `write_date` is the guarantee;
// the Odoo webhook is an optional latency nudge, off by default, because Odoo 19's webhook action is
// fire-and-forget (1 s timeout, no retry).
//
// 2026-11-27: the product-only push (ru_product_sync_outbox) is replaced by the GENERIC Odoo outbox
// (modules ru_outbox + ru_outbox_product, wire contract v1): Odoo POSTs signed events to /api/outbox/v1,
// this app stores them in its inbox and answers "accepted" at once, then syncs in the background. The Odoo
// side only shows "delivered to NGCP"; what happened in Medusa is shown here, in the Inbox card.

const ACTION_STYLE = {
  create: { color: 'var(--ok)', label: 'created' },
  update: { color: 'var(--accent)', label: 'updated' },
  unchanged: { color: '#999', label: 'unchanged' },
  unpublish: { color: 'var(--warn)', label: 'unpublished' },
  skip: { color: '#999', label: 'skipped' },
  error: { color: 'var(--err)', label: 'error' },
};

const OUTCOME_STYLE = {
  accepted: 'var(--ok)', ping: 'var(--ok)', partial: 'var(--warn)', rejected: 'var(--err)', refused: 'var(--err)',
  synced: 'var(--ok)', failed: 'var(--err)', busy: 'var(--warn)',
};

const INBOX_STATE_STYLE = {
  pending: 'var(--warn)', processed: 'var(--ok)', failed: 'var(--err)', gave_up: 'var(--err)',
};

function OutboxInbox({ inbox, onRefresh, onRequeue }) {
  const counts = inbox?.counts || {};
  const events = inbox?.events || [];
  return (
    <div className="card">
      <h2>Inbox (events from the Odoo outbox)</h2>
      <p className="desc">
        Every event Odoo delivered (modules <code>ru_outbox</code> + <code>ru_outbox_product</code>). NGCP answered
        <em> accepted</em> as soon as it was stored here; this list shows what happened next: the product read from Odoo
        and synced to Medusa in the background. Failed events are retried on NGCP's own back-off (1, 5, 15, 60, 240,
        720 min; gives up after 12 attempts). Odoo only shows "delivered".
      </p>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', fontSize: 13 }}>
        {['pending', 'processed', 'failed', 'gave_up'].map((k) => (
          <span key={k} style={{ color: INBOX_STATE_STYLE[k] }}><strong>{counts[k] || 0}</strong> {k.replace('_', ' ')}</span>
        ))}
        <button className="btn tiny secondary" onClick={onRefresh}>Refresh</button>
        {(counts.failed || counts.gave_up) ? <button className="btn tiny" onClick={onRequeue}>Retry failed / gave up</button> : null}
      </div>
      <table className="summary-table" style={{ marginTop: 8 }}>
        <thead>
          <tr><th style={{ width: 150 }}>Received</th><th style={{ width: 120 }}>Entity</th><th style={{ width: 70 }}>Type</th><th style={{ width: 70 }}>Origin</th><th style={{ width: 90 }}>State</th><th style={{ width: 90 }}>Result</th><th style={{ width: 240 }}>Medusa product</th><th>Detail</th></tr>
        </thead>
        <tbody>
          {events.length === 0 && <tr><td colSpan={8} style={{ color: '#999' }}>No event received yet.</td></tr>}
          {events.map((e) => (
            <tr key={e.event_uid} title={`event ${e.event_uid} · seq ${e.seq} · attempts ${e.attempts}${e.next_at ? ` · next ${fmt(e.next_at)}` : ''}`}>
              <td style={{ fontSize: 12 }}>{fmt(e.received_at)}</td>
              <td style={{ fontSize: 12 }}>{e.entity} {e.entity_id}</td>
              <td style={{ fontSize: 12 }}>{e.event_type}</td>
              <td style={{ fontSize: 12 }}>{e.origin || '—'}</td>
              <td style={{ color: INBOX_STATE_STYLE[e.state], fontWeight: 600, fontSize: 12 }}>{e.state.replace('_', ' ')}{e.attempts > 1 ? ` (${e.attempts})` : ''}</td>
              <td style={{ fontSize: 12, color: ACTION_STYLE[e.action]?.color }}>{e.action ? (ACTION_STYLE[e.action]?.label || e.action) : '—'}</td>
              <td style={{ fontFamily: 'monospace', fontSize: 11.5 }}>{e.medusa_product_id || '—'}</td>
              <td style={{ fontSize: 12 }}>{e.detail || ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OutboxReceipts({ entries, onRefresh }) {
  const [open, setOpen] = useState(null);
  return (
    <div className="card">
      <h2>Receipts (requests from the Odoo outbox)</h2>
      <p className="desc">
        Every request received on the outbox address, accepted or refused (bad signature, wrong database, switched
        off) — kept across restarts (last 1000). Odoo records the per-event answer on its delivery rows and retries
        anything that was not accepted.
      </p>
      <button className="btn tiny secondary" onClick={onRefresh}>Refresh</button>
      <table className="summary-table" style={{ marginTop: 8 }}>
        <thead>
          <tr><th style={{ width: 160 }}>Received</th><th style={{ width: 110 }}>Odoo DB</th><th style={{ width: 70 }}>Events</th><th>Entities</th><th style={{ width: 90 }}>Outcome</th><th style={{ width: 60 }}>HTTP</th><th style={{ width: 70 }}>Time</th><th>Error</th></tr>
        </thead>
        <tbody>
          {entries.length === 0 && <tr><td colSpan={8} style={{ color: '#999' }}>Nothing received yet.</td></tr>}
          {entries.map((e) => {
            const isOpen = open === e.id;
            return [
              <tr key={e.id} className="clickable" onClick={() => setOpen(isOpen ? null : e.id)}>
                <td style={{ fontSize: 12 }}>{isOpen ? '▾' : '▸'} {fmt(e.received_at)}</td>
                <td style={{ fontSize: 12 }}>{e.odoo_database || '—'}</td>
                <td style={{ textAlign: 'right' }}>{(e.outbox_row_ids || []).length}</td>
                <td style={{ fontSize: 12 }}>
                  {[(e.product_tmpl_ids || []).length ? `products ${e.product_tmpl_ids.join(', ')}` : '',
                    (e.categ_ids || []).length ? `categories ${e.categ_ids.join(', ')}` : ''].filter(Boolean).join(' · ')}
                </td>
                <td style={{ color: OUTCOME_STYLE[e.outcome], fontWeight: 600 }}>{e.outcome}</td>
                <td style={{ textAlign: 'right' }}>{e.http_status}</td>
                <td style={{ textAlign: 'right', fontSize: 12 }}>{e.duration_ms} ms</td>
                <td style={{ fontSize: 12, color: 'var(--err)' }}>{e.error || ''}</td>
              </tr>,
              isOpen && (
                <tr key={`${e.id}-d`}>
                  <td colSpan={8} style={{ background: '#fafbfc' }}>
                    <div style={{ fontSize: 12 }}>From {e.remote_ip || '?'} · events {(e.outbox_row_ids || []).join(', ') || '—'}</div>
                    {e.results && (
                      <table className="summary-table" style={{ marginTop: 6 }}>
                        <thead><tr><th style={{ width: 320 }}>Event</th><th style={{ width: 100 }}>Answer</th><th>Detail</th></tr></thead>
                        <tbody>
                          {Object.entries(e.results).map(([uid, r]) => (
                            <tr key={uid}>
                              <td style={{ fontFamily: 'monospace', fontSize: 11.5 }}>{uid}</td>
                              <td style={{ color: r.status === 'accepted' ? 'var(--ok)' : 'var(--err)' }}>{r.status}</td>
                              <td style={{ fontSize: 12 }}>{r.detail || r.ref || ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

const STATE_STYLE = {
  synced: 'var(--ok)', error: 'var(--err)', out_of_scope: 'var(--warn)', archived: 'var(--warn)', removed: '#999',
};

function fmt(ts) {
  if (!ts) return '—';
  const d = new Date(ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString();
}

function Counts({ counts }) {
  const keys = Object.keys(counts || {});
  if (keys.length === 0) return <span style={{ color: '#999' }}>nothing to do</span>;
  return keys.map((k) => (
    <span key={k} style={{ marginRight: 10, color: ACTION_STYLE[k]?.color }}>
      {counts[k]} {ACTION_STYLE[k]?.label || k}
    </span>
  ));
}

function RunReport({ run }) {
  if (!run) return null;
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10, marginTop: 10, background: '#fafbfc' }}>
      <div style={{ fontSize: 13 }}>
        <strong>{run.dryRun ? 'Preview' : 'Run'}</strong> · {run.kind} · {run.trigger} · {fmt(run.startedAt)}
        {run.state === 'running' && <> · <em>running… {run.processed}/{run.candidates}</em></>}
        {run.state === 'failed' && <span style={{ color: 'var(--err)' }}> · failed</span>}
      </div>
      {run.error && <div className="status-line err" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{run.error.split('\n')[0]}</div>}
      {run.state !== 'running' && !run.error && (
        <div style={{ fontSize: 12.5, marginTop: 4 }}>
          {run.candidates} product(s) examined — <Counts counts={run.counts} />
          {(run.categoriesCreated > 0 || run.categoriesUpdated > 0) && (
            <span style={{ color: 'var(--muted)' }}> · categories +{run.categoriesCreated} / ~{run.categoriesUpdated}</span>
          )}
        </div>
      )}
      {(run.warnings || []).map((w, i) => <div key={i} className="status-line warn" style={{ marginTop: 3 }}>⚠ {w}</div>)}
      {run.items?.length > 0 && (
        <table className="summary-table" style={{ marginTop: 8 }}>
          <thead><tr><th style={{ width: 70 }}>Odoo id</th><th>Product</th><th style={{ width: 100 }}>Action</th><th>Detail</th><th style={{ width: 260 }}>Medusa product</th></tr></thead>
          <tbody>
            {run.items.map((it) => (
              <tr key={`${it.odooId}-${it.action}`}>
                <td style={{ textAlign: 'right' }}>{it.odooId}</td>
                <td>{it.name}</td>
                <td style={{ color: ACTION_STYLE[it.action]?.color }}>{run.dryRun && it.action !== 'skip' ? `would ${it.action}` : (ACTION_STYLE[it.action]?.label || it.action)}</td>
                <td style={{ fontSize: 12 }}>{it.detail}</td>
                <td style={{ fontFamily: 'monospace', fontSize: 11.5 }}>{it.medusaProductId || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// --- Product detail (2026-11-27) -------------------------------------------------------------------------
// Click a row in "Synced products": Odoo now / NGCP / Medusa now side by side, plus the change history.
const KV = ({ rows }) => (
  <table className="summary-table" style={{ marginTop: 4 }}>
    <tbody>
      {rows.filter(([, v]) => v !== undefined).map(([k, v]) => (
        <tr key={k}><td style={{ width: 140, color: 'var(--muted)', fontSize: 12 }}>{k}</td><td style={{ fontSize: 12.5, wordBreak: 'break-word' }}>{v === null || v === '' ? '—' : v}</td></tr>
      ))}
    </tbody>
  </table>
);

const m2o = (v) => (Array.isArray(v) ? v[1] : v || null);
const yesNo = (v) => (v === true ? 'yes' : v === false ? 'no' : '—');
const short = (s, n = 16) => (s && s.length > n ? `${s.slice(0, n)}…` : s);

function DetailColumn({ title, error, children }) {
  return (
    <div style={{ flex: '1 1 360px', minWidth: 320, border: '1px solid var(--border)', borderRadius: 6, padding: 10, background: '#fff' }}>
      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>{title}</div>
      {error && <div className="status-line err" style={{ marginBottom: 6 }}>{error}</div>}
      {children}
    </div>
  );
}

function ProductDetail({ odooId }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    setErr('');
    const r = await syncProductDetail(odooId);
    if (r.ok) setD(r.data); else setErr(r.data?.error || `HTTP ${r.status}`);
  }, [odooId]);
  useEffect(() => { load(); }, [load]);
  if (err) return <div className="status-line err">{err}</div>;
  if (!d) return <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Loading the product from Odoo, NGCP and Medusa…</div>;

  const o = d.odoo; const t = o?.template; const n = d.ngcp; const m = d.medusa; const des = d.desired; const e = d.errors || {};
  const odooStatus = !o ? '—' : !o.exists ? 'deleted in Odoo' : t.active === false ? 'archived' : o.in_scope ? 'active, in scope' : 'active, out of scope';
  return (
    <div style={{ fontSize: 12.5 }}>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        <span>Odoo: <strong>{odooStatus}</strong></span>
        <span>NGCP: <strong style={{ color: STATE_STYLE[n?.state] }}>{n?.state?.replace(/_/g, ' ') || 'not in list'}</strong></span>
        <span>Medusa: <strong>{m ? (m.missing ? 'missing' : m.deleted_at ? 'deleted' : m.status) : 'no product'}</strong></span>
        {des && <span>Last sync vs Odoo now: <strong style={{ color: des.matches_last_sync ? 'var(--ok)' : 'var(--warn)' }}>{des.matches_last_sync ? 'identical' : 'different — a sync would update Medusa'}</strong></span>}
        <button className="btn tiny secondary" onClick={load}>Reload</button>
      </div>
      {e.connections && <div className="status-line err">{e.connections}</div>}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <DetailColumn title="Odoo (now)" error={e.odoo}>
          {o && !o.exists && <div style={{ color: 'var(--warn)' }}>This template no longer exists in Odoo.</div>}
          {t && (
            <>
              <KV rows={[
                ['Name', t.name], ['Template id', t.id], ['Internal reference', t.default_code], ['Barcode', t.barcode],
                ['Category', m2o(t.categ_id)], ['Type', t.type], ['Active', yesNo(t.active)], ['Can be sold', yesNo(t.sale_ok)],
                ['Sales price', t.list_price !== undefined ? `${t.list_price} (not synced)` : undefined], ['Company', m2o(t.company_id) || 'shared'],
                ['Unit', m2o(t.uom_id)], ['Created', fmt(t.create_date)], ['Modified', fmt(t.write_date)], ['Sales description', t.description_sale],
              ]} />
              {o.attribute_lines?.length > 0 && (
                <div style={{ marginTop: 8 }}><strong>Attributes</strong>
                  {o.attribute_lines.map((l, i) => <div key={i}>{l.attribute}: {l.values.join(', ')}</div>)}
                </div>
              )}
              <div style={{ marginTop: 8 }}><strong>Variants ({o.variants?.length || 0})</strong></div>
              <table className="summary-table" style={{ marginTop: 4 }}>
                <thead><tr><th>Id</th><th>Values</th><th>Ref.</th><th>Barcode</th><th>Active</th></tr></thead>
                <tbody>
                  {(o.variants || []).map((v) => (
                    <tr key={v.id} style={{ color: v.active === false ? '#999' : undefined }}>
                      <td>{v.id}</td><td>{(v.attribute_values || []).map((a) => a.value).join(' / ') || '—'}</td>
                      <td>{v.default_code || '—'}</td><td>{v.barcode || '—'}</td><td>{yesNo(v.active)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </DetailColumn>

        <DetailColumn title="NGCP">
          {!n && <div style={{ color: 'var(--muted)' }}>Not in NGCP's list.</div>}
          {n && (
            <KV rows={[
              ['State', n.state?.replace(/_/g, ' ')], ['Medusa product', n.medusa_product_id], ['Hub row link', d.hub_medusa_product_id],
              ['Last synced', fmt(n.last_synced_at)], ['Odoo modified (seen)', fmt(n.odoo_write_date)], ['Last error', n.last_error],
              ['Fingerprint', <code key="fp" title={n.fingerprint}>{short(n.fingerprint)}</code>],
            ]} />
          )}
          {n?.variant_map && Object.keys(n.variant_map).length > 0 && (
            <>
              <div style={{ marginTop: 8 }}><strong>Variant links</strong></div>
              <table className="summary-table" style={{ marginTop: 4 }}>
                <thead><tr><th>Odoo variant</th><th>Medusa variant</th></tr></thead>
                <tbody>{Object.entries(n.variant_map).map(([k, v]) => <tr key={k}><td>{k}</td><td style={{ fontFamily: 'monospace', fontSize: 11 }}>{v}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {des && (
            <>
              <div style={{ marginTop: 8 }}><strong>What NGCP would send to Medusa now</strong></div>
              <KV rows={[
                ['Title', des.title], ['Handle', des.handle], ['Status', des.status], ['External id', des.external_id],
                ['Medusa category', des.category_id], ['Options', (des.options || []).map((x) => `${x.title}: ${x.values.join(', ')}`).join(' · ')],
              ]} />
              <table className="summary-table" style={{ marginTop: 4 }}>
                <thead><tr><th>Variant</th><th>SKU</th><th>Barcode</th></tr></thead>
                <tbody>{(des.variants || []).map((v) => <tr key={v.odoo_product_id}><td>{v.title}</td><td>{v.sku || '—'}</td><td>{v.barcode || '—'}</td></tr>)}</tbody>
              </table>
            </>
          )}
        </DetailColumn>

        <DetailColumn title="Medusa (now)" error={e.medusa}>
          {!m && !e.medusa && <div style={{ color: 'var(--muted)' }}>No Medusa product is linked to this Odoo product.</div>}
          {m?.missing && <div style={{ color: 'var(--warn)' }}>Linked product {m.id} no longer exists in Medusa.</div>}
          {m && !m.missing && (
            <>
              <KV rows={[
                ['Id', <code key="id">{m.id}</code>], ['Title', m.title], ['Handle', m.handle], ['Status', m.status], ['External id', m.external_id],
                ['Categories', (m.categories || []).map((c) => c.name).join(', ')], ['Sales channels', (m.sales_channels || []).map((c) => c.name).join(', ')],
                ['Type', m.type?.value], ['Collection', m.collection?.title], ['Tags', (m.tags || []).map((x) => x.value).join(', ')],
                ['Created', fmt(m.created_at)], ['Updated', fmt(m.updated_at)], ['Description', m.description],
              ]} />
              {(m.options || []).length > 0 && (
                <div style={{ marginTop: 8 }}><strong>Options</strong>
                  {m.options.map((op) => <div key={op.id}>{op.title}: {(op.values || []).map((v) => v.value).join(', ')}</div>)}
                </div>
              )}
              <div style={{ marginTop: 8 }}><strong>Variants ({(m.variants || []).length})</strong></div>
              <table className="summary-table" style={{ marginTop: 4 }}>
                <thead><tr><th>Title</th><th>SKU</th><th>Barcode</th><th>Odoo variant</th></tr></thead>
                <tbody>
                  {(m.variants || []).map((v) => (
                    <tr key={v.id}><td>{v.title}</td><td>{v.sku || '—'}</td><td>{v.barcode || '—'}</td><td>{v.metadata?.odoo_product_id ?? '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </DetailColumn>
      </div>

      {(d.pricelists || e.pricelists) && (
        <div style={{ marginTop: 10, border: '1px solid var(--border)', borderRadius: 6, padding: 10, background: '#fff' }}>
          <div style={{ fontWeight: 700, fontSize: 13.5 }}>Prices per market (Odoo pricelists)</div>
          <div className="hint" style={{ marginBottom: 6 }}>
            Computed by Odoo itself for quantity 1 today (the same calculation as a sales order or the POS), one row per pricelist,
            with the countries of its country groups. Not synced to Medusa.
          </div>
          {e.pricelists && <div className="status-line err">{e.pricelists}</div>}
          {(d.pricelists || []).length === 0 && !e.pricelists && <div style={{ color: 'var(--muted)' }}>No pricelist in Odoo.</div>}
          {(d.pricelists || []).length > 0 && (
            <table className="summary-table">
              <thead>
                <tr>
                  <th>Pricelist</th><th>Countries</th><th>Currency</th>
                  {(d.price_variants || []).map((v) => <th key={v.id} style={{ textAlign: 'right' }}>{v.label}</th>)}
                  <th>Rules for this product</th>
                </tr>
              </thead>
              <tbody>
                {d.pricelists.map((pl) => (
                  <tr key={pl.id}>
                    <td><strong>{pl.name}</strong>{pl.company ? <div style={{ fontSize: 11, color: 'var(--muted)' }}>{pl.company}</div> : null}</td>
                    <td>{pl.countries.length ? pl.countries.map((c) => `${c.name} (${c.code})`).join(', ') : <span style={{ color: 'var(--muted)' }}>no country group</span>}</td>
                    <td>{pl.currency}</td>
                    {(d.price_variants || []).map((v) => (
                      <td key={v.id} style={{ textAlign: 'right', fontFamily: 'monospace' }}>
                        {pl.prices[v.id] !== undefined && pl.prices[v.id] !== null ? Number(pl.prices[v.id]).toFixed(2) : '—'}
                      </td>
                    ))}
                    <td style={{ fontSize: 12 }}>
                      {pl.price_error && <div className="status-line err">{pl.price_error}</div>}
                      {pl.falls_back_to_sales_price
                        ? <span style={{ color: 'var(--warn)' }}>no rule for this product: Odoo falls back to the sales price</span>
                        : pl.rules.map((r, i) => (
                          <div key={i}>{r.name}: {r.price}{r.min_quantity > 1 ? ` (from ${r.min_quantity})` : ''}{r.date_start || r.date_end ? ` · ${r.date_start ? fmt(r.date_start) : '…'} → ${r.date_end ? fmt(r.date_end) : '…'}` : ''}</div>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10, alignItems: 'flex-start' }}>
        <DetailColumn title="Change history: Odoo outbox events" error={e.odoo_events}>
          <table className="summary-table">
            <thead><tr><th>When</th><th>Type</th><th>Origin</th><th>From</th><th>Fields</th></tr></thead>
            <tbody>
              {(d.odoo_events || []).length === 0 && <tr><td colSpan={5} style={{ color: '#999' }}>No event.</td></tr>}
              {(d.odoo_events || []).map((ev) => (
                <tr key={ev.id}><td>{fmt(ev.occurred_at)}</td><td>{ev.event_type}</td><td>{ev.origin}</td><td>{ev.source_model}</td><td>{ev.changed_fields || ''}</td></tr>
              ))}
            </tbody>
          </table>
        </DetailColumn>
        <DetailColumn title="Change history: NGCP inbox">
          <table className="summary-table">
            <thead><tr><th>Received</th><th>Type</th><th>State</th><th>Result</th><th>Detail</th></tr></thead>
            <tbody>
              {(d.inbox || []).length === 0 && <tr><td colSpan={5} style={{ color: '#999' }}>No event received.</td></tr>}
              {(d.inbox || []).map((ev) => (
                <tr key={ev.event_uid}><td>{fmt(ev.received_at)}</td><td>{ev.event_type}</td><td style={{ color: INBOX_STATE_STYLE[ev.state] }}>{ev.state}</td>
                  <td style={{ color: ACTION_STYLE[ev.action]?.color }}>{ACTION_STYLE[ev.action]?.label || ev.action || '—'}</td><td>{ev.detail}</td></tr>
              ))}
            </tbody>
          </table>
        </DetailColumn>
      </div>
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', color: 'var(--muted)' }}>Raw data (JSON)</summary>
        <pre style={{ fontSize: 11, maxHeight: 400, overflow: 'auto', background: '#f7f7f9', padding: 8 }}>{JSON.stringify(d, null, 2)}</pre>
      </details>
    </div>
  );
}

export default function OdooMedusaSyncPage() {
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = useState(null);           // editable copy of settings
  const [categories, setCategories] = useState(null);
  const [catError, setCatError] = useState('');
  const [test, setTest] = useState(null);
  const [status, setStatus] = useState(null);
  const [products, setProducts] = useState([]);
  const [productFilter, setProductFilter] = useState('');
  const [openProduct, setOpenProduct] = useState(null);
  const [productMsg, setProductMsg] = useState({ text: '', cls: '' });
  const [pushLog, setPushLog] = useState([]);
  const [inbox, setInbox] = useState(null);
  const [message, setMessage] = useState({ text: '', cls: '' });
  const [saving, setSaving] = useState(false);
  const pollRef = useRef(null);

  const loadSettings = useCallback(async () => {
    const r = await syncGetSettings();
    if (r.ok) { setSettings(r.data); setDraft(r.data); }
    else setMessage({ text: `Could not load sync settings: ${r.data?.error || r.status}`, cls: 'err' });
  }, []);

  const loadCategories = useCallback(async () => {
    setCatError('');
    const r = await syncCategories();
    if (r.ok) setCategories(r.data);
    else { setCategories([]); setCatError(r.data?.error || `HTTP ${r.status}`); }
  }, []);

  const loadStatus = useCallback(async () => {
    const r = await syncStatus();
    if (r.ok) setStatus(r.data);
    return r.ok ? r.data : null;
  }, []);

  const loadInbox = useCallback(async () => {
    const r = await syncInbox(100);
    if (r.ok) setInbox(r.data);
  }, []);
  const loadPushLog = useCallback(async () => {
    const r = await syncPushLog(50);
    if (r.ok) setPushLog(r.data);
  }, []);

  const loadProducts = useCallback(async () => {
    const r = await syncProducts();
    if (r.ok) setProducts(r.data);
  }, []);

  const runTest = useCallback(async () => {
    setTest({ pending: true });
    const r = await syncTest();
    setTest(r.ok ? r.data : { ok: false, error: r.data?.error || `HTTP ${r.status}` });
  }, []);

  useEffect(() => {
    loadSettings(); loadCategories(); loadStatus(); loadProducts(); loadPushLog(); loadInbox(); runTest();
    // Light background refresh so scheduled/webhook/outbox runs show up without a manual reload.
    const t = setInterval(() => { loadStatus(); loadPushLog(); loadInbox(); }, 10000);
    return () => { clearInterval(t); if (pollRef.current) clearInterval(pollRef.current); };
  }, [loadSettings, loadCategories, loadStatus, loadProducts, loadPushLog, loadInbox, runTest]);

  // --- Category tree -------------------------------------------------------------------------------------
  const tree = useMemo(() => {
    const byParent = new Map();
    (categories || []).forEach((c) => {
      const k = c.parent_id ?? 0;
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(c);
    });
    const out = [];
    const walk = (pid, depth) => (byParent.get(pid) || []).forEach((c) => { out.push({ ...c, depth }); walk(c.id, depth + 1); });
    walk(0, 0);
    // Categories whose parent wasn't returned (permissions) still show, at root level.
    const seen = new Set(out.map((c) => c.id));
    (categories || []).forEach((c) => { if (!seen.has(c.id)) out.push({ ...c, depth: 0 }); });
    return out;
  }, [categories]);

  const selected = new Set(draft?.category_ids || []);
  const parentOf = useMemo(() => new Map((categories || []).map((c) => [c.id, c.parent_id])), [categories]);
  const coveredByAncestor = (id) => {
    if (!draft?.include_children) return false;
    let p = parentOf.get(id);
    while (p) { if (selected.has(p)) return true; p = parentOf.get(p); }
    return false;
  };

  const toggleCategory = (id) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setDraft({ ...draft, category_ids: [...next] });
  };

  const dirty = settings && draft && JSON.stringify({ ...settings, category_ids: [...settings.category_ids].sort() })
    !== JSON.stringify({ ...draft, category_ids: [...draft.category_ids].sort() });

  const save = async () => {
    setSaving(true);
    const r = await syncSaveSettings({
      category_ids: draft.category_ids, include_children: draft.include_children, poll_minutes: Number(draft.poll_minutes) || 0,
      mirror_categories: draft.mirror_categories, sales_channel_ids: draft.sales_channel_ids, webhook_enabled: draft.webhook_enabled,
      change_source: draft.change_source, push_enabled: draft.push_enabled, expected_database: draft.expected_database || null,
    });
    setSaving(false);
    if (r.ok) {
      const scopeChanged = settings.cursor && !r.data.cursor;
      setSettings(r.data); setDraft(r.data);
      setMessage({ text: scopeChanged ? 'Saved. The scope changed, so the next run reconciles the whole catalogue.' : 'Saved.', cls: 'ok' });
    } else setMessage({ text: `Save failed: ${r.data?.error || r.status}`, cls: 'err' });
  };

  // --- Runs ------------------------------------------------------------------------------------------------
  const running = status?.running;
  const lastManual = status?.history?.[0];

  const start = async (body) => {
    if (dirty) { setMessage({ text: 'Save the settings first — runs use the saved settings.', cls: 'warn' }); return; }
    const r = await syncRun(body);
    if (!r.ok) { setMessage({ text: r.data?.error || `HTTP ${r.status}`, cls: 'err' }); return; }
    setMessage({ text: '', cls: '' });
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      const s = await loadStatus();
      if (s && !s.running) {
        clearInterval(pollRef.current); pollRef.current = null;
        loadProducts(); loadSettings();
      }
    }, 1000);
    loadStatus();
  };

  const webhookUrl = settings ? `${window.location.protocol}//${window.location.hostname}:5080${settings.webhook_path}` : '';
  const filteredProducts = products.filter((p) => !productFilter
    || `${p.odoo_product_tmpl_id} ${p.odoo_name} ${p.medusa_product_id} ${p.state}`.toLowerCase().includes(productFilter.toLowerCase()));

  const removeProduct = async (p) => {
    const label = `"${p.odoo_name || p.odoo_product_tmpl_id}" (Odoo ${p.odoo_product_tmpl_id})`;
    if (!window.confirm(`Remove ${label} from NGCP's list and DELETE it in Medusa${p.medusa_product_id ? ` (${p.medusa_product_id})` : ''}?\n\nOdoo is not changed.`)) return;
    let r = await syncRemoveProduct(p.odoo_product_tmpl_id, false);
    if (r.status === 409 && r.data?.needs_force) {
      if (!window.confirm(`${r.data.error}\n\nRemove it anyway?`)) return;
      r = await syncRemoveProduct(p.odoo_product_tmpl_id, true);
    }
    if (r.ok) {
      setProductMsg({ text: `${label}: ${r.data.note}${r.data.warning ? ` ⚠ ${r.data.warning}` : ''}`, cls: r.data.warning ? 'warn' : 'ok' });
      if (openProduct === p.odoo_product_tmpl_id) setOpenProduct(null);
      loadProducts();
    } else setProductMsg({ text: `Remove failed: ${r.data?.error || `HTTP ${r.status}`}`, cls: 'err' });
  };

  if (!draft) return <div className="card"><h2>Product sync (Odoo → Medusa)</h2><p className="desc">Loading…</p>{message.text && <div className={`status-line ${message.cls}`}>{message.text}</div>}</div>;

  return (
    <>
      <div className="card">
        <h2>Product sync (Odoo → Medusa)</h2>
        <p className="desc">
          Keeps Medusa's catalogue in step with Odoo for the categories you pick: name, sales description,
          published/draft, category, variants (options, SKU, barcode). <strong>No prices and no stock</strong>.
          Odoo is never written to. Products that leave the scope, or are archived or deleted in Odoo, are set
          to <em>draft</em> in Medusa, never deleted. The sync runs in the backend on a schedule, using the
          credentials saved in the Odoo and Medusa connection panels.
        </p>

        <div className="conn-grid" style={{ gap: 16, alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 260px' }}>
            <label>Connections (stored credentials)</label>
            {!test || test.pending ? <div className="status-line">Testing…</div> : test.error ? (
              <div className="status-line err">{test.error}</div>
            ) : (
              <>
                <div className={`status-line ${test.odoo?.ok ? 'ok' : 'err'}`}>
                  Odoo: {test.odoo?.ok ? `● OK — ${test.odoo.product_templates} product templates` : test.odoo?.error}
                </div>
                <div className={`status-line ${test.medusa?.ok ? 'ok' : 'err'}`}>
                  Medusa: {test.medusa?.ok ? '● OK — admin sign-in works' : test.medusa?.error}
                </div>
              </>
            )}
            <button className="btn tiny secondary" style={{ marginTop: 6 }} onClick={runTest}>Test again</button>
          </div>
          <div style={{ flex: '1 1 260px' }}>
            <label>Status</label>
            <div className="status-line">
              {running ? <strong>Running {running.kind}… {running.processed}/{running.candidates}</strong> : 'Idle'}
            </div>
            <div className="status-line">Change source: <strong>{settings.change_source === 'outbox' ? 'Odoo outbox' : 'write_date'}</strong></div>
            <div className="status-line">Cursor (last Odoo change seen): <code>{settings.cursor || 'none — next run is a full reconcile'}</code></div>
            <div className="status-line">Last full reconcile: {fmt(settings.last_full_at)}</div>
            <div className="status-line">Last scheduled check: {fmt(status?.last_scheduled_run_at)}</div>
            <div className="status-line">Webhooks received since start: {status?.webhook_received ?? 0}{status?.last_webhook_at ? ` (last ${fmt(status.last_webhook_at)})` : ''}</div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>1. Scope — which Odoo categories</h2>
        <p className="desc">
          Tick the categories to keep in sync. With <em>Include sub-categories</em> on, ticking a parent covers
          everything under it, including sub-categories created later. Counts are products filed directly in
          that category.
        </p>
        <div className="conn-grid" style={{ gap: 18, alignItems: 'center' }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={draft.include_children} onChange={(e) => setDraft({ ...draft, include_children: e.target.checked })} />
            Include sub-categories
          </label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={draft.mirror_categories} onChange={(e) => setDraft({ ...draft, mirror_categories: e.target.checked })} />
            Mirror the categories into Medusa product categories
          </label>
          <button className="btn tiny secondary" onClick={loadCategories}>Reload categories</button>
        </div>
        {catError && <div className="status-line err" style={{ marginTop: 6 }}>Could not load Odoo categories: {catError}</div>}
        <div style={{ maxHeight: 320, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6, padding: '6px 10px', marginTop: 10 }}>
          {categories === null && <div className="status-line">Loading categories…</div>}
          {tree.map((c) => {
            const covered = coveredByAncestor(c.id);
            return (
              <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: c.depth * 20, fontWeight: 400, margin: '3px 0', color: covered ? 'var(--muted)' : undefined }}>
                <input type="checkbox" checked={selected.has(c.id) || covered} disabled={covered} onChange={() => toggleCategory(c.id)} />
                {c.name}
                <span className="pill muted">{c.product_count}</span>
                {covered && <span style={{ fontSize: 11 }}>(via parent)</span>}
              </label>
            );
          })}
        </div>
      </div>

      <div className="card">
        <h2>2. Medusa target</h2>
        <p className="desc">
          Sales channels are set when a product is <em>created</em> in Medusa (a product in no sales channel
          is invisible in the store). Later changes to channels in Medusa are left alone.
        </p>
        {(test?.sales_channels || []).length === 0 && <div className="status-line">No sales channels loaded (check the Medusa connection).</div>}
        {(test?.sales_channels || []).map((sc) => (
          <label key={sc.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 400 }}>
            <input
              type="checkbox"
              checked={draft.sales_channel_ids.includes(sc.id)}
              onChange={(e) => setDraft({ ...draft, sales_channel_ids: e.target.checked ? [...draft.sales_channel_ids, sc.id] : draft.sales_channel_ids.filter((x) => x !== sc.id) })}
            />
            {sc.name} <code style={{ fontSize: 11 }}>{sc.id}</code>{sc.is_disabled ? ' (disabled)' : ''}
          </label>
        ))}
      </div>

      <div className="card">
        <h2>3. When to sync</h2>
        <div style={{ marginBottom: 12 }}>
          <label>Where the scheduled check finds Odoo changes</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontWeight: 400, marginTop: 4 }}>
            <input type="radio" name="change_source" checked={draft.change_source === 'write_date'} onChange={() => setDraft({ ...draft, change_source: 'write_date' })} />
            <span><strong>Last-modified date</strong> (<code>write_date</code>) — works with any Odoo, nothing to install. Hard deletes are only caught by a full reconcile.</span>
          </label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontWeight: 400, marginTop: 4 }}>
            <input type="radio" name="change_source" checked={draft.change_source === 'outbox'} onChange={() => setDraft({ ...draft, change_source: 'outbox' })} />
            <span><strong>Odoo outbox (pull)</strong> — needs the <code>ru_outbox</code> and <code>ru_outbox_product</code> modules (ru-addons). Every product, variant, category and attribute change is written as an event in the same transaction, deletes included; NGCP reads the events with an id cursor (re-reading a short window behind it) and never writes to Odoo.</span>
          </label>
          <div className="hint">Switching source starts over with a full reconcile.</div>
        </div>
        <div style={{ marginBottom: 12, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={!!draft.push_enabled} onChange={(e) => setDraft({ ...draft, push_enabled: e.target.checked })} />
            Receive events pushed by the Odoo outbox (modules <code>ru_outbox</code> + <code>ru_outbox_product</code>)
          </label>
          <div className="hint">
            Odoo sends each change right after it is saved, signed with the secret below, and retries on its own
            back-off until NGCP accepts it. NGCP stores the event, answers at once, and syncs Medusa in the background:
            see the <em>Inbox</em> below. Keep the scheduled check on (e.g. every 30 minutes) as the safety net.
          </div>
          {draft.push_enabled && (
            <div style={{ marginTop: 8, fontSize: 12.5, background: '#fafbfc', border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
              <div><strong>In Odoo</strong> — Settings → Technical → Outbox → Subscribers → New (developer mode):</div>
              <table className="summary-table" style={{ marginTop: 6 }}>
                <tbody>
                  <tr><td style={{ width: 220 }}>Name / Code</td><td><code>NGCP (simulator)</code> / <code>ngcp</code></td></tr>
                  <tr>
                    <td>URL</td>
                    <td><code style={{ wordBreak: 'break-all' }}>{`http://host.docker.internal:${settings.push_port}${settings.push_path}`}</code>{' '}
                      <button className="btn tiny secondary" onClick={() => navigator.clipboard?.writeText(`http://host.docker.internal:${settings.push_port}${settings.push_path}`)}>Copy</button></td>
                  </tr>
                  <tr>
                    <td>Secret</td>
                    <td><code style={{ wordBreak: 'break-all' }}>{settings.push_secret}</code>{' '}
                      <button className="btn tiny secondary" onClick={() => navigator.clipboard?.writeText(settings.push_secret)}>Copy</button>{' '}
                      <button className="btn tiny muted" onClick={async () => { if (!window.confirm('Create a new secret? Odoo keeps failing (authentication error) until the subscriber secret is updated.')) return; const r = await syncRotateSecret(); if (r.ok) { setSettings(r.data); setDraft({ ...draft, webhook_path: r.data.webhook_path, push_secret: r.data.push_secret }); } }}>New secret</button></td>
                  </tr>
                  <tr><td>Allow plain HTTP</td><td>tick it (this simulator has no HTTPS; production NGCP must)</td></tr>
                  <tr><td>Entities</td><td><code>product, product_category</code></td></tr>
                  <tr><td>Then</td><td><em>Test connection</em>, then <em>Activate</em></td></tr>
                </tbody>
              </table>
              <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
                <label style={{ margin: 0 }}>Only accept Odoo database</label>
                <input style={{ width: 220 }} placeholder="any (leave empty)" value={draft.expected_database || ''} onChange={(e) => setDraft({ ...draft, expected_database: e.target.value })} />
                <span className="hint" style={{ margin: 0 }}>e.g. <code>ru_cham</code>. A copied test database is then refused (HTTP 403).</span>
              </div>
              <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                <li><code>host.docker.internal</code> is how a Docker container reaches this PC. For an Odoo that is not in Docker use this PC's address instead.</li>
                <li>Port {settings.push_port} serves only the outbox address (every request must be signed); everything else stays on localhost:5080. Windows may ask to allow it through the firewall the first time — allow it on private networks.</li>
                <li>The secret is the same as the webhook's; <em>New secret</em> changes both, and the Odoo subscriber must then be updated.</li>
                <li>Retry timing (back-off steps, give up after) is set on the Odoo subscriber.</li>
              </ul>
            </div>
          )}
        </div>
        <div className="conn-grid" style={{ gap: 16, alignItems: 'flex-end' }}>
          <div style={{ flex: '0 0 220px' }}>
            <label>Scheduled check every (minutes)</label>
            <input type="number" min={0} max={1440} value={draft.poll_minutes} onChange={(e) => setDraft({ ...draft, poll_minutes: e.target.value })} />
            <div className="hint">0 = off (manual runs only). Reads only what changed in Odoo since the last check{draft.change_source === 'write_date' ? ', plus a 10-minute safety overlap' : ''}.</div>
          </div>
          <div style={{ flex: '1 1 320px' }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" checked={draft.webhook_enabled} onChange={(e) => setDraft({ ...draft, webhook_enabled: e.target.checked })} />
              Also accept the Odoo webhook (optional, for near-instant updates)
            </label>
            <div className="hint">
              Odoo's webhook is fire-and-forget (1 s timeout, no retry), so it only speeds things up — the scheduled check is what guarantees nothing is missed.
            </div>
          </div>
        </div>
        {draft.webhook_enabled && (
          <div style={{ marginTop: 10, fontSize: 12.5, background: '#fafbfc', border: '1px solid var(--border)', borderRadius: 6, padding: 10 }}>
            <div><strong>Webhook URL</strong> (keep it secret — the secret in the path is the only authentication):</div>
            <code style={{ wordBreak: 'break-all' }}>{webhookUrl}</code>{' '}
            <button className="btn tiny secondary" onClick={() => navigator.clipboard?.writeText(webhookUrl)}>Copy</button>{' '}
            <button className="btn tiny muted" onClick={async () => { const r = await syncRotateSecret(); if (r.ok) { setSettings(r.data); setDraft({ ...draft, webhook_path: r.data.webhook_path }); } }}>New secret</button>
            <ol style={{ margin: '8px 0 0 18px', padding: 0 }}>
              <li>In Odoo: <em>Settings → Technical → Automation Rules → New</em>. Model <code>Product</code> (product.template), trigger <em>On create and edit</em>. Optionally add a domain on the category.</li>
              <li>Action: <em>Send Webhook Notification</em>, URL = the one above. No fields needed — the sync re-reads the product from Odoo anyway.</li>
              <li>Optional second rule on <code>Product Variant</code> (product.product) for variant-only edits (barcode, internal reference).</li>
              <li>Odoo must be able to reach this URL. A local Docker Odoo uses <code>http://host.docker.internal:5080/…</code>; Odoo.sh cannot reach a laptop, so there you rely on the scheduled check.</li>
            </ol>
          </div>
        )}
        <div className="btn-row">
          <button className="btn" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</button>
          {dirty && <span className="status-line warn">Unsaved changes</span>}
          {message.text && <span className={`status-line ${message.cls}`}>{message.text}</span>}
        </div>
      </div>

      <div className="card">
        <h2>4. Run</h2>
        <p className="desc">
          <strong>Preview</strong> shows what a full reconcile would do without touching Medusa.
          <strong> Full reconcile</strong> checks every product in scope plus everything synced before (that is how
          deleted products and products that left the scope are caught). <strong>Sync changes now</strong> runs the
          scheduled check immediately. Unchanged products cost no Medusa call.
        </p>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button className="btn secondary" disabled={!!running || selected.size === 0} onClick={() => start({ kind: 'full', dryRun: true })}>Preview (dry run)</button>
          <button className="btn" disabled={!!running || selected.size === 0} onClick={() => start({ kind: 'full' })}>Full reconcile</button>
          <button className="btn secondary" disabled={!!running || selected.size === 0} onClick={() => start({ kind: 'incremental' })}>Sync changes now</button>
          <button className="btn muted" disabled={!!running || selected.size === 0} onClick={() => { if (window.confirm('Re-send every product in scope to Medusa, even unchanged ones?')) start({ kind: 'full', force: true }); }}>Force re-push all</button>
          <button className="btn muted" disabled={!!running} onClick={async () => { const r = await syncResetCursor(); if (r.ok) setSettings(r.data); }}>Reset cursor</button>
          {selected.size === 0 && <span className="status-line warn">Select at least one category first.</span>}
        </div>
        <RunReport run={running || lastManual} />
        {status?.history?.length > 1 && (
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer', fontSize: 13 }}>Earlier runs ({status.history.length - 1})</summary>
            {status.history.slice(1).map((r) => <RunReport key={r.id} run={r} />)}
          </details>
        )}
      </div>

      <OutboxInbox inbox={inbox} onRefresh={loadInbox} onRequeue={async () => { await syncInboxRequeue(); loadInbox(); }} />
      <OutboxReceipts entries={pushLog} onRefresh={loadPushLog} />

      <div className="card">
        <h2>5. Synced products ({products.length})</h2>
        <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 260px' }}>
            <label>Filter</label>
            <input type="text" value={productFilter} onChange={(e) => setProductFilter(e.target.value)} placeholder="name, id, state…" />
          </div>
          <button className="btn secondary" onClick={loadProducts}>Refresh</button>
        </div>
        <div className="hint" style={{ marginTop: 6 }}>Click a product to see it in Odoo, NGCP and Medusa side by side. <em>Remove</em> deletes it in Medusa and takes it off this list; Odoo is not changed.</div>
        {productMsg.text && <div className={`status-line ${productMsg.cls}`} style={{ marginTop: 6 }}>{productMsg.text}</div>}
        <table className="summary-table" style={{ marginTop: 10 }}>
          <thead>
            <tr><th style={{ width: 70 }}>Odoo id</th><th>Name</th><th style={{ width: 100 }}>State</th><th style={{ width: 70 }}>Variants</th><th style={{ width: 250 }}>Medusa product</th><th style={{ width: 160 }}>Last synced</th><th>Last error</th><th style={{ width: 140 }}></th></tr>
          </thead>
          <tbody>
            {filteredProducts.map((p) => {
              const isOpen = openProduct === p.odoo_product_tmpl_id;
              return [
                <tr key={p.odoo_product_tmpl_id} className="clickable" title="Click to see the whole product" onClick={() => setOpenProduct(isOpen ? null : p.odoo_product_tmpl_id)}>
                  <td style={{ textAlign: 'right' }}>{isOpen ? '▾' : '▸'} {p.odoo_product_tmpl_id}</td>
                  <td>{p.odoo_name}</td>
                  <td style={{ color: STATE_STYLE[p.state] }}>{p.state.replace(/_/g, ' ')}</td>
                  <td style={{ textAlign: 'right' }}>{p.variant_count}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: 11.5 }}>{p.medusa_product_id || '—'}</td>
                  <td style={{ fontSize: 12 }}>{fmt(p.last_synced_at)}</td>
                  <td style={{ fontSize: 12, color: 'var(--err)' }}>{p.last_error}</td>
                  <td style={{ whiteSpace: 'nowrap' }} onClick={(ev) => ev.stopPropagation()}>
                    <button className="btn tiny secondary" disabled={!!running} onClick={() => start({ kind: 'ids', ids: [p.odoo_product_tmpl_id], force: true })}>Resync</button>{' '}
                    <button className="btn tiny danger" disabled={!!running} onClick={() => removeProduct(p)}>Remove</button>
                  </td>
                </tr>,
                isOpen && (
                  <tr key={`${p.odoo_product_tmpl_id}-detail`}>
                    <td colSpan={8} style={{ background: '#fafbfc' }}><ProductDetail odooId={p.odoo_product_tmpl_id} /></td>
                  </tr>
                ),
              ];
            })}
            {filteredProducts.length === 0 && <tr><td colSpan={8} style={{ color: '#999' }}>Nothing synced yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
