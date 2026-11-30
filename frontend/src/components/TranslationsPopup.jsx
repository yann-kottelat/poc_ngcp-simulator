import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity, ngcpListLanguages } from '../api.js';

// The "文A" button next to a multi-language field (Description, Notes, etc.)
// throughout Admin opens a small popup: one text row per installed language,
// the base/"Main" language's row shown read-only/highlighted since its text
// is really the entity's own field, every other language editable and
// stored in that entity's parallel `Lan<Entity>` table (`{ Id,
// ConcurrencyCode, ParentId, FieldName, LanguageId, Description }` — same
// shape for every entity that has one, per kumo_api_reference_full_v2.md).
//
// The language list itself comes from `/api/ngcp/languages` — NOT a Kumo
// entity (there is no Languages/Language lookup table anywhere in the Kumo
// API), so it's this app's own NGCP-side ledger, editable from
// SystemParametersPage.jsx's "Other parameters" tab (Admin > System > System
// parameters > Other parameters > "Languages" grid, which is where this list
// is actually configured in real tcPOS). Only rows with `enabled: true` are
// shown here, mirroring the real popup only listing installed/enabled
// languages; the row with `main: true` is the read-only base row. Each row's
// `kumoLanguageId` — not shown anywhere on the real Admin grid, but the
// piece this popup actually needs to write real translation rows — starts
// blank until confirmed (see ngcp_structure_simulator_shops.md).
//
// A language with no `kumoLanguageId` set yet is still a perfectly normal,
// editable text box here — an earlier version of this popup disabled that
// input outright, which meant you couldn't even type a draft translation
// before the id was confirmed. Instead, Save is what actually enforces it:
// typing text for a language with no id and hitting Save reports a clear
// "no Kumo LanguageId configured" error for that language (and leaves your
// typed text in place — a reload after Save never overwrites an
// unconfirmed language's box, since there's nothing on the server to sync
// it from anyway) rather than silently discarding what you wrote or
// blocking you from writing it in the first place.
//
// Generic over which entity it's translating — pass `proxyCall`, `lanPath`
// (e.g. `/api/erp/1.0/LanPricelevels`), `parentId` (the open record's own Id
// — there's nothing to attach translations to until the record is saved, so
// callers should only render this popup once an Id exists), `fieldName`
// (matches the real field name tcPOS stores translations under, e.g.
// `"Description"`), and `baseValue` (the current value of that field on the
// main record, shown read-only in the base-language row).

// Confirmed live (via backend/kumo-calls.log, GET on a real LanPricelevels
// table): tcPOS stores `FieldName` UPPERCASE ("DESCRIPTION"), always — even
// rows this app itself created by POSTing the mixed-case `"Description"`
// (the Kumo entity's own PascalCase property name, which is what `fieldName`
// is set to by every caller) came back stored as "DESCRIPTION". tcPOS
// silently upper-cases whatever you send, so creates always "worked" in that
// sense — but every READ-side comparison here used to be `r.FieldName ===
// fieldName`, a case-SENSITIVE `===` against a case-DIFFERENT value, which
// is always false. That meant this popup could never find an existing row
// for anything, no matter what was actually stored — every Save looked like
// a fresh create, which is what caused the repeated unique-key conflicts
// seen live (see ngcp_structure_simulator_shops.md). Compare uppercase to
// uppercase everywhere a `FieldName` from the server is matched against the
// caller-supplied `fieldName`.
function sameFieldName(a, b) {
  return String(a ?? '').toUpperCase() === String(b ?? '').toUpperCase();
}

// Turns a failed proxyCall result into a readable line instead of just a bare
// status code — the backend's /api/proxy already relays tcPOS's own response
// body verbatim as `result.data` (see Program.cs's ParseJsonOrRaw), it just
// wasn't being shown here. tcPOS/Kumo error bodies aren't one fixed shape
// across every endpoint (plain string, `{ error: { message } }`, or an
// ASP.NET Core ProblemDetails `{ title, detail, errors }`), so this checks
// the common ones and falls back to a raw dump rather than hiding the body.
function describeError(result) {
  const data = result?.data;
  let detail = '';
  if (typeof data === 'string') detail = data;
  else if (data && typeof data === 'object') {
    detail = data.error?.message || data.detail || data.message || data.title
      || (data.errors ? JSON.stringify(data.errors) : '') || JSON.stringify(data);
  }
  return `${result?.status ?? '?'}${detail ? ` — ${String(detail).slice(0, 220)}` : ''}`;
}

// Confirmed live (via backend/kumo-calls.log) against a real conflict: tcPOS
// surfaces a EF Core unique-constraint violation as a 400 ProblemDetails with
// title "970003-DbConstraintViolation" and SQL error 2627 buried in
// `exceptionData.providerErrorCode`. This happens when a Lan<Entity> row for
// this exact Parent/Field/Language already exists server-side even though
// this popup's own `rows` snapshot (taken when it first loaded) doesn't know
// about it — e.g. two Save clicks racing two concurrent creates (only one can
// win), or the row being written from outside this popup (another tab, a
// direct curl) after it opened. Detecting this lets Save recover by re-
// checking the server and switching to an update, instead of just reporting
// the raw SQL error.
function isDuplicateKeyConflict(result) {
  if (result?.status !== 400) return false;
  const data = result?.data;
  if (data?.exceptionData?.providerErrorCode === 2627) return true;
  const blob = typeof data === 'string' ? data : JSON.stringify(data ?? '');
  return /unique key|duplicate key/i.test(blob);
}

export default function TranslationsPopup({ proxyCall, lanPath, parentId, fieldName, baseValue, title, onClose }) {
  const [languages, setLanguages] = useState([]);
  const [rows, setRows] = useState([]);
  const [values, setValues] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState({ text: '', cls: '' });
  // Guards against a double Save click (or any other re-entrant call) firing
  // two overlapping handleSaveAll runs — both would read the same stale
  // `rows` snapshot, both conclude "no existing row yet", and both try to
  // create the same one, with the loser hitting exactly the unique-key
  // conflict isDuplicateKeyConflict() above exists to recover from. Blocking
  // the second call outright is cheaper and more predictable than relying on
  // the recovery path alone.
  const [saving, setSaving] = useState(false);

  async function load() {
    const [langResult, lanResult] = await Promise.all([
      ngcpListLanguages(),
      fetchKumoEntities(proxyCall, lanPath),
    ]);
    const enabled = (Array.isArray(langResult) ? langResult : [])
      .filter((l) => l.enabled)
      .sort((a, b) => (a.main ? -1 : b.main ? 1 : (a.name || '').localeCompare(b.name || '')));
    setLanguages(enabled);

    if (lanResult.ok && Array.isArray(lanResult.data)) {
      const mine = lanResult.data.filter((r) => r.ParentId === parentId && sameFieldName(r.FieldName, fieldName));
      setRows(mine);
      // Merge onto whatever's already typed rather than replacing wholesale —
      // a language with no `kumoLanguageId` has nothing on the server to
      // sync from, so its box should keep showing whatever the user typed
      // (e.g. right after a Save that errored on exactly that language)
      // instead of getting wiped back to blank on every reload.
      setValues((prev) => {
        const next = { ...prev };
        for (const lang of enabled) {
          if (lang.main) continue;
          if (lang.kumoLanguageId == null) {
            if (!(lang.id in next)) next[lang.id] = '';
            continue;
          }
          const existing = mine.find((r) => String(r.LanguageId) === String(lang.kumoLanguageId));
          next[lang.id] = existing ? existing.Description : '';
        }
        return next;
      });
    }
    setLoaded(true);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanPath, parentId, fieldName]);

  async function handleSaveAll() {
    if (saving) return; // re-entrancy guard — see the `saving` state comment above
    setSaving(true);
    setStatus({ text: 'Saving…', cls: '' });
    const errors = [];
    try {
      for (const lang of languages) {
        if (lang.main) continue;
        const text = (values[lang.id] ?? '').trim();
        if (lang.kumoLanguageId == null) {
          // Nothing typed for a language with no confirmed id yet is not an
          // error — only report it once there's actually text that can't be
          // saved anywhere.
          if (text !== '') errors.push(`${lang.name}: ✘ no Kumo LanguageId configured yet — set it in tcPOS System Management > Other parameters > Languages`);
          continue;
        }
        const langId = String(lang.kumoLanguageId);
        const existing = rows.find((r) => String(r.LanguageId) === langId);
        if (existing && text === '') {
          const result = await deleteKumoEntity(proxyCall, lanPath, existing.Id);
          if (!result.ok) errors.push(`${lang.name}: ✘ ${describeError(result)}`);
        } else if (existing && text !== existing.Description) {
          const result = await updateKumoEntity(proxyCall, lanPath, existing.Id, { Description: text });
          if (!result.ok) errors.push(`${lang.name}: ✘ ${describeError(result)}`);
        } else if (!existing && text !== '') {
          // Send FieldName upper-case explicitly (see sameFieldName's
          // comment — tcPOS stores it upper-cased regardless, but making it
          // explicit here means this doesn't rely on that server-side
          // normalization being universal across every Lan<Entity> table).
          let result = await createKumoEntity(proxyCall, lanPath, {
            ParentId: parentId, FieldName: fieldName.toUpperCase(), LanguageId: Number(langId), Description: text,
          });
          if (!result.ok && isDuplicateKeyConflict(result)) {
            // The row exists server-side despite our `rows` snapshot missing
            // it (see isDuplicateKeyConflict's comment) — re-check for real
            // and switch to an update instead of surfacing the raw SQL
            // error. Scoped to the already-confirmed single-condition
            // `$filter=LanguageId eq X` (a combined `ParentId/FieldName/
            // LanguageId` filter with `and` has never been confirmed live
            // against this API, so this deliberately filters the rest
            // client-side instead of guessing that syntax works).
            const refetch = await proxyCall('GET', `${lanPath}?$filter=LanguageId eq ${langId}`);
            const already = Array.isArray(refetch?.data)
              ? refetch.data.find((r) => r.ParentId === parentId && sameFieldName(r.FieldName, fieldName))
              : null;
            if (refetch?.ok && already) {
              result = await updateKumoEntity(proxyCall, lanPath, already.Id, { Description: text });
            }
          }
          if (!result.ok) errors.push(`${lang.name}: ✘ ${describeError(result)}`);
        }
      }
      await load();
      setStatus(errors.length ? { text: errors.join('; ').slice(0, 300), cls: 'err' } : { text: '✔ Saved', cls: 'ok' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="translations-popup">
      <div className="translations-popup-header">
        <span>{title || fieldName}</span>
        <button type="button" className="btn muted tiny" onClick={onClose}>×</button>
      </div>
      {!loaded ? (
        <p className="desc" style={{ margin: 8 }}>Loading translations…</p>
      ) : languages.length === 0 ? (
        <p className="desc" style={{ margin: 8 }}>
          No languages are marked "Enabled" yet — set them up in tcPOS System Management &gt; Other
          parameters &gt; Languages.
        </p>
      ) : (
        <>
          {languages.map((lang) => (
            <div className="translations-popup-row" key={lang.id}>
              <label>{lang.name}</label>
              {lang.main ? (
                <input type="text" value={baseValue ?? ''} disabled className="translations-popup-base" title="Main language — edit via the field itself" />
              ) : (
                <input
                  type="text"
                  maxLength={40}
                  value={values[lang.id] ?? ''}
                  title={lang.kumoLanguageId == null ? 'No Kumo LanguageId confirmed for this language yet — saving will report an error until one is set in tcPOS System Management > Other parameters > Languages' : undefined}
                  onChange={(e) => setValues((prev) => ({ ...prev, [lang.id]: e.target.value }))}
                />
              )}
            </div>
          ))}
          <div className="btn-row" style={{ marginTop: 8 }}>
            <button type="button" className="btn secondary tiny" onClick={handleSaveAll} disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
          {status.text && (
            <p className={`status-line ${status.cls}`} style={{ margin: '6px 0 0', whiteSpace: 'normal', wordBreak: 'break-word' }}>
              {status.text}
            </p>
          )}
        </>
      )}
    </div>
  );
}
