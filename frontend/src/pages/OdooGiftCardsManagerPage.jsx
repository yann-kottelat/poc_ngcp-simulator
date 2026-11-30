import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';

// Gift Cards (Odoo) — added 2026-09-16, per explicit instruction ("Create a new tab in my simulator.
// that will manage the gift cards in Odoo"), with three scope choices confirmed by a clarifying
// question before any code was written:
//
//   1. READ-ONLY browse first. No create / top-up / archive is sent to Odoo, so the backend proxy's
//      global read-only method allow-list stays as it is and nothing on this page can mutate a live
//      ERP. Writing would mean `loyalty.card.update.balance` + `action_update_card_point` (the wizard
//      is the ONLY correct way to change a balance — a raw write on `points` skips the loyalty.history
//      line and leaves the card's audit trail lying) plus `loyalty.generate.wizard` for issuing; both
//      would need a deliberate per-model entry in `odooAllowedModelMethods`. See "IF THIS EVER GETS
//      WRITE ACTIONS" at the bottom of this comment.
//   2. GIFT CARDS ONLY — not eWallets, loyalty points or discount coupons, even though all four are
//      rows of the same `loyalty.card` table. Keeping to one program type is what lets the balance
//      column mean money rather than a mix of money and points.
//   3. No cross-system linking yet. tcPOS gift cards are a different mechanism entirely (WOND
//      VoucherManager `sellVouchersList`/`redeemVouchersList`, pre-provisioned vouchers) and pairing the
//      two deserves its own design pass. When it happens it belongs on the Articles hub row like every
//      other cross-system link, per standing instruction ("I want to host the link between the
//      different systems in NGCP") — not on this page.
//
// ── WHERE A GIFT CARD ACTUALLY LIVES IN ODOO ────────────────────────────────────
// There is no `gift.card` model. Since Odoo 16 the old gift_card module was folded into `loyalty`:
//
//   loyalty.program  (program_type = 'gift_card')   the scheme — name, currency, validity window
//     └── loyalty.card                              ONE ROW PER PHYSICAL CARD: code, points (= the
//                                                   remaining balance, in the program's currency),
//                                                   partner_id, expiration_date, active
//           └── loyalty.history                     every issue/spend movement on that card
//
// ── TWO TRAPS THIS PAGE IS BUILT AROUND ─────────────────────────────────────────
//
// (a) `loyalty.card.program_type` EXISTS BUT IS NOT STORED. It is a related field computed from
//     program_id, so it can be read but NOT searched or sorted on — a domain leaf
//     ['program_type', '=', 'gift_card'] raises rather than filtering. So the gift-card programs are
//     fetched first (program_type IS stored on loyalty.program) and the card domain is
//     ['program_id', 'in', <those ids>]. That one extra call is not waste: it is also the program
//     dropdown and the source of each program's currency.
//
//     The same trap applies to sorting. `currency_id`, `points_display`, `use_count` and
//     `program_type` are all unstored on loyalty.card, and asking Odoo to `order` by one of them fails
//     the whole call — so the column headers below are only clickable for fields `fields_get` reports
//     as stored.
//
// (b) `read_group` IS GONE IN ODOO 19. Verified against this instance's own /doc dump: 0 of 754 models
//     expose it; `formatted_read_group` (same job, different result shape) replaced it. This page asks
//     for formatted_read_group and falls back to read_group for older instances. The aggregates are
//     worth the trouble — ONE call returns the card count AND the outstanding-balance sum for every
//     program at once, where the naive alternative is a search_count per program.
//
// Field handling is the same defensive pattern as OdooProductsManagerPage.jsx and for the same reason:
// every wanted field is intersected with `fields_get` before it is requested, because search_read
// fails the WHOLE call with a 400 if asked for one field the instance doesn't have. That is not
// theoretical here — `x_studio_odoo_code` and `x_studio_description_3` below are Studio fields added
// on this particular database and exist on no other Odoo in the world.
//
// ── IF THIS EVER GETS WRITE ACTIONS ─────────────────────────────────────────────
// Top-up / correct a balance:  create a `loyalty.card.update.balance` with {card_id, new_balance,
//                              description}, then call `action_update_card_point` on it. It writes the
//                              loyalty.history line; a direct write on `points` does not.
// Issue new cards:             `loyalty.generate.wizard` (mode, coupon_qty or customer_ids,
//                              points_granted, valid_until) + `generate_coupons`.
// Both need their model added to `odooAllowedModelMethods` in backend/Program.cs — deliberately, one
// model at a time, never by widening the global read-only set.

const CARD_MODEL = 'loyalty.card';
const PROGRAM_MODEL = 'loyalty.program';
const HISTORY_MODEL = 'loyalty.history';
const GIFT_CARD_PROGRAM_TYPE = 'gift_card';

// Requested, never required — see the header comment. `sortable: false` marks a field known to be
// computed/unstored on loyalty.card; the real verdict still comes from fields_get's `store` attribute
// at load, this is only the fallback when the instance won't tell us.
const WANTED_COLUMNS = [
  { field: 'code', label: 'Code', width: 150 },
  { field: 'program_id', label: 'Program', width: 170 },
  { field: 'points', label: 'Balance', width: 110, align: 'right', numeric: true },
  { field: 'partner_id', label: 'Customer', width: 180 },
  { field: 'expiration_date', label: 'Expires', width: 105 },
  { field: 'use_count', label: 'Uses', width: 70, align: 'right', sortable: false },
  { field: 'active', label: 'Active', width: 70 },
  { field: 'source_pos_order_id', label: 'Sold on (POS)', width: 140 },
  { field: 'order_id', label: 'Sold on (Sales)', width: 140 },
  { field: 'create_date', label: 'Created', width: 140 },
  // Studio fields on this database only. Dropped automatically anywhere they don't exist.
  { field: 'x_studio_odoo_code', label: 'Legacy code', width: 130 },
  { field: 'x_studio_description_3', label: 'Description', width: 200 },
];

// `code` is the card number; `partner_id` ilike matches on the customer's display name, which is how
// "find Mrs Müller's card" actually gets asked.
const SEARCHABLE_FIELDS = ['code', 'partner_id', 'x_studio_odoo_code'];

const PAGE_SIZES = [25, 50, 100, 200];

const STATUS_FILTERS = [
  { id: 'all', label: 'All gift cards' },
  { id: 'valid', label: 'Valid (has balance, not expired)' },
  { id: 'balance', label: 'Has a balance' },
  { id: 'empty', label: 'Used up (balance 0)' },
  { id: 'expired', label: 'Expired' },
  { id: 'expiring', label: 'Expiring within 30 days' },
];

function todayIso(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// Odoo returns many2one fields as [id, display_name], booleans as real booleans, and an EMPTY many2one
// as `false` rather than null — so `false` reads as "empty" for relational/char fields but is a genuine
// value for boolean ones.
function formatCell(value) {
  if (Array.isArray(value)) return value.length > 1 ? String(value[1]) : String(value[0] ?? '');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value === false || value === null || value === undefined || value === '') return '—';
  return String(value);
}

function formatAmount(value, currency) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const text = n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency ? `${text} ${currency}` : text;
}

export default function OdooGiftCardsManagerPage({ odooCallCtx, odooConfigured }) {
  const [cardFields, setCardFields] = useState(null); // Map<name, {string,type,store}>
  const [columns, setColumns] = useState([]);
  const [probeStatus, setProbeStatus] = useState({ text: '', cls: '' });

  const [programs, setPrograms] = useState(null); // null = not loaded, [] = none found
  const [programStatus, setProgramStatus] = useState({ text: '', cls: '' });
  const [programId, setProgramId] = useState('');
  const [aggregates, setAggregates] = useState({}); // programId -> { count, sum }

  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const [offset, setOffset] = useState(0);
  const [orderField, setOrderField] = useState('create_date');
  const [orderDir, setOrderDir] = useState('desc');

  const [expandedId, setExpandedId] = useState(null);
  const [expandedRecord, setExpandedRecord] = useState(null);
  const [expandedHistory, setExpandedHistory] = useState(null);
  const [expandStatus, setExpandStatus] = useState({ text: '', cls: '' });

  const has = useCallback((field) => !!cardFields && cardFields.has(field), [cardFields]);
  const isSortable = useCallback((field) => {
    const meta = cardFields?.get(field);
    if (!meta) return false;
    // fields_get reports `store`; when it doesn't, fall back to the hand-marked flag above. `id` is
    // always orderable even though fields_get never lists it.
    if (typeof meta.store === 'boolean') return meta.store;
    return WANTED_COLUMNS.find((c) => c.field === field)?.sortable !== false;
  }, [cardFields]);

  // --- Step 1: learn what this instance's loyalty.card actually has ------------
  useEffect(() => {
    if (!odooConfigured) {
      setCardFields(null); setColumns([]); setPrograms(null); setRows(null); setAggregates({});
      return;
    }
    let cancelled = false;
    (async () => {
      setProbeStatus({ text: 'Reading the loyalty.card field list…', cls: '' });
      const result = await odooCallCtx(CARD_MODEL, 'fields_get', { attributes: ['string', 'type', 'store'] });
      if (cancelled) return;

      if (!result.ok || !result.data || typeof result.data !== 'object') {
        const message = result.data?.message || result.error || result.statusText || 'unknown error';
        // A 403 here is the likeliest real-world failure: the API key's user has no access to the
        // Loyalty app. Say so rather than showing an empty table.
        setCardFields(new Map([['code', { string: 'Code', store: true }], ['points', { string: 'Balance', store: true }]]));
        setColumns(WANTED_COLUMNS.filter((c) => c.field === 'code' || c.field === 'points'));
        setProbeStatus({
          text: result.status === 403
            ? '✘ 403 — this API key\'s user has no read access to loyalty.card (the Loyalty / Gift Card app). Grant it in Odoo, or use a key from a user who has it.'
            : `✘ Could not read the loyalty.card field list (${result.status}): ${message} — falling back to Code and Balance only. See Activity log.`,
          cls: 'err',
        });
        return;
      }

      const meta = new Map(Object.entries(result.data));
      setCardFields(meta);
      // Prefer Odoo's own translated labels — on a French database the header row then matches what
      // the user sees inside Odoo itself.
      setColumns(WANTED_COLUMNS.filter((c) => meta.has(c.field)).map((c) => ({
        ...c,
        label: meta.get(c.field)?.string || c.label,
      })));
      setProbeStatus({ text: '', cls: '' });
      if (!meta.has('create_date')) setOrderField('code');
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // --- Step 2: the gift-card programs -----------------------------------------
  // Load-bearing, not decorative: `loyalty.card.program_type` is unstored and cannot be filtered on,
  // so these ids ARE the "only gift cards" filter. Archived programs are included on purpose — a
  // retired scheme's cards can still be sitting unspent in customers' wallets.
  useEffect(() => {
    if (!odooConfigured || !cardFields) return;
    let cancelled = false;
    (async () => {
      setProgramStatus({ text: 'Loading gift-card programs…', cls: '' });
      const result = await odooCallCtx(PROGRAM_MODEL, 'search_read', {
        domain: [['program_type', '=', GIFT_CARD_PROGRAM_TYPE]],
        fields: ['name', 'currency_id', 'date_from', 'date_to', 'active', 'company_id'],
        order: 'name asc',
        limit: 200,
        context: { active_test: false },
      });
      if (cancelled) return;
      if (result.ok && Array.isArray(result.data)) {
        setPrograms(result.data.map((p) => ({
          id: p.id,
          name: p.name || `#${p.id}`,
          currency: Array.isArray(p.currency_id) ? p.currency_id[1] : '',
          dateFrom: p.date_from || null,
          dateTo: p.date_to || null,
          active: p.active !== false,
        })));
        setProgramStatus({ text: '', cls: '' });
      } else {
        setPrograms([]);
        const message = result.data?.message || result.error || result.statusText || 'unknown error';
        setProgramStatus({ text: `✘ Could not load gift-card programs (${result.status}): ${message} — see Activity log.`, cls: 'err' });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured, cardFields]);

  const programIds = useMemo(() => (programs || []).map((p) => p.id), [programs]);
  const currencies = useMemo(
    () => Array.from(new Set((programs || []).map((p) => p.currency).filter(Boolean))),
    [programs]
  );
  const singleCurrency = currencies.length === 1 ? currencies[0] : '';

  // --- Domain building ---------------------------------------------------------
  // Split in two: the "base" domain (gift-card programs + text search + status) is what the per-program
  // aggregates are computed against, so the counts read as facets — "how many of my current matches
  // sit in each program" — instead of collapsing to whichever program is selected.
  const buildBaseDomain = useCallback(() => {
    const domain = [['program_id', 'in', programIds.length ? programIds : [0]]];

    const term = appliedQuery.trim();
    if (term) {
      const usable = SEARCHABLE_FIELDS.filter((f) => has(f));
      if (usable.length > 0) {
        // Odoo domains are prefix (Polish) notation: n OR-ed leaves need n-1 '|' operators in front.
        for (let i = 0; i < usable.length - 1; i += 1) domain.push('|');
        usable.forEach((f) => domain.push([f, 'ilike', term]));
      }
    }

    const today = todayIso();
    const hasExpiry = has('expiration_date');
    if (statusFilter === 'balance') {
      domain.push(['points', '>', 0]);
    } else if (statusFilter === 'empty') {
      domain.push(['points', '<=', 0]);
    } else if (statusFilter === 'expired' && hasExpiry) {
      domain.push('&', ['expiration_date', '!=', false], ['expiration_date', '<', today]);
    } else if (statusFilter === 'expiring' && hasExpiry) {
      domain.push('&', '&', ['expiration_date', '!=', false], ['expiration_date', '>=', today]);
      domain.push(['expiration_date', '<=', todayIso(30)]);
      domain.push(['points', '>', 0]);
    } else if (statusFilter === 'valid') {
      domain.push(['points', '>', 0]);
      // An empty expiration_date means "never expires", so it has to count as valid.
      if (hasExpiry) domain.push('|', ['expiration_date', '=', false], ['expiration_date', '>=', today]);
    }
    return domain;
  }, [programIds, appliedQuery, statusFilter, has]);

  // --- Step 3: the list + the aggregates ---------------------------------------
  const loadPage = useCallback(async () => {
    if (!odooConfigured || !cardFields || programs === null) return;
    if (programIds.length === 0) { setRows([]); setTotal(0); setAggregates({}); return; }

    const domain = programId ? [...buildBaseDomain(), ['program_id', '=', Number(programId)]] : buildBaseDomain();
    const baseDomain = buildBaseDomain();
    // `active_test: false` is the only way to include archived records — there is no domain leaf for it.
    const context = includeArchived ? { active_test: false } : {};

    setListStatus({ text: 'Loading gift cards…', cls: '' });
    const fields = columns.map((c) => c.field).filter((f) => f !== 'id');
    // Requested but not shown as its own column: Odoo's own currency-formatted balance string, used to
    // render the Balance cell when the instance provides it.
    if (has('points_display') && !fields.includes('points_display')) fields.push('points_display');

    const order = isSortable(orderField) ? `${orderField} ${orderDir}` : 'id desc';

    const [countResult, pageResult, groupResult] = await Promise.all([
      odooCallCtx(CARD_MODEL, 'search_count', { domain, context }),
      odooCallCtx(CARD_MODEL, 'search_read', { domain, fields, offset, limit: pageSize, order, context }),
      // Odoo 19 replaced read_group with formatted_read_group (confirmed: read_group is on 0 of this
      // instance's 754 models). Try the new name first, fall back to the old one for pre-19 instances.
      odooCallCtx(CARD_MODEL, 'formatted_read_group', {
        domain: baseDomain,
        groupby: ['program_id'],
        aggregates: ['__count', 'points:sum'],
        context,
      }),
    ]);

    if (countResult.ok && typeof countResult.data === 'number') setTotal(countResult.data);
    else setTotal(null);

    let groups = groupResult.ok && Array.isArray(groupResult.data) ? groupResult.data : null;
    if (!groups) {
      const legacy = await odooCallCtx(CARD_MODEL, 'read_group', {
        domain: baseDomain, fields: ['points'], groupby: ['program_id'], context,
      });
      if (legacy.ok && Array.isArray(legacy.data)) groups = legacy.data;
    }
    if (groups) {
      const next = {};
      groups.forEach((g) => {
        const key = Array.isArray(g.program_id) ? g.program_id[0] : g.program_id;
        if (key === null || key === undefined || key === false) return;
        next[key] = {
          // formatted_read_group returns the aggregate under the exact spec string it was asked for;
          // read_group used `__count` (recent) or `<groupby>_count` (older), and the plain field name
          // for a summed field.
          count: g.__count ?? g.program_id_count ?? 0,
          sum: Number(g['points:sum'] ?? g.points ?? 0) || 0,
        };
      });
      setAggregates(next);
    } else {
      setAggregates({});
    }

    if (pageResult.ok && Array.isArray(pageResult.data)) {
      setRows(pageResult.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setRows([]);
      const message = pageResult.data?.message || pageResult.error || pageResult.statusText || 'unknown error';
      setListStatus({ text: `✘ Could not load gift cards (${pageResult.status}): ${message} — see Activity log.`, cls: 'err' });
    }
  }, [odooCallCtx, odooConfigured, cardFields, programs, programIds, programId, buildBaseDomain, columns, has, isSortable, includeArchived, offset, pageSize, orderField, orderDir]);

  useEffect(() => { loadPage(); }, [loadPage]);

  function applySearch() { setOffset(0); setAppliedQuery(query); }

  function clearFilters() {
    setQuery(''); setAppliedQuery(''); setProgramId(''); setStatusFilter('all'); setOffset(0);
  }

  function toggleSort(field) {
    if (!isSortable(field)) return;
    setOffset(0);
    if (orderField === field) setOrderDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setOrderField(field); setOrderDir('asc'); }
  }

  // --- Row expansion: the whole record + the card's movement history -----------
  async function toggleExpand(row) {
    if (expandedId === row.id) { setExpandedId(null); setExpandedRecord(null); setExpandedHistory(null); return; }
    setExpandedId(row.id);
    setExpandedRecord(null);
    setExpandedHistory(null);
    setExpandStatus({ text: 'Reading the card and its history…', cls: '' });

    // `read` with no `fields` returns every readable field on the record — one record on demand, so the
    // width is affordable, and it shows what else Odoo holds without hardcoding another field list.
    // The history is what makes this a gift-card view rather than a table of balances: one row per
    // issue/spend movement, which is where a "why is this card empty?" question gets answered.
    const [recordResult, historyResult] = await Promise.all([
      odooCallCtx(CARD_MODEL, 'read', { ids: [row.id] }),
      odooCallCtx(HISTORY_MODEL, 'search_read', {
        domain: [['card_id', '=', row.id]],
        fields: ['description', 'issued', 'used', 'order_model', 'order_id', 'create_date'],
        order: 'id desc',
        limit: 100,
      }),
    ]);

    if (recordResult.ok && Array.isArray(recordResult.data) && recordResult.data[0]) {
      setExpandedRecord(recordResult.data[0]);
      setExpandStatus({ text: '', cls: '' });
    } else {
      const message = recordResult.data?.message || recordResult.error || recordResult.statusText || 'unknown error';
      setExpandStatus({ text: `✘ ${recordResult.status}: ${message}`, cls: 'err' });
    }
    // loyalty.history only exists from Odoo 17 — a failure here is not an error worth shouting about,
    // the record panel is still useful on its own.
    setExpandedHistory(historyResult.ok && Array.isArray(historyResult.data) ? historyResult.data : []);
  }

  const page = Math.floor(offset / pageSize) + 1;
  const pageCount = total !== null ? Math.max(1, Math.ceil(total / pageSize)) : null;
  const selectedProgram = (programs || []).find((p) => String(p.id) === String(programId)) || null;
  const filtersActive = !!(appliedQuery || programId || statusFilter !== 'all');

  const visibleAggregate = useMemo(() => {
    const entries = Object.entries(aggregates);
    if (entries.length === 0) return null;
    const scoped = programId ? entries.filter(([k]) => String(k) === String(programId)) : entries;
    return scoped.reduce((acc, [, v]) => ({ count: acc.count + (v.count || 0), sum: acc.sum + (v.sum || 0) }), { count: 0, sum: 0 });
  }, [aggregates, programId]);

  if (!odooConfigured) {
    return (
      <div className="card">
        <h2>Gift Cards (Odoo)</h2>
        <p className="desc">
          The Odoo connection isn't configured yet. Open <strong>Connection settings</strong> at the top
          of the page, fill in the Odoo base URL and an API key, and press <em>Test connection</em>.
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Gift Cards (Odoo)</h2>
      <p className="desc">
        Read-only view of <code>loyalty.card</code> rows belonging to a <code>loyalty.program</code> of
        type <em>gift_card</em> — Odoo has no separate gift-card model, a gift card is a loyalty card
        whose <strong>points are money</strong> in the program's currency. Served over the JSON-2 API;
        this app cannot create, top up, expire or delete anything in Odoo.
      </p>

      {probeStatus.text && <div className={`status-line ${probeStatus.cls}`}>{probeStatus.text}</div>}
      {programStatus.text && <div className={`status-line ${programStatus.cls}`}>{programStatus.text}</div>}

      {programs !== null && programs.length === 0 && !programStatus.text && (
        <div className="status-line err">
          No gift-card program exists on this database — so there are no gift cards to list. In Odoo:
          Sales (or Point of Sale) → Products → Discount &amp; Loyalty → New → program type
          <strong> Gift Card</strong>.
        </div>
      )}

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 220px' }}>
          <label>Search (card code, customer)</label>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applySearch(); }}
            placeholder="type and press Enter"
          />
        </div>
        <div style={{ flex: '1 1 240px' }}>
          <label>Program</label>
          <select
            value={programId}
            onChange={(e) => { setProgramId(e.target.value); setOffset(0); }}
            disabled={!programs || programs.length === 0}
          >
            <option value="">
              {programs === null ? 'Loading programs…' : `All gift-card programs${programs.length ? ` (${programs.length})` : ''}`}
            </option>
            {(programs || []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.active ? '' : ' (archived)'}
                {aggregates[p.id] ? ` — ${aggregates[p.id].count} card${aggregates[p.id].count === 1 ? '' : 's'}, ${formatAmount(aggregates[p.id].sum, p.currency)}` : ''}
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: '1 1 200px' }}>
          <label>Status</label>
          <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setOffset(0); }}>
            {STATUS_FILTERS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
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
        The figures after each program are its share of the <em>currently matching</em> cards and the sum
        of their remaining balances — your outstanding gift-card liability for that scheme, under the
        filters above. A card with no expiry date never expires, which is why it counts as
        <strong> Valid</strong>. Column headers sort only where Odoo stores the field: <em>Uses</em> and
        the formatted balance are computed on the fly and cannot be ordered on.
      </p>

      <div className="status-line" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span>
          {total !== null
            ? (
              <>
                Showing <strong>{rows ? rows.length : 0}</strong> of <strong>{total}</strong>
                {filtersActive ? ' matching' : ''} gift card{total === 1 ? '' : 's'}
                {selectedProgram ? <> in <strong>{selectedProgram.name}</strong></> : null}
                {visibleAggregate
                  ? <> — outstanding balance <strong>{formatAmount(visibleAggregate.sum, selectedProgram ? selectedProgram.currency : singleCurrency)}</strong>
                      {!selectedProgram && !singleCurrency && currencies.length > 1 ? ' (mixed currencies — pick a program for a meaningful total)' : ''}</>
                  : null}
                {pageCount ? ` — page ${page} of ${pageCount}` : ''}
              </>
            )
            : <>{rows ? `${rows.length} gift card${rows.length === 1 ? '' : 's'} loaded` : ''}</>}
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
            <tr><td colSpan={columns.length + 1} style={{ padding: 12, color: '#666' }}>No gift cards matched.</td></tr>
          )}
          {rows !== null && rows.map((row) => {
            const expired = row.expiration_date && row.expiration_date < todayIso();
            return (
              <Fragment key={row.id}>
                <tr className={`clickable${expandedId === row.id ? ' selected' : ''}`} onClick={() => toggleExpand(row)}>
                  <td style={{ textAlign: 'center', color: '#888' }}>{expandedId === row.id ? '▾' : '▸'}</td>
                  {columns.map((c) => {
                    if (c.field === 'points') {
                      // Odoo's own `points_display` already carries the currency symbol and the right
                      // number of decimals for the program's currency — better than reformatting a raw
                      // float and guessing at both.
                      const text = row.points_display || formatAmount(row.points, selectedProgram ? selectedProgram.currency : singleCurrency);
                      return (
                        <td key={c.field} style={{ textAlign: 'right', fontWeight: Number(row.points) > 0 ? 600 : 400, color: Number(row.points) > 0 ? undefined : '#999' }}>
                          {text}
                        </td>
                      );
                    }
                    if (c.field === 'program_id' && Array.isArray(row.program_id)) {
                      return (
                        <td key={c.field}>
                          <a
                            href="#"
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setProgramId(String(row.program_id[0])); setOffset(0); }}
                            title="Filter the list by this program"
                          >
                            {formatCell(row.program_id)}
                          </a>
                        </td>
                      );
                    }
                    if (c.field === 'expiration_date') {
                      return (
                        <td key={c.field} style={{ color: expired ? 'var(--err, #c00)' : undefined }}>
                          {row.expiration_date ? `${row.expiration_date}${expired ? ' (expired)' : ''}` : 'never'}
                        </td>
                      );
                    }
                    return (
                      <td key={c.field} style={{ textAlign: c.align || 'left' }}>{formatCell(row[c.field])}</td>
                    );
                  })}
                </tr>
                {expandedId === row.id && (
                  <tr>
                    <td colSpan={columns.length + 1} style={{ background: 'rgba(0,0,0,0.02)', padding: 12 }}>
                      {expandStatus.text && <div className={`status-line ${expandStatus.cls}`}>{expandStatus.text}</div>}

                      <h4 style={{ margin: '4px 0 6px' }}>Movements ({HISTORY_MODEL})</h4>
                      {expandedHistory === null && <div className="desc" style={{ fontSize: 12 }}>Loading…</div>}
                      {expandedHistory !== null && expandedHistory.length === 0 && (
                        <div className="desc" style={{ fontSize: 12 }}>
                          No movement lines for this card. (Cards issued before Odoo 17, or created
                          directly rather than through a sale, carry no history.)
                        </div>
                      )}
                      {expandedHistory !== null && expandedHistory.length > 0 && (
                        <table className="summary-table" style={{ marginBottom: 12 }}>
                          <thead>
                            <tr>
                              <th style={{ width: 150 }}>Date</th>
                              <th>Description</th>
                              <th style={{ width: 160 }}>Order</th>
                              <th style={{ width: 100, textAlign: 'right' }}>Issued</th>
                              <th style={{ width: 100, textAlign: 'right' }}>Used</th>
                            </tr>
                          </thead>
                          <tbody>
                            {expandedHistory.map((h) => (
                              <tr key={h.id}>
                                <td>{formatCell(h.create_date)}</td>
                                <td>{formatCell(h.description)}</td>
                                {/* order_id is a many2one_reference: a bare integer whose model is named
                                    separately in order_model, so it has to be rendered as the pair. */}
                                <td>{h.order_model ? `${h.order_model} #${h.order_id}` : '—'}</td>
                                <td style={{ textAlign: 'right' }}>{Number(h.issued) ? formatAmount(h.issued) : '—'}</td>
                                <td style={{ textAlign: 'right' }}>{Number(h.used) ? formatAmount(h.used) : '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      <h4 style={{ margin: '4px 0 6px' }}>Full record ({CARD_MODEL} #{row.id})</h4>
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
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
