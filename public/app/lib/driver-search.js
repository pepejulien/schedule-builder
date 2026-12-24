// The one name search of every "Search a driver" box (2026-12-24, request #3593: "Kelly Barnes" didn't find Kelly Lee
// Barnes, and someone inactive on Amazon was hidden even when searched for). docs/driver-search.md.
// Pure, for the tests. Display only: a search never changes anything saved.
import { inactiveIndex, isInactive } from './inactive.js';

const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const flKey = (s) => { const t = fold(s).replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean); return t.length ? t[0] + '|' + t[t.length - 1] : ''; };

// Every word typed is somewhere in the name (or in one of their other names), any order, case and accents aside.
// Nothing typed = everyone.
export function nameMatch(q, name, others = []) {
  const words = fold(q).split(' ').filter(Boolean);
  if (!words.length) return true;
  return [name, ...(others || [])].some((n) => { const f = fold(n); return words.every((w) => f.includes(w)); });
}

// A row of a driver list: a typed search decides alone, so it also finds the people the list hides
// (left / inactive on Amazon); nothing typed = the list as it is.
export const rowShown = (q, name, hidden, others) => (fold(q) ? nameMatch(q, name, others) : !hidden);

// active = activeListOnce()'s answer {drivers, info, left} | null -> (name, tid) => every name the roster has for them
// (current + aliases; a Transporter ID first, then the exact name, then an old name). [] = the roster doesn't know them.
export function otherNames(active) {
  const rows = [(active || {}).info, (active || {}).left].flatMap((o) => Object.entries(o && typeof o === 'object' ? o : {}))
    .map(([n, d]) => ({ n, tid: String((d && d.tid) || '').trim().toUpperCase(), al: d && Array.isArray(d.aliases) ? d.aliases : [] }));
  const byTid = new Map(), byName = new Map(), byAlias = new Map();
  const put = (m, k, v) => { if (k && !m.has(k)) m.set(k, v); };
  for (const r of rows) put(byName, fold(r.n), r);
  for (const r of rows) {
    r.all = [r.n, ...r.al.filter((a) => !byName.has(fold(a)))];   // someone's current name is never another's old one
    put(byTid, r.tid, r);
    for (const a of r.all.slice(1)) put(byAlias, fold(a), r);
  }
  return (name, tid) => {
    const r = byTid.get(String(tid || '').trim().toUpperCase()) || byName.get(fold(name)) || byAlias.get(fold(name));
    return r ? r.all : [];
  };
}

// The drivers inactive on Amazon (isInactive: never someone who really left) that `names` doesn't have yet: once
// they're off the newest week, only dispatch/lists.leftInfo still knows them. -> [name]
export function missingInactive(active, names) {
  const gone = inactiveIndex(active), of = otherNames(active);
  const have = new Set((names || []).map(fold));
  const haveFl = new Set((names || []).filter((n) => isInactive(gone(n, ''))).map(flKey));
  const out = [];
  for (const [n, d] of Object.entries((active && active.left) || {})) {
    const tid = (d && d.tid) || '';
    if (!isInactive(gone(n, tid)) || haveFl.has(flKey(n)) || [n, ...of(n, tid)].some((a) => have.has(fold(a)))) continue;
    out.push(n);
  }
  return out;
}
