import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FieldInput from '../components/OdooFieldInput.jsx';
import {
  FIELDS_GET_ATTRS, RELATION_PAGE, isReadonly, editableFields as pickEditable, formatCell,
  normalizeIn, normalizeOut, sameValue, firstCreatedId, odooError, sectionEntries, fieldIndex,
} from '../lib/odooForm.js';

// Companies (Odoo) — added 2026-09-17, per explicit instruction ("Add a new tab just before to manage
// (edit and create companies)"), sitting immediately before POS Locations in the nav because that tab's
// company selector is fed by exactly this model.
//
// Same machinery as OdooPosConfigsManagerPage: the form is generated from `fields_get` (res.company has
// 314 fields on this instance, most of them localisation), and the shared FieldInput does the value
// marshalling. See that page's header for the JSON-2 and multi-company notes that apply here too.
//
// ── CREATING A COMPANY OVER THE API IS NOT THE SAME AS CREATING ONE IN ODOO ──────
//
// `res.company/create` makes the record and its partner, and NOTHING else. It does not install a fiscal
// localisation, so the new company has **no chart of accounts, no taxes, no journals** — and without
// journals it cannot post an invoice, open a POS session, or be given a Point of Sale. Odoo installs
// those through the Fiscal Localization loader (Settings > Accounting > Fiscal Localization), which runs
// server-side code rather than writing a field, and is therefore not reachable through a create/write
// proxy. The form says so, loudly, on every create.
//
// `chart_template` IS a writable selection here, which is misleading: setting it records which template
// the company is meant to use, it does not load it. It is exposed read-mostly with that warning.
//
// ── WHY partner_id IS NOT ON THE FORM ───────────────────────────────────────────
//
// It is `required` on the model, which would make the required-field check refuse every create — but
// `res.company.create` builds the partner itself when none is passed. So it is excluded outright, and
// the address fields below (street, city, zip, state, country) are the partner's: they are RELATED
// fields, writable but unstored, which is why the list cannot sort or search on them.

const MODEL = 'res.company';

const SECTIONS = [
  {
    id: 'identity',
    title: 'Identity',
    openByDefault: true,
    fields: ['name', 'active', 'sequence', 'parent_id', 'currency_id', 'vat', 'company_registry', 'email', 'phone', 'website'],
  },
  {
    id: 'address',
    title: 'Address',
    openByDefault: true,
    hint: 'These are the company partner’s fields, related through partner_id — editable, but unstored, so the list above cannot sort or search on them.',
    fields: ['street', 'street2', 'zip', 'city', 'state_id', 'country_id'],
  },
  {
    id: 'accounting',
    title: 'Accounting',
    hint: 'Everything here assumes a fiscal localisation is already installed. On a company created from this tab, it is not.',
    fields: [
      'account_fiscal_country_id', 'chart_template', 'expects_chart_of_accounts',
      'fiscalyear_last_day', 'fiscalyear_last_month',
      'tax_calculation_rounding_method', 'account_price_include', 'anglo_saxon_accounting',
      'account_sale_tax_id', 'account_default_pos_receivable_account_id',
      'currency_exchange_journal_id', 'income_currency_exchange_account_id', 'expense_currency_exchange_account_id',
      'quick_edit_mode',
    ],
  },
  {
    id: 'locks',
    title: 'Lock dates',
    hint: 'These stop anyone posting or editing entries on or before the date. Read the warnings before setting one.',
    fields: ['fiscalyear_lock_date', 'sale_lock_date', 'hard_lock_date'],
  },
  {
    id: 'invoicing',
    title: 'Invoicing & documents',
    fields: [
      'invoice_terms', 'qr_code', 'display_invoice_amount_total_words', 'display_invoice_tax_company_currency',
      'sign_invoice', 'report_header', 'report_footer', 'company_details',
      'paperformat_id', 'external_report_layout_id',
    ],
  },
  {
    id: 'branding',
    title: 'Branding',
    hint: 'The logo and background image are binary fields; uploading files is not something this tab does.',
    fields: ['primary_color', 'secondary_color', 'email_primary_color', 'font', 'layout_background'],
  },
  {
    id: 'email',
    title: 'Email & social',
    fields: [
      'alias_domain_id', 'social_linkedin', 'social_instagram', 'social_facebook',
      'social_twitter', 'social_youtube', 'social_tiktok', 'social_github', 'social_discord',
    ],
  },
  {
    id: 'operations',
    title: 'Operations',
    fields: ['resource_calendar_id', 'nomenclature_id'],
  },
];

const { parent: FIELD_PARENT } = fieldIndex(SECTIONS);
const ALL_FORM_FIELDS = Array.from(new Set(SECTIONS.flatMap((s) => sectionEntries(s).map((e) => e.name))));

// partner_id is required on the model but built by create() — see the header comment. Listed explicitly
// so the required-field check knows to ignore it rather than blocking every create.
const AUTO_FIELDS = new Set(['partner_id']);

// Fields where a write has consequences that outlast the click. Rendered with a warning under the input
// — the same idea as the POS tab's copy flags, for a different reason.
const DANGER_NOTES = {
  hard_lock_date: 'Odoo treats this as irreversible: once set, it cannot be moved back or cleared, by anyone, ever. Everything on or before this date is frozen for good.',
  currency_id: 'Changing the currency of a company that already has journal entries does not convert them — the existing figures keep their numbers and silently change meaning.',
  parent_id: 'Giving a company a parent turns it into a BRANCH of that parent, which changes how its accounting consolidates. Not a label.',
  chart_template: 'This records which template the company should use — it does NOT install it. Installing a chart of accounts runs a loader in Odoo (Settings > Accounting > Fiscal Localization) and cannot be done from here.',
  fiscalyear_lock_date: 'Blocks posting and editing on or before this date for every non-adviser user.',
  active: 'Archiving a company hides it everywhere, including from the company selector on the POS Locations tab.',
};

const LIST_COLUMNS = [
  { field: 'name', label: 'Company', width: 220 },
  { field: 'parent_id', label: 'Parent', width: 180 },
  { field: 'currency_id', label: 'Currency', width: 100 },
  { field: 'country_id', label: 'Country', width: 130 },
  { field: 'vat', label: 'Tax ID', width: 140 },
  { field: 'active', label: 'Active', width: 70 },
];

// ── IS THIS COMPANY ACTUALLY USABLE? ────────────────────────────────────────────
// A res.company record on its own runs nothing. This is the gap between "the company exists" and "the
// company can take money", checked live against the instance. Every check is a search_count — read-only,
// no new permissions — and each carries the reason it matters and what to do about it, because a bare
// red cross teaches nobody anything.
//
// `account.account` is keyed by **company_ids (many2many)** in Odoo 19, not company_id: accounts are
// shared between companies now. Using company_id here returns an error, not an empty list.
const READINESS = [
  {
    id: 'accounts', label: 'Chart of accounts', model: 'account.account',
    listFields: ['code', 'name', 'account_type', 'internal_group', 'reconcile'],
    domain: (id) => [['company_ids', 'in', [id]]], need: 1, blocking: true,
    why: 'Nothing can be posted without accounts, and taxes and journals are created along with them.',
    fix: 'Odoo → Settings → Accounting → Fiscal Localization, install the package for this country. This runs a loader server-side and cannot be triggered from this app.',
  },
  {
    id: 'taxes', label: 'Taxes', model: 'account.tax',
    listFields: ['name', 'amount', 'amount_type', 'type_tax_use', 'price_include', 'tax_group_id'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: true,
    why: 'A POS order has to carry a tax. Without any, every sale posts untaxed.',
    fix: 'Installed with the fiscal localisation.',
  },
  {
    id: 'fiscalpos', label: 'Fiscal positions', model: 'account.fiscal.position',
    listFields: ['name', 'country_id', 'country_group_id', 'auto_apply', 'foreign_vat'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: false,
    why: 'Needed only if this company maps taxes per situation (eat-in vs takeaway, export).',
    fix: 'Installed with the localisation, or created in Odoo → Accounting → Configuration.',
  },
  {
    id: 'warehouse', label: 'Warehouse', model: 'stock.warehouse',
    listFields: ['name', 'code', 'lot_stock_id', 'partner_id', 'active'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: true,
    why: 'Odoo does NOT create a warehouse for a company added after the initial database setup. No warehouse means no operation type, and a POS cannot exist without one.',
    fix: 'Create one below.',
  },
  {
    id: 'pickingtypes', label: 'Operation types', model: 'stock.picking.type',
    listFields: ['name', 'code', 'sequence_code', 'warehouse_id', 'active'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: true,
    why: 'A pos.config REQUIRES a picking_type_id. These come with the warehouse.',
    fix: 'Created automatically with the warehouse.',
  },
  {
    id: 'journals', label: 'Journals', model: 'account.journal',
    listFields: ['name', 'code', 'type', 'currency_id', 'default_account_id', 'active'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: true,
    why: 'A POS posts its closing entries to a sales journal, and every cash payment method needs one of its own.',
    fix: 'Created with the localisation; add more below.',
  },
  {
    id: 'bank', label: 'Bank accounts', model: 'res.partner.bank',
    listFields: ['acc_number', 'bank_id', 'partner_id', 'currency_id'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: false,
    why: 'Printed on invoices so customers know where to pay.',
    fix: 'Odoo → Settings → Companies → Bank Accounts.',
  },
  {
    id: 'paymethods', label: 'POS payment methods', model: 'pos.payment.method',
    listFields: ['name', 'journal_id', 'is_cash_count', 'payment_method_type', 'split_journal_item'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: true,
    why: 'A POS with no payment method cannot close an order. A cash method also needs its own journal — two POS cannot share one, because Odoo refuses two open sessions on the same cash journal.',
    fix: 'Odoo → Point of Sale → Configuration → Payment Methods. Needs the chart of accounts first.',
  },
  {
    id: 'users', label: 'Users with access', model: 'res.users',
    listFields: ['name', 'login', 'company_id', 'share', 'active'],
    domain: (id) => [['company_ids', 'in', [id]]], need: 1, blocking: true,
    why: 'Until a user has this company in their allowed companies, nobody can see it — including the API key this app uses.',
    fix: 'Odoo → Settings → Users, add the company to each user\u2019s Allowed Companies. Deliberately not automated here: it is a permission change.',
  },
  {
    id: 'posconfigs', label: 'Points of Sale', model: 'pos.config',
    listFields: ['name', 'active', 'pricelist_id', 'warehouse_id', 'picking_type_id', 'journal_id'],
    domain: (id) => [['company_id', '=', id]], need: 1, blocking: false,
    why: 'The tills themselves.',
    fix: 'The POS Locations tab, once everything above is green.',
  },
];

// How many records a readiness row lists when expanded. The count next to it is the real total, so the
// table says so when it is showing fewer.
const CHECK_ROW_LIMIT = 200;

// Journal types worth having, checked separately because the count alone hides the shape.
const JOURNAL_TYPES_WANTED = [
  { type: 'sale', label: 'Sales', note: 'POS closing entries post here.' },
  { type: 'cash', label: 'Cash', note: 'One per cash payment method — they cannot be shared between POS.' },
  { type: 'bank', label: 'Bank', note: 'Card and transfer settlements.' },
  { type: 'general', label: 'Miscellaneous', note: 'Adjustments.' },
];

export default function OdooCompaniesManagerPage({ odooCallCtx, odooConfigured }) {
  const [fields, setFields] = useState(null);
  const [probeStatus, setProbeStatus] = useState({ text: '', cls: '' });

  const [rows, setRows] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);

  const [form, setForm] = useState(null);
  const [formStatus, setFormStatus] = useState({ text: '', cls: '' });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [openSections, setOpenSections] = useState(() => new Set(SECTIONS.filter((s) => s.openByDefault).map((s) => s.id)));

  const [relOptions, setRelOptions] = useState({});
  const relPending = useRef(new Set());

  // Readiness panel, per expanded company.
  const [readyFor, setReadyFor] = useState(null);
  const [readiness, setReadiness] = useState(null);       // [{id,label,count,ok,...}]
  const [journalMix, setJournalMix] = useState(null);     // {type: count}
  const [readyStatus, setReadyStatus] = useState({ text: '', cls: '' });
  const [subForm, setSubForm] = useState(null);           // {kind:'warehouse'|'journal', draft}
  const [subStatus, setSubStatus] = useState({ text: '', cls: '' });
  const [journalTypes, setJournalTypes] = useState(null); // selection pairs from fields_get
  const subSaving = useRef(false);

  // "Show me the 212" — a readiness row expands into the actual records behind its count.
  const [openCheck, setOpenCheck] = useState(null);          // check id
  const [checkRows, setCheckRows] = useState(null);          // records
  const [checkCols, setCheckCols] = useState([]);            // [{field,label}]
  const [checkStatus, setCheckStatus] = useState({ text: '', cls: '' });
  const modelFieldCache = useRef(new Map());                 // model -> Map(field -> meta)

  const editable = useCallback((names) => pickEditable(fields, names).filter((n) => !AUTO_FIELDS.has(n)), [fields]);

  const listColumns = useMemo(
    () => LIST_COLUMNS.filter((c) => !fields || fields.has(c.field)),
    [fields]
  );

  // --- field metadata ----------------------------------------------------------
  useEffect(() => {
    if (!odooConfigured) { setFields(null); return; }
    let cancelled = false;
    (async () => {
      setProbeStatus({ text: 'Reading the res.company field list…', cls: '' });
      const result = await odooCallCtx(MODEL, 'fields_get', { attributes: FIELDS_GET_ATTRS });
      if (cancelled) return;
      if (!result.ok || !result.data || typeof result.data !== 'object') {
        setFields(null);
        setProbeStatus({
          text: result.status === 403
            ? '✘ 403 — this API key\'s user cannot read res.company. Companies are usually visible to any internal user, so this key is probably a portal/public one.'
            : `✘ Could not read the res.company field list (${result.status}): ${odooError(result)}. See Activity log.`,
          cls: 'err',
        });
        return;
      }
      setFields(new Map(Object.entries(result.data)));
      setProbeStatus({ text: '', cls: '' });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  const loadRelation = useCallback(async (model, { force } = {}) => {
    if (!model || !odooConfigured) return;
    if (relPending.current.has(model) && !force) return;
    relPending.current.add(model);
    setRelOptions((prev) => ({ ...prev, [model]: Array.isArray(prev[model]) && !force ? prev[model] : 'loading' }));
    // `domain`, not `args` — renamed in Odoo 18.0, and JSON-2 passes body keys as named kwargs.
    const result = await odooCallCtx(model, 'name_search', { name: '', domain: [], operator: 'ilike', limit: RELATION_PAGE });
    if (!result.ok) {
      relPending.current.delete(model);
      setRelOptions((prev) => ({ ...prev, [model]: { error: odooError(result) } }));
      return;
    }
    const options = Array.isArray(result.data) ? result.data.map((pair) => ({ id: pair[0], label: pair[1] })) : [];
    setRelOptions((prev) => ({ ...prev, [model]: options }));
  }, [odooCallCtx, odooConfigured]);

  const ensureRelations = useCallback((names) => {
    if (!fields) return;
    names.forEach((name) => {
      const m = fields.get(name);
      if (!m || !m.relation) return;
      if (m.type !== 'many2one' && m.type !== 'many2many') return;
      if (relOptions[m.relation] !== undefined) return;
      loadRelation(m.relation);
    });
  }, [fields, relOptions, loadRelation]);

  // --- list --------------------------------------------------------------------
  const loadList = useCallback(async () => {
    if (!odooConfigured || !fields) return;
    const domain = [];
    const term = appliedQuery.trim();
    if (term) domain.push(['name', 'ilike', term]);
    setListStatus({ text: 'Loading companies…', cls: '' });
    const result = await odooCallCtx(MODEL, 'search_read', {
      domain,
      fields: LIST_COLUMNS.map((c) => c.field).filter((f) => fields.has(f)),
      order: 'sequence asc, name asc', limit: 200,
      context: includeArchived ? { active_test: false } : {},
    });
    if (!result.ok || !Array.isArray(result.data)) {
      setRows([]);
      setListStatus({ text: `✘ Could not load companies (${result.status}): ${odooError(result)}.`, cls: 'err' });
      return;
    }
    setRows(result.data);
    setListStatus({ text: `${result.data.length} compan${result.data.length === 1 ? 'y' : 'ies'}.`, cls: 'ok' });
  }, [odooCallCtx, odooConfigured, fields, appliedQuery, includeArchived]);

  useEffect(() => { loadList(); }, [loadList]);

  // --- form --------------------------------------------------------------------
  const openCreate = useCallback(async () => {
    if (!fields) return;
    setFormStatus({ text: 'Asking Odoo for the defaults of a new company…', cls: '' });
    const names = editable(ALL_FORM_FIELDS);
    const result = await odooCallCtx(MODEL, 'default_get', { fields_list: names });
    const defaults = result.ok && result.data && typeof result.data === 'object' ? result.data : {};
    const draft = {};
    names.forEach((n) => { draft[n] = normalizeIn(fields.get(n), defaults[n]); });
    if (!draft.name) draft.name = '';
    if (fields.has('active')) draft.active = true;
    setForm({ mode: 'create', id: null, draft, original: null });
    setFormStatus(result.ok ? { text: '', cls: '' } : { text: `Defaults could not be read (${result.status}) — check the required fields.`, cls: 'warn' });
    ensureRelations(names);
  }, [fields, editable, odooCallCtx, ensureRelations]);

  const openEdit = useCallback(async (id) => {
    if (!fields) return false;
    setFormStatus({ text: 'Loading…', cls: '' });
    const names = editable(ALL_FORM_FIELDS);
    const result = await odooCallCtx(MODEL, 'read', { ids: [Number(id)], fields: names });
    const record = result.ok && Array.isArray(result.data) ? result.data[0] : null;
    if (!record) {
      setFormStatus({ text: `✘ Could not load this company (${result.status}): ${odooError(result)}.`, cls: 'err' });
      return false;
    }
    const draft = {};
    names.forEach((n) => { draft[n] = normalizeIn(fields.get(n), record[n]); });
    setForm({ mode: 'edit', id: Number(id), draft, original: { ...draft } });
    setFormStatus({ text: '', cls: '' });
    ensureRelations(names);
    return true;
  }, [fields, editable, odooCallCtx, ensureRelations]);

  const setField = useCallback((name, value) => {
    setForm((prev) => (prev ? { ...prev, draft: { ...prev.draft, [name]: value } } : prev));
  }, []);

  const missingRequired = useMemo(() => {
    if (!form || !fields) return [];
    return editable(ALL_FORM_FIELDS).filter((n) => {
      const meta = fields.get(n);
      if (!meta?.required) return false;
      const v = form.draft[n];
      if (meta.type === 'boolean') return false;
      if (meta.type === 'many2many') return !v || v.length === 0;
      return v === '' || v === false || v === null || v === undefined;
    });
  }, [form, fields, editable]);

  const save = useCallback(async () => {
    if (!form || !fields) return;
    if (missingRequired.length > 0) {
      setFormStatus({ text: `✘ Odoo requires these first: ${missingRequired.map((n) => fields.get(n)?.string || n).join(', ')}.`, cls: 'err' });
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setFormStatus({ text: form.mode === 'create' ? 'Creating…' : 'Saving…', cls: '' });

    const payload = {};
    editable(ALL_FORM_FIELDS).forEach((n) => {
      const meta = fields.get(n);
      const value = form.draft[n];
      if (form.mode === 'edit' && sameValue(meta, value, form.original?.[n])) return;
      if (value === undefined) return;
      payload[n] = normalizeOut(meta, value);
    });

    if (form.mode === 'edit' && Object.keys(payload).length === 0) {
      savingRef.current = false; setSaving(false);
      setFormStatus({ text: 'Nothing changed.', cls: '' });
      return;
    }

    const result = form.mode === 'create'
      ? await odooCallCtx(MODEL, 'create', { vals_list: [payload] })
      : await odooCallCtx(MODEL, 'write', { ids: [form.id], vals: payload });

    savingRef.current = false;
    setSaving(false);
    if (!result.ok) {
      setFormStatus({ text: `✘ ${form.mode === 'create' ? 'Create' : 'Save'} failed (${result.status}): ${odooError(result)}. Nothing was changed in Odoo.`, cls: 'err' });
      return;
    }
    const newId = form.mode === 'create' ? firstCreatedId(result.data) : form.id;
    const okMessage = form.mode === 'create'
      ? `✔ Company created (id ${newId}). It has NO chart of accounts yet — install its fiscal localisation in Odoo before using it.`
      : '✔ Saved.';
    await loadList();
    if (form.mode === 'create' && newId) {
      const reopened = await openEdit(newId);
      setFormStatus({ text: reopened ? okMessage : `${okMessage} It could not be re-opened here — refresh the list. Do NOT press Create again.`, cls: reopened ? 'ok' : 'warn' });
    } else {
      setForm((prev) => (prev ? { ...prev, original: { ...prev.draft } } : prev));
      setFormStatus({ text: okMessage, cls: 'ok' });
    }
  }, [form, fields, missingRequired, editable, odooCallCtx, loadList, openEdit]);

  // --- readiness ---------------------------------------------------------------
  // One search_count per check, all in parallel, plus one search_read for the journal breakdown. All
  // read-only methods that were already allow-listed, so the panel needs no new permissions.
  const runReadiness = useCallback(async (companyId) => {
    setReadiness(null); setJournalMix(null);
    setReadyStatus({ text: 'Checking…', cls: '' });
    const ctx = { allowed_company_ids: [Number(companyId)] };
    const counts = await Promise.all(READINESS.map((c) => odooCallCtx(c.model, 'search_count', {
      domain: c.domain(Number(companyId)), context: ctx,
    })));
    const journals = await odooCallCtx('account.journal', 'search_read', {
      domain: [['company_id', '=', Number(companyId)]], fields: ['type'], limit: 200, context: ctx,
    });
    const result = READINESS.map((c, i) => {
      const r = counts[i];
      const count = r.ok && typeof r.data === 'number' ? r.data : null;
      return { ...c, count, error: r.ok ? null : odooError(r), ok: count !== null && count >= c.need };
    });
    setReadiness(result);
    if (journals.ok && Array.isArray(journals.data)) {
      const mix = {};
      journals.data.forEach((j) => { mix[j.type] = (mix[j.type] || 0) + 1; });
      setJournalMix(mix);
    } else {
      setJournalMix({});
    }
    const blockers = result.filter((c) => c.blocking && !c.ok);
    setReadyStatus(blockers.length === 0
      ? { text: '✔ This company has everything a Point of Sale needs.', cls: 'ok' }
      : { text: `✘ Not usable yet — ${blockers.length} blocking item${blockers.length === 1 ? '' : 's'}: ${blockers.map((b) => b.label).join(', ')}.`, cls: 'err' });
  }, [odooCallCtx]);

  // Load the records behind one check. fields_get first, then search_read over the INTERSECTION — the
  // same guard used everywhere else in this app, and the reason a column this instance doesn't have
  // silently disappears instead of 400-ing the whole call.
  //
  // No `order` is passed on purpose: several of these columns are unstored (account.account.code is
  // computed from code_store, because an account's code is per company now), and ordering on an unstored
  // field raises. Odoo's own default _order is already sensible for every one of these models.
  const loadCheckRows = useCallback(async (check, companyId) => {
    setCheckRows(null); setCheckCols([]);
    setCheckStatus({ text: `Loading ${check.label.toLowerCase()}…`, cls: '' });
    const context = { allowed_company_ids: [Number(companyId)] };

    let meta = modelFieldCache.current.get(check.model);
    if (!meta) {
      const fg = await odooCallCtx(check.model, 'fields_get', { attributes: ['string', 'type', 'selection'] });
      if (!fg.ok || !fg.data || typeof fg.data !== 'object') {
        setCheckStatus({ text: `✘ Could not read ${check.model}'s fields (${fg.status}): ${odooError(fg)}`, cls: 'err' });
        setCheckRows([]);
        return;
      }
      meta = new Map(Object.entries(fg.data));
      modelFieldCache.current.set(check.model, meta);
    }

    const cols = (check.listFields || ['name']).filter((f) => meta.has(f))
      .map((f) => ({ field: f, label: meta.get(f)?.string || f, meta: meta.get(f) }));
    const result = await odooCallCtx(check.model, 'search_read', {
      domain: check.domain(Number(companyId)),
      fields: cols.map((c) => c.field),
      limit: CHECK_ROW_LIMIT,
      context,
    });
    if (!result.ok || !Array.isArray(result.data)) {
      setCheckStatus({ text: `✘ Could not list ${check.model} (${result.status}): ${odooError(result)}`, cls: 'err' });
      setCheckRows([]);
      return;
    }
    setCheckCols(cols);
    setCheckRows(result.data);
    setCheckStatus({ text: '', cls: '' });
  }, [odooCallCtx]);

  const toggleCheck = useCallback((check, companyId) => {
    if (openCheck === check.id) { setOpenCheck(null); setCheckRows(null); return; }
    setOpenCheck(check.id);
    loadCheckRows(check, companyId);
  }, [openCheck, loadCheckRows]);

  const toggleReadiness = useCallback((id) => {
    setOpenCheck(null); setCheckRows(null);
    if (readyFor === id) { setReadyFor(null); setReadiness(null); setSubForm(null); return; }
    setReadyFor(id); setSubForm(null); setSubStatus({ text: '', cls: '' });
    runReadiness(id);
  }, [readyFor, runReadiness]);

  // `type` on account.journal is a required selection — read its real values rather than hardcoding a
  // list that a future version could change.
  const openSubForm = useCallback(async (kind, companyId) => {
    setSubStatus({ text: '', cls: '' });
    if (kind === 'journal' && !journalTypes) {
      const r = await odooCallCtx('account.journal', 'fields_get', { attributes: ['string', 'type', 'selection'] });
      setJournalTypes(r.ok && r.data?.type?.selection ? r.data.type.selection : [
        ['sale', 'Sales'], ['purchase', 'Purchase'], ['cash', 'Cash'], ['bank', 'Bank'], ['general', 'Miscellaneous'],
      ]);
    }
    setSubForm(kind === 'warehouse'
      ? { kind, companyId, draft: { name: '', code: '' } }
      : { kind, companyId, draft: { name: '', code: '', type: 'sale' } });
  }, [odooCallCtx, journalTypes]);

  // company_id is READONLY on both stock.warehouse and account.journal, so it cannot be sent in the
  // values — `default_company_id` in the context is what actually assigns the record, and
  // `allowed_company_ids` is what lets the record rules accept it.
  const createSub = useCallback(async () => {
    if (!subForm || subSaving.current) return;
    const { kind, companyId, draft } = subForm;
    if (!draft.name.trim() || !draft.code.trim()) {
      setSubStatus({ text: '✘ Both a name and a short code are required.', cls: 'err' });
      return;
    }
    subSaving.current = true;
    setSubStatus({ text: 'Creating…', cls: '' });
    const model = kind === 'warehouse' ? 'stock.warehouse' : 'account.journal';
    const context = { allowed_company_ids: [Number(companyId)], default_company_id: Number(companyId) };
    const vals = kind === 'warehouse'
      ? { name: draft.name.trim(), code: draft.code.trim() }
      : { name: draft.name.trim(), code: draft.code.trim(), type: draft.type };
    const result = await odooCallCtx(model, 'create', { vals_list: [vals], context });
    subSaving.current = false;
    if (!result.ok) {
      setSubStatus({ text: `✘ Create failed (${result.status}): ${odooError(result)}`, cls: 'err' });
      return;
    }
    setSubStatus({
      text: kind === 'warehouse'
        ? `✔ Warehouse created (id ${firstCreatedId(result.data)}). Odoo built its stock locations and operation types with it.`
        : `✔ Journal created (id ${firstCreatedId(result.data)}).`,
      cls: 'ok',
    });
    setSubForm(null);
    runReadiness(companyId);
  }, [subForm, odooCallCtx, runReadiness]);

  // --- render ------------------------------------------------------------------
  if (!odooConfigured) {
    return (
      <div className="card">
        <h2>Companies (Odoo)</h2>
        <p className="desc">
          The Odoo connection isn&rsquo;t configured yet. Open <strong>Connection settings</strong> at the
          top of the page, fill in the Odoo base URL and an API key, and press <em>Test connection</em>.
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Companies (Odoo)</h2>
      <p className="desc">
        Create and edit <code>res.company</code> records — the companies the POS Locations tab lets you
        pick between. This tab <strong>writes into Odoo</strong>. Nothing can be deleted; archiving
        (<em>Active</em> off) is Odoo&rsquo;s own way of retiring a company.
      </p>

      {probeStatus.text && <div className={`status-line ${probeStatus.cls}`}>{probeStatus.text}</div>}

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 240px' }}>
          <label>Search by name</label>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') setAppliedQuery(query); }}
            placeholder="type and press Enter"
          />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={() => setAppliedQuery(query)}>Search</button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <label className="checkbox-line">
            <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} />
            Include archived
          </label>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn secondary" onClick={loadList}>Refresh</button>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn" onClick={openCreate} disabled={!fields}>New company</button>
        </div>
      </div>

      {listStatus.text && <div className={`status-line ${listStatus.cls}`}>{listStatus.text}</div>}

      <table className="summary-table">
        <thead>
          <tr>
            {listColumns.map((c) => (
              <th key={c.field} style={{ width: c.width }}>{fields?.get(c.field)?.string || c.label}</th>
            ))}
            <th style={{ width: 80 }} />
          </tr>
        </thead>
        <tbody>
          {rows === null && <tr><td colSpan={listColumns.length + 1}>Loading…</td></tr>}
          {rows !== null && rows.length === 0 && <tr><td colSpan={listColumns.length + 1}>No company matches.</td></tr>}
          {(rows || []).map((r) => (
            <Fragment key={r.id}>
              <tr style={r.active === false ? { opacity: 0.65 } : undefined}>
                {listColumns.map((c) => (
                  <td key={c.field}>{formatCell(fields?.get(c.field), r[c.field])}</td>
                ))}
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn tiny secondary" onClick={() => openEdit(r.id)}>Open</button>
                  {' '}
                  <button className="btn tiny secondary" onClick={() => toggleReadiness(r.id)}>
                    {readyFor === r.id ? '▾ Readiness' : '▸ Readiness'}
                  </button>
                </td>
              </tr>
              {readyFor === r.id && (
                <tr>
                  <td colSpan={listColumns.length + 1}>
                    <div className="location-group" style={{ padding: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <strong>Is {r.name} ready to trade?</strong>
                        <button className="btn tiny secondary" onClick={() => runReadiness(r.id)}>Re-check</button>
                      </div>
                      {readyStatus.text && <div className={`status-line ${readyStatus.cls}`}>{readyStatus.text}</div>}

                      <table className="summary-table" style={{ marginTop: 8 }}>
                        <thead>
                          <tr>
                            <th style={{ width: 30 }} />
                            <th style={{ width: 190 }}>Needs</th>
                            <th style={{ width: 70, textAlign: 'right' }}>Found</th>
                            <th>Why it matters / how to get it</th>
                          </tr>
                        </thead>
                        <tbody>
                          {readiness === null && <tr><td colSpan={4}>Checking…</td></tr>}
                          {(readiness || []).map((c) => (
                            <Fragment key={c.id}>
                            <tr>
                              <td style={{ color: c.ok ? 'var(--ok, #2a7)' : (c.blocking ? 'var(--err, #c00)' : 'var(--warn, #b60)') }}>
                                {c.ok ? '✔' : (c.blocking ? '✘' : '○')}
                              </td>
                              <td>
                                {c.label}
                                {!c.blocking && <span className="hint"> (optional)</span>}
                              </td>
                              <td style={{ textAlign: 'right' }}>
                                {c.error || !c.count ? (c.error ? '—' : 0) : (
                                  <button
                                    className="btn tiny secondary"
                                    title={`List the ${c.count} ${c.label.toLowerCase()}`}
                                    onClick={() => toggleCheck(c, r.id)}
                                  >
                                    {openCheck === c.id ? '▾' : '▸'} {c.count}
                                  </button>
                                )}
                              </td>
                              <td>
                                {c.error
                                  ? <span style={{ color: 'var(--err, #c00)' }}>Could not check {c.model}: {c.error}</span>
                                  : c.ok
                                    ? <span className="hint">{c.count} found.</span>
                                    : <><span>{c.why}</span> <span className="hint">{c.fix}</span></>}
                                {c.id === 'journals' && journalMix && (
                                  <div className="hint">
                                    {JOURNAL_TYPES_WANTED.map((j) => (
                                      <span key={j.type} style={{ marginRight: 12, color: (journalMix[j.type] || 0) > 0 ? 'var(--ok, #2a7)' : 'var(--muted, #888)' }}>
                                        {j.label}: {journalMix[j.type] || 0}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                            {openCheck === c.id && (
                              <tr>
                                <td />
                                <td colSpan={3}>
                                  <div className="location-group" style={{ padding: 8, background: '#fff' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                      <strong>{c.label} — <code>{c.model}</code></strong>
                                      <span className="hint">
                                        {checkRows === null ? '' : `showing ${checkRows.length} of ${c.count}`}
                                        {checkRows !== null && c.count > checkRows.length ? ` (first ${CHECK_ROW_LIMIT})` : ''}
                                      </span>
                                    </div>
                                    {checkStatus.text && <div className={`status-line ${checkStatus.cls}`}>{checkStatus.text}</div>}
                                    {checkRows !== null && checkCols.length > 0 && (
                                      <table className="summary-table" style={{ marginTop: 6 }}>
                                        <thead>
                                          <tr>{checkCols.map((col) => <th key={col.field}>{col.label}</th>)}</tr>
                                        </thead>
                                        <tbody>
                                          {checkRows.length === 0 && <tr><td colSpan={checkCols.length}>None.</td></tr>}
                                          {checkRows.map((rec) => (
                                            <tr key={rec.id}>
                                              {checkCols.map((col) => (
                                                <td key={col.field}>{formatCell(col.meta, rec[col.field])}</td>
                                              ))}
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                            </Fragment>
                          ))}
                        </tbody>
                      </table>

                      <div className="btn-row" style={{ marginTop: 10 }}>
                        <button className="btn tiny" onClick={() => openSubForm('warehouse', r.id)}>Create a warehouse</button>
                        <button className="btn tiny" onClick={() => openSubForm('journal', r.id)}>Create a journal</button>
                        <span className="hint">
                          The only two gaps this app can fill itself. Everything else above is either
                          installed by the fiscal localisation or is a permission change.
                        </span>
                      </div>
                      {subStatus.text && <div className={`status-line ${subStatus.cls}`}>{subStatus.text}</div>}

                      {subForm && subForm.companyId === r.id && (
                        <div className="detail-panel" style={{ marginTop: 8 }}>
                          <strong>{subForm.kind === 'warehouse' ? 'New warehouse' : 'New journal'} for {r.name}</strong>
                          <div className="conn-grid" style={{ marginTop: 6 }}>
                            <div style={{ flex: '1 1 220px' }}>
                              <label>Name <span style={{ color: 'var(--err, #c00)' }}>*</span></label>
                              <input
                                type="text" value={subForm.draft.name}
                                placeholder={subForm.kind === 'warehouse' ? 'e.g. Zürich City' : 'e.g. Point of Sale Zürich City'}
                                onChange={(e) => setSubForm((prev) => ({ ...prev, draft: { ...prev.draft, name: e.target.value } }))}
                              />
                            </div>
                            <div style={{ flex: '0 1 160px' }}>
                              <label>{subForm.kind === 'warehouse' ? 'Short name' : 'Sequence prefix'} <span style={{ color: 'var(--err, #c00)' }}>*</span></label>
                              <input
                                type="text" value={subForm.draft.code}
                                placeholder={subForm.kind === 'warehouse' ? 'ZRH' : 'POSZ'}
                                onChange={(e) => setSubForm((prev) => ({ ...prev, draft: { ...prev.draft, code: e.target.value } }))}
                              />
                            </div>
                            {subForm.kind === 'journal' && (
                              <div style={{ flex: '0 1 200px' }}>
                                <label>Type <span style={{ color: 'var(--err, #c00)' }}>*</span></label>
                                <select
                                  value={subForm.draft.type}
                                  onChange={(e) => setSubForm((prev) => ({ ...prev, draft: { ...prev.draft, type: e.target.value } }))}
                                >
                                  {(journalTypes || []).map((t) => <option key={t[0]} value={t[0]}>{t[1]}</option>)}
                                </select>
                              </div>
                            )}
                          </div>
                          <p className="hint">
                            {subForm.kind === 'warehouse'
                              ? 'Odoo builds the stock locations and the operation types (including the PoS Orders one a Point of Sale needs) as part of creating the warehouse. The short name prefixes its operation references.'
                              : 'A cash journal cannot be shared between two Points of Sale — Odoo refuses to open two sessions on the same one. Give each till its own.'}
                            {' '}The company is set through the request context, because <code>company_id</code> is readonly on this model.
                          </p>
                          <div className="btn-row">
                            <button className="btn secondary" onClick={() => setSubForm(null)}>Cancel</button>
                            <button className="btn" onClick={createSub}>Create</button>
                          </div>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>

      {form && (
        <div className="detail-panel" style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>
              {form.mode === 'create' ? 'New company' : `Edit: ${form.draft.name || `#${form.id}`}`}
            </h3>
            <div className="btn-row">
              <button
                className="btn secondary"
                onClick={() => {
                  const all = SECTIONS.map((x) => x.id);
                  const expanding = openSections.size < all.length;
                  if (expanding) SECTIONS.forEach((x) => ensureRelations(sectionEntries(x).map((e) => e.name)));
                  setOpenSections(expanding ? new Set(all) : new Set());
                }}
              >
                {openSections.size < SECTIONS.length ? 'Expand all' : 'Collapse all'}
              </button>
              <button className="btn secondary" onClick={() => { setForm(null); setFormStatus({ text: '', cls: '' }); }}>Close</button>
              <button className="btn" onClick={save} disabled={saving}>
                {saving ? 'Saving…' : (form.mode === 'create' ? 'Create' : 'Save changes')}
              </button>
            </div>
          </div>

          {formStatus.text && <div className={`status-line ${formStatus.cls}`}>{formStatus.text}</div>}
          {missingRequired.length > 0 && (
            <div className="status-line warn">
              Still required by Odoo: {missingRequired.map((n) => fields?.get(n)?.string || n).join(', ')}.
            </div>
          )}

          {form.mode === 'create' && (
            <div className="location-group" style={{ marginTop: 8, background: '#fffdf5' }}>
              <strong>A company created here has no accounting yet.</strong>
              <p style={{ margin: '6px 0 0' }}>
                <code>res.company/create</code> makes the company and its partner and nothing more — no
                chart of accounts, no taxes, no journals. Until you install its fiscal localisation in
                Odoo (<em>Settings → Accounting → Fiscal Localization</em>) it cannot post an invoice,
                open a POS session, or be given a Point of Sale. That step runs a loader server-side and
                is not something a create/write proxy can trigger.
              </p>
              <p className="hint" style={{ marginBottom: 0 }}>
                The <em>Chart Template</em> field below records which template it should use — it does not
                install it.
              </p>
            </div>
          )}

          {SECTIONS.map((section) => {
            const entries = sectionEntries(section).filter((e) => fields?.has(e.name) && !AUTO_FIELDS.has(e.name));
            if (entries.length === 0) return null;
            const names = entries.map((e) => e.name);
            const shown = entries.filter((e) => !e.under || !!form.draft[e.under]);
            const open = openSections.has(section.id);
            return (
              <div key={section.id} className="location-group" style={{ marginTop: 10 }}>
                <button
                  className="btn secondary"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => {
                    if (!open) ensureRelations(names);
                    setOpenSections((prev) => {
                      const next = new Set(prev);
                      if (next.has(section.id)) next.delete(section.id);
                      else next.add(section.id);
                      return next;
                    });
                  }}
                >
                  <span className="chevron">{open ? '▾' : '▸'}</span> {section.title} <span className="hint">({entries.length})</span>
                </button>
                {open && (
                  <div style={{ padding: '8px 4px' }}>
                    {section.hint && <p className="hint">{section.hint}</p>}
                    <div className="conn-grid">
                      {shown.map((e) => {
                        const f = e.name;
                        const meta = fields.get(f);
                        const danger = DANGER_NOTES[f];
                        return (
                          <div key={f} style={{
                            flex: meta.type === 'many2many' || meta.type === 'text' || meta.type === 'html' ? '1 1 320px' : '1 1 220px',
                            marginLeft: e.under ? 18 : 0,
                            borderLeft: danger ? '3px solid var(--warn, #b60)' : (e.under ? '2px solid var(--border, #ddd)' : undefined),
                            paddingLeft: danger || e.under ? 10 : undefined,
                          }}>
                            <FieldInput
                              meta={meta}
                              name={f}
                              value={form.draft[f]}
                              disabled={isReadonly(meta) || saving}
                              onChange={(v) => setField(f, v)}
                              relOptions={relOptions}
                            />
                            {danger && <div className="hint" style={{ color: 'var(--warn, #b60)' }}>⚠ {danger}</div>}
                            {meta.help && <div className="hint">{meta.help}</div>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
