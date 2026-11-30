import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ngcpListCountryReference,
  ngcpSetCountryReferenceArchived,
  ngcpSetCountryReferenceAvailableInMedusa,
  ngcpSetCountryReferenceAvailableInTcpos,
  ngcpListTcposKnownCountries,
} from '../api.js';

// There is no built-in Medusa route for "every country Medusa knows about" — this app's own custom
// route, GET /admin/ngcp/country-reference (apps/backend/src/api/admin/ngcp/country-reference/route.ts
// in the user's Medusa project, mirrored at
// medusa-custom-routes/admin/ngcp/country-reference/route.ts here), wraps the Region Module's
// listCountries() to expose it. Called with NO query params (no with_region) — this page only wants
// Medusa's full seeded ISO 3166-1 catalog, i.e. "does Medusa's Country model have a row for this
// alpha-2 at all", not whether some Region has actually claimed it yet.
const MEDUSA_COUNTRY_REFERENCE_QUERY = '/admin/ngcp/country-reference?limit=300';

// NGCP's own pre-populated master list of world countries (ISO 3166-1
// numeric + alpha-2 + short name) — the full ~249-entry table the Region
// step's Country dropdown, Quick Create's Country dropdown, and this app's
// tcPOS-Country-to-Medusa-alpha2 lookup all draw from, replacing the old
// hardcoded 35-country COUNTRIES/NUMERIC_TO_ALPHA2 arrays in constants.js.
//
// Distinct from the "Countries" ledger shown on the Summary step: that's one
// record per country this app has actually onboarded (built a Region/
// Currency/... for, via the wizard or Quick Create); this is the reference
// data those flows pick *from* — seeded once at backend startup (see
// Program.cs's EnsureCountryReferenceSeeded) and never re-derived elsewhere.
//
// "Available in Medusa" and "Available in tcPOS" are two independent
// booleans on each row. Each can be ticked/unticked by hand at any time
// (table checkbox or detail-panel checkbox), or set in bulk by the two
// "Sync with ..." actions further down — all four paths go through the same
// two endpoints, so the state stays consistent either way.
//
// Deliberately no create/delete, only archive/unarchive: the list is meant
// to already be complete against the ISO 3166-1 standard, so an admin's only
// real lever is hiding entries Racing Unleashed never uses from the wizard's
// dropdown (same "hide from pickers, never touch the record" idea as
// Currency/Vat/Region archiving) — and no editable fields, since Numeric
// code/Alpha-2/Name are exactly what the standard defines, not something
// this app should let drift from it. Archiving is fully separate from the
// two "Available in ..." flags — nothing here ever archives a row.
export default function CountryReferenceManagerPage({ medusaCallCtx, medusaSignedIn }) {
  const [items, setItems] = useState(null);
  const [listStatus, setListStatus] = useState({ text: '', cls: '' });
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCode, setSelectedCode] = useState(null);
  const [rowStatus, setRowStatus] = useState({});

  // "Sync with tcPOS": fetch this app's own tcPOS-known-countries table (migrated 2026-08-21 from a
  // hardcoded constants.js array into Program.cs's ngcp_tcpos_known_countries — still a manually
  // curated list server-side, not a live tcPOS/Kumo call; see that table's own comment for the open
  // question to tcPOS/Zucchetti support) and set AvailableInTcpos = true for every country on it,
  // false for every other one — a two-step confirm (preview, then commit) since it can touch a large
  // fraction of the 249 rows at once. Never touches Archived.
  const [tcposSyncPreview, setTcposSyncPreview] = useState(null); // { toEnable, toDisable, knownCodesSize } | null
  const [tcposSyncStatus, setTcposSyncStatus] = useState({ text: '', cls: '' });
  const [tcposSyncBusy, setTcposSyncBusy] = useState(false);

  // "Sync with Medusa": fetch Medusa's own country-reference route and set
  // AvailableInMedusa = true for every alpha-2 present in that catalog,
  // false for every other one — same preview-then-confirm shape as the
  // tcPOS sync above. Never touches Archived.
  const [medusaSyncPreview, setMedusaSyncPreview] = useState(null); // { toEnable, toDisable, catalogSize } | null
  const [medusaSyncStatus, setMedusaSyncStatus] = useState({ text: '', cls: '' });
  const [medusaSyncBusy, setMedusaSyncBusy] = useState(false);

  // "Auto-archive": the other direction — derive Archived from the two
  // "Available in ..." flags already on each row (no network call, plain
  // local comparison against whatever AvailableInMedusa/AvailableInTcpos
  // currently are). Keeps active exactly the countries available in BOTH
  // Medusa and tcPOS; archives everything else. Run "Sync with tcPOS"/"Sync
  // with Medusa" first if those flags need refreshing before this runs.
  const [archiveSyncPreview, setArchiveSyncPreview] = useState(null); // { toArchive, toUnarchive } | null
  const [archiveSyncStatus, setArchiveSyncStatus] = useState({ text: '', cls: '' });
  const [archiveSyncBusy, setArchiveSyncBusy] = useState(false);

  async function loadItems() {
    setListStatus({ text: 'Loading country reference table…', cls: '' });
    const result = await ngcpListCountryReference();
    if (Array.isArray(result)) {
      setItems(result);
      setListStatus({ text: '', cls: '' });
    } else {
      setItems([]);
      setListStatus({
        text: '✘ Could not load the country reference table — most likely a different (older) backend '
          + 'process is still running and answering this browser tab, one from before this page existed. '
          + 'Stop it, start the one from this build, and click "Refresh list".',
        cls: 'err',
      });
    }
  }

  useEffect(() => {
    loadItems();
  }, []);

  function selectRow(row) {
    setSelectedCode((prev) => (prev === row.NumericCode ? null : row.NumericCode));
  }

  async function handleToggleArchive(row, archived) {
    const key = `row-${row.NumericCode}`;
    setRowStatus((prev) => ({ ...prev, [key]: { text: archived ? 'Archiving…' : 'Unarchiving…', cls: '' } }));
    const result = await ngcpSetCountryReferenceArchived(row.NumericCode, archived);
    if (result && result.error) {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.error}`, cls: 'err' } }));
      return;
    }
    setItems((prev) => prev.map((it) => (it.NumericCode === row.NumericCode ? { ...it, Archived: archived } : it)));
    setRowStatus((prev) => ({ ...prev, [key]: { text: '', cls: '' } }));
  }

  async function handleToggleAvailableInMedusa(row, availableInMedusa) {
    const key = `row-${row.NumericCode}`;
    setRowStatus((prev) => ({ ...prev, [key]: { text: 'Saving…', cls: '' } }));
    const result = await ngcpSetCountryReferenceAvailableInMedusa(row.NumericCode, availableInMedusa);
    if (result && result.error) {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.error}`, cls: 'err' } }));
      return;
    }
    setItems((prev) => prev.map((it) => (it.NumericCode === row.NumericCode ? { ...it, AvailableInMedusa: availableInMedusa } : it)));
    setRowStatus((prev) => ({ ...prev, [key]: { text: '', cls: '' } }));
  }

  async function handleToggleAvailableInTcpos(row, availableInTcpos) {
    const key = `row-${row.NumericCode}`;
    setRowStatus((prev) => ({ ...prev, [key]: { text: 'Saving…', cls: '' } }));
    const result = await ngcpSetCountryReferenceAvailableInTcpos(row.NumericCode, availableInTcpos);
    if (result && result.error) {
      setRowStatus((prev) => ({ ...prev, [key]: { text: `✘ ${result.error}`, cls: 'err' } }));
      return;
    }
    setItems((prev) => prev.map((it) => (it.NumericCode === row.NumericCode ? { ...it, AvailableInTcpos: availableInTcpos } : it)));
    setRowStatus((prev) => ({ ...prev, [key]: { text: '', cls: '' } }));
  }

  async function handlePrepareTcposSync() {
    if (!items) return;
    setTcposSyncStatus({ text: 'Checking tcPOS’s known country list…', cls: '' });
    const knownCountries = await ngcpListTcposKnownCountries();
    if (!Array.isArray(knownCountries)) {
      setTcposSyncStatus({ text: '✘ Could not load tcPOS’s known country list from the backend.', cls: 'err' });
      return;
    }
    const knownCodes = new Set(knownCountries.map((c) => String(Number(c.NumericCode))));
    const toEnable = items.filter((it) => knownCodes.has(String(Number(it.NumericCode))) && !it.AvailableInTcpos);
    const toDisable = items.filter((it) => !knownCodes.has(String(Number(it.NumericCode))) && it.AvailableInTcpos);
    const alreadyOk = items.length - toEnable.length - toDisable.length;
    setTcposSyncPreview({ toEnable, toDisable, knownCodesSize: knownCodes.size });
    setTcposSyncStatus({
      text: `tcPOS's known list has ${knownCodes.size} countries. This would tick "Available in tcPOS" on `
        + `${toEnable.length} (on that list but not yet ticked) and untick it on ${toDisable.length} `
        + `(currently ticked but not on the list) — ${alreadyOk} already match. Confirm to apply, or `
        + `Cancel to leave it as-is.`,
      cls: 'warn',
    });
  }

  async function handleConfirmTcposSync() {
    if (!tcposSyncPreview) return;
    setTcposSyncBusy(true);
    const { toEnable, toDisable } = tcposSyncPreview;
    setTcposSyncStatus({ text: `Applying — ticking ${toEnable.length}, unticking ${toDisable.length}…`, cls: '' });
    await Promise.all([
      ...toEnable.map((it) => ngcpSetCountryReferenceAvailableInTcpos(it.NumericCode, true)),
      ...toDisable.map((it) => ngcpSetCountryReferenceAvailableInTcpos(it.NumericCode, false)),
    ]);
    const enabledSet = new Set(toEnable.map((it) => it.NumericCode));
    const disabledSet = new Set(toDisable.map((it) => it.NumericCode));
    setItems((prev) => prev.map((it) => {
      if (enabledSet.has(it.NumericCode)) return { ...it, AvailableInTcpos: true };
      if (disabledSet.has(it.NumericCode)) return { ...it, AvailableInTcpos: false };
      return it;
    }));
    setTcposSyncStatus({
      text: `✔ Synced — ticked ${toEnable.length}, unticked ${toDisable.length}. "Available in tcPOS" now `
        + `matches tcPOS's known list exactly.`,
      cls: 'ok',
    });
    setTcposSyncPreview(null);
    setTcposSyncBusy(false);
  }

  function handleCancelTcposSync() {
    setTcposSyncPreview(null);
    setTcposSyncStatus({ text: '', cls: '' });
  }

  async function handlePrepareMedusaSync() {
    if (!items) return;
    if (!medusaSignedIn) {
      setMedusaSyncStatus({ text: 'Sign in to Medusa (top of the app) first.', cls: 'err' });
      return;
    }
    setMedusaSyncStatus({ text: 'Checking Medusa’s country catalog…', cls: '' });
    const result = await medusaCallCtx('GET', MEDUSA_COUNTRY_REFERENCE_QUERY);
    if (!result.ok) {
      setMedusaSyncStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 250)}`, cls: 'err' });
      return;
    }
    const catalog = result.data?.countries || [];
    const catalogAlpha2 = new Set(catalog.map((c) => (c.iso_2 || '').toLowerCase()).filter(Boolean));
    const toEnable = items.filter((it) => catalogAlpha2.has((it.Alpha2 || '').toLowerCase()) && !it.AvailableInMedusa);
    const toDisable = items.filter((it) => !catalogAlpha2.has((it.Alpha2 || '').toLowerCase()) && it.AvailableInMedusa);
    const alreadyOk = items.length - toEnable.length - toDisable.length;
    setMedusaSyncPreview({ toEnable, toDisable, catalogSize: catalogAlpha2.size });
    setMedusaSyncStatus({
      text: `Medusa's country catalog has ${catalogAlpha2.size} entries. This would tick "Available in `
        + `Medusa" on ${toEnable.length} (in Medusa's catalog but not yet ticked) and untick it on `
        + `${toDisable.length} (currently ticked but no longer in Medusa's catalog) — ${alreadyOk} `
        + `already match. Confirm to apply, or Cancel to leave it as-is.`,
      cls: 'warn',
    });
  }

  async function handleConfirmMedusaSync() {
    if (!medusaSyncPreview) return;
    setMedusaSyncBusy(true);
    const { toEnable, toDisable } = medusaSyncPreview;
    setMedusaSyncStatus({ text: `Applying — ticking ${toEnable.length}, unticking ${toDisable.length}…`, cls: '' });
    await Promise.all([
      ...toEnable.map((it) => ngcpSetCountryReferenceAvailableInMedusa(it.NumericCode, true)),
      ...toDisable.map((it) => ngcpSetCountryReferenceAvailableInMedusa(it.NumericCode, false)),
    ]);
    const enabledSet = new Set(toEnable.map((it) => it.NumericCode));
    const disabledSet = new Set(toDisable.map((it) => it.NumericCode));
    setItems((prev) => prev.map((it) => {
      if (enabledSet.has(it.NumericCode)) return { ...it, AvailableInMedusa: true };
      if (disabledSet.has(it.NumericCode)) return { ...it, AvailableInMedusa: false };
      return it;
    }));
    setMedusaSyncStatus({
      text: `✔ Synced — ticked ${toEnable.length}, unticked ${toDisable.length}. "Available in Medusa" now `
        + `matches Medusa's own country catalog.`,
      cls: 'ok',
    });
    setMedusaSyncPreview(null);
    setMedusaSyncBusy(false);
  }

  function handleCancelMedusaSync() {
    setMedusaSyncPreview(null);
    setMedusaSyncStatus({ text: '', cls: '' });
  }

  function handlePrepareArchiveSync() {
    if (!items) return;
    const toArchive = items.filter((it) => !(it.AvailableInMedusa && it.AvailableInTcpos) && !it.Archived);
    const toUnarchive = items.filter((it) => it.AvailableInMedusa && it.AvailableInTcpos && it.Archived);
    const alreadyOk = items.length - toArchive.length - toUnarchive.length;
    setArchiveSyncPreview({ toArchive, toUnarchive });
    setArchiveSyncStatus({
      text: `This would archive ${toArchive.length} (not available in both Medusa and tcPOS) and `
        + `unarchive ${toUnarchive.length} (available in both but currently archived) — ${alreadyOk} `
        + `already match. Confirm to apply, or Cancel to leave it as-is.`,
      cls: 'warn',
    });
  }

  async function handleConfirmArchiveSync() {
    if (!archiveSyncPreview) return;
    setArchiveSyncBusy(true);
    const { toArchive, toUnarchive } = archiveSyncPreview;
    setArchiveSyncStatus({ text: `Applying — archiving ${toArchive.length}, unarchiving ${toUnarchive.length}…`, cls: '' });
    await Promise.all([
      ...toArchive.map((it) => ngcpSetCountryReferenceArchived(it.NumericCode, true)),
      ...toUnarchive.map((it) => ngcpSetCountryReferenceArchived(it.NumericCode, false)),
    ]);
    const archivedSet = new Set(toArchive.map((it) => it.NumericCode));
    const unarchivedSet = new Set(toUnarchive.map((it) => it.NumericCode));
    setItems((prev) => prev.map((it) => {
      if (archivedSet.has(it.NumericCode)) return { ...it, Archived: true };
      if (unarchivedSet.has(it.NumericCode)) return { ...it, Archived: false };
      return it;
    }));
    setArchiveSyncStatus({
      text: `✔ Applied — archived ${toArchive.length}, unarchived ${toUnarchive.length}. Only countries `
        + `available in both Medusa and tcPOS are active now.`,
      cls: 'ok',
    });
    setArchiveSyncPreview(null);
    setArchiveSyncBusy(false);
  }

  function handleCancelArchiveSync() {
    setArchiveSyncPreview(null);
    setArchiveSyncStatus({ text: '', cls: '' });
  }

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (items || [])
      .filter((it) => showArchived || !it.Archived)
      .filter((it) => {
        if (!term) return true;
        return (
          it.Name.toLowerCase().includes(term)
          || it.NumericCode.includes(term)
          || it.Alpha2.toLowerCase().includes(term)
        );
      })
      .sort((a, b) => a.Name.localeCompare(b.Name));
  }, [items, showArchived, search]);

  const totalCount = items ? items.length : 0;
  const archivedCount = items ? items.filter((it) => it.Archived).length : 0;

  return (
    <div className="card">
      <h2>Countries — reference list</h2>
      <p className="desc">
        NGCP's own pre-populated master list of world countries — all {totalCount || 249} ISO 3166-1
        entries, each with a numeric code (<strong>tcPOS's key</strong>, on a Region's Country field) and
        an alpha-2 code (<strong>Medusa's key</strong>). It's the source the wizard's Region step and
        Quick Create's Country dropdown draw from, and a different list from the "Countries" table on the
        wizard's Summary step (that one is what this app has actually onboarded so far). No create or
        delete here — only Archive/Unarchive (hides an entry from those dropdowns without touching the
        record) and two independent per-country flags, <strong>Available in Medusa</strong> and{' '}
        <strong>Available in tcPOS</strong>, tickable by hand or set in bulk below. "Sync with tcPOS" and
        "Sync with Medusa" set those two flags from each system's own data; "Auto-archive" then derives
        Archived from them — active only for countries available in both, archived for everything else.
      </p>

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Sync with tcPOS</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          Racing Unleashed's tcPOS deployment only actually uses a fixed set of countries — this app's own
          backend table of them (<code>GET /api/ngcp/tcpos-known-countries</code>, migrated from a
          frontend constant into its own table; it's still a manually-curated list, not something read
          live from tcPOS — see that table's own comment in <code>Program.cs</code> for the open question
          to tcPOS/Zucchetti support on whether a live source or an "add a country" process exists).
          This fetches that list and sets "Available in tcPOS" to match — ticked for countries on it,
          unticked for everything else. It never touches Archived.
        </p>
        {!tcposSyncPreview ? (
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn secondary" onClick={handlePrepareTcposSync} disabled={tcposSyncBusy || !items}>
              Check against tcPOS's known country list →
            </button>
            <span className={`status-line ${tcposSyncStatus.cls}`}>{tcposSyncStatus.text}</span>
          </div>
        ) : (
          <>
            <p className={`status-line ${tcposSyncStatus.cls}`} style={{ display: 'block', margin: '0 0 10px' }}>{tcposSyncStatus.text}</p>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button className="btn" onClick={handleConfirmTcposSync} disabled={tcposSyncBusy}>Confirm sync</button>
              <button className="btn muted" onClick={handleCancelTcposSync} disabled={tcposSyncBusy}>Cancel</button>
            </div>
          </>
        )}
      </div>

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Sync with Medusa</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          Medusa has no built-in route for its own country list, so this app has its own:{' '}
          <code>GET /admin/ngcp/country-reference</code> (a custom route in the user's Medusa project —
          see <code>medusa-custom-routes/admin/ngcp/country-reference/route.ts</code> here), which
          returns Medusa's full seeded ISO 3166-1 catalog. This checks every row here against that
          catalog by Alpha-2 and sets "Available in Medusa" to match — ticked for every alpha-2 Medusa's
          Country model actually has, unticked for everything else. It never touches Archived.
        </p>
        {!medusaSignedIn ? (
          <p className="status-line warn" style={{ display: 'block' }}>Sign in to Medusa (top of the app) to use this.</p>
        ) : !medusaSyncPreview ? (
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn secondary" onClick={handlePrepareMedusaSync} disabled={medusaSyncBusy || !items}>
              Check against Medusa's country catalog →
            </button>
            <span className={`status-line ${medusaSyncStatus.cls}`}>{medusaSyncStatus.text}</span>
          </div>
        ) : (
          <>
            <p className={`status-line ${medusaSyncStatus.cls}`} style={{ display: 'block', margin: '0 0 10px' }}>{medusaSyncStatus.text}</p>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button className="btn" onClick={handleConfirmMedusaSync} disabled={medusaSyncBusy}>Confirm sync</button>
              <button className="btn muted" onClick={handleCancelMedusaSync} disabled={medusaSyncBusy}>Cancel</button>
            </div>
          </>
        )}
      </div>

      <div className="location-group" style={{ marginTop: 14 }}>
        <div className="location-group-header">Auto-archive</div>
        <p className="desc" style={{ margin: '4px 0 10px' }}>
          Derives Archived from the two flags above instead of tcPOS's or Medusa's data directly — no
          network call, just a local comparison against whatever "Available in Medusa"/"Available in
          tcPOS" currently are on each row. Keeps active exactly the countries available in{' '}
          <strong>both</strong> Medusa and tcPOS; archives every other one. Run "Sync with tcPOS" and
          "Sync with Medusa" above first if those flags need refreshing before this runs.
        </p>
        {!archiveSyncPreview ? (
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn secondary" onClick={handlePrepareArchiveSync} disabled={archiveSyncBusy || !items}>
              Check against Available in Medusa/tcPOS →
            </button>
            <span className={`status-line ${archiveSyncStatus.cls}`}>{archiveSyncStatus.text}</span>
          </div>
        ) : (
          <>
            <p className={`status-line ${archiveSyncStatus.cls}`} style={{ display: 'block', margin: '0 0 10px' }}>{archiveSyncStatus.text}</p>
            <div className="btn-row" style={{ marginTop: 0 }}>
              <button className="btn" onClick={handleConfirmArchiveSync} disabled={archiveSyncBusy}>Confirm sync</button>
              <button className="btn muted" onClick={handleCancelArchiveSync} disabled={archiveSyncBusy}>Cancel</button>
            </div>
          </>
        )}
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <div>
          <label className="opt">Search</label>
          <input
            type="text"
            placeholder="Name, numeric code, or alpha-2…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn secondary" onClick={loadItems}>Refresh list</button>
        <label className="checkbox-line" style={{ marginTop: 0 }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          <span>Show archived ({archivedCount})</span>
        </label>
        <span className={`status-line ${listStatus.cls}`}>{listStatus.text}</span>
      </div>
      <p className="hint">Click a row below to open it. {filtered.length} of {totalCount || 249} shown.</p>

      {/* This page's own AppRoot.jsx route entry is flagged `completed: true`, which also puts the
          route on FULL_WIDTH_ROUTES there so the surrounding `.wrap` drops its usual 1180px cap —
          together with the wider `flex` below (list gets 3x the detail panel's grow share, instead
          of the even 1:1 split.split-list/.split-detail use elsewhere), this table's 7 columns fit
          without the horizontal scrollbar `.split-list`'s overflow-x:auto would otherwise kick in. */}
      <div className="split-layout">
        <div className="split-list" style={{ flex: '3 1 700px' }}>
          {items === null ? null : filtered.length === 0 ? (
            <p className="desc">No countries match{search ? ` "${search}"` : ''}{!showArchived ? ' (or all matches are archived — tick "Show archived" above)' : ''}.</p>
          ) : (
            <table className="summary-table" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>Numeric (tcPOS key)</th><th>Alpha-2 (Medusa key)</th><th>Name</th><th>Status</th>
                  <th>Available in Medusa</th><th>Available in tcPOS</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const key = `row-${row.NumericCode}`;
                  const status = rowStatus[key];
                  const isSelected = selectedCode === row.NumericCode;
                  return (
                    <Fragment key={row.NumericCode}>
                      <tr
                        className={`clickable${row.Archived ? ' archived' : ''}${isSelected ? ' selected' : ''}`}
                        onClick={() => selectRow(row)}
                      >
                        <td><span className="chevron">{isSelected ? '▾' : '▸'}</span>{row.NumericCode}</td>
                        <td>{row.Alpha2.toUpperCase()}</td>
                        <td>{row.Name}</td>
                        <td>{row.Archived ? <span className="pill archived">archived</span> : <span className="pill">active</span>}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={!!row.AvailableInMedusa}
                            onChange={(e) => handleToggleAvailableInMedusa(row, e.target.checked)}
                          />
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={!!row.AvailableInTcpos}
                            onChange={(e) => handleToggleAvailableInTcpos(row, e.target.checked)}
                          />
                        </td>
                        <td>
                          <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                            {row.Archived ? (
                              <button className="btn secondary tiny" onClick={() => handleToggleArchive(row, false)}>Unarchive</button>
                            ) : (
                              <button className="btn muted tiny" onClick={() => handleToggleArchive(row, true)}>Archive</button>
                            )}
                          </span>
                        </td>
                      </tr>
                      {status && status.text && (
                        <tr key={`${key}-status`}>
                          <td colSpan={7}><span className={`status-line ${status.cls}`}>{status.text}</span></td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="split-detail" style={{ flex: '1 1 320px', maxWidth: 380 }}>
          {selectedCode == null ? (
            <p className="placeholder">Select a country from the list to view it.</p>
          ) : (() => {
            const row = (items || []).find((it) => it.NumericCode === selectedCode);
            if (!row) return null;
            return (
              <div className="detail-panel">
                <h3>
                  <span>{row.Name}</span>
                  <button className="btn muted tiny" onClick={() => setSelectedCode(null)}>Close</button>
                </h3>
                <p className="desc" style={{ marginTop: 0 }}>
                  Read-only — Numeric code/Alpha-2/Name are exactly what the ISO 3166-1 standard defines for
                  this country, not something to edit here.
                </p>
                <div className="row">
                  <div>
                    <label>ISO 3166-1 numeric code (tcPOS's key for this country)</label>
                    <input type="text" value={row.NumericCode} readOnly />
                  </div>
                  <div>
                    <label>ISO 3166-1 alpha-2 (Medusa's key for this country)</label>
                    <input type="text" value={row.Alpha2.toUpperCase()} readOnly />
                  </div>
                  <div>
                    <label>Name</label>
                    <input type="text" value={row.Name} readOnly />
                  </div>
                </div>
                <div className="row">
                  <div>
                    <label className="checkbox-line">
                      <input
                        type="checkbox"
                        checked={!!row.AvailableInMedusa}
                        onChange={(e) => handleToggleAvailableInMedusa(row, e.target.checked)}
                      />
                      <span>Available in Medusa</span>
                    </label>
                  </div>
                  <div>
                    <label className="checkbox-line">
                      <input
                        type="checkbox"
                        checked={!!row.AvailableInTcpos}
                        onChange={(e) => handleToggleAvailableInTcpos(row, e.target.checked)}
                      />
                      <span>Available in tcPOS</span>
                    </label>
                  </div>
                </div>
                <p className="hint" style={{ marginTop: 0 }}>
                  Tick/untick either by hand here, or use "Sync with tcPOS"/"Sync with Medusa" above to set
                  them in bulk from each system's own data — either way they're saved immediately.
                </p>
                <div className="btn-row">
                  {row.Archived ? (
                    <button className="btn secondary tiny" onClick={() => handleToggleArchive(row, false)}>Unarchive</button>
                  ) : (
                    <button className="btn muted tiny" onClick={() => handleToggleArchive(row, true)}>Archive</button>
                  )}
                  <span className="hint" style={{ margin: 0 }}>
                    {row.Archived
                      ? 'Hidden from the Region/Quick Create Country dropdowns.'
                      : 'Visible in the Region/Quick Create Country dropdowns.'}
                  </span>
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
