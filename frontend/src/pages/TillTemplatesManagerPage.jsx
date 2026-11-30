import { Fragment, useEffect, useState } from 'react';
import {
  fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity,
} from '../api.js';
import { describeError, isDuplicateKeyViolation } from '../lib/loungeActions.js';
import TillKeyboardDesigner from '../components/TillKeyboardDesigner.jsx';

// Added 2026-09-09, per explicit request: "reproduce the till template editor in my app", following two
// earlier questions this session about where the tcPOS keyboard/till-template design lives (Admin >
// Outlets > Till templates, and the DB/Kumo tables underneath it — TillTemplates, TilltplEnhancedKeys,
// TilltplInfoTexts, TilltplGraphicItems, TilltplAbcAreas/AbcAreas, TilltplLayerParameters). Same shape as
// TillsManagerPage.jsx (flat list, no parent to pick first — a Till Template has no owning Shop/Location),
// but this page ALSO owns the "Configure keyboard" launch point into TillKeyboardDesigner.jsx, the actual
// drag/resize canvas editor for one layer of one template.
//
// Deliberate scope boundary: only the "Main definitions" fields the manual documents are exposed here
// (Code, Description, VisibilityCriteriaId, TillType, AspectRatio, OrientationPortrait, SkinId,
// ShowCurrencyOnSellingList, OwnerTemplateId, IsOwnerTemplate). "Item font and color" / "Columns
// definition" / "Other parameters" / "Copy Configuration" (TemplateItemFonts/TemplateItemColumns/etc.)
// are NOT built here — out of scope for this round, same "only what was asked about" boundary
// TillsManagerPage.jsx and ShopsManagerPage.jsx already draw for themselves.
const TILL_TEMPLATES_PATH = '/api/erp/1.0/TillTemplates';
const VISIBILITY_CRITERIA_PATH = '/api/erp/1.0/VisibilityCriteria';
const SKINS_PATH = '/api/erp/1.0/Skins';

// AspectRatio is documented as `enum (1,2)` in the Kumo API reference, matching the manual's "Aspect
// ratio: 4:3 or 16:9" field — but the manual never prints which raw number maps to which name, same gap
// TillsManagerPage.jsx flags for TillType. Presenting 1=4:3 / 2=16:9 here as the natural reading order the
// manual lists them in, NOT independently confirmed against a live template. If a real save shows the
// wrong ratio in Admin, this mapping is the first thing to flip.
const ASPECT_RATIO_OPTIONS = [
  { value: '1', label: '4:3 (unconfirmed mapping — see comment)' },
  { value: '2', label: '16:9 (unconfirmed mapping — see comment)' },
];

function visibilityLabel(list, id) {
  if (id == null) return '— None —';
  const it = (list || []).find((v) => v.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

function skinLabel(list, id) {
  if (id == null) return '— None —';
  const it = (list || []).find((s) => s.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

function templateLabel(list, id) {
  if (id == null) return '— None —';
  const it = (list || []).find((t) => t.Id === id);
  if (!it) return `#${id}`;
  return [it.Code, it.Description].filter(Boolean).join(' — ') || `#${id}`;
}

function formFromRow(row) {
  return {
    Code: row.Code ?? '',
    Description: row.Description ?? '',
    VisibilityCriteriaId: row.VisibilityCriteriaId != null ? String(row.VisibilityCriteriaId) : '',
    TillType: row.TillType != null ? String(row.TillType) : '1',
    AspectRatio: row.AspectRatio != null ? String(row.AspectRatio) : '1',
    OrientationPortrait: !!row.OrientationPortrait,
    SkinId: row.SkinId != null ? String(row.SkinId) : '',
    ShowCurrencyOnSellingList: !!row.ShowCurrencyOnSellingList,
    OwnerTemplateId: row.OwnerTemplateId != null ? String(row.OwnerTemplateId) : '',
    IsOwnerTemplate: !!row.IsOwnerTemplate,
  };
}

const BLANK_FORM = {
  Code: '', Description: '', VisibilityCriteriaId: '', TillType: '1', AspectRatio: '1',
  OrientationPortrait: false, SkinId: '', ShowCurrencyOnSellingList: false, OwnerTemplateId: '', IsOwnerTemplate: false,
};

// Hoisted to module scope for the same reason TillFormFields is in TillsManagerPage.jsx — a component
// redefined on every parent render remounts its inputs, dropping focus after each keystroke.
function TemplateFormFields({ form, setField, visibilityCriteria, skins, templates, excludeId }) {
  const ownerCandidates = (templates || []).filter((t) => t.Id !== excludeId && t.IsOwnerTemplate);
  return (
    <>
      <div className="row">
        <div>
          <label>Code</label>
          <input type="text" maxLength={20} placeholder="TPL-BAR-01" value={form.Code} onChange={(e) => setField('Code', e.target.value)} />
        </div>
        <div>
          <label>Description</label>
          <input type="text" maxLength={40} placeholder="Bar touchscreen — main" value={form.Description} onChange={(e) => setField('Description', e.target.value)} />
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label>Visibility criteria</label>
          <select value={form.VisibilityCriteriaId} onChange={(e) => setField('VisibilityCriteriaId', e.target.value)}>
            <option value="">— None —</option>
            {visibilityCriteria.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((v) => (
              <option key={v.Id} value={v.Id}>{visibilityLabel(visibilityCriteria, v.Id)}</option>
            ))}
          </select>
        </div>
        <div>
          <label>Aspect ratio</label>
          <select value={form.AspectRatio} onChange={(e) => setField('AspectRatio', e.target.value)}>
            {ASPECT_RATIO_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        <div>
          <label>Till type (raw value)</label>
          <input type="number" min={-99} max={99} step={1} value={form.TillType} onChange={(e) => setField('TillType', e.target.value)} />
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="opt">Skin</label>
          <select value={form.SkinId} onChange={(e) => setField('SkinId', e.target.value)}>
            <option value="">— None —</option>
            {skins.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((s) => (
              <option key={s.Id} value={s.Id}>{skinLabel(skins, s.Id)}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="opt">Owner template (inherit layers from)</label>
          <select value={form.OwnerTemplateId} onChange={(e) => setField('OwnerTemplateId', e.target.value)} disabled={form.IsOwnerTemplate}>
            <option value="">— None —</option>
            {ownerCandidates.slice().sort((a, b) => String(a.Code ?? '').localeCompare(String(b.Code ?? ''))).map((t) => (
              <option key={t.Id} value={t.Id}>{templateLabel(templates, t.Id)}</option>
            ))}
          </select>
        </div>
      </div>
      <label className="checkbox-line">
        <input
          type="checkbox"
          checked={form.IsOwnerTemplate}
          onChange={(e) => setField('IsOwnerTemplate', e.target.checked)}
        />
        <span>This template is an owner template (other templates can inherit layers from it)</span>
      </label>
      <label className="checkbox-line">
        <input type="checkbox" checked={form.OrientationPortrait} onChange={(e) => setField('OrientationPortrait', e.target.checked)} />
        <span>Orientation Portrait (Touchscreen only — flips the keyboard designer to vertical)</span>
      </label>
      <label className="checkbox-line">
        <input type="checkbox" checked={form.ShowCurrencyOnSellingList} onChange={(e) => setField('ShowCurrencyOnSellingList', e.target.checked)} />
        <span>Show currency symbol on every selling-list line (not just the operator display)</span>
      </label>
      <p className="hint" style={{ marginTop: 10 }}>
        <strong>Aspect ratio</strong> and <strong>Till type</strong>: same "documented enum, unconfirmed
        name mapping" caveat as TillsManagerPage.jsx — if a save shows the wrong value in Admin, note the
        number Admin actually saved and correct the mapping here.
      </p>
    </>
  );
}

export default function TillTemplatesManagerPage({ proxyCall, kumoSignedIn }) {
  const [items, setItems] = useState(null);
  const [visibilityCriteria, setVisibilityCriteria] = useState([]);
  const [skins, setSkins] = useState([]);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });

  const [createForm, setCreateForm] = useState(BLANK_FORM);
  const [createStatus, setCreateStatus] = useState({ text: '', cls: '' });
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [selectedId, setSelectedId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [rowStatus, setRowStatus] = useState({});
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const [designerTemplateId, setDesignerTemplateId] = useState(null);

  async function loadItems() {
    if (!kumoSignedIn) { setItems(null); return; }
    setListStatus({ text: 'Loading Till templates…', cls: '' });
    const [tplResult, vcResult, skinResult] = await Promise.all([
      fetchKumoEntities(proxyCall, TILL_TEMPLATES_PATH),
      fetchKumoEntities(proxyCall, VISIBILITY_CRITERIA_PATH),
      fetchKumoEntities(proxyCall, SKINS_PATH),
    ]);
    if (Array.isArray(vcResult?.data)) setVisibilityCriteria(vcResult.data);
    if (Array.isArray(skinResult?.data)) setSkins(skinResult.data);
    if (tplResult.ok && Array.isArray(tplResult.data)) {
      setItems(tplResult.data);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({ text: 'Could not load Till templates — see Activity log.', cls: 'err' });
    }
  }

  useEffect(() => {
    loadItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kumoSignedIn]);

  function bodyFromForm(form) {
    return {
      Code: form.Code,
      Description: form.Description,
      VisibilityCriteriaId: form.VisibilityCriteriaId === '' ? null : Number(form.VisibilityCriteriaId),
      TillType: Number(form.TillType),
      AspectRatio: Number(form.AspectRatio),
      OrientationPortrait: !!form.OrientationPortrait,
      SkinId: form.SkinId === '' ? null : Number(form.SkinId),
      ShowCurrencyOnSellingList: !!form.ShowCurrencyOnSellingList,
      OwnerTemplateId: form.IsOwnerTemplate || form.OwnerTemplateId === '' ? null : Number(form.OwnerTemplateId),
      IsOwnerTemplate: !!form.IsOwnerTemplate,
    };
  }

  async function handleCreate() {
    if (!createForm.Code.trim()) { setCreateStatus({ text: 'Code is required.', cls: 'err' }); return; }
    const body = bodyFromForm(createForm);
    setCreateStatus({ text: 'Creating…', cls: '' });
    const result = await createKumoEntity(proxyCall, TILL_TEMPLATES_PATH, body);
    if (result.ok) {
      const newRow = { ...result.data, ...body };
      setItems((prev) => [...(prev || []), newRow]);
      setCreateForm(BLANK_FORM);
      setShowCreateForm(false);
      setCreateStatus({ text: `✔ Created — Id ${result.data.Id}. Opened below.`, cls: 'ok' });
      selectRow(newRow);
    } else {
      setCreateStatus({ text: isDuplicateKeyViolation(result) ? `✘ A Till template with Code "${createForm.Code}" already exists.` : `✘ ${result.status}: ${describeError(result.data)}`, cls: 'err' });
    }
  }

  function selectRow(row) {
    setSelectedId((prev) => {
      if (prev === row.Id) return null;
      setEditForm(formFromRow(row));
      setSaveStatus({ text: '', cls: '' });
      return row.Id;
    });
  }

  async function handleSaveEdit(row) {
    if (!editForm.Code.trim()) { setSaveStatus({ text: 'Code is required.', cls: 'err' }); return; }
    const body = bodyFromForm(editForm);
    setSaveStatus({ text: 'Saving…', cls: '' });
    const result = await updateKumoEntity(proxyCall, TILL_TEMPLATES_PATH, row.Id, body);
    if (result.ok) {
      setItems((prev) => prev.map((it) => (it.Id === row.Id ? { ...it, ...body } : it)));
      setSaveStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setSaveStatus({ text: `✘ ${result.status}: ${describeError(result.data)}`, cls: 'err' });
    }
  }

  async function handleDelete(row) {
    const key = `row-${row.Id}`;
    setConfirmDeleteId(null);
    setRowStatus((prev) => ({ ...prev, [key]: { text: `Deleting Till template ${row.Id} in tcPOS…`, cls: '' } }));
    const result = await deleteKumoEntity(proxyCall, TILL_TEMPLATES_PATH, row.Id);
    if (!result.ok) {
      setRowStatus((prev) => ({
        ...prev,
        [key]: { text: `✘ Could not delete (${result.status}): ${describeError(result.data)}`, cls: 'err' },
      }));
      return;
    }
    setItems((prev) => prev.filter((it) => it.Id !== row.Id));
    setSelectedId((prev) => (prev === row.Id ? null : prev));
    setDesignerTemplateId((prev) => (prev === row.Id ? null : prev));
  }

  const designerTemplate = (items || []).find((t) => t.Id === designerTemplateId) || null;

  return (
    <div className="card">
      <h2>Till templates — manage</h2>
      <p className="desc">
        Create/edit a Till template's Main definitions here (ADMIN &gt; Outlets &gt; Till templates), then
        use <strong>Configure keyboard</strong> on a row to open the visual keyboard designer for one of
        its layers — matching ADMIN &gt; Outlets &gt; Till templates &gt; (Configure keyboard) button.
      </p>

      {!kumoSignedIn ? (
        <p className="desc">Sign in to tcPOS (see the connection status at the top of the page) to manage Till templates.</p>
      ) : designerTemplate ? (
        <TillKeyboardDesigner
          proxyCall={proxyCall}
          tillTemplate={designerTemplate}
          onClose={() => setDesignerTemplateId(null)}
        />
      ) : (
        <>
          {!showCreateForm ? (
            <div className="btn-row" style={{ marginTop: 4 }}>
              <button className="btn" onClick={() => { setCreateForm(BLANK_FORM); setShowCreateForm(true); }}>+ Add till template</button>
              <button className="btn secondary" onClick={loadItems}>Refresh list</button>
              <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
            </div>
          ) : (
            <>
              <p className="desc" style={{ marginTop: 4 }}>New till template:</p>
              <TemplateFormFields form={createForm} setField={(key, value) => setCreateForm((f) => ({ ...f, [key]: value }))} visibilityCriteria={visibilityCriteria} skins={skins} templates={items || []} excludeId={null} />
              <div className="btn-row">
                <button className="btn" onClick={handleCreate}>Create template</button>
                <button className="btn muted" onClick={() => { setShowCreateForm(false); setCreateForm(BLANK_FORM); }}>Cancel</button>
                <span className={`status-line ${createStatus.cls}`}>{createStatus.text}</span>
              </div>
            </>
          )}

          <p className="hint">Click a row below to edit its Main definitions.</p>

          {items === null ? null : items.length === 0 ? (
            <p className="desc">No Till templates yet.</p>
          ) : (
            <table className="summary-table" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>Id</th><th>Code</th><th>Description</th><th>Aspect ratio</th><th>Owner?</th><th>Skin</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const key = `row-${row.Id}`;
                  const status = rowStatus[key];
                  const isSelected = selectedId === row.Id;
                  return (
                    <Fragment key={row.Id}>
                      <tr className={`clickable${isSelected ? ' selected' : ''}`} onClick={() => selectRow(row)}>
                        <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.Id}</td>
                        <td>{row.Code}</td>
                        <td>{row.Description}</td>
                        <td>{ASPECT_RATIO_OPTIONS.find((o) => o.value === String(row.AspectRatio))?.label ?? row.AspectRatio}</td>
                        <td>{row.IsOwnerTemplate ? <span className="pill">owner</span> : ''}</td>
                        <td>{skinLabel(skins, row.SkinId)}</td>
                        <td>
                          <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                            <button className="btn secondary tiny" onClick={() => setDesignerTemplateId(row.Id)}>Configure keyboard</button>
                            {confirmDeleteId === row.Id ? (
                              <>
                                <button className="btn danger tiny" onClick={() => handleDelete(row)}>Confirm delete</button>
                                <button className="btn muted tiny" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                              </>
                            ) : (
                              <button className="btn danger tiny" onClick={() => setConfirmDeleteId(row.Id)}>Delete</button>
                            )}
                          </span>
                        </td>
                      </tr>
                      {isSelected && (
                        <tr>
                          <td colSpan={7}>
                            <div className="split-detail" style={{ margin: '8px 0 16px' }}>
                              <TemplateFormFields form={editForm} setField={(key, value) => setEditForm((f) => ({ ...f, [key]: value }))} visibilityCriteria={visibilityCriteria} skins={skins} templates={items} excludeId={row.Id} />
                              <div className="btn-row">
                                <button className="btn" onClick={() => handleSaveEdit(row)}>Save</button>
                                <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
                              </div>
                              {status && <p className={`status-line ${status.cls}`} style={{ marginTop: 8 }}>{status.text}</p>}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
