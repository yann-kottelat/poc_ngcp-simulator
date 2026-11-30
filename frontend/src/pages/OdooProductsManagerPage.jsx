import { Fragment, useCallback, useEffect, useState } from 'react';

// Odoo Products — added 2026-09-15, per explicit instruction ("create a tab to list the Odoo
// products"), with three choices confirmed by a clarifying question before any code was written:
//
//   1. `product.template`, not `product.product`. product.template is what Odoo's own Products menu
//      shows — one row per catalogue item, variants collapsed — and it's the level that lines up with
//      how a tcPOS Article is thought about elsewhere in this app. product.product is the variant
//      level (and the one that actually carries a per-variant barcode); `product_variant_count` is
//      surfaced in the table below so it's visible when a template has more than one.
//   2. READ-ONLY. No create/edit/delete is ever sent to Odoo, and the backend proxy enforces that
//      rather than trusting this page. This page is also read-only about LINKS: pairing an Odoo product
//      to its tcPOS Article / Medusa product / Hapio Service is done on the Articles page, which is the
//      single place every cross-system link lives, per explicit instruction ("I want to host the link
//      between the different systems in NGCP. The linkage to Odoo must live in the same page as it
//      leaves for Medusa Hapio and tcPOS"). A short-lived link editor lived here for one delivery on
//      2026-09-15 and was moved for exactly that reason — don't put it back.
//   3. JSON-2 only — no legacy XML-RPC/`execute_kw` fallback, since the instance is confirmed Odoo 19
//      on a Custom plan. Worth knowing the legacy endpoints are on a removal schedule anyway
//      (Odoo 22 / Online 21.1), so there was little point building against them now.
//
// Category filtering added 2026-09-15 (same day, follow-up instruction: "Add the list of the
// categories, so I can filter the whole list by a kind of category") — see the CATEGORIES section
// below for the two things that turned out to matter: `child_of` vs `=`, and getting per-category
// counts in ONE call instead of one per category.
//
// No local table here, same reasoning as HapioResourcesManagerPage.jsx: Odoo is the sole source of
// truth for its own catalogue, so this page reads straight from the API and caches nothing.
//
// See odoo19_json2_api_reference.md (written this same session from the official 19.0 documentation
// source) for the endpoint shape this is built on.

const MODEL = 'product.template';
const CATEGORY_MODEL = 'product.category';

// --- Field handling ----------------------------------------------------------
// Every field below is REQUESTED but none is REQUIRED. The list is intersected with what the instance
// actually reports from `fields_get` before any search_read runs, and anything missing is dropped from
// both the request and the table.
//
// This matters more than it might look: Odoo's field set varies by version AND by which apps are
// installed, and search_read fails the WHOLE call with a 400 if it's asked for one field that doesn't
// exist — so a single unknown name would turn this tab into a blank error page rather than degrading.
// `is_storable` is the clearest example: it replaced the old `type`/`detailed_type` split in recent
// versions, so which of the three exists depends on the version in front of you. Asking fields_get
// first costs one call at load and makes the page work across all of them.
const WANTED_COLUMNS = [
  { field: 'id', label: 'ID', width: 70, align: 'right' },
  { field: 'default_code', label: 'Internal ref.', width: 130 },
  { field: 'name', label: 'Name', width: 260 },
  { field: 'barcode', label: 'Barcode', width: 140 },
  { field: 'categ_id', label: 'Category', width: 160 },
  { field: 'list_price', label: 'Sales price', width: 100, align: 'right', numeric: true },
  { field: 'standard_price', label: 'Cost', width: 90, align: 'right', numeric: true },
  { field: 'uom_id', label: 'UoM', width: 90 },
  { field: 'is_storable', label: 'Storable', width: 80 },
  { field: 'type', label: 'Type', width: 90 },
  { field: 'qty_available', label: 'On hand', width: 85, align: 'right', numeric: true },
  { field: 'product_variant_count', label: 'Variants', width: 80, align: 'right', numeric: true },
  { field: 'sale_ok', label: 'Can be sold', width: 95 },
  { field: 'active', label: 'Active', width: 70 },
];

// Searched with `ilike` when the user types something. Same optional treatment as the columns — a
// field the instance doesn't have is simply left out of the domain.
const SEARCHABLE_FIELDS = ['name', 'default_code', 'barcode'];

const PAGE_SIZES = [25, 50, 100, 200];

// Odoo returns many2one fields as a two-element [id, display_name] array, booleans as real booleans,
// and an empty many2one as `false` rather than null — so `false` has to be read as "empty" for
// relational/char fields but as a genuine value for boolean ones.
function formatCell(value) {
  if (Array.isArray(value)) return value.length > 1 ? String(value[1]) : String(value[0] ?? '');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value === false || value === null || value === undefined || value === '') return '—';
  return String(value);
}

export default function OdooProductsManagerPage({ odooCallCtx, odooConfigured }) {
  const [availableFields, setAvailableFields] = useState(null); // null = not probed yet
  const [columns, setColumns] = useState([]);
  const [categoryFields, setCategoryFields] = useState(null);

  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [categories, setCategories] = useState(null);
  const [categoryCounts, setCategoryCounts] = useState({});
  const [categoryStatus, setCategoryStatus] = useState({ text: '', cls: '' });
  const [categoryId, setCategoryId] = useState('');
  const [includeSubCategories, setIncludeSubCategories] = useState(true);

  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const [offset, setOffset] = useState(0);
  const [orderField, setOrderField] = useState('default_code');
  const [orderDir, setOrderDir] = useState('asc');

  const [expandedId, setExpandedId] = useState(null);
  const [expandedRecord, setExpandedRecord] = useState(null);
  const [expandStatus, setExpandStatus] = useState({ text: '', cls: '' });

  // --- Step 1: learn which fields both models actually have --------------------
  // Both probes fire together: product.category gets the same treatment as product.template because
  // `complete_name` (the "All / Saleable / Drinks" full path, which is what makes a flat dropdown
  // readable for a nested category tree) is not guaranteed to exist on every version, and asking for
  // it blindly would 400 the whole category load.
  useEffect(() => {
    if (!odooConfigured) {
      setAvailableFields(null); setColumns([]); setCategoryFields(null); setRows(null); setCategories(null);
      return;
    }
    let cancelled = false;
    (async () => {
      setListStatus({ text: 'Reading the product.template field list…', cls: '' });
      const [tplResult, catResult] = await Promise.all([
        odooCallCtx(MODEL, 'fields_get', { attributes: ['string', 'type'] }),
        odooCallCtx(CATEGORY_MODEL, 'fields_get', { attributes: ['string', 'type'] }),
      ]);
      if (cancelled) return;

      if (!tplResult.ok || !tplResult.data || typeof tplResult.data !== 'object') {
        // Fall back to the id+name pair that has existed in every Odoo version ever shipped, so the
        // tab still lists something useful even if fields_get is blocked for this user.
        setAvailableFields(new Set(['id', 'name']));
        setColumns(WANTED_COLUMNS.filter((c) => c.field === 'id' || c.field === 'name'));
        setListStatus({ text: `Could not read the field list (${tplResult.status}) — falling back to ID and Name only. See Activity log.`, cls: 'err' });
      } else {
        const names = new Set(Object.keys(tplResult.data));
        names.add('id'); // fields_get does not list `id` itself, but it is always selectable
        setAvailableFields(names);
        // Prefer Odoo's own translated field labels over the hardcoded ones where available — on a
        // French-language database this makes the header row match what the user sees inside Odoo.
        setColumns(WANTED_COLUMNS.filter((c) => names.has(c.field)).map((c) => ({
          ...c,
          label: tplResult.data[c.field]?.string || c.label,
        })));
        setListStatus({ text: '', cls: '' });
      }

      setCategoryFields(
        catResult.ok && catResult.data && typeof catResult.data === 'object'
          ? new Set(Object.keys(catResult.data))
          : new Set(['name']) // worst case: every version has `name`
      );
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // --- Step 2: the category list ----------------------------------------------
  // Loaded once, independently of the product list: categories change rarely and the dropdown should
  // stay populated while paging/searching products.
  useEffect(() => {
    if (!odooConfigured || !categoryFields) return;
    let cancelled = false;
    (async () => {
      setCategoryStatus({ text: 'Loading categories…', cls: '' });
      const hasCompleteName = categoryFields.has('complete_name');
      const fields = hasCompleteName ? ['complete_name', 'parent_id'] : ['name', 'parent_id'];
      const result = await odooCallCtx(CATEGORY_MODEL, 'search_read', {
        domain: [],
        fields: categoryFields.has('parent_id') ? fields : fields.filter((f) => f !== 'parent_id'),
        // complete_name sorts into tree order for free ("All", "All / Drinks", "All / Drinks / Cold"),
        // which is exactly the reading order a flat <select> needs.
        order: hasCompleteName ? 'complete_name asc' : 'name asc',
        limit: 1000,
      });
      if (cancelled) return;
      if (result.ok && Array.isArray(result.data)) {
        setCategories(result.data.map((c) => ({
          id: c.id,
          label: c.complete_name || c.name || `#${c.id}`,
        })));
        setCategoryStatus({ text: '', cls: '' });
      } else {
        setCategories([]);
        const message = result.data?.message || result.error || result.statusText || 'unknown error';
        setCategoryStatus({ text: `Could not load categories (${result.status}): ${message}`, cls: 'err' });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured, categoryFields]);

  // --- Domain building ---------------------------------------------------------
  // Split in two on purpose: the "base" domain (text search + archived) is what the per-category
  // counts are computed against, so the counts answer "how many of my current matches are in each
  // category" and do NOT collapse to the one selected category.
  const buildBaseDomain = useCallback(() => {
    const domain = [];
    const term = appliedQuery.trim();
    if (term && availableFields) {
      const usable = SEARCHABLE_FIELDS.filter((f) => availableFields.has(f));
      if (usable.length > 0) {
        // Odoo domains are prefix/Polish notation: n OR-ed leaves need n-1 '|' operators in front.
        for (let i = 0; i < usable.length - 1; i += 1) domain.push('|');
        usable.forEach((f) => domain.push([f, 'ilike', term]));
      }
    }
    return domain;
  }, [appliedQuery, availableFields]);

  const buildCategoryLeaf = useCallback(() => {
    if (!categoryId) return null;
    // `child_of` is the whole point of the "include sub-categories" switch, and it is not a nicety:
    // Odoo categories are a nested tree, and products almost always sit on LEAF categories. Filtering
    // a parent like "Saleable" with `=` matches only products assigned to that exact node — usually
    // none at all — which reads as "the filter is broken". `child_of` matches the node and everything
    // beneath it, which is what "filter by a kind of category" means in practice. Hence the default
    // being ON, with `=` available for the rarer "exactly this node" question.
    return ['categ_id', includeSubCategories ? 'child_of' : '=', Number(categoryId)];
  }, [categoryId, includeSubCategories]);

  // --- Step 3: the actual list -------------------------------------------------
  const loadPage = useCallback(async () => {
    if (!odooConfigured || !availableFields || columns.length === 0) return;

    const baseDomain = buildBaseDomain();
    const categoryLeaf = buildCategoryLeaf();
    const domain = categoryLeaf ? [...baseDomain, categoryLeaf] : baseDomain;

    // `active_test: false` is how Odoo is told to stop applying its implicit active=True filter —
    // there is no domain leaf that does this, it has to go through the context.
    const context = includeArchived ? { active_test: false } : {};

    setListStatus({ text: 'Loading products…', cls: '' });
    const fields = columns.map((c) => c.field).filter((f) => f !== 'id'); // id always comes back anyway

    // Three calls in parallel rather than in series — the counts are independent of the page.
    //
    // read_group is what makes the per-category counts affordable: ONE call returns the count for
    // every category at once. The obvious alternative (a search_count per category) would be one HTTP
    // round trip per category — dozens of calls on a real catalogue, each its own SQL transaction,
    // and exactly the "search in a loop" pattern that makes JSON-2 integrations slow.
    const [countResult, pageResult, groupResult] = await Promise.all([
      odooCallCtx(MODEL, 'search_count', { domain, context }),
      odooCallCtx(MODEL, 'search_read', {
        domain,
        fields,
        offset,
        limit: pageSize,
        order: `${orderField} ${orderDir}`,
        context,
      }),
      // FIXED 2026-09-16: this used to call `read_group`, which Odoo 19 REMOVED — a crawl of this
      // instance's own /doc catalogue found it on 0 of 754 models, so these counts had silently been
      // coming back empty since the upgrade. `formatted_read_group` is the replacement and does the
      // same job; `read_group` is still tried as a fallback so the tab keeps working against a pre-19
      // instance. Both are allow-listed in the backend proxy.
      availableFields.has('categ_id')
        ? odooCallCtx(MODEL, 'formatted_read_group', { domain: baseDomain, groupby: ['categ_id'], aggregates: ['__count'], context })
        : Promise.resolve({ ok: false, data: null }),
    ]);

    let groupRows = groupResult.ok && Array.isArray(groupResult.data) ? groupResult.data : null;
    if (!groupRows && availableFields.has('categ_id')) {
      const legacyGroup = await odooCallCtx(MODEL, 'read_group', { domain: baseDomain, fields: ['id'], groupby: ['categ_id'], context });
      if (legacyGroup.ok && Array.isArray(legacyGroup.data)) groupRows = legacyGroup.data;
    }

    if (typeof countResult.data === 'number' && countResult.ok) setTotal(countResult.data);
    else setTotal(null);

    if (groupRows) {
      const counts = {};
      groupRows.forEach((g) => {
        const key = Array.isArray(g.categ_id) ? g.categ_id[0] : null;
        if (key === null) return;
        // Odoo has used both spellings for the group size over the years — `__count` in recent
        // versions, `<groupby>_count` in older ones. Read whichever is present.
        counts[key] = g.__count ?? g.categ_id_count ?? 0;
      });
      setCategoryCounts(counts);
    } else {
      setCategoryCounts({});
    }

    if (pageResult.ok && Array.isArray(pageResult.data)) {
      setRows(pageResult.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setRows([]);
      const message = pageResult.data?.message || pageResult.error || pageResult.statusText || 'unknown error';
      setListStatus({ text: `✘ Could not load products (${pageResult.status}): ${message} — see Activity log.`, cls: 'err' });
    }
  }, [odooCallCtx, odooConfigured, availableFields, columns, buildBaseDomain, buildCategoryLeaf, includeArchived, offset, pageSize, orderField, orderDir]);

  useEffect(() => { loadPage(); }, [loadPage]);

  function applySearch() {
    setOffset(0);
    setAppliedQuery(query);
  }

  function clearFilters() {
    setQuery('');
    setAppliedQuery('');
    setCategoryId('');
    setOffset(0);
  }

  function toggleSort(field) {
    setOffset(0);
    if (orderField === field) {
      setOrderDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setOrderField(field);
      setOrderDir('asc');
    }
  }

  // --- Row expansion: every field on the record, not just the table columns ----
  async function toggleExpand(row) {
    if (expandedId === row.id) { setExpandedId(null); setExpandedRecord(null); return; }
    setExpandedId(row.id);
    setExpandedRecord(null);
    setExpandStatus({ text: 'Reading full record…', cls: '' });
    // `read` with no `fields` returns every readable field on the record. That's a lot of columns, but
    // this is one record on demand rather than a page of them, and it's the fastest way to see what
    // else Odoo holds for a product without hardcoding another field list.
    const result = await odooCallCtx(MODEL, 'read', { ids: [row.id] });
    if (result.ok && Array.isArray(result.data) && result.data[0]) {
      setExpandedRecord(result.data[0]);
      setExpandStatus({ text: '', cls: '' });
    } else {
      const message = result.data?.message || result.error || result.statusText || 'unknown error';
      setExpandStatus({ text: `✘ ${result.status}: ${message}`, cls: 'err' });
    }
  }

  const page = Math.floor(offset / pageSize) + 1;
  const pageCount = total !== null ? Math.max(1, Math.ceil(total / pageSize)) : null;
  const selectedCategory = categories?.find((c) => String(c.id) === String(categoryId)) || null;
  const filtersActive = !!(appliedQuery || categoryId);

  if (!odooConfigured) {
    return (
      <div className="card">
        <h2>Products (Odoo)</h2>
        <p className="desc">
          The Odoo connection isn't configured yet. Open <strong>Connection settings</strong> at the top
          of the page, fill in the Odoo base URL and an API key, and press <em>Test connection</em>.
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Products (Odoo)</h2>
      <p className="desc">
        Read-only view of <code>product.template</code> — Odoo's catalogue level, one row per product
        with its variants collapsed (the <em>Variants</em> column shows how many each has). Served over
        the JSON-2 API; this app cannot create, change or delete anything in Odoo.
      </p>

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 220px' }}>
          <label>Search (name, internal reference, barcode)</label>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applySearch(); }}
            placeholder="type and press Enter"
          />
        </div>
        <div style={{ flex: '1 1 240px' }}>
          <label>Category</label>
          <select
            value={categoryId}
            onChange={(e) => { setCategoryId(e.target.value); setOffset(0); }}
            disabled={!categories || categories.length === 0}
          >
            <option value="">
              {categories === null ? 'Loading categories…' : `All categories${categories.length ? ` (${categories.length})` : ''}`}
            </option>
            {(categories || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}{categoryCounts[c.id] !== undefined ? ` — ${categoryCounts[c.id]}` : ''}
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={includeSubCategories}
              onChange={(e) => { setIncludeSubCategories(e.target.checked); setOffset(0); }}
              disabled={!categoryId}
            />
            Include sub-categories
          </label>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={applySearch}>Search</button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={clearFilters} disabled={!filtersActive && !query}>
            Clear filters
          </button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label>Per page</label>
          <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setOffset(0); }}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => { setIncludeArchived(e.target.checked); setOffset(0); }}
            />
            Include archived
          </label>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={loadPage}>Refresh</button>
        </div>
      </div>

      <p className="desc" style={{ marginTop: 6, fontSize: 12 }}>
        The number after each category is how many of the currently-matching products sit in it —
        counted per category, not per category-and-its-children. <strong>Include sub-categories</strong>{' '}
        (on by default) is what makes picking a parent like <em>Saleable</em> useful: products are
        usually filed on leaf categories, so an exact match on a parent normally returns nothing.
      </p>

      {categoryStatus.text && <div className={`status-line ${categoryStatus.cls}`}>{categoryStatus.text}</div>}

      <div className="status-line" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span>
          {total !== null
            ? (
              <>
                Showing <strong>{rows ? rows.length : 0}</strong> of <strong>{total}</strong>
                {filtersActive ? ' matching' : ''} product{total === 1 ? '' : 's'}
                {selectedCategory ? <> in <strong>{selectedCategory.label}</strong>{includeSubCategories ? ' (and sub-categories)' : ' only'}</> : null}
                {pageCount ? ` — page ${page} of ${pageCount}` : ''}
              </>
            )
            : <>{rows ? `${rows.length} product${rows.length === 1 ? '' : 's'} loaded` : ''}</>}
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
            {columns.map((c) => (
              <th
                key={c.field}
                style={{ width: c.width, textAlign: c.align || 'left', cursor: 'pointer', userSelect: 'none' }}
                onClick={() => toggleSort(c.field)}
                title={`Sort by ${c.label}`}
              >
                {c.label}{orderField === c.field ? (orderDir === 'asc' ? ' ▲' : ' ▼') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows === null && (
            <tr><td colSpan={columns.length + 1} style={{ padding: 12, color: '#666' }}>Loading…</td></tr>
          )}
          {rows !== null && rows.length === 0 && (
            <tr><td colSpan={columns.length + 1} style={{ padding: 12, color: '#666' }}>No products matched.</td></tr>
          )}
          {rows !== null && rows.map((row) => (
            <Fragment key={row.id}>
              <tr
                className={`clickable${expandedId === row.id ? ' selected' : ''}`}
                onClick={() => toggleExpand(row)}
              >
                <td style={{ textAlign: 'center', color: '#888' }}>{expandedId === row.id ? '▾' : '▸'}</td>
                {columns.map((c) => (
                  <td key={c.field} style={{ textAlign: c.align || 'left' }}>
                    {/* Clicking a product's category cell filters the whole list to it — the quickest
                        path from "I can see this one is in Drinks" to "show me everything in Drinks",
                        without hunting for the right entry in a long nested dropdown. */}
                    {c.field === 'categ_id' && Array.isArray(row.categ_id) ? (
                      <a
                        href="#"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setCategoryId(String(row.categ_id[0])); setOffset(0); }}
                        title="Filter the list by this category"
                      >
                        {formatCell(row.categ_id)}
                      </a>
                    ) : formatCell(row[c.field])}
                  </td>
                ))}
              </tr>
              {expandedId === row.id && (
                <tr>
                  <td colSpan={columns.length + 1} style={{ background: 'rgba(0,0,0,0.02)', padding: 12 }}>
                    {expandStatus.text && <div className={`status-line ${expandStatus.cls}`}>{expandStatus.text}</div>}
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
