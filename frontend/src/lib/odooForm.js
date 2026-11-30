// Shared helpers for the Odoo record-editor tabs (POS Locations, Companies, and whatever comes next).
//
// Extracted 2026-09-17 when the Companies tab arrived and would otherwise have been a second copy of
// 150 lines of value marshalling. Everything here is about ONE problem: Odoo's ORM values and an HTML
// form speak different languages, and the mistakes are quiet ones.

export const FIELDS_GET_ATTRS = ['string', 'type', 'store', 'required', 'readonly', 'relation', 'selection', 'help'];

// How many records a relation picker loads. Pickers say so when they hit it.
export const RELATION_PAGE = 300;

// fields_get can report readonly as `true`, `false`, or (rarely) a domain-ish value. Anything truthy is
// treated as not editable rather than guessed at.
export function isReadonly(meta) {
  return !!meta && meta.readonly !== false && meta.readonly !== undefined && meta.readonly !== null && meta.readonly !== 0;
}

// Fields this app never renders an input for, whatever the model: computed one2many collections, binary
// blobs (a file picker is its own feature) and raw json.
export function editableFields(meta, names) {
  return names.filter((n) => {
    const m = meta?.get(n);
    return !!m && !isReadonly(m) && m.type !== 'one2many' && m.type !== 'binary' && m.type !== 'json';
  });
}

export function labelOf(value) {
  if (Array.isArray(value)) return value.length > 1 ? String(value[1]) : String(value[0] ?? '');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value === false || value === null || value === undefined || value === '') return '—';
  return String(value);
}

// A list cell MUST be formatted with its field metadata: Odoo uses `false` for both "boolean no" and
// "empty many2one", so labelOf alone renders an unset many2one as "No".
export function formatCell(meta, value) {
  if (!meta) return labelOf(value);
  if (meta.type === 'boolean') return value ? 'Yes' : 'No';
  if (meta.type === 'many2one') return Array.isArray(value) ? String(value[1] ?? value[0]) : '—';
  if (meta.type === 'many2many' || meta.type === 'one2many') return Array.isArray(value) ? String(value.length) : '0';
  if (meta.type === 'selection' && Array.isArray(meta.selection)) {
    const hit = meta.selection.find((o) => String(o[0]) === String(value));
    return hit ? hit[1] : labelOf(value);
  }
  return labelOf(value);
}

// Odoo hands a many2one back as [id, name] on read but wants a bare id on write; a many2many comes back
// as bare ids and wants a [[6, 0, ids]] command. Normalised in on the way from Odoo, out on the way back,
// so a draft object holds plain JS values throughout.
export function normalizeIn(meta, value) {
  if (!meta) return value;
  if (meta.type === 'many2one') {
    if (Array.isArray(value)) return value[0] ?? false;
    return value === undefined ? false : value;
  }
  if (meta.type === 'many2many' || meta.type === 'one2many') {
    if (!Array.isArray(value)) return [];
    // default_get may answer with commands ([[6,0,[1,2]]]) rather than plain ids.
    if (value.length > 0 && Array.isArray(value[0])) {
      const six = value.find((c) => c[0] === 6);
      if (six && Array.isArray(six[2])) return [...six[2]];
      return value.filter((c) => c[0] === 4 && typeof c[1] === 'number').map((c) => c[1]);
    }
    return value.filter((v) => typeof v === 'number');
  }
  if (meta.type === 'boolean') return !!value;
  if (value === false && (meta.type === 'char' || meta.type === 'text' || meta.type === 'html')) return '';
  return value;
}

export function normalizeOut(meta, value) {
  if (!meta) return value;
  if (meta.type === 'many2many') return [[6, 0, (value || []).map(Number)]];
  if (meta.type === 'many2one') return value === '' || value === undefined || value === null ? false : Number(value);
  if (meta.type === 'integer') return value === '' || value === null || value === undefined ? 0 : parseInt(value, 10);
  if (meta.type === 'float' || meta.type === 'monetary') return value === '' || value === null || value === undefined ? 0 : Number(value);
  if (meta.type === 'boolean') return !!value;
  if ((meta.type === 'char' || meta.type === 'text' || meta.type === 'html') && (value === '' || value === null || value === undefined)) return false;
  if ((meta.type === 'date' || meta.type === 'datetime') && !value) return false;
  return value;
}

export function sameValue(meta, a, b) {
  // A cleared number box holds '' while the record holds 0. Without this, clearing and re-typing the
  // same number counts as a change forever.
  if (meta && (meta.type === 'integer' || meta.type === 'float' || meta.type === 'monetary')) {
    const num = (v) => (v === '' || v === null || v === undefined || v === false ? 0 : Number(v));
    return num(a) === num(b);
  }
  if (meta && (meta.type === 'many2many' || meta.type === 'one2many')) {
    const x = [...(a || [])].map(Number).sort((m, n) => m - n);
    const y = [...(b || [])].map(Number).sort((m, n) => m - n);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  if (meta && meta.type === 'many2one') return (a || false) === (b || false);
  return a === b;
}

// Odoo datetimes travel as 'YYYY-MM-DD HH:MM:SS' (UTC, no marker); <input type="datetime-local"> speaks
// 'YYYY-MM-DDTHH:MM'. Passed through as typed rather than pretending to do timezone maths, which matches
// what the Odoo web client stores.
export function toInputDateTime(value) {
  if (!value || typeof value !== 'string') return '';
  return value.replace(' ', 'T').slice(0, 16);
}
export function fromInputDateTime(value) {
  if (!value) return false;
  const v = value.replace('T', ' ');
  return v.length === 16 ? `${v}:00` : v;
}

// `create` over JSON-2 returns the created ids — a list when `vals_list` was a list, a bare int on some
// paths, and an object with `id` on others.
export function firstCreatedId(data) {
  if (Array.isArray(data)) return data[0] ?? null;
  if (typeof data === 'number') return data;
  if (data && typeof data === 'object' && typeof data.id === 'number') return data.id;
  return null;
}

// Error text out of the proxy, in the one shape every page wants to print.
export function odooError(result) {
  return result?.data?.message || result?.data?.error || result?.statusText || `HTTP ${result?.status}`;
}

// A section entry is a bare field name or { f, under } where `under` names the boolean that governs it.
export function sectionEntries(section) {
  return section.fields.map((e) => (typeof e === 'string' ? { name: e, under: null } : { name: e.f, under: e.under || null }));
}

// name -> governing boolean, and name -> section id, for a SECTIONS array.
export function fieldIndex(sections) {
  const parent = {};
  const inSection = {};
  sections.forEach((sec) => sectionEntries(sec).forEach((e) => { parent[e.name] = e.under; inSection[e.name] = sec.id; }));
  return { parent, inSection };
}
