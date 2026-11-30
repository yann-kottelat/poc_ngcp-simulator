import { useState } from 'react';
import { RELATION_PAGE, toInputDateTime } from '../lib/odooForm.js';

// One input, rendered from what Odoo's `fields_get` says about the field — its label, type, selection
// values, whether it is required and whether it is readonly. Shared by every Odoo record-editor tab so
// the marshalling lives in exactly one place.
//
// ── THESE LIVE AT MODULE SCOPE FOR A REASON ─────────────────────────────────────
// A component defined inside another component is a NEW component type on every render, so React
// unmounts and remounts the subtree — on a form that means the text input you are typing into loses
// focus after every keystroke. Both of these therefore take everything they need as props rather than
// closing over a page's state.
//
// `relOptions` maps a relation model name to either 'loading', an {error} object, or an array of
// {id, label}. `optionWarning(meta, id)` lets a page mark individual options as suspect — the POS tab
// uses it to flag a pricelist whose currency the POS would refuse.

export function RelationMulti({ meta, name, value, onChange, disabled, options, optionWarning }) {
  const [filter, setFilter] = useState('');
  const loading = options === 'loading' || options === undefined;
  const relError = options && !Array.isArray(options) && options !== 'loading' ? options.error : null;
  const list = Array.isArray(options) ? options : [];
  const shown = filter.trim()
    ? list.filter((o) => o.label.toLowerCase().includes(filter.trim().toLowerCase()))
    : list;
  const selected = new Set((value || []).map(Number));
  return (
    <div>
      <label>
        {meta.string || name}
        {meta.required ? <span style={{ color: 'var(--err, #c00)' }}> *</span> : null}{' '}
        <span className="hint">({selected.size} selected)</span>
      </label>
      {relError ? (
        <div className="hint" style={{ color: 'var(--err, #c00)' }}>Could not load {meta.relation}: {relError}</div>
      ) : loading ? (
        <div className="hint">Loading…</div>
      ) : (
        <>
          {list.length > 8 && (
            <input type="text" placeholder="filter…" value={filter} onChange={(e) => setFilter(e.target.value)} disabled={disabled} />
          )}
          <div style={{ maxHeight: 160, overflowY: 'auto', border: '1px solid var(--border, #ddd)', borderRadius: 4, padding: 6, marginTop: 4 }}>
            {shown.length === 0 && <div className="hint">No records.</div>}
            {shown.map((o) => {
              const warn = optionWarning ? optionWarning(meta, o.id) : null;
              return (
                <label key={o.id} className="checkbox-line" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={selected.has(o.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(o.id); else next.delete(o.id);
                      onChange(Array.from(next));
                    }}
                  />
                  <span>{o.label}{warn ? ` ⚠ ${warn}` : ''}</span>
                </label>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

export default function FieldInput({ meta, name, value, onChange, disabled, relOptions, optionWarning }) {
  if (!meta) return null;
  const type = meta.type;

  if (type === 'boolean') {
    return (
      <label className="checkbox-line">
        <input type="checkbox" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span>{meta.string || name}</span>
      </label>
    );
  }

  const label = (
    <label>
      {meta.string || name}
      {meta.required ? <span style={{ color: 'var(--err, #c00)' }}> *</span> : null}
    </label>
  );

  if (type === 'selection') {
    const options = Array.isArray(meta.selection) ? meta.selection : [];
    return (
      <div>
        {label}
        <select
          value={value === false || value === undefined || value === null ? '' : String(value)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value === '' ? false : e.target.value)}
        >
          <option value="">—</option>
          {options.map((opt) => <option key={String(opt[0])} value={String(opt[0])}>{opt[1]}</option>)}
        </select>
      </div>
    );
  }

  if (type === 'many2one') {
    const opts = relOptions[meta.relation];
    const loading = opts === 'loading' || opts === undefined;
    // loadRelation stores {error} on a failed call. Without this branch the picker renders empty, which
    // reads as "there are none" rather than "the call failed".
    const relError = opts && !Array.isArray(opts) && opts !== 'loading' ? opts.error : null;
    const list = Array.isArray(opts) ? opts : [];
    const selectedWarning = optionWarning && value ? optionWarning(meta, value) : null;
    return (
      <div>
        {label}
        <select
          value={value === false || value === undefined || value === null ? '' : String(value)}
          disabled={disabled || loading}
          onChange={(e) => onChange(e.target.value === '' ? false : Number(e.target.value))}
        >
          <option value="">{loading ? 'Loading…' : '—'}</option>
          {list.map((o) => {
            const warn = optionWarning ? optionWarning(meta, o.id) : null;
            return <option key={o.id} value={o.id}>{o.label}{warn ? ` ⚠ ${warn}` : ''}</option>;
          })}
          {/* A value the limited name_search page didn't return still has to stay selected. */}
          {value && !loading && !list.some((o) => o.id === value)
            ? <option value={value}>{`#${value} (not in the first ${RELATION_PAGE})`}</option>
            : null}
        </select>
        {selectedWarning && <div className="hint" style={{ color: 'var(--warn, #b60)' }}>⚠ {selectedWarning}</div>}
        {relError && <div className="hint" style={{ color: 'var(--err, #c00)' }}>Could not load {meta.relation}: {relError}</div>}
        {!loading && !relError && list.length >= RELATION_PAGE && <div className="hint">Showing the first {RELATION_PAGE} records of {meta.relation}.</div>}
      </div>
    );
  }

  if (type === 'many2many') {
    return (
      <RelationMulti
        meta={meta}
        name={name}
        value={value || []}
        onChange={onChange}
        disabled={disabled}
        options={relOptions[meta.relation]}
        optionWarning={optionWarning}
      />
    );
  }

  // `html` is rendered as plain text on purpose: these are Odoo's report header/footer and terms, and a
  // rich-text editor here would silently mangle the markup Odoo's own editor wrote.
  if (type === 'text' || type === 'html') {
    return (
      <div>
        {label}
        <textarea rows={3} value={value || ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        {type === 'html' && <div className="hint">Raw HTML, as Odoo stores it.</div>}
      </div>
    );
  }

  if (type === 'integer' || type === 'float' || type === 'monetary') {
    return (
      <div>
        {label}
        <input
          type="number"
          step={type === 'integer' ? 1 : 'any'}
          value={value === false || value === null || value === undefined ? '' : value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
        />
      </div>
    );
  }

  if (type === 'datetime' || type === 'date') {
    return (
      <div>
        {label}
        <input
          type={type === 'date' ? 'date' : 'datetime-local'}
          value={type === 'date' ? (value || '') : toInputDateTime(value)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    );
  }

  return (
    <div>
      {label}
      <input
        type="text"
        value={value === false || value === null || value === undefined ? '' : value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
