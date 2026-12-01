// "Add a driver to this week" (2026-11-30, card #3573): the active drivers who aren't rows of a Live week,
// for the board's picker and the bottom of "Who can work extra?". Picking one runs the engine's
// add_driver {by_hand: true} — someone on the standing exclude list joins that one week only (the list
// itself is never written, so future builds still leave them out).
import { inactiveIndex } from './inactive.js';

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const flKey = (s) => { const t = fold(s).replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean); return t.length ? t[0] + '|' + t[t.length - 1] : ''; };

// active = activeListOnce()'s answer {drivers, info} | null; rows = the week's drivers [{name, tid}];
// exclude = the standing exclude list [name] (read only).
// -> [{name, tid, hire_date, excluded}] A–Z: on no row (Transporter ID / exact name / first|last, as lib/inactive.js
// matches), not gone by the week's Sunday (former / offboarded / endDate passed), not being let go (info.pendingTerm).  (pure)
export function notOnWeek(active, rows, weekStartISO, exclude) {
  if (!active || !Array.isArray(active.drivers)) return [];
  const info = active.info && typeof active.info === 'object' ? active.info : {};
  const gone = inactiveIndex(active);
  const tids = new Set(), names = new Set(), fls = new Set();
  for (const r of rows || []) {
    if (!r || r.notScheduled) continue;
    if (r.tid) tids.add(String(r.tid).trim().toUpperCase());
    names.add(fold(r.name));
    if (flKey(r.name)) fls.add(flKey(r.name));
  }
  const exN = new Set((exclude || []).map(fold)), exFl = new Set((exclude || []).map(flKey).filter(Boolean));
  const out = [];
  for (const n of active.drivers) {
    if (typeof n !== 'string' || !n.trim()) continue;
    const d = info[n] && typeof info[n] === 'object' ? info[n] : {};
    const tid = String(d.tid || '').trim();
    if ((tid && tids.has(tid.toUpperCase())) || names.has(fold(n)) || (flKey(n) && fls.has(flKey(n)))) continue;
    if (gone(n, tid, weekStartISO) || d.pendingTerm === true) continue;
    const hire = /^\d{4}-\d{2}-\d{2}/.test(String(d.hireDate || '')) ? String(d.hireDate).slice(0, 10) : '';
    out.push({ name: n.trim(), tid, hire_date: hire, excluded: exN.has(fold(n)) || (!!flKey(n) && exFl.has(flKey(n))) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
