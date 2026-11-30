import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FieldInput from '../components/OdooFieldInput.jsx';
import {
  FIELDS_GET_ATTRS, RELATION_PAGE, isReadonly, editableFields as pickEditable, labelOf, formatCell,
  normalizeIn, normalizeOut, sameValue, fromInputDateTime, firstCreatedId, sectionEntries, fieldIndex,
} from '../lib/odooForm.js';

// POS Locations (Odoo) — added 2026-09-17, per explicit instruction ("create a new Tab at the end of my
// simulator. I should be able to manage (create, update) a POS location. So I want to select a current
// company and manage POS location inside it"), following a conversation about pricing one shared product
// differently per company and per POS location. Three scope choices confirmed before any code:
//
//   1. "POS location" = `pos.config`, Odoo's Point of Sale record — the till/lounge that carries the
//      default pricelist, the journals and the payment methods. NOT stock.warehouse (that is the stock
//      side of a lounge and is only referenced here, on the Inventory section).
//   2. Write access opened for `pos.config` AND the two pricelist models. See the backend note in
//      Program.cs — this is the FIRST tab in this app that can write into Odoo at all.
//   3. The FULL pos.config form, not a cut-down one.
//
// ── WHY THE FORM IS GENERATED RATHER THAN HAND-WRITTEN ──────────────────────────
//
// pos.config has 148 fields on this instance, and which ones exist depends on the installed apps: the
// restaurant fields arrive with pos_restaurant, the IoT fields with pos_iot, `l10n_de_create_tss_flag`
// only on a German company, and so on. Hand-writing 148 inputs would be both unreadable and wrong the
// moment an app is installed or removed. So SECTIONS below lists field NAMES in the order they should
// appear, and every input is rendered from what `fields_get` reports for that field — its label, its
// type, its selection values, whether it is required, whether it is readonly. A field this instance does
// not have simply does not render, which is also what keeps search_read/create from 400-ing: asking Odoo
// for one field it doesn't know fails the WHOLE call, exactly as on the Products and Customers tabs.
//
// ── THE MULTI-COMPANY PART, WHICH IS THE POINT OF THE TAB ───────────────────────
//
// `allowed_company_ids` in the CONTEXT is what actually scopes a call in a multi-company database — not
// the domain. Odoo's record rules read it, and the API user's own default company is what you get when
// it is absent. So every call on this page sends `context: { allowed_company_ids: [companyId] }`, and
// the domain leaf on company_id is there for the list to be readable, not to do the security work. Get
// this wrong and you create a POS config that belongs to the wrong company, or you read an empty list
// and conclude the company has no tills.
//
// A pos.config's `currency_id` is READONLY — it is derived from the journal/company, and a POS will not
// accept a pricelist in another currency. That is why the pricelist pickers below flag any pricelist
// whose currency differs from the company's: it is the single most common way a per-location pricelist
// setup silently produces wrong numbers.
//
// ── WHAT THIS PAGE DELIBERATELY CANNOT DO ──────────────────────────────────────
//
// No delete, anywhere. `unlink` is allow-listed on no model in the proxy and was not opened up here
// either. A pricelist can be archived (active = false), which is Odoo's own soft delete; a pricelist
// RULE has no `active` field, so removing one has to be done in Odoo itself. Said in the UI too, so the
// limitation is visible rather than a mystery.
//
// Pricelist rules are on this page rather than in a tab of their own because the zone model they serve
// is a POS-location concern: a pricelist is a price ZONE, and one zone is normally the default pricelist
// of several pos.configs. Creating the zone and assigning it are the same piece of work.

const POS_MODEL = 'pos.config';
const PRICELIST_MODEL = 'product.pricelist';
const PRICELIST_ITEM_MODEL = 'product.pricelist.item';
const COMPANY_MODEL = 'res.company';

// ── SECTION ORDER MIRRORS ODOO'S OWN POS SETTINGS PAGE ──────────────────────────
// Point of Sale → Mobile self-order & Kiosk → Payment → PoS Interface → Product & PoS categories →
// Accounting → Sales → Pricing → Bills & Receipts → Food Delivery → Payment Terminals (n/a) →
// Connected Devices → Preparation → Inventory. Same order, same grouping and the same parent/child
// nesting, so a setting is where someone who knows Odoo expects it to be.
//
// An entry is either a field name, or `{ f, under }` where `under` names the boolean that governs it —
// Odoo hides the Tip Product until Tips is on, the pricelist pickers until Flexible Pricelists is on,
// and so forth. A governed field is indented and disappears when its parent is off, exactly as there.
//
// Two sections have no counterpart on Odoo's page and are marked as such: "Identity" (name/company/
// currency — Odoo puts those in the shop selector at the top instead) and "Not in Odoo's settings page"
// (real pos.config fields that page simply doesn't surface). Fields Odoo shows that are NOT on
// pos.config — Default Sales Tax, the POS Receivable account, the Payment Terminals block, Barcode
// Nomenclature, Inventory Management — live on res.company or res.config.settings and are out of scope
// for a pos.config editor.
const SECTIONS = [
  {
    id: 'identity',
    title: 'Identity',
    openByDefault: true,
    hint: 'Not a section on Odoo\u2019s settings page \u2014 there, the shop is picked from the selector at the top. Currency is read-only: Odoo derives it, and a POS refuses a pricelist in any other one.',
    fields: ['name', 'active', 'currency_id'],
  },
  {
    id: 'pos',
    title: 'Point of Sale',
    openByDefault: true,
    fields: [
      'module_pos_restaurant',
      { f: 'floor_ids', under: 'module_pos_restaurant' },
      { f: 'iface_splitbill', under: 'module_pos_restaurant' },
      'use_presets',
      { f: 'default_preset_id', under: 'use_presets' },
      { f: 'available_preset_ids', under: 'use_presets' },
      'iface_printbill',
    ],
  },
  {
    id: 'selforder',
    title: 'Mobile self-order & Kiosk',
    fields: [
      'self_ordering_mode', 'self_ordering_service_mode', 'self_ordering_pay_after',
      'self_ordering_default_language_id', 'self_ordering_available_language_ids',
      'self_ordering_default_user_id', 'self_order_online_payment_method_id',
    ],
  },
  {
    id: 'payment',
    title: 'Payment',
    fields: [
      'payment_method_ids', 'auto_validate_terminal_payment',
      'cash_rounding',
      { f: 'rounding_method', under: 'cash_rounding' },
      { f: 'only_round_cash_method', under: 'cash_rounding' },
      'use_fast_payment',
      { f: 'fast_payment_method_ids', under: 'use_fast_payment' },
      'set_maximum_difference',
      { f: 'amount_authorized_diff', under: 'set_maximum_difference' },
      'iface_tipproduct',
      { f: 'tip_product_id', under: 'iface_tipproduct' },
      { f: 'set_tip_after_payment', under: 'iface_tipproduct' },
      'default_bill_ids', 'cash_control',
    ],
  },
  {
    id: 'interface',
    title: 'PoS Interface',
    fields: [
      'module_pos_hr',
      { f: 'advanced_employee_ids', under: 'module_pos_hr' },
      { f: 'basic_employee_ids', under: 'module_pos_hr' },
      { f: 'minimal_employee_ids', under: 'module_pos_hr' },
      'iface_big_scrollbars', 'show_product_images', 'show_category_images',
      'module_pos_appointment', 'iface_group_by_categ', 'default_screen',
      'group_pos_manager_id', 'group_pos_user_id',
    ],
  },
  {
    id: 'categories',
    title: 'Product & PoS categories',
    fields: [
      'limit_categories',
      { f: 'iface_available_categ_ids', under: 'limit_categories' },
      'is_margins_costs_accessible_to_every_user',
    ],
  },
  {
    id: 'accounting',
    title: 'Accounting',
    hint: 'Default Sales Tax and the POS Receivable account appear here in Odoo but live on the company, not on the POS, so they are not editable from this tab.',
    fields: [
      'order_edit_tracking',
      'tax_regime_selection',
      { f: 'default_fiscal_position_id', under: 'tax_regime_selection' },
      { f: 'fiscal_position_ids', under: 'tax_regime_selection' },
      'journal_id', 'invoice_journal_id', 'is_closing_entry_by_product', 'module_pos_avatax',
      'l10n_es_simplified_invoice_journal_id', 'l10n_de_create_tss_flag',
    ],
  },
  {
    id: 'sales',
    title: 'Sales',
    fields: ['crm_team_id', 'down_payment_product_id', 'settle_due_product_id', 'settle_invoice_product_id', 'deposit_product_id'],
  },
  {
    id: 'pricing',
    title: 'Pricing',
    openByDefault: true,
    hint: 'The default pricelist is what this location rings at. Available pricelists are what the cashier may switch to mid-order \u2014 leave it to the default alone if the location price must be non-negotiable.',
    fields: [
      'use_pricelist',
      { f: 'pricelist_id', under: 'use_pricelist' },
      { f: 'available_pricelist_ids', under: 'use_pricelist' },
      'restrict_price_control', 'iface_tax_included', 'manual_discount',
      'module_pos_discount',
      { f: 'iface_discount', under: 'module_pos_discount' },
      { f: 'discount_pc', under: 'iface_discount' },
      { f: 'discount_product_id', under: 'iface_discount' },
    ],
  },
  {
    id: 'receipts',
    title: 'Bills & Receipts',
    fields: [
      'is_header_or_footer',
      { f: 'receipt_header', under: 'is_header_or_footer' },
      { f: 'receipt_footer', under: 'is_header_or_footer' },
      'iface_print_auto',
      { f: 'iface_print_skip_screen', under: 'iface_print_auto' },
      'module_pos_sms',
      { f: 'sms_receipt_template_id', under: 'module_pos_sms' },
      'basic_receipt',
    ],
  },
  {
    id: 'fooddelivery',
    title: 'Food Delivery Connector',
    fields: ['module_pos_urban_piper'],
  },
  {
    id: 'devices',
    title: 'Connected Devices',
    fields: [
      'other_devices',
      { f: 'epson_printer_ip', under: 'other_devices' },
      { f: 'iface_cashdrawer', under: 'other_devices' },
      'is_posbox',
      { f: 'proxy_ip', under: 'is_posbox' },
      'has_paper',
    ],
  },
  {
    id: 'preparation',
    title: 'Preparation',
    fields: [
      'is_order_printer',
      { f: 'printer_ids', under: 'is_order_printer' },
      'note_ids',
    ],
  },
  {
    id: 'inventory',
    title: 'Inventory',
    hint: 'Stock moves between locations happen at cost, not at the pricelist price \u2014 a price spread between two lounges does not distort valuation. Barcode Nomenclature and Inventory Management sit on the company, not the POS.',
    fields: [
      'picking_type_id', 'warehouse_id',
      'ship_later',
      { f: 'route_id', under: 'ship_later' },
      { f: 'picking_policy', under: 'ship_later' },
      'fallback_nomenclature_id',
    ],
  },
  {
    id: 'notinodoo',
    title: 'Not in Odoo\u2019s settings page',
    hint: 'Real pos.config fields that Odoo\u2019s own settings screen does not surface.',
    fields: ['trusted_config_ids'],
  },
];

const ALL_FORM_FIELDS = Array.from(new Set(SECTIONS.flatMap((s) => sectionEntries(s).map((e) => e.name))));

// Which section each field lives in, and which boolean governs it — needed to decide whether a
// copy-flagged field is actually on screen before pointing at it.
const { parent: FIELD_PARENT, inSection: FIELD_SECTION } = fieldIndex(SECTIONS);

// ── COPYING A POS ───────────────────────────────────────────────────────────────
// Duplicating a pos.config is the quick way to stand up a new lounge, and equally the quick way to
// create a broken one: several of its fields are only correct for the POS they were written for, and
// Odoo accepts the copy without complaint. These are the ones that matter, with the reason shown in the
// form rather than left to be discovered mid-session.
//
//   must   — keeping the source's value gives a POS that is wrong, or that fights with its source
//   review — usually wrong for a new location, but legitimately shareable in some setups
//
// Deliberately NOT flagged, because sharing them is normal and correct: the tax display, the fiscal
// positions, the product/category restrictions, every interface and receipt toggle, the employee lists.
// Copying those is the entire point of duplicating.
const COPY_FLAGS = {
  name: { level: 'must', why: 'Two Points of Sale sharing a name are indistinguishable in every session list, receipt and report.' },
  picking_type_id: { level: 'must', why: 'Odoo gives each POS its own operation type. Sharing one merges both tills\u2019 stock moves, and their reference sequence, into a single picking type.' },
  payment_method_ids: { level: 'must', why: 'A CASH method is bound to one cash journal, and Odoo refuses to open two sessions on the same cash journal at once \u2014 so the two tills could never trade on the same day. Give the new POS its own cash method; card and terminal methods are usually shareable.' },
  floor_ids: { level: 'must', why: 'Floors carry the tables. Two tills pointed at the same floors show \u2014 and can seat \u2014 the same tables.' },
  journal_id: { level: 'review', why: 'This is where the till\u2019s closing entries post. Sharing it means the two Points of Sale can no longer be reconciled apart.' },
  warehouse_id: { level: 'review', why: 'A new location normally draws its stock from its own warehouse.' },
  pricelist_id: { level: 'review', why: 'The whole point of a per-location price is that it differs \u2014 check this is the right zone for the new location.' },
  available_pricelist_ids: { level: 'review', why: 'Same as the default pricelist: the zone list should match the new location.' },
  epson_printer_ip: { level: 'review', why: 'A printer address copied from another location points at that location\u2019s printer.' },
  proxy_ip: { level: 'review', why: 'Same for the IoT Box address.' },
  crm_team_id: { level: 'review', why: 'Sales from the new location may belong to a different team.' },
  invoice_journal_id: { level: 'review', why: 'Usually shared company-wide, but worth confirming.' },
};

// The list view. Kept short on purpose — the form is where the detail lives.
const LIST_COLUMNS = [
  { field: 'name', label: 'Point of Sale', width: 200 },
  { field: 'pricelist_id', label: 'Default pricelist', width: 190 },
  { field: 'available_pricelist_ids', label: 'Available', width: 80, align: 'right' },
  { field: 'warehouse_id', label: 'Warehouse', width: 150 },
  { field: 'picking_type_id', label: 'Operation type', width: 160 },
  { field: 'module_pos_restaurant', label: 'Restaurant', width: 90 },
  { field: 'self_ordering_mode', label: 'Self-order', width: 110 },
  { field: 'current_session_state', label: 'Session', width: 110 },
  { field: 'active', label: 'Active', width: 70 },
];

const PRICELIST_FORM_FIELDS = ['name', 'active', 'sequence', 'currency_id', 'company_id', 'code', 'selectable', 'country_group_ids'];

// Rule fields. `base`/`base_pricelist_id` and the formula numbers only matter for compute_price =
// 'formula', and the product/category picker depends on applied_on — both handled by visibleRuleFields().
const RULE_FORM_FIELDS = [
  'applied_on', 'categ_id', 'product_tmpl_id', 'product_id',
  'min_quantity', 'date_start', 'date_end',
  'compute_price', 'fixed_price', 'percent_price',
  'base', 'base_pricelist_id', 'price_discount', 'price_markup', 'price_surcharge', 'price_round',
  'price_min_margin', 'price_max_margin',
];

// What a rule applies to, in words. NOT built with labelOf(): that returns the string '—' for an empty
// many2one, which is truthy, so a `a || b || c` chain of labelOf calls never reaches its fallbacks.
function ruleTarget(rule) {
  if (Array.isArray(rule.product_id)) return rule.product_id[1];
  if (Array.isArray(rule.product_tmpl_id)) return rule.product_tmpl_id[1];
  if (Array.isArray(rule.categ_id)) return `Category: ${rule.categ_id[1]}`;
  if (rule.applied_on === '3_global') return 'All products';
  return rule.applied_on || '—';
}

export default function OdooPosConfigsManagerPage({ odooCallCtx, odooConfigured }) {
  const [companies, setCompanies] = useState(null);
  const [companyId, setCompanyId] = useState('');
  const [companyStatus, setCompanyStatus] = useState({ text: '', cls: '' });

  const [tab, setTab] = useState('configs');

  const [posFields, setPosFields] = useState(null);
  const [plFields, setPlFields] = useState(null);
  const [ruleFields, setRuleFields] = useState(null);
  const [probeStatus, setProbeStatus] = useState({ text: '', cls: '' });

  const [rows, setRows] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  const [includeArchived, setIncludeArchived] = useState(false);
  // Typed vs applied, so the list is not re-fetched on every keystroke — one search_read per keypress
  // is a real round trip to a live ERP, not a local filter.
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');

  const [form, setForm] = useState(null); // {mode, id, draft, original}
  const [formStatus, setFormStatus] = useState({ text: '', cls: '' });
  const [saving, setSaving] = useState(false);
  // State drives the disabled buttons; the refs are what actually make the guard atomic — React state is
  // not updated synchronously, so two clicks dispatched before the next commit would both read `false`.
  const [savingPl, setSavingPl] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const savingPlRef = useRef(false);
  const savingRuleRef = useRef(false);
  const [openSections, setOpenSections] = useState(() => new Set(SECTIONS.filter((s) => s.openByDefault).map((s) => s.id)));

  const [pricelists, setPricelists] = useState(null);
  const [plStatus, setPlStatus] = useState({ text: '', cls: '' });
  const [plForm, setPlForm] = useState(null);
  const [plFormStatus, setPlFormStatus] = useState({ text: '', cls: '' });
  const [expandedPl, setExpandedPl] = useState(null);
  const [plRules, setPlRules] = useState(null);
  const [ruleForm, setRuleForm] = useState(null);
  const [ruleFormStatus, setRuleFormStatus] = useState({ text: '', cls: '' });

  const [relOptions, setRelOptions] = useState({});
  const relPending = useRef(new Set());
  // Mirrors companyId for in-flight calls to compare against — a plain closure over companyId would be
  // the value at call time, which is exactly the stale one.
  const companyIdRef = useRef('');
  useEffect(() => { companyIdRef.current = companyId; }, [companyId]);

  const company = useMemo(
    () => (companies || []).find((c) => String(c.id) === String(companyId)) || null,
    [companies, companyId]
  );

  // The list only shows columns this instance actually has, so the header, the cells and the colSpan of
  // the empty/loading row all have to agree on one list.
  const listColumns = useMemo(
    () => LIST_COLUMNS.filter((c) => !posFields || posFields.has(c.field)),
    [posFields]
  );

  // `allowed_company_ids` is the load-bearing part — see the header comment.
  const ctx = useCallback((extra) => {
    const base = {};
    if (companyId) base.allowed_company_ids = [Number(companyId)];
    return { ...base, ...(extra || {}) };
  }, [companyId]);

  // --- Companies ---------------------------------------------------------------
  useEffect(() => {
    if (!odooConfigured) { setCompanies(null); setCompanyId(''); return; }
    let cancelled = false;
    (async () => {
      setCompanyStatus({ text: 'Loading companies…', cls: '' });
      const result = await odooCallCtx(COMPANY_MODEL, 'search_read', {
        domain: [], fields: ['name', 'currency_id', 'parent_id', 'country_id'], order: 'name asc', limit: 200,
      });
      if (cancelled) return;
      if (!result.ok || !Array.isArray(result.data)) {
        setCompanies([]);
        setCompanyStatus({
          text: result.status === 403
            ? '✘ 403 — this API key\'s user cannot read res.company. Grant it in Odoo, or use a key from a user who has it.'
            : `✘ Could not load companies (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}. See Activity log.`,
          cls: 'err',
        });
        return;
      }
      setCompanies(result.data);
      setCompanyStatus({ text: '', cls: '' });
      setCompanyId((prev) => (prev ? prev : (result.data[0] ? String(result.data[0].id) : '')));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // --- Field metadata for the three models --------------------------------------
  useEffect(() => {
    if (!odooConfigured) { setPosFields(null); setPlFields(null); setRuleFields(null); return; }
    let cancelled = false;
    (async () => {
      setProbeStatus({ text: 'Reading field definitions…', cls: '' });
      const [pos, pl, rule] = await Promise.all([
        odooCallCtx(POS_MODEL, 'fields_get', { attributes: FIELDS_GET_ATTRS }),
        odooCallCtx(PRICELIST_MODEL, 'fields_get', { attributes: FIELDS_GET_ATTRS }),
        odooCallCtx(PRICELIST_ITEM_MODEL, 'fields_get', { attributes: FIELDS_GET_ATTRS }),
      ]);
      if (cancelled) return;
      const toMap = (r) => (r.ok && r.data && typeof r.data === 'object' ? new Map(Object.entries(r.data)) : null);
      const posMap = toMap(pos); const plMap = toMap(pl); const ruleMap = toMap(rule);
      setPosFields(posMap);
      setPlFields(plMap);
      setRuleFields(ruleMap);
      if (!pos.ok) {
        setProbeStatus({
          text: pos.status === 403
            ? '✘ 403 — this API key\'s user has no access to pos.config. Grant Point of Sale rights in Odoo, or use a key from a user who has them.'
            : `✘ Could not read the pos.config field list (${pos.status}): ${pos.data?.message || pos.statusText || 'unknown error'}. See Activity log.`,
          cls: 'err',
        });
      } else if (!plMap || !ruleMap) {
        // Without this the Pricelists tab would sit on "Loading…" forever with no explanation: both
        // loaders return early when their field map is null.
        setProbeStatus({
          text: `⚠ pos.config read fine, but the pricelist field lists did not (${!plMap ? `product.pricelist ${pl.status}` : ''}${!plMap && !ruleMap ? ', ' : ''}${!ruleMap ? `product.pricelist.item ${rule.status}` : ''}). The Pricelists tab will stay empty. See Activity log.`,
          cls: 'warn',
        });
      } else {
        setProbeStatus({ text: '', cls: '' });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [odooConfigured]);

  // Relation option lists are cached per company, so switching company must drop them: a journal or a
  // warehouse from company A is not selectable on a config in company B.
  useEffect(() => {
    setRelOptions({});
    relPending.current = new Set();
    setForm(null); setPlForm(null); setRuleForm(null); setExpandedPl(null); setPlRules(null);
  }, [companyId]);

  const loadRelation = useCallback(async (model, { force } = {}) => {
    if (!model || !odooConfigured) return;
    if (relPending.current.has(model) && !force) return;
    relPending.current.add(model);
    setRelOptions((prev) => ({ ...prev, [model]: Array.isArray(prev[model]) && !force ? prev[model] : 'loading' }));
    // name_search rather than search_read: it returns [id, display_name] pairs for ANY model without
    // needing to know which field holds the label (res.groups, ir.sequence and account.journal all
    // differ), and it is already in the proxy's read-only allow-list.
    //
    // The parameter is `domain`, NOT `args`. Odoo renamed it in 18.0 (this instance's own method
    // catalogue: `name_search(name='', domain=None, operator='ilike', limit=100)`), and because JSON-2
    // passes body keys as NAMED kwargs, sending `args` raises TypeError server-side — which would come
    // back as a failed call and render every picker on this page as a silently empty dropdown.
    const token = companyId;
    const result = await odooCallCtx(model, 'name_search', {
      name: '', domain: [], operator: 'ilike', limit: RELATION_PAGE, context: ctx(),
    });
    // The company may have been switched while this was in flight; company A's journals must not land
    // in company B's picker.
    if (token !== companyIdRef.current) return;
    if (!result.ok) {
      relPending.current.delete(model);
      setRelOptions((prev) => ({ ...prev, [model]: { error: result.data?.message || result.statusText || `HTTP ${result.status}` } }));
      return;
    }
    const options = Array.isArray(result.data) ? result.data.map((pair) => ({ id: pair[0], label: pair[1] })) : [];
    setRelOptions((prev) => ({ ...prev, [model]: options }));
  }, [odooCallCtx, odooConfigured, ctx, companyId]);

  const ensureRelations = useCallback((fieldNames, meta) => {
    if (!meta) return;
    fieldNames.forEach((name) => {
      const m = meta.get(name);
      if (!m || !m.relation) return;
      if (m.type !== 'many2one' && m.type !== 'many2many') return;
      if (relOptions[m.relation] !== undefined) return;
      loadRelation(m.relation);
    });
  }, [relOptions, loadRelation]);

  // --- POS config list ----------------------------------------------------------
  const loadConfigs = useCallback(async () => {
    if (!odooConfigured || !posFields || !companyId) return;
    const domain = [['company_id', '=', Number(companyId)]];
    const term = appliedQuery.trim();
    if (term) domain.push(['name', 'ilike', term]);
    const fields = LIST_COLUMNS.map((c) => c.field).filter((f) => posFields.has(f));
    setListStatus({ text: 'Loading POS configurations…', cls: '' });
    const token = companyId;
    const result = await odooCallCtx(POS_MODEL, 'search_read', {
      domain, fields, order: 'name asc', limit: 200,
      context: ctx(includeArchived ? { active_test: false } : {}),
    });
    // Switching company mid-flight must not paint company A's tills under company B's name.
    if (token !== companyIdRef.current) return;
    if (!result.ok || !Array.isArray(result.data)) {
      setRows([]);
      setListStatus({ text: `✘ Could not load POS configurations (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}. See Activity log.`, cls: 'err' });
      return;
    }
    setRows(result.data);
    // Deliberately no company NAME here: putting `company` in the deps below would change this
    // callback's identity the moment the company list resolves, and fire a second identical search_read.
    setListStatus({ text: `${result.data.length} POS configuration${result.data.length === 1 ? '' : 's'} in this company.`, cls: 'ok' });
  }, [odooCallCtx, odooConfigured, posFields, companyId, appliedQuery, includeArchived, ctx]);

  useEffect(() => { loadConfigs(); }, [loadConfigs]);

  // --- Pricelists ---------------------------------------------------------------
  const loadPricelists = useCallback(async () => {
    if (!odooConfigured || !plFields || !companyId) return;
    // Shared pricelists (company_id = false) are usable by every company, so they belong in this list
    // too — flagged, because a shared one edited here changes prices for every company at once.
    const domain = ['|', ['company_id', '=', Number(companyId)], ['company_id', '=', false]];
    setPlStatus({ text: 'Loading pricelists…', cls: '' });
    const token = companyId;
    const result = await odooCallCtx(PRICELIST_MODEL, 'search_read', {
      domain,
      fields: ['name', 'active', 'sequence', 'currency_id', 'company_id', 'code', 'selectable'].filter((f) => plFields.has(f)),
      order: 'sequence asc, name asc', limit: 300,
      context: ctx({ active_test: false }),
    });
    if (token !== companyIdRef.current) return;
    if (!result.ok || !Array.isArray(result.data)) {
      setPricelists([]);
      setPlStatus({ text: `✘ Could not load pricelists (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}.`, cls: 'err' });
      return;
    }
    setPricelists(result.data);
    setPlStatus({ text: '', cls: '' });
  }, [odooCallCtx, odooConfigured, plFields, companyId, ctx]);

  useEffect(() => { loadPricelists(); }, [loadPricelists]);

  const pricelistById = useMemo(() => {
    const map = new Map();
    (pricelists || []).forEach((p) => map.set(p.id, p));
    return map;
  }, [pricelists]);

  // The currency guard: a POS only accepts a pricelist in its own company's currency.
  const companyCurrencyId = company && Array.isArray(company.currency_id) ? company.currency_id[0] : null;
  const currencyMismatch = useCallback((pricelistId) => {
    if (!companyCurrencyId || !pricelistId) return false;
    const pl = pricelistById.get(Number(pricelistId));
    if (!pl || !Array.isArray(pl.currency_id)) return false;
    return pl.currency_id[0] !== companyCurrencyId;
  }, [companyCurrencyId, pricelistById]);

  // Handed to every FieldInput: the ONE relation whose options this page has an opinion about.
  const pricelistWarning = useCallback((meta, id) => (
    meta.relation === PRICELIST_MODEL && currencyMismatch(id)
      ? `not in ${company?.name || 'this company'}\u2019s currency — a POS will refuse it`
      : null
  ), [currencyMismatch, company]);

  // --- Opening the pos.config form ---------------------------------------------
  const editableFields = useCallback((meta, names) => pickEditable(meta, names), []);

  const openCreate = useCallback(async () => {
    if (!posFields || !companyId) return;
    setFormStatus({ text: 'Asking Odoo for the defaults of a new Point of Sale…', cls: '' });
    const names = editableFields(posFields, ALL_FORM_FIELDS);
    // default_get is read-only and already allow-listed. Starting from it rather than from an empty
    // object is what makes the created record valid: it supplies the journals, the operation type, the
    // tax display and the self-order selections that pos.config requires.
    const result = await odooCallCtx(POS_MODEL, 'default_get', {
      fields_list: names,
      context: ctx({ default_company_id: Number(companyId) }),
    });
    const defaults = result.ok && result.data && typeof result.data === 'object' ? result.data : {};
    const draft = {};
    names.forEach((n) => { draft[n] = normalizeIn(posFields.get(n), defaults[n]); });
    if (posFields.has('company_id')) draft.company_id = Number(companyId);
    if (!draft.name) draft.name = '';
    setForm({ mode: 'create', id: null, draft, original: null });
    setFormStatus(result.ok ? { text: '', cls: '' } : { text: `Defaults could not be read (${result.status}) — the form starts empty, so check the required fields.`, cls: 'warn' });
    ensureRelations(names, posFields);
  }, [posFields, companyId, odooCallCtx, ctx, editableFields, ensureRelations]);

  const openEdit = useCallback(async (id) => {
    if (!posFields) return false;
    setFormStatus({ text: 'Loading…', cls: '' });
    const names = editableFields(posFields, ALL_FORM_FIELDS);
    const readFields = Array.from(new Set([...names, 'currency_id', 'company_id']))
      .filter((n) => posFields.has(n));
    const result = await odooCallCtx(POS_MODEL, 'read', { ids: [Number(id)], fields: readFields, context: ctx() });
    const record = result.ok && Array.isArray(result.data) ? result.data[0] : null;
    if (!record) {
      setFormStatus({ text: `✘ Could not load this POS configuration (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}.`, cls: 'err' });
      return false;
    }
    const draft = {};
    names.forEach((n) => { draft[n] = normalizeIn(posFields.get(n), record[n]); });
    setForm({ mode: 'edit', id: Number(id), draft, original: { ...draft }, record });
    setFormStatus({ text: '', cls: '' });
    ensureRelations(names, posFields);
    return true;
  }, [posFields, odooCallCtx, ctx, editableFields, ensureRelations]);

  // Copy an existing POS into a NEW one. Everything is carried over; `copyBaseline` remembers what came
  // from the source so the form can tell, field by field, what has actually been changed since.
  const openDuplicate = useCallback(async (id, sourceName) => {
    if (!posFields) return;
    setFormStatus({ text: `Copying ${sourceName || `#${id}`}\u2026`, cls: '' });
    const names = editableFields(posFields, ALL_FORM_FIELDS);
    const result = await odooCallCtx(POS_MODEL, 'read', { ids: [Number(id)], fields: names.filter((n) => posFields.has(n)), context: ctx() });
    const record = result.ok && Array.isArray(result.data) ? result.data[0] : null;
    if (!record) {
      setFormStatus({ text: `\u2718 Could not read the POS to copy (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}.`, cls: 'err' });
      return;
    }
    const draft = {};
    names.forEach((n) => { draft[n] = normalizeIn(posFields.get(n), record[n]); });
    const baseline = { ...draft };
    if (posFields.has('name')) draft.name = `${record.name || 'Point of Sale'} (copy)`;
    if (posFields.has('active')) draft.active = true;
    if (posFields.has('company_id')) draft.company_id = Number(companyId);
    setForm({
      mode: 'create', id: null, draft, original: null,
      copiedFrom: { id: Number(id), name: record.name || `#${id}` },
      copyBaseline: baseline,
    });
    setFormStatus({ text: '', cls: '' });
    // Open every section that holds something needing attention, so nothing flagged is behind a
    // collapsed header.
    const sections = new Set(SECTIONS.filter((x) => x.openByDefault).map((x) => x.id));
    Object.keys(COPY_FLAGS).forEach((f) => { if (posFields.has(f) && FIELD_SECTION[f]) sections.add(FIELD_SECTION[f]); });
    setOpenSections(sections);
    SECTIONS.filter((x) => sections.has(x.id)).forEach((x) => ensureRelations(sectionEntries(x).map((e) => e.name), posFields));
  }, [posFields, editableFields, odooCallCtx, ctx, companyId, ensureRelations]);

  const setField = useCallback((name, value) => {
    setForm((prev) => (prev ? { ...prev, draft: { ...prev.draft, [name]: value } } : prev));
  }, []);

  // What is still identical to the POS this one was copied from. A field hidden behind an off parent
  // toggle is not counted: it is not on screen and, being off, does not apply.
  const copyIssues = useMemo(() => {
    if (!form?.copiedFrom || !posFields) return [];
    return Object.entries(COPY_FLAGS)
      .filter(([f]) => posFields.has(f))
      .filter(([f]) => !FIELD_PARENT[f] || !!form.draft[FIELD_PARENT[f]])
      .map(([f, flag]) => ({
        field: f,
        level: flag.level,
        why: flag.why,
        label: posFields.get(f)?.string || f,
        resolved: !sameValue(posFields.get(f), form.draft[f], form.copyBaseline?.[f]),
      }));
  }, [form, posFields]);

  const unresolvedMust = copyIssues.filter((i) => i.level === 'must' && !i.resolved);
  const unresolvedReview = copyIssues.filter((i) => i.level === 'review' && !i.resolved);

  const missingRequired = useMemo(() => {
    if (!form || !posFields) return [];
    return editableFields(posFields, ALL_FORM_FIELDS).filter((n) => {
      const meta = posFields.get(n);
      if (!meta?.required) return false;
      const v = form.draft[n];
      if (meta.type === 'boolean') return false;
      if (meta.type === 'many2many') return !v || v.length === 0;
      return v === '' || v === false || v === null || v === undefined;
    });
  }, [form, posFields, editableFields]);

  const saveConfig = useCallback(async () => {
    if (!form || !posFields) return;
    if (form.copiedFrom && form.draft.name && form.draft.name === form.copiedFrom.name) {
      setFormStatus({ text: `\u2718 This copy still has the source\u2019s exact name (\u201c${form.copiedFrom.name}\u201d). Two Points of Sale with the same name cannot be told apart anywhere in Odoo \u2014 give it its own.`, cls: 'err' });
      return;
    }
    if (missingRequired.length > 0) {
      setFormStatus({ text: `✘ Odoo requires these before it will accept the record: ${missingRequired.map((n) => posFields.get(n)?.string || n).join(', ')}.`, cls: 'err' });
      return;
    }
    setSaving(true);
    setFormStatus({ text: form.mode === 'create' ? 'Creating…' : 'Saving…', cls: '' });

    const names = editableFields(posFields, ALL_FORM_FIELDS);
    const payload = {};
    names.forEach((n) => {
      const meta = posFields.get(n);
      const value = form.draft[n];
      if (form.mode === 'edit' && sameValue(meta, value, form.original?.[n])) return; // only what changed
      if (value === undefined) return;
      payload[n] = normalizeOut(meta, value);
    });

    if (form.mode === 'edit' && Object.keys(payload).length === 0) {
      setSaving(false);
      setFormStatus({ text: 'Nothing changed.', cls: '' });
      return;
    }
    if (form.mode === 'create' && posFields.has('company_id')) payload.company_id = Number(companyId);

    const result = form.mode === 'create'
      ? await odooCallCtx(POS_MODEL, 'create', { vals_list: [payload], context: ctx() })
      : await odooCallCtx(POS_MODEL, 'write', { ids: [form.id], vals: payload, context: ctx() });

    setSaving(false);
    if (!result.ok) {
      setFormStatus({ text: `✘ ${form.mode === 'create' ? 'Create' : 'Save'} failed (${result.status}): ${result.data?.message || result.data?.error || result.statusText || 'unknown error'}. Nothing was changed in Odoo. See Activity log for the exact request.`, cls: 'err' });
      return;
    }
    const newId = form.mode === 'create' ? firstCreatedId(result.data) : form.id;
    const okMessage = form.mode === 'create' ? `✔ Created (id ${newId}).` : '✔ Saved.';
    await loadConfigs();
    if (form.mode === 'create' && newId) {
      // openEdit sets its own 'Loading…' then clears it, so the confirmation is re-applied after it,
      // otherwise the new id flashes past and the user never sees it.
      const reopened = await openEdit(newId);
      if (reopened) setFormStatus({ text: okMessage, cls: 'ok' });
      else setFormStatus({ text: `${okMessage} It could not be re-opened for editing, though — refresh the list and open it from there. Do NOT press Create again, the record exists.`, cls: 'warn' });
    } else {
      setForm((prev) => (prev ? { ...prev, original: { ...prev.draft } } : prev));
      setFormStatus({ text: okMessage, cls: 'ok' });
    }
  }, [form, posFields, missingRequired, editableFields, companyId, odooCallCtx, ctx, loadConfigs, openEdit]);

  // --- Pricelist form -----------------------------------------------------------
  const openPricelistForm = useCallback(async (id) => {
    if (!plFields) return;
    const names = editableFields(plFields, PRICELIST_FORM_FIELDS);
    if (id === null) {
      const draft = {};
      names.forEach((n) => { draft[n] = normalizeIn(plFields.get(n), undefined); });
      draft.name = '';
      draft.active = true;
      draft.sequence = 16;
      draft.company_id = Number(companyId);
      if (companyCurrencyId) draft.currency_id = companyCurrencyId;
      setPlForm({ mode: 'create', id: null, draft, original: null });
    } else {
      const result = await odooCallCtx(PRICELIST_MODEL, 'read', { ids: [Number(id)], fields: names, context: ctx({ active_test: false }) });
      const record = result.ok && Array.isArray(result.data) ? result.data[0] : null;
      if (!record) { setPlFormStatus({ text: `✘ Could not load pricelist ${id}.`, cls: 'err' }); return; }
      const draft = {};
      names.forEach((n) => { draft[n] = normalizeIn(plFields.get(n), record[n]); });
      setPlForm({ mode: 'edit', id: Number(id), draft, original: { ...draft } });
    }
    setPlFormStatus({ text: '', cls: '' });
    ensureRelations(names, plFields);
  }, [plFields, editableFields, companyId, companyCurrencyId, odooCallCtx, ctx, ensureRelations]);

  const savePricelist = useCallback(async () => {
    if (!plForm || !plFields) return;
    if (!plForm.draft.name) { setPlFormStatus({ text: '✘ A pricelist needs a name.', cls: 'err' }); return; }
    if (!plForm.draft.currency_id) { setPlFormStatus({ text: '✘ A pricelist needs a currency — it is what gives every rule\'s price its meaning.', cls: 'err' }); return; }
    setPlFormStatus({ text: plForm.mode === 'create' ? 'Creating…' : 'Saving…', cls: '' });
    const names = editableFields(plFields, PRICELIST_FORM_FIELDS);
    const payload = {};
    names.forEach((n) => {
      const meta = plFields.get(n);
      const value = plForm.draft[n];
      if (plForm.mode === 'edit' && sameValue(meta, value, plForm.original?.[n])) return;
      if (value === undefined) return;
      payload[n] = normalizeOut(meta, value);
    });
    if (plForm.mode === 'edit' && Object.keys(payload).length === 0) { setPlFormStatus({ text: 'Nothing changed.', cls: '' }); return; }
    if (savingPlRef.current) return; // a second click while the first create is in flight would make two pricelists
    savingPlRef.current = true;
    setSavingPl(true);
    const result = plForm.mode === 'create'
      ? await odooCallCtx(PRICELIST_MODEL, 'create', { vals_list: [payload], context: ctx() })
      : await odooCallCtx(PRICELIST_MODEL, 'write', { ids: [plForm.id], vals: payload, context: ctx() });
    savingPlRef.current = false;
    setSavingPl(false);
    if (!result.ok) {
      setPlFormStatus({ text: `✘ ${plForm.mode === 'create' ? 'Create' : 'Save'} failed (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}.`, cls: 'err' });
      return;
    }
    setPlFormStatus({ text: plForm.mode === 'create' ? '✔ Pricelist created.' : '✔ Saved.', cls: 'ok' });
    setPlForm(null);
    await loadPricelists();
    // The default/available pricelist pickers on the POS form are fed by name_search, not by the table
    // above, so a newly created pricelist has to be re-fetched for them. Re-loading rather than clearing
    // the entry: an `undefined` value reads as "loading" in FieldInput and would leave those two pickers
    // disabled until the form was closed and reopened.
    loadRelation(PRICELIST_MODEL, { force: true });
  }, [plForm, plFields, editableFields, odooCallCtx, ctx, loadPricelists, loadRelation]);

  // --- Pricelist rules ----------------------------------------------------------
  const loadRules = useCallback(async (pricelistId) => {
    if (!ruleFields) return;
    setPlRules(null);
    const result = await odooCallCtx(PRICELIST_ITEM_MODEL, 'search_read', {
      domain: [['pricelist_id', '=', Number(pricelistId)]],
      // Intersected like every other field list on this page: one field the instance doesn't have
      // would 400 the whole call, not just drop a column.
      fields: ['applied_on', 'categ_id', 'product_tmpl_id', 'product_id', 'min_quantity', 'date_start', 'date_end',
        'compute_price', 'fixed_price', 'percent_price', 'base', 'base_pricelist_id', 'price_discount',
        'price_surcharge', 'price_round', 'price_min_margin', 'price_max_margin', 'name', 'price']
        .filter((f) => ruleFields.has(f)),
      order: 'applied_on desc, id asc', limit: 500, context: ctx(),
    });
    setPlRules(result.ok && Array.isArray(result.data) ? result.data : []);
  }, [ruleFields, odooCallCtx, ctx]);

  const toggleExpandPricelist = useCallback((id) => {
    if (expandedPl === id) { setExpandedPl(null); setPlRules(null); setRuleForm(null); return; }
    setExpandedPl(id);
    setRuleForm(null);
    loadRules(id);
  }, [expandedPl, loadRules]);

  const openRuleForm = useCallback(async (pricelistId, ruleId) => {
    if (!ruleFields) return;
    const names = editableFields(ruleFields, RULE_FORM_FIELDS);
    if (ruleId === null) {
      const result = await odooCallCtx(PRICELIST_ITEM_MODEL, 'default_get', {
        fields_list: names, context: ctx({ default_pricelist_id: Number(pricelistId) }),
      });
      const defaults = result.ok && result.data && typeof result.data === 'object' ? result.data : {};
      const draft = {};
      names.forEach((n) => { draft[n] = normalizeIn(ruleFields.get(n), defaults[n]); });
      if (!draft.applied_on) draft.applied_on = '1_product';
      if (!draft.compute_price) draft.compute_price = 'fixed';
      if (!draft.base) draft.base = 'list_price';
      setRuleForm({ mode: 'create', id: null, pricelistId: Number(pricelistId), draft, original: null });
    } else {
      const result = await odooCallCtx(PRICELIST_ITEM_MODEL, 'read', { ids: [Number(ruleId)], fields: names, context: ctx() });
      const record = result.ok && Array.isArray(result.data) ? result.data[0] : null;
      if (!record) { setRuleFormStatus({ text: `✘ Could not load rule ${ruleId}.`, cls: 'err' }); return; }
      const draft = {};
      names.forEach((n) => { draft[n] = normalizeIn(ruleFields.get(n), record[n]); });
      setRuleForm({ mode: 'edit', id: Number(ruleId), pricelistId: Number(pricelistId), draft, original: { ...draft } });
    }
    setRuleFormStatus({ text: '', cls: '' });
    ensureRelations(names, ruleFields);
  }, [ruleFields, editableFields, odooCallCtx, ctx, ensureRelations]);

  // Which rule fields actually matter depends on two selections. Sending the irrelevant ones is not
  // harmful, but showing them is: a "Fixed Price" rule with a visible "Price Discount" box reads as
  // though the discount applies, and it does not.
  const visibleRuleFields = useCallback((draft) => {
    const out = ['applied_on'];
    if (draft.applied_on === '2_product_category') out.push('categ_id');
    else if (draft.applied_on === '1_product') out.push('product_tmpl_id');
    else if (draft.applied_on === '0_product_variant') out.push('product_id');
    out.push('min_quantity', 'date_start', 'date_end', 'compute_price');
    if (draft.compute_price === 'fixed') out.push('fixed_price');
    else if (draft.compute_price === 'percentage') out.push('percent_price');
    else if (draft.compute_price === 'formula') {
      out.push('base');
      if (draft.base === 'pricelist') out.push('base_pricelist_id');
      out.push('price_discount', 'price_markup', 'price_surcharge', 'price_round', 'price_min_margin', 'price_max_margin');
    }
    return out;
  }, []);

  const saveRule = useCallback(async () => {
    if (!ruleForm || !ruleFields) return;
    const names = editableFields(ruleFields, visibleRuleFields(ruleForm.draft));
    const payload = {};
    names.forEach((n) => {
      const meta = ruleFields.get(n);
      let value = ruleForm.draft[n];
      if (meta?.type === 'datetime') value = fromInputDateTime(value);
      if (ruleForm.mode === 'edit' && sameValue(meta, ruleForm.draft[n], ruleForm.original?.[n])) return;
      if (value === undefined) return;
      payload[n] = meta?.type === 'datetime' ? value : normalizeOut(meta, value);
    });
    if (ruleForm.mode === 'create') payload.pricelist_id = ruleForm.pricelistId;
    if (ruleForm.mode === 'edit' && Object.keys(payload).length === 0) { setRuleFormStatus({ text: 'Nothing changed.', cls: '' }); return; }
    if (savingRuleRef.current) return; // same double-click guard as the pricelist save
    savingRuleRef.current = true;
    setSavingRule(true);
    setRuleFormStatus({ text: ruleForm.mode === 'create' ? 'Creating rule…' : 'Saving rule…', cls: '' });
    const result = ruleForm.mode === 'create'
      ? await odooCallCtx(PRICELIST_ITEM_MODEL, 'create', { vals_list: [payload], context: ctx() })
      : await odooCallCtx(PRICELIST_ITEM_MODEL, 'write', { ids: [ruleForm.id], vals: payload, context: ctx() });
    savingRuleRef.current = false;
    setSavingRule(false);
    if (!result.ok) {
      setRuleFormStatus({ text: `✘ Failed (${result.status}): ${result.data?.message || result.statusText || 'unknown error'}.`, cls: 'err' });
      return;
    }
    setRuleFormStatus({ text: '✔ Saved.', cls: 'ok' });
    setRuleForm(null);
    loadRules(ruleForm.pricelistId);
  }, [ruleForm, ruleFields, editableFields, visibleRuleFields, odooCallCtx, ctx, loadRules]);

  // --- Render -------------------------------------------------------------------
  if (!odooConfigured) {
    return (
      <div className="card">
        <h2>POS Locations (Odoo)</h2>
        <p className="desc">
          The Odoo connection isn&rsquo;t configured yet. Open <strong>Connection settings</strong> at the
          top of the page, fill in the Odoo base URL and an API key, and press <em>Test connection</em>.
        </p>
      </div>
    );
  }

  const posForm = form;

  return (
    <div className="card">
      <h2>POS Locations (Odoo)</h2>
      <p className="desc">
        Create and update <code>pos.config</code> records — Odoo&rsquo;s Point of Sale, one per till or
        lounge — inside a company you pick here. This is the one tab in this app that <strong>writes into
        Odoo</strong>; everything else reads. Nothing can be deleted from here.
      </p>

      {probeStatus.text && <div className={`status-line ${probeStatus.cls}`}>{probeStatus.text}</div>}
      {companyStatus.text && <div className={`status-line ${companyStatus.cls}`}>{companyStatus.text}</div>}

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 260px' }}>
          <label>Company</label>
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} disabled={!companies || companies.length === 0}>
            {(companies || []).length === 0 && <option value="">{companies === null ? 'Loading…' : 'No companies readable'}</option>}
            {(companies || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}{Array.isArray(c.currency_id) ? ` — ${c.currency_id[1]}` : ''}
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <div className="hint">
            Every call on this page is scoped with <code>allowed_company_ids</code> — the context, not the
            domain, is what Odoo&rsquo;s multi-company rules read.
          </div>
        </div>
      </div>

      <div className="tab-strip" style={{ marginTop: 12 }}>
        <button className={tab === 'configs' ? 'btn' : 'btn secondary'} onClick={() => setTab('configs')}>Points of Sale</button>
        <button className={tab === 'pricelists' ? 'btn' : 'btn secondary'} onClick={() => setTab('pricelists')}>Pricelists</button>
      </div>

      {tab === 'configs' && (
        <>
          <div className="conn-grid" style={{ alignItems: 'flex-end', marginTop: 10 }}>
            <div style={{ flex: '1 1 220px' }}>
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
              <button className="btn secondary" onClick={loadConfigs}>Refresh</button>
            </div>
            <div style={{ flex: '0 0 auto' }}>
              <button className="btn" onClick={openCreate} disabled={!companyId || !posFields}>New Point of Sale</button>
            </div>
          </div>

          {listStatus.text && <div className={`status-line ${listStatus.cls}`}>{listStatus.text}</div>}

          <table className="summary-table">
            <thead>
              <tr>
                {listColumns.map((c) => (
                  <th key={c.field} style={{ width: c.width, textAlign: c.align || 'left' }}>{posFields?.get(c.field)?.string || c.label}</th>
                ))}
                <th style={{ width: 150 }} />
              </tr>
            </thead>
            <tbody>
              {rows === null && <tr><td colSpan={listColumns.length + 1}>Loading…</td></tr>}
              {rows !== null && rows.length === 0 && (
                <tr><td colSpan={listColumns.length + 1}>
                  No Point of Sale in this company yet. <em>New Point of Sale</em> starts one from Odoo&rsquo;s own defaults.
                </td></tr>
              )}
              {(rows || []).map((r) => (
                <tr key={r.id} style={r.active === false ? { opacity: 0.65 } : undefined}>
                  {listColumns.map((c) => (
                    <td key={c.field} style={{ textAlign: c.align || 'left' }}>
                      {formatCell(posFields?.get(c.field), r[c.field])}
                      {c.field === 'pricelist_id' && currencyMismatch(Array.isArray(r.pricelist_id) ? r.pricelist_id[0] : null)
                        ? <span className="pill" style={{ marginLeft: 6 }}>⚠ currency</span> : null}
                    </td>
                  ))}
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn tiny secondary" onClick={() => openEdit(r.id)}>Open</button>
                    {' '}
                    <button className="btn tiny secondary" onClick={() => openDuplicate(r.id, r.name)} title="Create a new POS carrying this one's settings">Duplicate</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {posForm && (
            <div className="detail-panel" style={{ marginTop: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>
                  {posForm.mode === 'create'
                    ? (posForm.copiedFrom ? `New Point of Sale — copied from ${posForm.copiedFrom.name}` : 'New Point of Sale')
                    : `Edit: ${posForm.draft.name || `#${posForm.id}`}`}
                  {company ? ` — ${company.name}` : ''}
                </h3>
                <div className="btn-row">
                  <button
                    className="btn secondary"
                    onClick={() => {
                      const all = SECTIONS.map((x) => x.id);
                      const expanding = openSections.size < all.length;
                      if (expanding) SECTIONS.forEach((x) => ensureRelations(sectionEntries(x).map((e) => e.name), posFields));
                      setOpenSections(expanding ? new Set(all) : new Set());
                    }}
                  >
                    {openSections.size < SECTIONS.length ? 'Expand all' : 'Collapse all'}
                  </button>
                  {posForm.mode === 'edit' && (
                    <button className="btn secondary" onClick={() => openDuplicate(posForm.id, posForm.draft.name)}>Duplicate this POS</button>
                  )}
                  <button className="btn secondary" onClick={() => { setForm(null); setFormStatus({ text: '', cls: '' }); }}>Close</button>
                  <button className="btn" onClick={saveConfig} disabled={saving}>
                    {saving
                      ? 'Saving…'
                      : posForm.mode !== 'create'
                        ? 'Save changes'
                        : unresolvedMust.length > 0
                          ? `Create anyway (${unresolvedMust.length} still copied)`
                          : 'Create'}
                  </button>
                </div>
              </div>

              {formStatus.text && <div className={`status-line ${formStatus.cls}`}>{formStatus.text}</div>}
              {missingRequired.length > 0 && (
                <div className="status-line warn">
                  Still required by Odoo: {missingRequired.map((n) => posFields?.get(n)?.string || n).join(', ')}.
                </div>
              )}
              {posForm.copiedFrom && (
                <div className="location-group" style={{ marginTop: 8, background: '#fffdf5' }}>
                  <strong>Copied from {posForm.copiedFrom.name}.</strong>{' '}
                  Every setting was carried over. These are the ones that are not safe to share between
                  two Points of Sale — each is highlighted in the form below, and ticks off here once you
                  change it.
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                    {copyIssues.map((i) => (
                      <li key={i.field} style={{ color: i.resolved ? 'var(--ok, #2a7)' : (i.level === 'must' ? 'var(--err, #c00)' : 'var(--warn, #b60)') }}>
                        {i.resolved ? '✔ ' : (i.level === 'must' ? '● ' : '○ ')}
                        <strong>{i.label}</strong>
                        {i.resolved ? ' — changed' : ` — ${i.why}`}
                      </li>
                    ))}
                  </ul>
                  {copyIssues.length > 0 && (
                    <p className="hint" style={{ marginBottom: 0 }}>
                      ● must change · ○ worth reviewing. Only the name is enforced; the rest are your call,
                      and the Create button says how many are still the source&rsquo;s values.
                      {unresolvedReview.length === 0 && unresolvedMust.length === 0 ? ' Nothing outstanding.' : ''}
                    </p>
                  )}
                </div>
              )}

              {posForm.mode === 'edit' && posForm.record && Array.isArray(posForm.record.currency_id) && (
                <p className="hint">
                  Currency: <strong>{posForm.record.currency_id[1]}</strong> (read-only — Odoo derives it).
                  A pricelist in any other currency will be refused by this POS.
                </p>
              )}

              {SECTIONS.map((section) => {
                const entries = sectionEntries(section).filter((e) => posFields?.has(e.name));
                if (entries.length === 0) return null;
                const fields = entries.map((e) => e.name);
                // A governed field is hidden while its parent toggle is off — the same behaviour as
                // Odoo's settings page, where the Tip Product simply is not there until Tips is on.
                const shown = entries.filter((e) => !e.under || !!posForm.draft[e.under]);
                const open = openSections.has(section.id);
                // NOT className="subpanel": in this app's styles.css that is a tab panel —
                // `.subpanel{display:none}` unless it also carries `.active` — so using it here hid
                // every section of this form. `.location-group` is the visible group box.
                return (
                  <div key={section.id} className="location-group" style={{ marginTop: 10 }}>
                    <button
                      className="btn secondary"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => {
                        // The fetch is kicked off HERE, in the event handler, and not inside the
                        // setOpenSections updater: an updater runs during the render phase, must be
                        // pure, and is deliberately double-invoked by React 18 StrictMode in dev.
                        if (!open) ensureRelations(fields, posFields);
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
                            const meta = posFields.get(f);
                            const readonly = isReadonly(meta);
                            const issue = posForm.copiedFrom ? copyIssues.find((i) => i.field === f) : null;
                            const issueColor = !issue || issue.resolved
                              ? null
                              : (issue.level === 'must' ? 'var(--err, #c00)' : 'var(--warn, #b60)');
                            return (
                              <div key={f} style={{
                                flex: meta.type === 'many2many' || meta.type === 'text' ? '1 1 320px' : '1 1 220px',
                                marginLeft: e.under ? 18 : 0,
                                borderLeft: issueColor ? `3px solid ${issueColor}` : (e.under ? '2px solid var(--border, #ddd)' : undefined),
                                paddingLeft: issueColor || e.under ? 10 : undefined,
                                background: issueColor ? '#fffaf7' : undefined,
                                borderRadius: issueColor ? 4 : undefined,
                              }}>
                                <FieldInput
                                  meta={meta}
                                  name={f}
                                  value={posForm.draft[f]}
                                  disabled={readonly || saving}
                                  onChange={(v) => setField(f, v)}
                                  relOptions={relOptions}
                                  optionWarning={pricelistWarning}
                                />
                                {issue && !issue.resolved && (
                                  <div className="hint" style={{ color: issue.level === 'must' ? 'var(--err, #c00)' : 'var(--warn, #b60)' }}>
                                    {issue.level === 'must' ? 'Still the copied value — ' : 'Copied — '}{issue.why}
                                  </div>
                                )}
                                {issue && issue.resolved && (
                                  <div className="hint" style={{ color: 'var(--ok, #2a7)' }}>✔ changed from the copied value</div>
                                )}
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
        </>
      )}

      {tab === 'pricelists' && (
        <>
          <p className="desc" style={{ marginTop: 10 }}>
            A pricelist is a price <strong>zone</strong>, not a location: one pricelist can be the default
            of several Points of Sale, and a POS has exactly one default. Pricelists with no company are
            shared across every company — editing one changes prices everywhere.
          </p>

          <div className="btn-row" style={{ marginTop: 8 }}>
            <button className="btn" onClick={() => openPricelistForm(null)} disabled={!plFields || !companyId}>New pricelist</button>
            <button className="btn secondary" onClick={loadPricelists}>Refresh</button>
          </div>

          {plStatus.text && <div className={`status-line ${plStatus.cls}`}>{plStatus.text}</div>}

          {plForm && (
            <div className="detail-panel" style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>{plForm.mode === 'create' ? 'New pricelist' : `Edit pricelist #${plForm.id}`}</h3>
                <div className="btn-row">
                  <button className="btn secondary" onClick={() => { setPlForm(null); setPlFormStatus({ text: '', cls: '' }); }}>Cancel</button>
                  <button className="btn" onClick={savePricelist} disabled={savingPl}>{savingPl ? 'Saving…' : (plForm.mode === 'create' ? 'Create' : 'Save')}</button>
                </div>
              </div>
              {plFormStatus.text && <div className={`status-line ${plFormStatus.cls}`}>{plFormStatus.text}</div>}
              <div className="conn-grid" style={{ marginTop: 8 }}>
                {editableFields(plFields, PRICELIST_FORM_FIELDS).map((f) => (
                  <div key={f} style={{ flex: '1 1 220px' }}>
                    <FieldInput
                      meta={plFields.get(f)}
                      name={f}
                      value={plForm.draft[f]}
                      onChange={(v) => setPlForm((prev) => ({ ...prev, draft: { ...prev.draft, [f]: v } }))}
                      relOptions={relOptions}
                      optionWarning={pricelistWarning}
                    />
                  </div>
                ))}
              </div>
              <p className="hint">
                Leave <em>Company</em> empty to make the pricelist shared. Its currency must match the
                company&rsquo;s for a POS in that company to accept it.
              </p>
            </div>
          )}

          <table className="summary-table" style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th style={{ width: 40 }} />
                <th>Pricelist</th>
                <th style={{ width: 110 }}>Currency</th>
                <th style={{ width: 170 }}>Company</th>
                <th style={{ width: 80, textAlign: 'right' }}>Sequence</th>
                <th style={{ width: 70 }}>Active</th>
                <th style={{ width: 90 }} />
              </tr>
            </thead>
            <tbody>
              {pricelists === null && <tr><td colSpan={7}>Loading…</td></tr>}
              {pricelists !== null && pricelists.length === 0 && <tr><td colSpan={7}>No pricelist for this company.</td></tr>}
              {(pricelists || []).map((p) => (
                <Fragment key={p.id}>
                  <tr style={p.active === false ? { opacity: 0.65 } : undefined}>
                    <td>
                      <button className="btn tiny secondary" onClick={() => toggleExpandPricelist(p.id)}>
                        {expandedPl === p.id ? '▾' : '▸'}
                      </button>
                    </td>
                    <td>
                      {p.name}
                      {!p.company_id && <span className="pill muted" style={{ marginLeft: 6 }}>shared</span>}
                      {currencyMismatch(p.id) && <span className="pill" style={{ marginLeft: 6 }}>⚠ other currency</span>}
                    </td>
                    <td>{labelOf(p.currency_id)}</td>
                    <td>{p.company_id ? labelOf(p.company_id) : '— all companies —'}</td>
                    <td style={{ textAlign: 'right' }}>{p.sequence}</td>
                    <td>{p.active ? 'Yes' : 'No'}</td>
                    <td><button className="btn tiny secondary" onClick={() => openPricelistForm(p.id)}>Edit</button></td>
                  </tr>
                  {expandedPl === p.id && (
                    <tr>
                      <td colSpan={7}>
                        <div className="location-group" style={{ padding: 8 }}>
                          <div className="btn-row">
                            <button className="btn tiny" onClick={() => openRuleForm(p.id, null)}>Add rule</button>
                            <span className="hint">
                              Rules cannot be removed from here — <code>unlink</code> is not permitted by
                              this app&rsquo;s Odoo proxy. Delete a rule in Odoo itself.
                            </span>
                          </div>
                          {ruleFormStatus.text && <div className={`status-line ${ruleFormStatus.cls}`}>{ruleFormStatus.text}</div>}

                          {ruleForm && ruleForm.pricelistId === p.id && (
                            <div className="detail-panel" style={{ marginTop: 8 }}>
                              <div className="conn-grid">
                                {editableFields(ruleFields, visibleRuleFields(ruleForm.draft)).map((f) => (
                                  <div key={f} style={{ flex: '1 1 200px' }}>
                                    <FieldInput
                                      meta={ruleFields.get(f)}
                                      name={f}
                                      disabled={savingRule}
                                      value={ruleForm.draft[f]}
                                      onChange={(v) => setRuleForm((prev) => ({ ...prev, draft: { ...prev.draft, [f]: v } }))}
                                      relOptions={relOptions}
                                      optionWarning={pricelistWarning}
                                    />
                                  </div>
                                ))}
                              </div>
                              <div className="btn-row" style={{ marginTop: 8 }}>
                                <button className="btn secondary" onClick={() => setRuleForm(null)}>Cancel</button>
                                <button className="btn" onClick={saveRule} disabled={savingRule}>{savingRule ? 'Saving…' : (ruleForm.mode === 'create' ? 'Create rule' : 'Save rule')}</button>
                              </div>
                            </div>
                          )}

                          <table className="summary-table" style={{ marginTop: 8 }}>
                            <thead>
                              <tr>
                                <th>Applies to</th>
                                <th style={{ width: 110 }}>Min qty</th>
                                <th style={{ width: 150 }}>Computation</th>
                                <th style={{ width: 200 }}>Window</th>
                                <th style={{ width: 70 }} />
                              </tr>
                            </thead>
                            <tbody>
                              {plRules === null && <tr><td colSpan={5}>Loading rules…</td></tr>}
                              {plRules !== null && plRules.length === 0 && (
                                <tr><td colSpan={5}>
                                  No rules. A pricelist with no matching rule falls back to the
                                  product&rsquo;s own Sales Price — silently, with no warning.
                                </td></tr>
                              )}
                              {(plRules || []).map((r) => (
                                <tr key={r.id}>
                                  <td>{r.name || ruleTarget(r)}</td>
                                  <td>{r.min_quantity || 0}</td>
                                  <td>{r.price || r.compute_price}</td>
                                  <td>{r.date_start || r.date_end ? `${r.date_start || '…'} → ${r.date_end || '…'}` : 'always'}</td>
                                  <td><button className="btn tiny secondary" onClick={() => openRuleForm(p.id, r.id)}>Edit</button></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
