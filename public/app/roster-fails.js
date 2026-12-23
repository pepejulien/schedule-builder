// Roster bookmark: the record of Live board updates that failed (Jose 2026-12-23; spec:
// docs/roster-bookmarklet.md "Failed updates are kept"). Every failed update becomes a line in that
// week's change log (kind "rosterfail"), with who ran the bookmark, the drivers and the reason.
//
// Two ways in:
//  - the app window made (or refused) the change itself: it writes the line right away;
//  - the change never got to the app (Amazon's page reloaded too early, pop-up blocked, not signed in):
//    public/roster.js keeps it on Amazon's side and hands it over the next time the bookmark is clicked.
// This computer remembers what became of each update by its id ("got" | "ok" | "logged"), so an update
// that worked is never called failed and a failure is never written twice.
//
// failLines() / checkPending() / sortPending() are pure: tests/roster_fails_test.mjs.
import { addLiveLog } from './api.js';

const KEY = 'jajb-roster-seen';
const KEEP = 100;
const WORKING_MS = 3 * 60000;                       // "got" and younger than this = still being saved
const TIME_RE = /^(1[0-2]|[1-9]):[0-5]\d [AP]M$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[\w-]{6,40}$/;
export const LOST = "Amazon's page was closed or reloaded before the Live board got the changes";
export const CUT = 'the Live board window was closed before it finished';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${DAYS[new Date(y, m - 1, d).getDay()]} ${MON[m - 1]} ${d}`; };
const clock = (ms) => { const t = new Date(ms), h = t.getHours(); return `${MON[t.getMonth()]} ${t.getDate()}, ${h % 12 || 12}:${String(t.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

// [{name, from?, to?, why}] -> change-log lines [{text, kind}], one per reason, cut to fit a log line.
// at = when it was tried, only for one written later than it happened.
export function failLines(iso, items, at) {
  const by = new Map();
  for (const x of items || []) {
    const why = String(x.why || 'no reason given').replace(/\.\s*$/, '').slice(0, 200);
    if (!by.has(why)) by.set(why, []);
    by.get(why).push(x.to ? `${x.name} ${x.from ? x.from + ' -> ' : '-> '}${x.to}` : x.name);
  }
  const out = [];
  for (const [why, names] of by) {
    const head = `Roster bookmark: Live board NOT updated for ${shortDay(iso)}${at ? ` (tried ${clock(at)})` : ''}: `, tail = ` — ${why}`;
    let row = [];
    const flush = () => { if (row.length) out.push({ text: head + row.join(', ') + tail, kind: 'rosterfail' }); row = []; };
    for (const n of names) {
      if (row.length && (head + [...row, n].join(', ') + tail).length > 580) flush();
      row.push(n);
    }
    flush();
  }
  return out;
}

// What Amazon's page handed over -> only well-formed updates (it comes from another site).
export function checkPending(list) {
  if (!Array.isArray(list)) return [];
  const okName = (n) => typeof n === 'string' && !!n.trim() && n.length <= 120;
  return list.slice(-20).filter((p) => p && typeof p === 'object' && ID_RE.test(String(p.id || ''))
    && ISO_RE.test(String(p.date || '')) && ISO_RE.test(String(p.week || '')) && Number.isFinite(p.at)
    && Array.isArray(p.moves) && p.moves.length > 0 && p.moves.length <= 200
    && p.moves.every((m) => m && okName(m.name) && TIME_RE.test(m.from) && TIME_RE.test(m.to)))
    .map((p) => ({ id: p.id, date: p.date, week: p.week, at: p.at, why: typeof p.why === 'string' ? p.why.slice(0, 200) : '',
      moves: p.moves.map((m) => ({ name: m.name.trim(), from: m.from, to: m.to })) }));
}

// pending updates + what this computer remembers -> {done: [ids to forget], write: [{...p, why}]};
// one still being saved is in neither (it is looked at again next time)
export function sortPending(pending, seen, now) {
  const done = [], write = [];
  for (const p of pending) {
    const s = seen[p.id];
    if (s && (s.s === 'ok' || s.s === 'logged')) done.push(p.id);
    else if (s && now - s.at < WORKING_MS) continue;
    else write.push({ ...p, why: s ? CUT : p.why || LOST });
  }
  return { done, write };
}

function readSeen() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } }
export function markSeen(id, s) {
  if (!ID_RE.test(String(id || ''))) return;
  try {
    const all = { ...readSeen(), [id]: { s, at: Date.now() } };
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP))));
  } catch { /* storage off: at worst a failure is written twice */ }
}

// Writes the lines; true once they are in. Never throws and never holds the bookmark up for long.
export async function writeFails(week, iso, items, at) {
  const lines = failLines(iso, items, at);
  if (!lines.length) return true;
  try {
    let t;
    const late = new Promise((_, no) => { t = setTimeout(() => no(new Error('no answer')), 8000); });
    await Promise.race([addLiveLog(week, lines), late]).finally(() => clearTimeout(t));
    return true;
  } catch (e) { console.warn('roster bookmark: the failed update could not be written down', e); return false; }
}

// The updates Amazon's page kept -> written down; resolves the ids it can forget.
export async function writePending(list) {
  const { done, write } = sortPending(checkPending(list), readSeen(), Date.now());
  for (const p of write) {
    if (await writeFails(p.week, p.date, p.moves.map((m) => ({ ...m, why: p.why })), p.at)) { markSeen(p.id, 'logged'); done.push(p.id); }
  }
  return done;
}
