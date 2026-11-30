// UC-S-60 helpers — KEEP IDENTICAL to SimulatorFleetService.InternalReference in backend/SimulatorFleet.cs: the
// backend works out the internal reference it stores and writes to Odoo, this file only previews it.

export const UNASSIGNED = 'Unassigned';

// Number as the backend stores it: 1..999. null when empty/invalid.
export function normaliseNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,3}$/.test(s) || Number(s) === 0) return null;
  return Number(s);
}

export const twoDigits = (n) => (n === null || n === undefined || n === '' ? '' : String(n).padStart(2, '0'));

// Model §5: "Sim" + the number on two digits + the lounge's short name, "Unassigned" when either is missing.
export function internalReference(number, loungeShortName) {
  if (!number || !loungeShortName || !String(loungeShortName).trim()) return UNASSIGNED;
  return `Sim ${twoDigits(number)} ${String(loungeShortName).trim()}`;
}
