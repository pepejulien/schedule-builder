// Who a per-driver record belongs to after a rename (request #1714, 2026-11-27). Days off (schedule_timeoff),
// Driver preferences (schedule/drivers), locked days (schedule_locks) and day-off reviews (timeoff_reviews) are
// filed under the driver's NAME (reviews also carry the Transporter ID). When Amazon renames a driver (Cara Lea
// Amos → Cara Lea Wildman, same TID) the Hub's roster sync keeps the same roster record, makes the new name
// current and keeps the old one in its `aliases` — so every screen asks this file for the CURRENT name. Read time
// only: nothing stored is ever rewritten, moved or deleted here (a Remove / a note goes to the record as filed).
// Order: Transporter ID, then the exact current name (case / spaces / accents folded), then an old name (roster
// alias) only one driver has. No match = the name as filed; the callers' own matching (matchName) runs after.
//   info = dispatch/lists.driverInfo (api.js activeListOnce().info): {currentName: {tid, aliases?: [oldName], ...}}
// Pure, except loadDriverIds (it imports api.js lazily, so node tests load this file).

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const tidKey = (t) => String(t || '').trim().toUpperCase();
const flKey = (s) => { const t = fold(s).replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean); return t.length ? t[0] + '|' + t[t.length - 1] : ''; };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// info -> ids {byTid, byName, byAlias, byAliasFl} (an ids already built passes through; null / {} = knows nobody)
// 2026-12-02 (owner: "make sure this works everywhere"): `aliases` is now the shared "other names" list — a roster
// old name AND Route Tracker's other spellings of the same driver (Grace Ann Turner is "Greyson Turner" on Cortex
// routes, the Assigner's EDV list and Compass). So an alias also matches by first + last (byAliasFl: "Cara Amos"
// finds the alias "Cara Lea Amos"), only when one driver has it and it isn't the first + last of anyone's current
// name — and an alias that is the first + last of ANOTHER driver's current name is no alias at all (never a guess).
export function driverIds(info) {
  if (info && info.byTid instanceof Map) return info;
  const ids = { byTid: new Map(), byName: new Map(), byAlias: new Map(), byAliasFl: new Map() };
  const rows = Object.entries(info && typeof info === 'object' ? info : {})
    .map(([n, d]) => [String(n || '').replace(/\s+/g, ' ').trim(), d && typeof d === 'object' ? d : {}]).filter(([n]) => n);
  const nameFl = new Map();                             // first|last of current names -> Set(name)
  for (const [n, d] of rows) {
    ids.byName.set(fold(n), n);
    if (tidKey(d.tid)) ids.byTid.set(tidKey(d.tid), n);
    const k = flKey(n);
    if (k) nameFl.set(k, (nameFl.get(k) || new Set()).add(n));
  }
  const othersFl = (k, n) => [...(nameFl.get(k) || [])].some((m) => m !== n);
  const dup = new Set(), dupFl = new Set();
  for (const [n, d] of rows) {
    for (const a of Array.isArray(d.aliases) ? d.aliases : []) {
      const f = fold(a), k = flKey(a);
      if (!f || ids.byName.has(f)) continue;            // someone's current name is never another's old one
      if (k && othersFl(k, n)) continue;                // nor another driver's first + last
      if (ids.byAlias.has(f) && ids.byAlias.get(f) !== n) dup.add(f); else ids.byAlias.set(f, n);
      if (!k || nameFl.has(k)) continue;                // their own first + last: the callers' own matching finds it
      if (ids.byAliasFl.has(k) && ids.byAliasFl.get(k) !== n) dupFl.add(k); else ids.byAliasFl.set(k, n);
    }
  }
  for (const f of dup) ids.byAlias.delete(f);           // an old name two drivers had matches neither
  for (const k of dupFl) ids.byAliasFl.delete(k);
  return ids;
}

// -> {name: the current name, via: 'tid' | 'name' | 'alias'} | null (the roster doesn't know them)
export function whoIs(ids, name, tid) {
  if (!ids || !ids.byTid) return null;
  const t = tidKey(tid);
  if (t && ids.byTid.has(t)) return { name: ids.byTid.get(t), via: 'tid' };
  const f = fold(name);
  if (!f) return null;
  if (ids.byName.has(f)) return { name: ids.byName.get(f), via: 'name' };
  if (ids.byAlias.has(f)) return { name: ids.byAlias.get(f), via: 'alias' };
  const k = flKey(name);                                // first + last of one driver's alias (2026-12-02)
  if (k && ids.byAliasFl && ids.byAliasFl.has(k)) return { name: ids.byAliasFl.get(k), via: 'alias' };
  return null;
}

// 2026-12-02: one driver, several names — does `a` (a name, optionally its Transporter ID) name the same driver as
// `b`? Exact name (folded) first; else both resolve (whoIs) to the same current name. Unknown names only match
// exactly. The callers keep their own first|last match for names the roster doesn't know.
export function sameDriver(ids, a, b, tidA, tidB) {
  if (fold(a) && fold(a) === fold(b)) return true;
  const x = whoIs(ids, a, tidA), y = x && whoIs(ids, b, tidB);
  return !!(x && y && x.name === y.name);
}

// The current name; the name as filed (trimmed) when the roster doesn't know it.
export function currentName(ids, name, tid) {
  const w = whoIs(ids, name, tid);
  return w ? w.name : String(name == null ? '' : name).trim();
}

// Filed under an old name? -> the current name, '' when it is the current one (or unknown).
export function renamedTo(ids, name, tid) {
  const w = whoIs(ids, name, tid);
  return w && fold(w.name) !== fold(name) ? w.name : '';
}

// In-memory copies with each record under the current name; one filed under an old name keeps it in `filedAs`.
// days off {"<day>|<name>": {name, day, ...}}
export function renameTimeoff(timeoff, ids) {
  if (!timeoff || typeof timeoff !== 'object' || !ids) return timeoff;
  const out = {};
  for (const [k, t] of Object.entries(timeoff)) {
    const to = t && t.name ? renamedTo(ids, t.name, t.tid) : '';
    out[k] = to ? { ...t, name: to, filedAs: t.name } : t;
  }
  return out;
}
// day-off reviews [{tid, name, day, status, ...}]
export function renameReviews(reviews, ids) {
  if (!Array.isArray(reviews) || !ids) return reviews;
  return reviews.map((r) => {
    const to = r && r.name ? renamedTo(ids, r.name, r.tid) : '';
    return to ? { ...r, name: to, filedAs: r.name } : r;
  });
}
// locked days {"<date>|<driverKey>": {driverKey, date, trainer, ...}} (a trainer's old name too)
export function renameLocks(locks, ids) {
  if (!locks || typeof locks !== 'object' || !ids) return locks;
  const out = {};
  for (const [k, l] of Object.entries(locks)) {
    if (!l || !l.driverKey) { out[k] = l; continue; }
    const to = renamedTo(ids, l.driverKey), tr = l.trainer ? renamedTo(ids, l.trainer) : '';
    out[k] = to || tr ? { ...l, ...(to ? { driverKey: to, filedAs: l.driverKey } : {}), ...(tr ? { trainer: tr } : {}) } : l;
  }
  return out;
}
// the Driver preferences doc {v, drivers: {name: Pref}}: an old name's preference counts for the current name
// when the current name has none of its own
export function renamePrefs(doc, ids) {
  if (!doc || !doc.drivers || typeof doc.drivers !== 'object' || !ids) return doc;
  const drivers = {}, moved = [];
  for (const [n, p] of Object.entries(doc.drivers)) {
    if (renamedTo(ids, n)) moved.push([n, p]); else drivers[n] = p;
  }
  if (!moved.length) return doc;
  const have = new Set(Object.keys(drivers).map(fold));
  for (const [n, p] of moved) {
    const to = renamedTo(ids, n);
    if (!have.has(fold(to))) { drivers[to] = p; have.add(fold(to)); }
  }
  return { ...doc, drivers };
}

// "Sat 12/5"
const dayText = (iso) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return `${DAYS[new Date(y, m - 1, d).getDay()]} ${m}/${d}`;
};

// Everything still filed under an old name, from fromISO on ('' = any day; a preference has no date):
// [{old, current, what, date}] by date ('' first), then name. src = {timeoff: {"<day>|<name>": t}, reviews: [r],
// locks: {"<date>|<key>": l}, prefs: {drivers}} — any of them may be missing.
export function oldNameRows(ids, { timeoff, reviews, locks, prefs } = {}, fromISO = '') {
  const out = [];
  const seen = new Set();
  const add = (old, tid, what, date) => {
    const current = renamedTo(ids, old, tid);
    if (!current || (date && fromISO && date < fromISO)) return;
    const k = `${fold(old)}|${what}|${date}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ old: String(old).trim(), current, what, date: date || '' });
  };
  for (const t of Object.values(timeoff || {})) if (t && t.name && t.day && !t.closed) add(t.name, t.tid, 'day off', t.day);
  for (const r of reviews || []) {
    if (r && r.name && r.day && (r.status === 'pending' || r.status === 'approved')) {
      add(r.name, r.tid, r.status === 'pending' ? 'day-off request waiting' : 'day-off request approved', r.day);
    }
  }
  for (const l of Object.values(locks || {})) {
    if (!l || !l.date) continue;
    if (l.driverKey) add(l.driverKey, '', 'locked day', l.date);
    if (l.trainer) add(l.trainer, '', 'locked training day (trainer)', l.date);
  }
  for (const n of Object.keys((prefs && prefs.drivers) || {})) add(n, '', 'driver preferences', '');
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.old.localeCompare(b.old)));
}

// "Filed under an old name: Cara Lea Amos is now Cara Lea Wildman — day off on Sat 12/5"
export const oldNameLine = (r) => `Filed under an old name: ${r.old} is now ${r.current} — ${r.what}${r.date ? ` on ${dayText(r.date)}` : ''}`;

// dispatch/lists as activeListOnce() hands it over ({drivers, info, left}), read once and kept for a few minutes
// (null = couldn't read it: nobody is renamed, nobody is inactive)
let listCache = null;
export function loadActiveList() {
  if (!listCache || Date.now() - listCache.at > 5 * 60e3) {
    listCache = { at: Date.now(), p: import('../api.js').then((api) => api.activeListOnce()).then((x) => x || null, () => null) };
  }
  return listCache.p;
}
export const loadDriverInfo = () => loadActiveList().then((x) => (x && x.info) || null);
export const loadDriverIds = () => loadDriverInfo().then(driverIds);
