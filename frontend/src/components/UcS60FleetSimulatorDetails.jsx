import { Fragment, useCallback, useEffect, useState } from 'react';
import { ucS60FleetDetails } from '../api.js';
import { FIELDS, SECTIONS, ngcpValue, disagrees } from '../lib/ucS60Fields.js';
import { twoDigits } from '../lib/ucS60.js';

// UC-S-60 fleet detail (2026-11-19): every field of "UC-S-60 - Odoo Inventory Fields.md" for one fleet simulator —
// the NGCP value as stored here, the Odoo value read LIVE (NGCP keeps no copy), and a flag where a field held in both
// disagrees. The catalogue is lib/ucS60Fields.js. Read-only.
// 2026-11-19 re-implementation: the NGCP side comes from the target-model tables (resource, extension, lounge, room,
// floor, memberships, groups…), and a last section shows the platform records behind it (groups, maintenance
// history, outbox, external links).

const EMPTY = <span style={{ color: '#aaa' }}>—</span>;
const NOT_STORED = <span style={{ color: '#ccc', fontSize: 11 }}>not stored</span>;

function htmlDoc(html) {
  try { return new DOMParser().parseFromString(String(html), 'text/html'); } catch { return null; }
}
const htmlText = (html) => (htmlDoc(html)?.body?.textContent || '').replace(/\s+/g, ' ').trim();

function plain(v) {
  if (v === null || v === undefined || v === false || v === '') return null;
  if (v === true) return 'Yes';
  if (Array.isArray(v)) return v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'string' ? v[1] : `${v.length} linked`;
  return String(v);
}

function renderValue(field, v, odoo) {
  const r = field.render || 'text';
  if (r === 'bool') {
    if (v === null || v === undefined) return EMPTY;
    return v === true || v === 1 || v === '1' ? 'Yes' : 'No';
  }
  if (r === 'list-text') return Array.isArray(v) && v.length ? v.join(', ') : <span className="hint">none — bookable nowhere</span>;
  if (r === 'two-digits') return v === null || v === undefined ? EMPTY : twoDigits(v);
  if (r === 'json') return v ? <code style={{ fontSize: 11 }}>{typeof v === 'string' ? v : JSON.stringify(v)}</code> : EMPTY;
  if (r === 'selection') return odoo?.[`${field.odoo}__label`] || plain(v) || EMPTY;
  if (r === 'html-text') return htmlText(v || '') || EMPTY;
  if (r === 'html-link') {
    if (!v) return EMPTY;
    const a = htmlDoc(v)?.querySelector('a[href]');
    const href = a?.getAttribute('href');
    return href && /^https?:|^teamviewer|^tvcontrol/i.test(href)
      ? <a href={href} target="_blank" rel="noreferrer">{a.textContent.trim() || href}</a>
      : htmlText(v) || EMPTY;
  }
  if (r === 'html-img') {
    if (!v) return EMPTY;
    const doc = htmlDoc(v);
    const src = doc?.querySelector('img[src]')?.getAttribute('src');
    if (src && /^(https?:|data:image\/)/i.test(src)) return <img src={src} alt="QR code" style={{ width: 96, height: 96, objectFit: 'contain', border: '1px solid var(--border)' }} />;
    const href = doc?.querySelector('a[href]')?.getAttribute('href');
    return href ? <a href={href} target="_blank" rel="noreferrer">{href}</a> : htmlText(v) || EMPTY;
  }
  return plain(v) ?? EMPTY;
}

function OdooList({ list }) {
  if (!list) return EMPTY;
  if (list.error) return <span className="status-line err" style={{ fontSize: 11 }}>{list.error}</span>;
  if (!list.total) return <span className="hint">none</span>;
  return (
    <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 4 }}>
      <table className="summary-table" style={{ width: '100%', fontSize: 11 }}>
        <thead><tr>{(list.columns || []).map((c) => <th key={c.name}>{c.label}</th>)}</tr></thead>
        <tbody>
          {(list.rows || []).map((row) => (
            <tr key={row.id}>{(list.columns || []).map((c) => <td key={c.name}>{plain(row[c.name]) ?? '—'}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {list.total > (list.rows || []).length && <div className="hint" style={{ padding: 4 }}>Latest {(list.rows || []).length} of {list.total}.</div>}
    </div>
  );
}

export default function UcS60FleetSimulatorDetails({ id, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [onlyShown, setOnlyShown] = useState(false);
  const [open, setOpen] = useState({});   // list fields expanded

  const load = useCallback(async () => {
    setBusy(true);
    const r = await ucS60FleetDetails(id);
    setBusy(false);
    if (r.ok) { setData(r.data); setError(''); } else { setData(null); setError(r.data?.error || `HTTP ${r.status}`); }
  }, [id]);
  useEffect(() => { setOpen({}); load(); }, [load]);

  const ngcp = data?.ngcp;
  const odoo = data?.odoo;
  const missing = new Set(data?.odoo_missing || []);
  const sim = ngcp?.simulator || {};

  const fields = FIELDS.filter((f) => !onlyShown || f.shown);
  const diffs = FIELDS.filter((f) => disagrees(f, ngcp, odoo));

  function odooCell(f) {
    if (!f.odoo) return NOT_STORED;
    if (data?.odoo_error) return <span style={{ color: '#aaa' }}>—</span>;
    if (missing.has(f.odoo)) return <span className="hint">not on this Odoo</span>;
    if (!odoo) return EMPTY;
    if (f.render === 'list') {
      const list = data?.odoo_lists?.[f.odoo];
      const n = list?.total ?? 0;
      return (
        <div>
          <button className="btn tiny secondary" disabled={!n && !list?.error} onClick={() => setOpen((o) => ({ ...o, [f.odoo]: !o[f.odoo] }))}>
            {n} {n === 1 ? 'row' : 'rows'}{n ? (open[f.odoo] ? ' ▲' : ' ▼') : ''}
          </button>
          {open[f.odoo] && <div style={{ marginTop: 4 }}><OdooList list={list} /></div>}
          {list?.error && !open[f.odoo] && <span className="status-line err" style={{ fontSize: 11 }}> could not be read</span>}
        </div>
      );
    }
    return renderValue(f, odoo[f.odoo], odoo);
  }

  return (
    <div className="card" style={{ borderColor: 'var(--accent)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: 15, margin: 0 }}>{sim.serial_number || '…'} — every field</h2>
        <span className="hint">from <code>UC-S-60 - Odoo Inventory Fields.md</code>; NGCP as stored here, Odoo read live</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, margin: 0 }}>
            <input type="checkbox" checked={onlyShown} onChange={(e) => setOnlyShown(e.target.checked)} style={{ width: 'auto' }} />
            Only fields shown in UC-S-60
          </label>
          <button className="btn tiny secondary" onClick={load} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button>
          <button className="btn tiny muted" onClick={onClose}>Close</button>
        </span>
      </div>

      {error && <p className="status-line err">{error}</p>}
      {data?.odoo_error && <p className="status-line warn">Odoo could not be read: {data.odoo_error} — NGCP values are still shown.</p>}
      {diffs.length > 0 && (
        <p className="status-line warn">NGCP and Odoo disagree on: {diffs.map((f) => f.label).join(', ')}.</p>
      )}

      {data && SECTIONS.map((sec) => {
        const rows = fields.filter((f) => f.section === sec.id);
        if (rows.length === 0) return null;
        return (
          <Fragment key={sec.id}>
            <h3 style={{ fontSize: 13.5, marginTop: 14 }}>{sec.title}</h3>
            <div style={{ overflow: 'auto' }}>
              <table className="summary-table" style={{ width: '100%', fontSize: 12.5 }}>
                <thead>
                  <tr>
                    <th style={{ width: '18%' }}>Field</th>
                    <th style={{ width: '9%' }}>Shown in UC-S-60</th>
                    <th style={{ width: '24%' }}>NGCP</th>
                    <th style={{ width: '27%' }}>Odoo Inventory</th>
                    <th>Remark</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((f) => {
                    const diff = disagrees(f, ngcp, odoo);
                    return (
                      <tr key={f.label} style={diff ? { background: '#fff8e6' } : undefined}>
                        <td>
                          <strong>{f.label}</strong>
                          <div className="hint" style={{ fontSize: 10.5 }}>
                            {[f.engine && `engine: ${f.engine}`, f.odoo && `odoo: ${f.odoo}`].filter(Boolean).join(' · ')}
                          </div>
                        </td>
                        <td style={{ fontSize: 11 }}>{f.shown || ''}</td>
                        <td style={{ wordBreak: 'break-all' }}>{f.ngcp ? renderValue(f, ngcpValue(f, ngcp), null) : NOT_STORED}</td>
                        <td style={{ wordBreak: 'break-word' }}>{odooCell(f)}</td>
                        <td className="hint" style={{ fontSize: 11 }}>
                          {diff && <strong style={{ color: 'var(--warn)' }}>Differs. </strong>}
                          {f.remark || ''}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Fragment>
        );
      })}
      {ngcp && (
        <>
          <h3 style={{ fontSize: 13.5, marginTop: 14 }}>Platform records behind it</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12, fontSize: 12.5 }}>
            <div>
              <strong>Groups (what products count on)</strong>
              {(ngcp.groups || []).length === 0
                ? <p className="hint">None — a simulator without a lounge is in no group.</p>
                : <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{ngcp.groups.map((g) => <li key={g.name}>{g.name} <span className="hint">({g.scope})</span></li>)}</ul>}
            </div>
            <div>
              <strong>Maintenance history</strong>
              <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                {(ngcp.state_changes || []).map((x) => (
                  <li key={x.id}>{new Date(x.changed_at).toLocaleString()} → <strong>{x.to_state}</strong>{x.reason ? ` — ${x.reason}` : ''} <span className="hint">({x.changed_by})</span></li>
                ))}
              </ul>
            </div>
            <div>
              <strong>Odoo writes (outbox)</strong>
              <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                {(ngcp.outbox || []).map((o) => (
                  <li key={o.id} title={o.target_state}>
                    {new Date(o.created_at).toLocaleString()} — {o.reason}: <strong>{o.state}</strong>
                    {o.attempts ? ` (${o.attempts} attempt${o.attempts === 1 ? '' : 's'})` : ''}
                    {o.state === 'pending' && o.last_error ? <span className="status-line err" style={{ display: 'block', fontSize: 11 }}>{o.last_error}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <strong>External links</strong>
              <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                {(ngcp.external_links || []).map((x) => (
                  <li key={x.role}>{x.system} · {x.role}: {x.external_model} {x.external_id}{x.external_scope ? ` (${x.external_scope})` : ''}</li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}
      <p className="hint" style={{ marginTop: 8 }}>
        NGCP-only simulator fields (OS version, screens, VR headset…) are not set in UC-S-60: they stay empty until recorded,
        e.g. in lounge onboarding. The file's “Not used” Odoo fields are not shown.
      </p>
    </div>
  );
}
