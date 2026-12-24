// Hide the Live board's "Left the company — shifts to cover" box (2026-11-28, Misty's idea, card #3195): a Hide /
// Show button on its header (the week grid and the phone's day view share it). Display only: the rows, the marks
// and the shifts stay as they are. Kept on this device per login (localStorage, like alert-hide.js):
// {hidden: true, keys: [sorted 'name|date' of the open shifts the box showed when it was hidden]}.
// Hidden, it stays a one-line header; a shift that isn't in `keys` (someone new left, a new open shift) shows as an
// orange "+N new" chip on it, so nothing is missed. Show clears it. No login = nothing remembered (shown).
// The "Inactive on Amazon" box above it (2026-12-24, request #3577) folds with the same button and saved value, but a
// shift there for today or tomorrow is never folded away (staysShown).
import { isInactive } from '../lib/inactive.js';
import { parseISODate, toISODate, addDays } from '../lib/weeks.js';

const STORE = 'sb-live-hide-left:';

// gone = the driver's goneOn answer that day -> true = this shift shows even with Hide on   (pure)
export const staysShown = (gone, date, todayISO) => isInactive(gone) && !!todayISO
  && (date === todayISO || date === toISODate(addDays(parseISODate(todayISO), 1)));

// rows = [{name, date}] (the open shifts shown) -> sorted unique 'name|date'
export const leftKeys = (rows) => [...new Set((rows || []).filter((r) => r && r.name && r.date).map((r) => `${r.name}|${r.date}`))].sort();

// the keys not there when it was hidden
export const newLeftKeys = (saved, keys) => (saved && saved.hidden
  ? (keys || []).filter((k) => !(Array.isArray(saved.keys) && saved.keys.includes(k))) : []);

export function loadLeftHide(uid) {
  if (!uid) return { hidden: false, keys: [] };
  try {
    const v = JSON.parse(localStorage.getItem(STORE + uid) || 'null');
    return v && v.hidden ? { hidden: true, keys: Array.isArray(v.keys) ? v.keys.filter((k) => typeof k === 'string') : [] } : { hidden: false, keys: [] };
  } catch { return { hidden: false, keys: [] }; }
}
export function saveLeftHide(uid, v) {
  if (!uid) return;
  try {
    if (v && v.hidden) localStorage.setItem(STORE + uid, JSON.stringify({ hidden: true, keys: [...new Set((v.keys || []).map(String))].sort() }));
    else localStorage.removeItem(STORE + uid);
  } catch { /* private window */ }
}
