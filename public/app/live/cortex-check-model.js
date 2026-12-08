// "Doesn't match Amazon" on the Live board (2026-12-04, card #4010 / #4234): today's and tomorrow's road drivers vs
// Amazon's roster (roster_cortex/{day}), with whether a push for each difference is on record. The comparison itself
// is the Hub's (jajb.js cortexMismatches, Compass's board_vs_amazon is its Python twin); this file only builds what it
// is given and the words around it. Pure: node tests/cortex_check_test.mjs
import { scheduleToPortal } from '../lib/waves.js';
import { currentName } from '../lib/driver-identity.js';
import { parseISODate, toISODate, addDays } from '../lib/weeks.js';

// the Hub's default person key (jajb.js excuseKey): first|last, letters only, no jr / sr ("Daniel Lee jr Lynch" = "Daniel Lynch")
export function excuseKey(name) {
  const t = String(name || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/)
    .filter((x) => x && !['jr', 'sr', 'ii', 'iii', 'iv'].includes(x));
  return t.length >= 2 ? t[0] + '|' + t[t.length - 1] : '';
}
// with the roster's other names (lib/driver-identity.js): "Greyson Turner" keys as "Grace Ann Turner". null = no roster
export const aliasKey = (ids) => (ids && ids.byTid ? (n) => excuseKey(currentName(ids, n)) : null);

// the dates checked: today and tomorrow, when the shown week (its Sunday) has them -> [ISO]
export function cortexDates(week, today) {
  if (!week || !today) return [];
  const end = toISODate(addDays(parseISODate(week), 6));
  return [today, toISODate(addDays(parseISODate(today), 1))].filter((d) => d >= week && d <= end);
}

// a road shift in a summary cell (what routes_filled counts, Compass _road_cell): a wave, not a backup, not a training helper
const WAVE_RE = /^\s*(\d{1,2}:\d\d)\s*([AP]M)/i;
export const roadCell = (v) => { const s = String(v || ''); return WAVE_RE.test(s) && !/backup/i.test(s) && !/TRAIN helper/.test(s); };
export const cellWave = (v) => { const m = WAVE_RE.exec(String(v || '')); return m ? `${m[1]} ${m[2].toUpperCase()}` : ''; };

// the Assigner's day (assigner_work/{day}): routes {code: {driver, wave, ...}} (or a list) -> {driver name: code};
// null when the day has no routes yet
export function routeCodes(work) {
  const rs = work && work.routes ? (Array.isArray(work.routes) ? work.routes : Object.entries(work.routes).map(([k, r]) => ({ code: k, ...r }))) : [];
  const out = {};
  for (const r of rs) {
    const name = String((r && r.driver) || '').replace(/\s+/g, ' ').trim(), code = String((r && r.code) || '').trim();
    if (name && code && !out[name]) out[name] = code;
  }
  return Object.keys(out).length ? out : null;
}

// the day's road drivers from the week's summary cells -> [{name, wave (the SCHEDULE wave), code?}]
export function boardList(view, day, codes, key) {
  const k = key || excuseKey;
  const codeOf = new Map(Object.entries(codes || {}).map(([n, c]) => [k(n), c]).filter(([kk]) => kk));
  const out = [];
  for (const x of (view && view.drivers) || []) {
    if (x.notScheduled) continue;
    const v = (x.cells || {})[day];
    if (!roadCell(v)) continue;
    const code = codeOf.get(k(x.name));
    out.push({ name: x.name, wave: cellWave(v), ...(code ? { code } : {}) });
  }
  return out;
}

// a day the board marks as missed: called out, no-show, sent home (the morning report's marks)
export const AWAY_RE = /^\s*(Called out|No-show|Sent home)\b/i;
// one day: the Hub's comparison. check = watchCortexCheck's {cortex, swaps, byhand}; compare = jajb.js cortexMismatches.
// isToday (2026-12-04, Jose: "these people called off ... marked in the morning report"): today, Amazon keeps a driver
// who called off on its roster - that is not a mismatch, so "Amazon has X; the board doesn't" is left out for them.
// -> {checked, readAt, items} | null while Amazon's roster is still loading
export function dayResult(compare, view, day, check, codes, key, isToday) {
  if (!check || check.cortex === undefined) return null;
  const res = compare(boardList(view, day, codes, key), check, { toPortal: scheduleToPortal, ...(key ? { key } : {}) });
  if (!isToday || !res || !res.checked) return res;
  const k = key || excuseKey;
  const away = new Set(((view && view.drivers) || []).filter((x) => AWAY_RE.test(String((x.cells || {})[day] || ''))).map((x) => k(x.name)).filter(Boolean));
  return away.size ? { ...res, items: res.items.filter((it) => !(it.kind === 'not_on_board' && away.has(it.key))) } : res;
}

/* Dismiss (2026-12-04, Jose: "a warning that doesn't give me a resolution"): a warning someone looked at and let go is
   hidden in this browser - for that day, while it says the same thing (a new difference shows again). */
const LS_DISMISS = 'cx_dismiss_v1';
function dismissLoad() { try { const d = JSON.parse(localStorage.getItem(LS_DISMISS) || '{}'); return d && typeof d === 'object' ? d : {}; } catch (e) { return {}; } }
export const isDismissed = (date, item) => (dismissLoad()[date] || {})[item.key] === item.says;
export function dismiss(date, item, today) {
  const d = dismissLoad();
  d[date] = { ...(d[date] || {}), [item.key]: item.says };
  for (const k of Object.keys(d)) if (today && k < today) delete d[k];
  try { localStorage.setItem(LS_DISMISS, JSON.stringify(d)); } catch (e) { /* private window: nothing kept */ }
}
// the push line under a warning
export function pushLine(p) {
  const s = (p && p.state) || 'none';
  if (s === 'waiting') return `Push waiting (by ${p.by || 'someone'})`;
  if (s === 'failed') return `Push failed: ${p.why || 'no reason given'}`;
  if (s === 'done_differs') return `Pushed by ${p.by || 'someone'}, but Amazon still differs`
    + (p.afterRead ? ' — Amazon\'s roster was read before the push; read it again' : '');
  if (s === 'by_hand') return `Marked done in Cortex by ${p.by || 'someone'}`;
  return 'Not pushed to Amazon';
}

// two items whose moves are a trade (each takes the other's route) -> Map(item -> its partner)
export function tradePairs(items, key) {
  const k = key || excuseKey;
  const who = (m) => [m.on, ...(m.also || [])].map(k).filter(Boolean);
  const list = (items || []).filter((it) => it.move);
  const out = new Map();
  for (const a of list) {
    if (out.has(a)) continue;
    const b = list.find((o) => o !== a && !out.has(o) && o.move.code !== a.move.code
      && who(o.move).includes(k(a.move.off)) && who(a.move).includes(k(o.move.off)));
    if (b) { out.set(a, b); out.set(b, a); }
  }
  return out;
}

// the confirm question
export const pushAsk = (moves) => `Push ${moves.map((m) => `${m.on} onto ${m.code}`).join(' and ')} in Amazon?`;

/* Rostered in Amazon (2026-12-08, Jose: a different mark from Route Tracker's green when a driver is rostered to Amazon -
   done the day before by the bookmark or the Operations app's Week plan). Both end up on Amazon's page, and Amazon's page
   is what roster_cortex/{day} keeps (a Week plan save reads it again at once; the 3 PM read and "Read Amazon again" catch
   a bookmark run). check.cortex = that day's doc -> (driver {name, tid}) -> {time, route, svc} | undefined; null when the
   day hasn't been read. key: name -> person key (aliasKey / excuseKey). Pure. */
export function rosteredIndex(cortex, key) {
  if (!cortex || !Array.isArray(cortex.services)) return null;
  const k = key || excuseKey;
  const byKey = new Map(), byTid = new Map();
  for (const sv of cortex.services) for (const r of (sv && Array.isArray(sv.rows) ? sv.rows : [])) {
    const name = String((r && r.driver) || '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const row = { name, time: String((r && r.time) || '').trim(), route: String((r && r.route) || '').trim(), svc: String((sv && sv.name) || '').trim() };
    const t = String((r && r.tid) || '').trim(), kk = k(name);
    if (t && !byTid.has(t)) byTid.set(t, row);
    if (kk && !byKey.has(kk)) byKey.set(kk, row);
  }
  return (d) => {
    const t = d && d.tid ? String(d.tid).trim() : '';
    return (t && byTid.get(t)) || byKey.get(k((d && d.name) || '')) || undefined;
  };
}
// the hover words for a rostered day
export const rosteredTip = (a) => 'Rostered in Amazon' + [a.time, a.route, a.svc].filter(Boolean).map((s) => ' · ' + s).join('');
