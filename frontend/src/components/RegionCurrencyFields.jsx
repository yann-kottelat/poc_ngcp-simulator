import { useEffect, useState } from 'react';
import { CURRENCY_OVERRIDE_FIELDS, DISPLAY_CURRENCY_OPTIONS, currencyOverrideSnapshot } from '../lib/regionFields.js';

// Moved out of RegionsManagerPage.jsx verbatim (2026-08-26) so components/RegionFieldsEditor.jsx
// (embedded in LocationsManagerPage.jsx's Location detail panel) can render the exact same Currency +
// "Currency overrides" UI a Region gets on the Manage Regions page — same behavior, same component, two
// call sites. RegionsManagerPage.jsx now imports this instead of defining it locally; nothing about how
// it behaves changed in the move.

// A single override field, styled identically to CurrencyReferenceManagerPage.jsx's own
// LockableIsoField (same locked/unlocked/revert-confirm shape, explicit always-visible buttons rather
// than a checkbox — per that component's own comment, an earlier checkbox-toggle version was dropped
// because "uncheck to relock" was too easy to miss/lose track of, so this page uses the same proven
// buttons instead): locked shows a disabled input plus an "Unlock to edit (from currency)" button;
// unlocked shows an enabled input plus a "↺ Revert to currency default" button that's visible the
// whole time the field is being edited; clicking it raises the inline yes/no confirm before actually
// reverting and re-locking. When no Currency is selected at all there's no default to lock to, so the
// field just renders as a plain always-editable input with no lock affordance.
export function LockableOverrideField({ label, className, hasDefault, locked, defaultValue, revertPending, onUnlock, onRequestRelock, onConfirmRevert, onCancelRevert, children }) {
  return (
    <div className={className}>
      <label className="opt">{label}</label>
      {revertPending ? (
        <div style={{ fontSize: '0.85em', background: '#fff6e6', border: '1px solid #f1c98a', borderRadius: 6, padding: 6 }}>
          <p style={{ margin: '0 0 6px' }}>Revert to currency default ("{defaultValue}")?</p>
          <div className="btn-row" style={{ marginTop: 0 }}>
            <button type="button" className="btn tiny" onClick={onConfirmRevert}>Yes, revert</button>
            <button type="button" className="btn muted tiny" onClick={onCancelRevert}>No, keep editing</button>
          </div>
        </div>
      ) : (
        <>
          {children}
          {hasDefault && (
            <div style={{ marginTop: 3 }}>
              {locked ? (
                <button type="button" className="btn muted tiny" onClick={onUnlock}>Unlock to edit (from currency)</button>
              ) : (
                <button
                  type="button"
                  className="btn muted tiny"
                  style={{ background: '#fff9c4', borderColor: '#e6d264', color: '#5c4d00' }}
                  onClick={onRequestRelock}
                >
                  ↺ Revert to currency default
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Currency select (restricted to NGCP-available/Medusa-matched Currencies, per RegionsManagerPage.jsx's
// own module comment) plus the "Currency overrides" collapsible — auto-filled from whichever Currency is
// picked, with amber highlighting on any field the user has since diverged from that Currency's own
// value. Behavior ported from HierarchyPage.jsx's RegionPanel (its own local state for the same purpose).
export default function RegionCurrencyFields({ form, setForm, currencies, matchedCurrencyOptions, initialCurrencyId }) {
  const [currencySnapshot, setCurrencySnapshot] = useState(
    () => currencyOverrideSnapshot(currencies.find((c) => c.Id === initialCurrencyId))
  );
  // Which override fields are currently unlocked for hand-editing — a field already diverged from the
  // initial Currency's default (e.g. a Region saved before this page tracked overrides, or one edited
  // via the Hierarchy tab) starts unlocked, since it's already overridden whether or not anyone has
  // clicked its "Unlock" button yet.
  const [unlockedFields, setUnlockedFields] = useState(() => {
    const snap = currencyOverrideSnapshot(currencies.find((c) => c.Id === initialCurrencyId));
    if (!snap) return new Set();
    const s = new Set();
    for (const field of CURRENCY_OVERRIDE_FIELDS) {
      const def = snap[field];
      if (def !== null && def !== undefined && String(form[field] ?? '') !== String(def)) s.add(field);
    }
    return s;
  });
  // Which single override field (if any) currently has the "Revert to currency default?" confirm
  // showing — only ever one at a time, same as CurrencyReferenceManagerPage.jsx's own revert prompts.
  const [revertPendingField, setRevertPendingField] = useState(null);
  const [pendingCurrencyId, setPendingCurrencyId] = useState(null);

  // Currency = Default means there's no currency to override, so the fields must always read as empty.
  // applyCurrencyChange() already blanks them out when the user switches TO Default interactively, but an
  // existing Region can be opened for edit with CurrencyId already blank/null while its saved override
  // fields still hold non-empty values from before this locking mechanism existed (or from the Hierarchy
  // tab). Catch that case here too, on mount and whenever the snapshot itself goes away.
  useEffect(() => {
    if (currencySnapshot) return;
    setForm((f) => {
      let changed = false;
      const next = { ...f };
      for (const field of CURRENCY_OVERRIDE_FIELDS) {
        if (next[field] !== '') { next[field] = ''; changed = true; }
      }
      return changed ? next : f;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currencySnapshot]);

  function isOverridden(field) {
    if (!currencySnapshot) return false;
    const def = currencySnapshot[field];
    if (def === null || def === undefined) return false;
    return String(form[field] ?? '') !== String(def);
  }
  function overrideCls(field) { return isOverridden(field) ? ' field-overridden' : ''; }
  function anyOverridden() { return CURRENCY_OVERRIDE_FIELDS.some((field) => isOverridden(field)); }
  // A field with no Currency selected at all has nothing to override FROM, so it stays locked/disabled
  // rather than freely editable — there's no "Unlock to edit (from currency)" without a currency.
  function isUnlocked(field) { return !!currencySnapshot && unlockedFields.has(field); }

  function handleUnlock(field) {
    setUnlockedFields((prev) => new Set(prev).add(field));
  }
  function handleRequestRelock(field) {
    setRevertPendingField(field);
  }
  function handleCancelRevert() {
    setRevertPendingField(null);
  }
  // "Yes, revert" — resets the field back to the current Currency's own value and re-locks it.
  function handleConfirmRevert(field) {
    setForm((f) => ({ ...f, [field]: currencySnapshot ? currencySnapshot[field] : f[field] }));
    setUnlockedFields((prev) => { const next = new Set(prev); next.delete(field); return next; });
    setRevertPendingField(null);
  }

  function applyCurrencyChange(newId) {
    const currency = currencies.find((c) => String(c.Id) === newId);
    const snap = currencyOverrideSnapshot(currency);
    setCurrencySnapshot(snap);
    // Every override field is re-filled from the new Currency's own values below, so nothing is left
    // diverged — every field goes back to locked, and any open revert-confirm prompt is moot.
    setUnlockedFields(new Set());
    setRevertPendingField(null);
    setForm((f) => ({
      ...f,
      CurrencyId: newId,
      // Real Currency picked -> fill from its own values. "Default" (snap is null) -> blank every
      // override field out rather than leaving whatever the previous Currency (or, on an existing
      // Region, stale saved data) had in them — Default means there's no currency to override, so the
      // fields showing empty is what actually matches what gets sent (null) on save.
      ...(snap ? {
        RoundFactor: snap.RoundFactor,
        NumDecimals: snap.NumDecimals,
        OptionalDecimals: snap.OptionalDecimals,
        DecimalSeparator: snap.DecimalSeparator,
        ThousandSeparator: snap.ThousandSeparator,
        LocalCurrencySymbol: snap.LocalCurrencySymbol,
        DisplayCurrencySymbol: snap.DisplayCurrencySymbol,
        RoundingMethod: snap.RoundingMethod ?? f.RoundingMethod,
      } : Object.fromEntries(CURRENCY_OVERRIDE_FIELDS.map((field) => [field, '']))),
    }));
    setPendingCurrencyId(null);
  }

  // Picking "None" or a Currency while nothing is diverged applies straight away; only holds off for
  // confirmation when there's something to actually lose (a real Currency picked while one or more
  // override fields are diverged from the *current* Currency).
  function handleCurrencySelect(newId) {
    if (newId === form.CurrencyId) return;
    if (newId !== '' && anyOverridden()) {
      setPendingCurrencyId(newId);
    } else {
      applyCurrencyChange(newId);
    }
  }
  function confirmCurrencyChange() { applyCurrencyChange(pendingCurrencyId); }
  function cancelCurrencyChange() { setPendingCurrencyId(null); }

  return (
    <div style={{ marginTop: 12 }}>
      <div className="row">
        <div>
          <label className="opt">Currency (NGCP-available)</label>
          <select value={form.CurrencyId} onChange={(e) => handleCurrencySelect(e.target.value)}>
            {/* Per tcpos_region_creation.md row 13: for CurrencyId specifically, blank/null IS the
                documented "Default" sentinel (unlike Country/State, which use null=None + a separate
                -1=Default) — tcPOS then falls back to whatever the system parameters say. This app has
                no way to resolve or display which real currency that ends up being at runtime, so
                picking "Default" here deliberately does NOT auto-fill a currency snapshot — the
                override fields below simply stay locked/disabled, same as the "no currencies available
                at all" case, since there's nothing concrete to show as diverged from. */}
            <option value="">Default</option>
            {matchedCurrencyOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {matchedCurrencyOptions.length === 0 && (
            <p className="hint" style={{ marginTop: 2, color: '#b23b3b' }}>
              No tcPOS currency has a confirmed Medusa match yet — link one first from Currencies — reference list (#/manage/currency-reference).
            </p>
          )}
          <p className="hint" style={{ marginTop: 2 }}>
            Only currencies confirmed available in both tcPOS and Medusa are offered, so a Region's
            Currency can never drift out of sync with the rest of NGCP. "Default" leaves the field
            unset — tcPOS then uses whatever currency the system parameters designate, which this app
            has no way to look up or display.
          </p>
        </div>
      </div>
      {pendingCurrencyId !== null && (
        <p className="desc field-overridden-note" style={{ margin: '8px 0' }}>
          Switching currency will overwrite the override field(s) you've unlocked below and re-lock
          them to the new currency's own values. Switch anyway?
          {' '}
          <button className="btn danger tiny" onClick={confirmCurrencyChange}>Switch and overwrite</button>
          {' '}
          <button className="btn muted tiny" onClick={cancelCurrencyChange}>Cancel</button>
        </p>
      )}
      <details className="advanced" style={{ marginTop: 10 }}>
        <summary>Currency overrides</summary>
        {currencySnapshot ? (
          <p className="desc" style={{ margin: '10px 0 6px' }}>
            Locked to the selected currency's own value by default — click "Unlock to edit" on a field to
            change it. Fields highlighted <span className="field-overridden-note">amber</span> have
            actually been edited away from that currency's value. "↺ Revert to currency default" asks to
            confirm, then restores the currency's own value and re-locks the field.
          </p>
        ) : (
          <p className="desc" style={{ margin: '10px 0 6px' }}>
            {form.CurrencyId === ''
              ? 'Currency is set to "Default" — these fields override a specific Currency\'s own values, so there\'s nothing concrete to override until a real Currency is picked above; they stay disabled while Default is selected.'
              : 'These fields override a Currency\'s own values, so there\'s nothing to override until a Currency is available — link one first from Currencies — reference list (#/manage/currency-reference); they stay disabled until then.'}
          </p>
        )}
        <div className="row">
          <LockableOverrideField
            label="Round factor" className={overrideCls('RoundFactor')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('RoundFactor')} defaultValue={currencySnapshot?.RoundFactor}
            revertPending={revertPendingField === 'RoundFactor'}
            onUnlock={() => handleUnlock('RoundFactor')} onRequestRelock={() => handleRequestRelock('RoundFactor')}
            onConfirmRevert={() => handleConfirmRevert('RoundFactor')} onCancelRevert={handleCancelRevert}
          >
            <input type="number" step="0.01" value={form.RoundFactor} disabled={!isUnlocked('RoundFactor')} onChange={(e) => setForm((f) => ({ ...f, RoundFactor: e.target.value }))} />
          </LockableOverrideField>
          <LockableOverrideField
            label="Decimal digits" className={overrideCls('NumDecimals')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('NumDecimals')} defaultValue={currencySnapshot?.NumDecimals}
            revertPending={revertPendingField === 'NumDecimals'}
            onUnlock={() => handleUnlock('NumDecimals')} onRequestRelock={() => handleRequestRelock('NumDecimals')}
            onConfirmRevert={() => handleConfirmRevert('NumDecimals')} onCancelRevert={handleCancelRevert}
          >
            <input type="number" value={form.NumDecimals} disabled={!isUnlocked('NumDecimals')} onChange={(e) => setForm((f) => ({ ...f, NumDecimals: e.target.value }))} />
          </LockableOverrideField>
          <LockableOverrideField
            label="Optional decimals" className={overrideCls('OptionalDecimals')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('OptionalDecimals')} defaultValue={currencySnapshot?.OptionalDecimals}
            revertPending={revertPendingField === 'OptionalDecimals'}
            onUnlock={() => handleUnlock('OptionalDecimals')} onRequestRelock={() => handleRequestRelock('OptionalDecimals')}
            onConfirmRevert={() => handleConfirmRevert('OptionalDecimals')} onCancelRevert={handleCancelRevert}
          >
            <input type="number" value={form.OptionalDecimals} disabled={!isUnlocked('OptionalDecimals')} onChange={(e) => setForm((f) => ({ ...f, OptionalDecimals: e.target.value }))} />
          </LockableOverrideField>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <LockableOverrideField
            label="Decimal symbol" className={overrideCls('DecimalSeparator')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('DecimalSeparator')} defaultValue={currencySnapshot?.DecimalSeparator}
            revertPending={revertPendingField === 'DecimalSeparator'}
            onUnlock={() => handleUnlock('DecimalSeparator')} onRequestRelock={() => handleRequestRelock('DecimalSeparator')}
            onConfirmRevert={() => handleConfirmRevert('DecimalSeparator')} onCancelRevert={handleCancelRevert}
          >
            <input type="text" maxLength={1} value={form.DecimalSeparator} disabled={!isUnlocked('DecimalSeparator')} onChange={(e) => setForm((f) => ({ ...f, DecimalSeparator: e.target.value }))} />
          </LockableOverrideField>
          <LockableOverrideField
            label="Digit grouping symbol" className={overrideCls('ThousandSeparator')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('ThousandSeparator')} defaultValue={currencySnapshot?.ThousandSeparator}
            revertPending={revertPendingField === 'ThousandSeparator'}
            onUnlock={() => handleUnlock('ThousandSeparator')} onRequestRelock={() => handleRequestRelock('ThousandSeparator')}
            onConfirmRevert={() => handleConfirmRevert('ThousandSeparator')} onCancelRevert={handleCancelRevert}
          >
            <input type="text" maxLength={1} value={form.ThousandSeparator} disabled={!isUnlocked('ThousandSeparator')} onChange={(e) => setForm((f) => ({ ...f, ThousandSeparator: e.target.value }))} />
          </LockableOverrideField>
          <LockableOverrideField
            label="Currency symbol" className={overrideCls('LocalCurrencySymbol')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('LocalCurrencySymbol')} defaultValue={currencySnapshot?.LocalCurrencySymbol}
            revertPending={revertPendingField === 'LocalCurrencySymbol'}
            onUnlock={() => handleUnlock('LocalCurrencySymbol')} onRequestRelock={() => handleRequestRelock('LocalCurrencySymbol')}
            onConfirmRevert={() => handleConfirmRevert('LocalCurrencySymbol')} onCancelRevert={handleCancelRevert}
          >
            <input type="text" maxLength={10} value={form.LocalCurrencySymbol} disabled={!isUnlocked('LocalCurrencySymbol')} onChange={(e) => setForm((f) => ({ ...f, LocalCurrencySymbol: e.target.value }))} />
          </LockableOverrideField>
          <LockableOverrideField
            label="Display currency" className={overrideCls('DisplayCurrencySymbol')} hasDefault={!!currencySnapshot}
            locked={!isUnlocked('DisplayCurrencySymbol')} defaultValue={currencySnapshot?.DisplayCurrencySymbol}
            revertPending={revertPendingField === 'DisplayCurrencySymbol'}
            onUnlock={() => handleUnlock('DisplayCurrencySymbol')} onRequestRelock={() => handleRequestRelock('DisplayCurrencySymbol')}
            onConfirmRevert={() => handleConfirmRevert('DisplayCurrencySymbol')} onCancelRevert={handleCancelRevert}
          >
            <select value={form.DisplayCurrencySymbol} disabled={!isUnlocked('DisplayCurrencySymbol')} onChange={(e) => setForm((f) => ({ ...f, DisplayCurrencySymbol: e.target.value }))}>
              <option value="">None</option>
              {DISPLAY_CURRENCY_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </LockableOverrideField>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <div>
            <label className="opt">Main currency ratio</label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="number" value={form.CurrencyRatioNumerator} onChange={(e) => setForm((f) => ({ ...f, CurrencyRatioNumerator: e.target.value }))} />
              <span>/</span>
              <input type="number" value={form.CurrencyRatioDenumerator} onChange={(e) => setForm((f) => ({ ...f, CurrencyRatioDenumerator: e.target.value }))} />
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
