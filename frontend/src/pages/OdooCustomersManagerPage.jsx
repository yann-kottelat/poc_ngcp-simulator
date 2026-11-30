import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';

// Customers (Odoo) — added 2026-09-16, per explicit instruction ("Now create a tab to get customers
// that are in Odoo"), with three scope choices confirmed by a clarifying question before any code:
//
//   1. CUSTOMERS ONLY, TOP LEVEL. Odoo has no customer model — everyone lives in `res.partner`:
//      customers, suppliers, employees, and the invoice/delivery address rows filed underneath them.
//      Two leaves make this the Customers list rather than the address book:
//        ['customer_rank', '>', 0]   marks a partner as a customer. Odoo increments it when a sales
//                                    order or POS order is confirmed for them, and sets it to 1 when
//                                    they're created from the Customers menu.
//        ['type', '=', 'contact']    drops the `invoice`/`delivery`/`other` address records, which are
//                                    real res.partner rows but are shipping/billing addresses, not
//                                    people. Kept deliberately rather than `parent_id = false`: a named
//                                    person working at a customer company IS a contact worth listing,
//                                    and filtering on parent_id would hide every one of them.
//      The addresses aren't lost — the expanded row lists a customer's children, which is the natural
//      place for them.
//   2. READ-ONLY. Note this is a choice, not a limitation: `res.partner/create` is already allow-listed
//      in the backend proxy (the Odoo booking page needs it to name an invoice buyer), so a "New
//      customer" form would need no backend change at all. Editing would — `write` is allow-listed on
//      no model.
//   3. No cross-system linking. tcPOS has its own customers (the Shops page's Customers sub-tab) and so
//      does Medusa; pairing them is its own design pass, and when it happens it follows the standing
//      hub-row rule rather than living on this page.
//
// ── FOUR THINGS ABOUT res.partner THAT SHAPE THIS PAGE ──────────────────────────
//
// (a) `mobile` NO LONGER EXISTS. Odoo 19 merged it into `phone` (verified against this instance's own
//     /doc dump: res.partner has `phone`, `phone_sanitized` and the search-only `phone_mobile_search`,
//     and no `mobile` at all). Asking search_read for it would 400 the entire call — which is exactly
//     why every field below goes through the fields_get intersection first.
//
// (b) HALF THE INTERESTING FIELDS ARE UNSTORED, so they can be read but never searched or sorted on:
//     `display_name`, `company_type`, `contact_address`, `total_invoiced`, `credit`/`debit`,
//     `pos_order_count`, `sale_order_count`, `loyalty_card_count`. Ordering by one fails the whole
//     call, so headers are clickable only where fields_get reports `store: true`. Where a stored
//     equivalent exists this page uses it: `complete_name` instead of display_name for the Name
//     column, `is_company` instead of company_type for the Company/Individual filter.
//
// (c) A MANY2MANY COMES BACK AS BARE INTEGER IDS. `category_id` (Tags) in a search_read result is
//     [3, 7], not [[3,'VIP'],[7,'Zurich']] the way a many2one is. The tag names have to be resolved
//     locally — which the tag dropdown's own list already provides, so no extra call is needed.
//
// (d) `read_group` IS GONE IN ODOO 19 — `formatted_read_group` replaced it (see
//     OdooGiftCardsManagerPage.jsx for the full finding). Used here for the country and tag facet
//     counts, with a read_group fallback for pre-19 instances.
//
// The country dropdown is deliberately built FROM the facet grouping rather than from a res.country
// read: it then lists only countries that actually have customers, already carrying their counts, and
// costs no extra call.

const MODEL = 'res.partner';
const TAG_MODEL = 'res.partner.category';

// Requested, never required — intersected with fields_get before anything is sent.
const WANTED_COLUMNS = [
  { field: 'ref', label: 'Reference', width: 110 },
  { field: 'complete_name', label: 'Name', width: 220 },
  { field: 'name', label: 'Name', width: 220 }, // fallback, dropped when complete_name exists
  { field: 'is_company', label: 'Kind', width: 90 },
  { field: 'parent_id', label: 'Company', width: 170 },
  { field: 'email', label: 'Email', width: 200 },
  { field: 'phone', label: 'Phone', width: 130 },
  { field: 'city', label: 'City', width: 120 },
  { field: 'country_id', label: 'Country', width: 120 },
  { field: 'vat', label: 'Tax ID', width: 120 },
  { field: 'category_id', label: 'Tags', width: 150, sortable: false },
  { field: 'pos_order_count', label: 'POS orders', width: 90, align: 'right', sortable: false },
  { field: 'sale_order_count', label: 'Sales orders', width: 95, align: 'right', sortable: false },
  { field: 'loyalty_card_count', label: 'Cards', width: 70, align: 'right', sortable: false },
  { field: 'active', label: 'Active', width: 70 },
  { field: 'create_date', label: 'Created', width: 140 },
];

// Every one of these is stored, so `ilike` works. `display_name` is NOT here on purpose — it is
// computed, and a domain leaf on it raises.
const SEARCHABLE_FIELDS = ['complete_name', 'name', 'email', 'phone', 'ref', 'vat', 'city'];

const PAGE_SIZES = [25, 50, 100, 200];

const KIND_FILTERS = [
  { id: 'all', label: 'Companies and individuals' },
  { id: 'company', label: 'Companies only' },
  { id: 'individual', label: 'Individuals only' },
];

const ADDRESS_TYPE_LABELS = {
  contact: 'Contact',
  invoice: 'Invoice address',
  delivery: 'Delivery address',
  other: 'Other address',
  private: 'Private address',
};

// Odoo returns many2one as [id, display_name], booleans as real booleans, many2many as bare ids, and an
// EMPTY many2one as `false` rather than null.
function formatCell(value) {
  if (Array.isArray(value)) return value.length > 1 ? String(value[1]) : String(value[0] ?? '');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value === false || value === null || value === undefined || value === '') return '—';
  return String(value);
}

export default function OdooCustomersManagerPage({ odooCallCtx, odooConfigured }) {
  const [partnerFields, setPartnerFields] = useState(null); // Map<name, {string,type,store}>
  const [columns, setColumns] = useState([]);
  const [probeStatus, setProbeStatus] = useState({ text: '', cls: '' });

  const [tags, setTags] = useState(null);
  const [tagCounts, setTagCounts] = useState({});
  const [tagId, setTagId] = useState('');

  const [countryFacets, setCountryFacets] = useState([]); // [{id,name,count}]
  const [countryId, setCountryId] = useState('');

  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const [offset, setOffset] = useState(0);
  const [orderField, setOrderField] = useState('complete_name');
  const [orderDir, setOrderDir] = useState('asc');

  const [expandedId, setExpandedId] = useState(null);
  const [expandedRecord, setExpandedRecord] = useState(null);
  const [expandedChildren, setExpandedChildren] = useState(null);
  const [expandStatus, setExpandStatus] = useState({ text: '', cls: '' });

  const has = useCallback((field) => !!partnerFields && partnerFields.has(field), [partnerFields]);
  const isSortable = useCallback((field) => {
    const meta = partnerFields?.get(field);
    if (!meta) return false;
    if (typeof meta.store === 'boolean') return meta.store;
    return WANTED_COLUMNS.find((c) => c.field === field)?.sortable !== false;
  }, [partnerFields]);

  // --- Step 1: learn what this instance's res.partner actually has -------------
  useEffect(() => {
    if (!odooConfigured) {
      setPartnerFields(null); setColumns([]); setTags(null); setRows(null); setCountryFacets([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setProbeStatus({ text: 'Reading the res.partner field list…', cls: '' });
      const result = await odooCallCtx(MODEL, 'fields_get', { attributes: ['string', 'type', 'store'] });
      if (cancelled) return;

      if (!result.ok || !result.data || typeof result.data !== 'object') {
        const message = result.data?.message || result.error || result.statusText || 'unknown error';
        setPartnerFields(new Map([['name', { string: 'Name', store: true }], ['email', { string: 'Email', store: true }]]));
        setColumns(WANTED_COLUMNS.filter((c) => c.field === 'name' || c.field === 'email'));
        setOrderField('name');
        setProbeStatus({
          text: result.status === 403
            ? '✘ 403 — this API key\'s user has no read access to res.partner. Grant it in Odoo, or use a key from a user who has it.'
            : `✘ Could not read the res.partner field list (${result.status}): ${message} — falling back to Name and Email only. See Activity log.`,
          cls: 'err',
        });
        return;
      }

      const meta = new Map(Object.entries(result.data));
      setPartnerFields(meta);
      // `complete_name` ("Acme, John Doe") is the stored, sortable, searchable twin of the computed
      // display_name — so when it exists it IS the Name column and the raw `name` is redundant.
      const hasComplete = meta.has('complete_name');
      setColumns(
        WANTED_COLUMNS
          .filter((c) => meta.has(c.field))
          .filter((c) => !(c.field === 'name' && hasComplete))
          .map((c) => ({ ...c, label: meta.get(c.field)?.string || c.label }))
      );
      if (!hasComplete) setOrderField('name');
      setProbeStatus({ text: '', cls: '' });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // --- Step 2: the tag list ----------------------------------------------------
  // Loaded once and for two jobs: the filter dropdown, AND resolving the bare integer ids that come
  // back in each row's `category_id` into names (see note (c) in the header comment).
  useEffect(() => {
    if (!odooConfigured || !partnerFields || !has('category_id')) { setTags([]); return; }
    let cancelled = false;
    (async () => {
      const result = await odooCallCtx(TAG_MODEL, 'search_read', {
        domain: [], fields: ['name', 'parent_id'], order: 'name asc', limit: 500,
        context: { active_test: false },
      });
      if (cancelled) return;
      setTags(result.ok && Array.isArray(result.data)
        ? result.data.map((t) => ({
          id: t.id,
          // A nested tag reads better with its parent in front; res.partner.category has no
          // complete_name field, so it is assembled here.
          label: Array.isArray(t.parent_id) ? `${t.parent_id[1]} / ${t.name}` : (t.name || `#${t.id}`),
        }))
        : []);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured, partnerFields]);

  const tagNameById = useMemo(() => {
    const map = new Map();
    (tags || []).forEach((t) => map.set(t.id, t.label));
    return map;
  }, [tags]);

  // --- Domain building ---------------------------------------------------------
  // "Base" = what makes a row a customer, plus search and kind. The facet counts are computed against
  // this, NOT against the country/tag selection, so they read as "how many of my current matches are
  // in each country" rather than collapsing to the one already picked.
  const buildBaseDomain = useCallback(() => {
    const domain = [['customer_rank', '>', 0]];
    if (has('type')) domain.push(['type', '=', 'contact']);

    const term = appliedQuery.trim();
    if (term) {
      // `complete_name` already contains `name`, so searching both is pure duplication.
      const usable = SEARCHABLE_FIELDS
        .filter((f) => has(f))
        .filter((f) => !(f === 'name' && has('complete_name')));
      if (usable.length > 0) {
        // Odoo domains are prefix (Polish) notation: n OR-ed leaves need n-1 '|' operators in front.
        for (let i = 0; i < usable.length - 1; i += 1) domain.push('|');
        usable.forEach((f) => domain.push([f, 'ilike', term]));
      }
    }

    if (kind === 'company') domain.push(['is_company', '=', true]);
    else if (kind === 'individual') domain.push(['is_company', '=', false]);

    return domain;
  }, [appliedQuery, kind, has]);

  // --- Step 3: the list + the facets -------------------------------------------
  const loadPage = useCallback(async () => {
    if (!odooConfigured || !partnerFields || columns.length === 0) return;

    const baseDomain = buildBaseDomain();
    const domain = [...baseDomain];
    if (countryId) domain.push(['country_id', '=', Number(countryId)]);
    // `child_of` rather than `in`: partner tags can be nested, and on a leaf tag child_of matches
    // exactly that tag, so this is strictly more useful with no downside.
    if (tagId) domain.push(['category_id', 'child_of', Number(tagId)]);

    // `active_test: false` is the only way to include archived records — no domain leaf does it.
    const context = includeArchived ? { active_test: false } : {};

    setListStatus({ text: 'Loading customers…', cls: '' });
    const fields = columns.map((c) => c.field).filter((f) => f !== 'id');

    const order = isSortable(orderField) ? `${orderField} ${orderDir}` : 'id desc';

    const groupCall = (groupby) => odooCallCtx(MODEL, 'formatted_read_group', {
      domain: baseDomain, groupby: [groupby], aggregates: ['__count'], context,
    });

    const [countResult, pageResult, countryGroup, tagGroup] = await Promise.all([
      odooCallCtx(MODEL, 'search_count', { domain, context }),
      odooCallCtx(MODEL, 'search_read', { domain, fields, offset, limit: pageSize, order, context }),
      has('country_id') ? groupCall('country_id') : Promise.resolve({ ok: false }),
      has('category_id') ? groupCall('category_id') : Promise.resolve({ ok: false }),
    ]);

    if (countResult.ok && typeof countResult.data === 'number') setTotal(countResult.data);
    else setTotal(null);

    // formatted_read_group replaced read_group in 19; fall back for older instances.
    const readGroups = async (result, groupby) => {
      if (result.ok && Array.isArray(result.data)) return result.data;
      if (!has(groupby)) return null;
      const legacy = await odooCallCtx(MODEL, 'read_group', {
        domain: baseDomain, fields: ['id'], groupby: [groupby], context,
      });
      return legacy.ok && Array.isArray(legacy.data) ? legacy.data : null;
    };
    const countGroupSize = (g, groupby) => g.__count ?? g[`${groupby}_count`] ?? 0;

    const countryRows = await readGroups(countryGroup, 'country_id');
    if (countryRows) {
      // The dropdown is built straight from the grouping: only countries that actually have customers,
      // each already carrying its count, and no res.country read needed.
      setCountryFacets(
        countryRows
          .filter((g) => Array.isArray(g.country_id))
          .map((g) => ({ id: g.country_id[0], name: g.country_id[1], count: countGroupSize(g, 'country_id') }))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
    } else {
      setCountryFacets([]);
    }

    const tagRows = await readGroups(tagGroup, 'category_id');
    if (tagRows) {
      const counts = {};
      tagRows.forEach((g) => {
        const key = Array.isArray(g.category_id) ? g.category_id[0] : g.category_id;
        if (key === null || key === undefined || key === false) return;
        counts[key] = countGroupSize(g, 'category_id');
      });
      setTagCounts(counts);
    } else {
      setTagCounts({});
    }

    if (pageResult.ok && Array.isArray(pageResult.data)) {
      setRows(pageResult.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setRows([]);
      const message = pageResult.data?.message || pageResult.error || pageResult.statusText || 'unknown error';
      setListStatus({ text: `✘ Could not load customers (${pageResult.status}): ${message} — see Activity log.`, cls: 'err' });
    }
  }, [odooCallCtx, odooConfigured, partnerFields, columns, buildBaseDomain, countryId, tagId, has, isSortable, includeArchived, offset, pageSize, orderField, orderDir]);

  useEffect(() => { loadPage(); }, [loadPage]);

  function applySearch() { setOffset(0); setAppliedQuery(query); }

  function clearFilters() {
    setQuery(''); setAppliedQuery(''); setCountryId(''); setTagId(''); setKind('all'); setOffset(0);
  }

  function toggleSort(field) {
    if (!isSortable(field)) return;
    setOffset(0);
    if (orderField === field) setOrderDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setOrderField(field); setOrderDir('asc'); }
  }

  // --- Row expansion: the whole record + the addresses filed under this customer
  async function toggleExpand(row) {
    if (expandedId === row.id) { setExpandedId(null); setExpandedRecord(null); setExpandedChildren(null); return; }
    setExpandedId(row.id);
    setExpandedRecord(null);
    setExpandedChildren(null);
    setExpandStatus({ text: 'Reading the customer and their addresses…', cls: '' });

    // The child panel is the other half of the `type = 'contact'` filter on the main list: the
    // invoice/delivery rows are excluded up there precisely so they can show up here, under the
    // customer they belong to, where they make sense.
    const [recordResult, childResult] = await Promise.all([
      odooCallCtx(MODEL, 'read', { ids: [row.id] }),
      odooCallCtx(MODEL, 'search_read', {
        domain: [['parent_id', '=', row.id]],
        fields: ['name', 'type', 'email', 'phone', 'street', 'city', 'zip', 'country_id'],
        order: 'type asc, name asc',
        limit: 100,
        context: { active_test: false },
      }),
    ]);

    if (recordResult.ok && Array.isArray(recordResult.data) && recordResult.data[0]) {
      setExpandedRecord(recordResult.data[0]);
      setExpandStatus({ text: '', cls: '' });
    } else {
      const message = recordResult.data?.message || recordResult.error || recordResult.statusText || 'unknown error';
      setExpandStatus({ text: `✘ ${recordResult.status}: ${message}`, cls: 'err' });
    }
    setExpandedChildren(childResult.ok && Array.isArray(childResult.data) ? childResult.data : []);
  }

  const page = Math.floor(offset / pageSize) + 1;
  const pageCount = total !== null ? Math.max(1, Math.ceil(total / pageSize)) : null;
  const selectedCountry = countryFacets.find((c) => String(c.id) === String(countryId)) || null;
  const selectedTag = (tags || []).find((t) => String(t.id) === String(tagId)) || null;
  const filtersActive = !!(appliedQuery || countryId || tagId || kind !== 'all');

  if (!odooConfigured) {
    return (
      <div className="card">
        <h2>Customers (Odoo)</h2>
        <p className="desc">
          The Odoo connection isn't configured yet. Open <strong>Connection settings</strong> at the top
          of the page, fill in the Odoo base URL and an API key, and press <em>Test connection</em>.
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Customers (Odoo)</h2>
      <p className="desc">
        Read-only view of <code>res.partner</code> rows with <code>customer_rank &gt; 0</code> and
        address type <em>contact</em> — Odoo has no separate customer model, a customer is a partner
        that has been sold to. Invoice and delivery addresses are real partner rows too; they are kept
        out of this list and shown inside the customer they belong to instead. This app cannot create,
        change or delete anything in Odoo.
      </p>

      {probeStatus.text && <div className={`status-line ${probeStatus.cls}`}>{probeStatus.text}</div>}

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 240px' }}>
          <label>Search (name, email, phone, reference, Tax ID, city)</label>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applySearch(); }}
            placeholder="type and press Enter"
          />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label>Kind</label>
          <select value={kind} onChange={(e) => { setKind(e.target.value); setOffset(0); }}>
            {KIND_FILTERS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
          </select>
        </div>
        <div style={{ flex: '1 1 200px' }}>
          <label>Country</label>
          <select value={countryId} onChange={(e) => { setCountryId(e.target.value); setOffset(0); }} disabled={countryFacets.length === 0}>
            <option value="">{countryFacets.length ? `All countries (${countryFacets.length})` : 'All countries'}</option>
            {countryFacets.map((c) => (
              <option key={c.id} value={c.id}>{c.name} — {c.count}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: '1 1 200px' }}>
          <label>Tag</label>
          <select value={tagId} onChange={(e) => { setTagId(e.target.value); setOffset(0); }} disabled={!tags || tags.length === 0}>
            <option value="">{tags === null ? 'Loading tags…' : `All tags${tags.length ? ` (${tags.length})` : ''}`}</option>
            {(tags || []).map((t) => (
              <option key={t.id} value={t.id}>{t.label}{tagCounts[t.id] !== undefined ? ` — ${tagCounts[t.id]}` : ''}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={applySearch}>Search</button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={clearFilters} disabled={!filtersActive && !query}>Clear filters</button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label>Per page</label>
          <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setOffset(0); }}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={includeArchived} onChange={(e) => { setIncludeArchived(e.target.checked); setOffset(0); }} />
            Include archived
          </label>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={loadPage}>Refresh</button>
        </div>
      </div>

      <p className="desc" style={{ marginTop: 6, fontSize: 12 }}>
        The number after each country and tag is how many of the <em>currently matching</em> customers
        sit there — the country list only shows countries that actually have any. Column headers sort
        only where Odoo stores the field: <em>Tags</em> and the three order/card counts are computed on
        the fly and cannot be ordered on. Click a row to see every field plus the invoice and delivery
        addresses filed under that customer.
      </p>

      <div className="status-line" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span>
          {total !== null
            ? (
              <>
                Showing <strong>{rows ? rows.length : 0}</strong> of <strong>{total}</strong>
                {filtersActive ? ' matching' : ''} customer{total === 1 ? '' : 's'}
                {selectedCountry ? <> in <strong>{selectedCountry.name}</strong></> : null}
                {selectedTag ? <> tagged <strong>{selectedTag.label}</strong></> : null}
                {pageCount ? ` — page ${page} of ${pageCount}` : ''}
              </>
            )
            : <>{rows ? `${rows.length} customer${rows.length === 1 ? '' : 's'} loaded` : ''}</>}
        </span>
        <button className="btn secondary" onClick={() => setOffset(Math.max(0, offset - pageSize))} disabled={offset === 0}>← Previous</button>
        <button
          className="btn secondary"
          onClick={() => setOffset(offset + pageSize)}
          disabled={total !== null ? offset + pageSize >= total : !(rows && rows.length === pageSize)}
        >
          Next →
        </button>
      </div>

      {listStatus.text && <div className={`status-line ${listStatus.cls}`}>{listStatus.text}</div>}

      <table className="summary-table" style={{ marginTop: 10 }}>
        <thead>
          <tr>
            <th style={{ width: 28 }}></th>
            {columns.map((c) => {
              const sortable = isSortable(c.field);
              return (
                <th
                  key={c.field}
                  style={{ width: c.width, textAlign: c.align || 'left', cursor: sortable ? 'pointer' : 'default', userSelect: 'none', opacity: sortable ? 1 : 0.75 }}
                  onClick={() => toggleSort(c.field)}
                  title={sortable ? `Sort by ${c.label}` : `${c.label} is computed by Odoo and cannot be sorted on`}
                >
                  {c.label}{orderField === c.field && sortable ? (orderDir === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows === null && (
            <tr><td colSpan={columns.length + 1} style={{ padding: 12, color: '#666' }}>Loading…</td></tr>
          )}
          {rows !== null && rows.length === 0 && (
            <tr><td colSpan={columns.length + 1} style={{ padding: 12, color: '#666' }}>No customers matched.</td></tr>
          )}
          {rows !== null && rows.map((row) => (
            <Fragment key={row.id}>
              <tr className={`clickable${expandedId === row.id ? ' selected' : ''}`} onClick={() => toggleExpand(row)}>
                <td style={{ textAlign: 'center', color: '#888' }}>{expandedId === row.id ? '▾' : '▸'}</td>
                {columns.map((c) => {
                  if (c.field === 'is_company') {
                    return <td key={c.field}>{row.is_company ? 'Company' : 'Individual'}</td>;
                  }
                  if (c.field === 'category_id') {
                    // Bare integer ids — resolved against the tag list loaded for the dropdown.
                    const ids = Array.isArray(row.category_id) ? row.category_id : [];
                    return (
                      <td key={c.field}>
                        {ids.length === 0 ? '—' : ids.map((id) => (
                          <a
                            key={id}
                            href="#"
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setTagId(String(id)); setOffset(0); }}
                            title="Filter the list by this tag"
                            style={{ marginRight: 6 }}
                          >
                            {tagNameById.get(id) || `#${id}`}
                          </a>
                        ))}
                      </td>
                    );
                  }
                  if (c.field === 'country_id' && Array.isArray(row.country_id)) {
                    return (
                      <td key={c.field}>
                        <a
                          href="#"
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setCountryId(String(row.country_id[0])); setOffset(0); }}
                          title="Filter the list by this country"
                        >
                          {formatCell(row.country_id)}
                        </a>
                      </td>
                    );
                  }
                  if (c.field === 'email' && row.email) {
                    return <td key={c.field}><a href={`mailto:${row.email}`} onClick={(e) => e.stopPropagation()}>{row.email}</a></td>;
                  }
                  return <td key={c.field} style={{ textAlign: c.align || 'left' }}>{formatCell(row[c.field])}</td>;
                })}
              </tr>
              {expandedId === row.id && (
                <tr>
                  <td colSpan={columns.length + 1} style={{ background: 'rgba(0,0,0,0.02)', padding: 12 }}>
                    {expandStatus.text && <div className={`status-line ${expandStatus.cls}`}>{expandStatus.text}</div>}

                    <h4 style={{ margin: '4px 0 6px' }}>Contacts and addresses filed under this customer</h4>
                    {expandedChildren === null && <div className="desc" style={{ fontSize: 12 }}>Loading…</div>}
                    {expandedChildren !== null && expandedChildren.length === 0 && (
                      <div className="desc" style={{ fontSize: 12 }}>
                        None — this customer has no child contacts or separate invoice/delivery addresses.
                      </div>
                    )}
                    {expandedChildren !== null && expandedChildren.length > 0 && (
                      <table className="summary-table" style={{ marginBottom: 12 }}>
                        <thead>
                          <tr>
                            <th style={{ width: 130 }}>Type</th>
                            <th style={{ width: 180 }}>Name</th>
                            <th style={{ width: 200 }}>Email</th>
                            <th style={{ width: 130 }}>Phone</th>
                            <th>Address</th>
                          </tr>
                        </thead>
                        <tbody>
                          {expandedChildren.map((ch) => (
                            <tr key={ch.id}>
                              <td>{ADDRESS_TYPE_LABELS[ch.type] || formatCell(ch.type)}</td>
                              <td>{formatCell(ch.name)}</td>
                              <td>{formatCell(ch.email)}</td>
                              <td>{formatCell(ch.phone)}</td>
                              <td>
                                {[ch.street, [ch.zip, ch.city].filter(Boolean).join(' '), Array.isArray(ch.country_id) ? ch.country_id[1] : null]
                                  .filter(Boolean).join(', ') || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}

                    <h4 style={{ margin: '4px 0 6px' }}>Full record ({MODEL} #{row.id})</h4>
                    {expandedRecord && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '4px 18px' }}>
                        {Object.keys(expandedRecord).sort().map((key) => (
                          <div key={key} style={{ fontSize: 12, display: 'flex', gap: 6, borderBottom: '1px solid rgba(0,0,0,0.06)', padding: '2px 0' }}>
                            <code style={{ color: '#666', flex: '0 0 auto' }}>{key}</code>
                            <span style={{ flex: '1 1 auto', textAlign: 'right', wordBreak: 'break-word' }}>
                              {formatCell(expandedRecord[key])}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
