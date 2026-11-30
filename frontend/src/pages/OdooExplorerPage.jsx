import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// Explore (Odoo) — added 2026-09-16, per "where to find all the calls… / yes" (to the offer of a tab
// that lists a model's fields and runs a search_read against it).
//
// The question behind this page was "how do I find out what I can call?", and Odoo's own answers are
// awkward: the ORM has no registry of METHODS at all, and the `/doc` page the manual points at is
// documented only as "Under construction". What the ORM *can* tell you is models and fields, and that
// covers most of the day-to-day question ("does this instance have `is_storable` or `detailed_type`?",
// "what is this field actually called?"). So this page does three things:
//
//   1. lists every model in the database      (ir.model/search_read)
//   2. lists a model's fields                 (fields_get — access-rights aware, unlike ir.model.fields)
//   3. runs a read-only search_read           (with domain / fields / order / limit / offset)
//
// and, deliberately, SHOWS THE EXACT JSON-2 REQUEST it is about to send. That last part is half the
// point: the page is as much a way of learning the call shape as of seeing the data, so a call worked
// out here can be pasted straight into code or into curl.
//
// STRICTLY READ-ONLY, and not merely by intent: the only methods it ever names are `search_read` and
// `fields_get`, both in the proxy's global read-only set. There is no free-text method box — that would
// hand the whole allow-list surface to whatever someone types, and the allow-list is the one thing
// standing between this app and a live ERP (Program.cs §4c).
//
// fields_get over ir.model.fields is a deliberate choice for (2): fields_get returns what THIS API user
// may actually see, which is the honest answer to "can I read this field?", and it is the same call the
// booking page's startup probe makes — so what you see here is what that probe sees.

const MODEL_MODEL = 'ir.model';

// Asked of fields_get. Anything the instance doesn't return for a given field is simply blank in the
// table — fields_get is per-field, so unlike search_read there is no all-or-nothing failure to guard.
const FIELD_ATTRS = ['string', 'type', 'relation', 'required', 'readonly', 'store', 'selection', 'help'];

const PAGE_SIZES = [10, 25, 50, 100];

// Odoo returns a many2one as [id, display_name], an empty relational value as `false`, and booleans as
// real booleans — so `false` means "empty" for a relational or char field but is a genuine value for a
// boolean one. Same convention as the Products (Odoo) tab.
function formatCell(value) {
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === 'number') return `${value[1]} (#${value[0]})`;
    return value.length ? JSON.stringify(value) : '—';
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value === false || value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function odooError(result) {
  return result?.data?.message || result?.error || result?.statusText || `Odoo call failed (HTTP ${result?.status})`;
}

// What the backend will actually POST to /json/2/<model>/<method>, rendered so it can be copied into
// curl or into code. `ids` and `context` are Odoo's reserved keys; everything else is a named parameter.
function requestPreview(model, method, body) {
  return `POST /json/2/${model}/${method}\n${JSON.stringify(body, null, 2)}`;
}

export default function OdooExplorerPage({ odooCallCtx, odooConfigured }) {
  const [models, setModels] = useState([]);
  const [modelsStatus, setModelsStatus] = useState({ text: '', cls: '' });
  const [modelFilter, setModelFilter] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [includeTransient, setIncludeTransient] = useState(false);

  const [fields, setFields] = useState(null); // { name: {string, type, …} }
  const [fieldsStatus, setFieldsStatus] = useState({ text: '', cls: '' });
  const [fieldFilter, setFieldFilter] = useState('');

  const [domainText, setDomainText] = useState('[]');
  const [fieldsText, setFieldsText] = useState('');
  const [orderText, setOrderText] = useState('');
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);

  const [rows, setRows] = useState(null);
  const [rowsStatus, setRowsStatus] = useState({ text: '', cls: '' });
  const [lastRequest, setLastRequest] = useState('');
  const [rawOpen, setRawOpen] = useState(false);
  const [raw, setRaw] = useState('');
  const [copied, setCopied] = useState('');

  const queryTokenRef = useRef(0);

  // --- every model in the database ---------------------------------------------------------------
  useEffect(() => {
    if (!odooConfigured) { setModels([]); setModelsStatus({ text: '', cls: '' }); return; }
    let cancelled = false;
    setModelsStatus({ text: 'Loading the model list…', cls: '' });
    (async () => {
      const r = await odooCallCtx(MODEL_MODEL, 'search_read', {
        domain: [], fields: ['model', 'name', 'transient'], order: 'model asc', limit: 5000,
      });
      if (cancelled) return;
      if (!r.ok || !Array.isArray(r.data)) {
        setModelsStatus({
          text: r.status === 404
            ? '✘ Odoo answered 404 for /json/2 — that endpoint is Odoo 19+ and Custom-plan only.'
            : `✘ Could not list the models: ${odooError(r)}`,
          cls: 'err',
        });
        return;
      }
      setModels(r.data);
      setModelsStatus({ text: `${r.data.length} models in this database.`, cls: 'ok' });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  const visibleModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    return models
      // Transient models are wizards (pos.make.invoice and friends) — real models, but almost never
      // what someone browsing for data wants, so they are hidden unless asked for.
      .filter((m) => (includeTransient ? true : !m.transient))
      .filter((m) => !q || m.model.toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q))
      .slice(0, 400);
  }, [models, modelFilter, includeTransient]);

  // --- the selected model's fields ---------------------------------------------------------------
  const loadFields = useCallback(async (model) => {
    if (!model) { setFields(null); return; }
    setFieldsStatus({ text: 'Reading the field list…', cls: '' });
    const r = await odooCallCtx(model, 'fields_get', { attributes: FIELD_ATTRS });
    if (!r.ok || !r.data || typeof r.data !== 'object') {
      setFields(null);
      setFieldsStatus({ text: `✘ ${odooError(r)}`, cls: 'err' });
      return;
    }
    setFields(r.data);
    setFieldsStatus({ text: `${Object.keys(r.data).length} readable fields.`, cls: 'ok' });
  }, [odooCallCtx]);

  function handleSelectModel(model) {
    setSelectedModel(model);
    setFields(null);
    setFieldFilter('');
    setRows(null);
    setRaw('');
    setLastRequest('');
    setRowsStatus({ text: '', cls: '' });
    setDomainText('[]');
    setFieldsText('');
    setOrderText('');
    setOffset(0);
    loadFields(model);
  }

  const fieldRows = useMemo(() => {
    if (!fields) return [];
    const q = fieldFilter.trim().toLowerCase();
    return Object.entries(fields)
      .filter(([name, f]) => !q || name.toLowerCase().includes(q) || String(f.string || '').toLowerCase().includes(q))
      .sort((a, b) => a[0].localeCompare(b[0]));
  }, [fields, fieldFilter]);

  // --- the query ----------------------------------------------------------------------------------
  // Built separately from running it, so the preview below is always exactly what would be sent.
  function buildBody() {
    let domain;
    try {
      domain = JSON.parse(domainText || '[]');
    } catch (e) {
      return { error: `Domain isn't valid JSON: ${e.message}. Example: [["name","ilike","ride"]]` };
    }
    if (!Array.isArray(domain)) return { error: 'Domain must be a JSON array, e.g. [] or [["id",">",0]].' };
    const wanted = fieldsText.split(',').map((f) => f.trim()).filter(Boolean);
    const body = { domain, limit: Number(limit) || 25 };
    // Omitted rather than sent empty: an empty `fields` means "every readable field", which is a genuine
    // and sometimes useful choice, but sending `"fields": []` is not the way to ask for it.
    if (wanted.length) body.fields = wanted;
    if (orderText.trim()) body.order = orderText.trim();
    if (Number(offset) > 0) body.offset = Number(offset);
    return { body };
  }

  const built = selectedModel ? buildBody() : { error: '' };
  const preview = selectedModel && built.body ? requestPreview(selectedModel, 'search_read', built.body) : '';

  async function runQuery(nextOffset) {
    if (!selectedModel) return;
    const off = nextOffset === undefined ? offset : nextOffset;
    if (nextOffset !== undefined) setOffset(nextOffset);
    const b = buildBody();
    if (b.error) { setRowsStatus({ text: `✘ ${b.error}`, cls: 'err' }); return; }
    if (Number(off) > 0) b.body.offset = Number(off); else delete b.body.offset;

    const myToken = ++queryTokenRef.current;
    setRowsStatus({ text: 'Running…', cls: '' });
    setLastRequest(requestPreview(selectedModel, 'search_read', b.body));
    const r = await odooCallCtx(selectedModel, 'search_read', b.body);
    if (myToken !== queryTokenRef.current) return; // a newer run has since started
    setRaw(JSON.stringify(r.data, null, 2));
    if (!r.ok || !Array.isArray(r.data)) {
      setRows(null);
      // Odoo's own message is the useful part here — a bad field name comes back as a readable
      // "Invalid field 'x' on model 'y'" rather than anything this page could improve on.
      setRowsStatus({ text: `✘ ${odooError(r)}`, cls: 'err' });
      return;
    }
    setRows(r.data);
    setRowsStatus({
      text: r.data.length
        ? `${r.data.length} row(s)${r.data.length === Number(b.body.limit) ? ' — limit reached, there may be more' : ''}.`
        : 'No rows matched.',
      cls: r.data.length ? 'ok' : 'warn',
    });
  }

  const columns = useMemo(() => {
    if (!rows || !rows.length) return [];
    const seen = [];
    rows.forEach((row) => Object.keys(row).forEach((k) => { if (!seen.includes(k)) seen.push(k); }));
    // id first, it is what every other call takes
    return ['id', ...seen.filter((k) => k !== 'id')].filter((k) => seen.includes(k) || k === 'id');
  }, [rows]);

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(''), 1500);
    } catch {
      setCopied('(copy blocked by the browser — select the text instead)');
      setTimeout(() => setCopied(''), 2500);
    }
  }

  return (
    <div className="page">
      <div className="card">
        <h2>Explore (Odoo)</h2>
        <p className="desc">
          Browse this Odoo database's models and fields, and run read-only queries against them — the
          answer to "does this instance have that field, and what is it called?" without round-tripping
          through code. Every panel shows the exact <code>/json/2</code> request it sends, so a query
          worked out here can be pasted straight into code or curl.
        </p>
        <p className="desc" style={{ marginTop: 0 }}>
          <strong>Read-only.</strong> The only methods this page can name are <code>search_read</code> and
          <code> fields_get</code>. There is deliberately no free-text method box — the proxy's allow-list
          is what stands between this app and a live ERP, and a text field would hand that surface to
          whatever someone types.
        </p>
        {!odooConfigured && (
          <div className="status-line err">✘ Odoo isn't configured — enter a base URL and API key in "Connection settings" at the top of the page.</div>
        )}
        <p className="desc" style={{ marginTop: 10, marginBottom: 0 }}>
          Two things the ORM cannot tell you, for completeness. <strong>Methods</strong> have no registry:
          they are Python methods on the model class, and anything public (no leading <code>_</code>, not a
          classmethod, not <code>@api.private</code>) is callable — read them in that model's file in the
          Odoo source, or watch the web client in devtools → Network →{' '}
          <code>/web/dataset/call_kw</code> to see which one Odoo itself uses. Odoo also serves a
          per-database <code>/doc</code> page, though the manual section describing it currently reads
          "Under construction".
        </p>
      </div>

      {odooConfigured && (
        <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {/* ------------------------------------------------------------------ models */}
          <div className="card" style={{ flex: '0 0 320px', maxHeight: 620, overflow: 'auto' }}>
            <h2>1. Model</h2>
            <input
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
              placeholder="filter — e.g. pos, account.tax"
            />
            <div className="checkbox-line">
              <input id="odoo-explore-transient" type="checkbox" checked={includeTransient}
                onChange={(e) => setIncludeTransient(e.target.checked)} style={{ width: 'auto' }} />
              <label htmlFor="odoo-explore-transient" style={{ margin: 0 }}>Include wizards (transient)</label>
            </div>
            {modelsStatus.text && <div className={`status-line ${modelsStatus.cls}`} style={{ display: 'block' }}>{modelsStatus.text}</div>}
            <div style={{ marginTop: 8 }}>
              {visibleModels.map((m) => (
                <button
                  key={m.model}
                  className={`btn tiny ${selectedModel === m.model ? '' : 'secondary'}`}
                  style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 4 }}
                  onClick={() => handleSelectModel(m.model)}
                  title={m.name || m.model}
                >
                  {m.model}
                  {m.transient && <span className="pill muted">wizard</span>}
                </button>
              ))}
              {!visibleModels.length && models.length > 0 && (
                <p className="desc" style={{ marginTop: 8 }}>Nothing matches that filter.</p>
              )}
              {visibleModels.length === 400 && (
                <p className="desc" style={{ marginTop: 8 }}>Showing the first 400 — narrow the filter to see the rest.</p>
              )}
            </div>
          </div>

          {/* ------------------------------------------------------------------ fields + query */}
          <div style={{ flex: '1 1 520px', minWidth: 400 }}>
            {!selectedModel && (
              <div className="card"><p className="desc" style={{ margin: 0 }}>Pick a model on the left.</p></div>
            )}

            {selectedModel && (
              <>
                <div className="card">
                  <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                    <h2 style={{ margin: 0 }}>2. Fields of <code>{selectedModel}</code></h2>
                    <button className="btn tiny secondary" onClick={() => loadFields(selectedModel)}>↻ Reload</button>
                  </div>
                  <p className="desc" style={{ marginTop: 0 }}>
                    From <code>fields_get</code>, so this is what <em>this API key's user</em> may read —
                    the honest answer to "can I select this field?", and the same call the booking page's
                    startup probe makes. Click a name to add it to the query below.
                  </p>
                  <input value={fieldFilter} onChange={(e) => setFieldFilter(e.target.value)} placeholder="filter fields" />
                  {fieldsStatus.text && <div className={`status-line ${fieldsStatus.cls}`} style={{ display: 'block' }}>{fieldsStatus.text}</div>}
                  {!!fieldRows.length && (
                    <div style={{ maxHeight: 300, overflow: 'auto', marginTop: 8 }}>
                      <table className="mini">
                        <thead>
                          <tr><th>Name</th><th>Label</th><th>Type</th><th>Relation</th><th>Req.</th><th>Stored</th></tr>
                        </thead>
                        <tbody>
                          {fieldRows.map(([name, f]) => (
                            <tr key={name}>
                              <td>
                                <button className="btn tiny secondary" title="Add to the query's field list"
                                  onClick={() => setFieldsText((prev) => {
                                    const cur = prev.split(',').map((x) => x.trim()).filter(Boolean);
                                    return cur.includes(name) ? prev : [...cur, name].join(', ');
                                  })}>
                                  {name}
                                </button>
                              </td>
                              <td>{f.string || '—'}</td>
                              <td>{f.type || '—'}{f.selection ? ' (selection)' : ''}</td>
                              <td>{f.relation || '—'}</td>
                              <td>{f.required ? 'Yes' : '—'}</td>
                              <td>{f.store === false ? 'computed' : 'Yes'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="card">
                  <h2>3. Query</h2>
                  <div className="conn-grid">
                    <div style={{ flex: '2 1 320px' }}>
                      <label>Domain (JSON)</label>
                      <input value={domainText} onChange={(e) => setDomainText(e.target.value)}
                        placeholder='[["name","ilike","ride"]]' />
                      <div className="hint">
                        Odoo domains are prefix notation: n OR-ed leaves need n−1 <code>"|"</code> pushed first.
                      </div>
                    </div>
                    <div style={{ flex: '0 0 120px' }}>
                      <label>Limit</label>
                      <select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); setOffset(0); }}>
                        {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                    <div style={{ flex: '1 1 160px' }}>
                      <label>Order</label>
                      <input value={orderText} onChange={(e) => setOrderText(e.target.value)} placeholder="id desc" />
                    </div>
                  </div>
                  <div style={{ marginTop: 10 }}>
                    <label>Fields (comma-separated — empty means every readable field)</label>
                    <input value={fieldsText} onChange={(e) => setFieldsText(e.target.value)} placeholder="id, name, state" />
                  </div>
                  {built.error && <div className="status-line err" style={{ display: 'block', marginTop: 8 }}>✘ {built.error}</div>}
                  {preview && (
                    <div style={{ marginTop: 10 }}>
                      <label>This will send</label>
                      <pre style={{
                        background: '#f7f8fb', border: '1px solid var(--border)', borderRadius: 6,
                        padding: 10, fontSize: 12, overflow: 'auto', margin: 0, maxHeight: 180,
                      }}>{preview}</pre>
                      <div className="btn-row" style={{ marginTop: 6 }}>
                        <button className="btn tiny secondary" onClick={() => copy(preview, 'request')}>Copy request</button>
                        {copied === 'request' && <span className="status-line ok">✔ copied</span>}
                        {copied.startsWith('(') && <span className="status-line warn">{copied}</span>}
                      </div>
                    </div>
                  )}
                  <div className="btn-row">
                    <button className="btn" disabled={!!built.error} onClick={() => runQuery(0)}>Run</button>
                    <button className="btn secondary" disabled={offset <= 0} onClick={() => runQuery(Math.max(0, offset - Number(limit)))}>‹ Previous</button>
                    <button className="btn secondary" disabled={!rows || rows.length < Number(limit)} onClick={() => runQuery(offset + Number(limit))}>Next ›</button>
                    {offset > 0 && <span className="status-line">offset {offset}</span>}
                    {rowsStatus.text && <span className={`status-line ${rowsStatus.cls}`}>{rowsStatus.text}</span>}
                  </div>
                </div>

                {rows && !!rows.length && (
                  <div className="card">
                    <div className="btn-row" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                      <h2 style={{ margin: 0 }}>4. Result</h2>
                      <div>
                        <button className="btn tiny secondary" onClick={() => setRawOpen((v) => !v)}>
                          {rawOpen ? 'Hide raw JSON' : 'Show raw JSON'}
                        </button>{' '}
                        <button className="btn tiny secondary" onClick={() => copy(raw, 'json')}>Copy JSON</button>
                        {copied === 'json' && <span className="status-line ok"> ✔ copied</span>}
                      </div>
                    </div>
                    {rawOpen && (
                      <pre style={{
                        background: '#f7f8fb', border: '1px solid var(--border)', borderRadius: 6,
                        padding: 10, fontSize: 12, overflow: 'auto', maxHeight: 320,
                      }}>{raw}</pre>
                    )}
                    <div style={{ overflow: 'auto' }}>
                      <table className="mini">
                        <thead>
                          <tr>{columns.map((c) => <th key={c}>{c}</th>)}</tr>
                        </thead>
                        <tbody>
                          {rows.map((row, i) => (
                            <tr key={row.id ?? i}>
                              {columns.map((c) => <td key={c}>{formatCell(row[c])}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {rows && !rows.length && lastRequest && (
                  <div className="card"><p className="desc" style={{ margin: 0 }}>No rows matched that domain.</p></div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
