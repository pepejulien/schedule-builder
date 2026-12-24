// Drivers who have left (2026-11-22, card #1426) — ONE test for every screen that asks "is this person
// still with us?" (the Live board's rows, the weekly build's driver list; the time-off card should use it
// too). Inactive on a day = the cloud roster (Hub roster/<id>) has them status 'former' OR Amazon
// 'offboarded' OR an endDate before that day. The schedule can't read roster/* itself: it reads
// Firestore dispatch/lists (activeListOnce), whose `drivers` are exactly the status-active people Amazon
// hasn't offboarded (roster_sync.dispatch_list) — so "not on that list" covers former + offboarded — and
// whose driverInfo[name].endDate (when the Hub sends it) covers the last rule.
// Never a guess against someone: no list (not read / not readable) = nobody is inactive, and a name
// that matches anyone on the list by Transporter ID, exact name or first|last counts as on it.
// Only a positive sign (2026-12-15, Misty's idea: two new hires of 12/15 showed under "Left the company"):
// a new hire isn't on `drivers` until Amazon's People export lists them active, so "not on the list" alone
// can't mean left. When dispatch/lists carries `leftInfo` {name: {tid, endDate, aliases}} (the roster's
// drivers who are former or Amazon-offboarded), someone off `drivers` is gone only if they match an entry
// there; anyone else (new, not on Amazon yet, no record) stays. A list written before that field = the old rule.
// Left or only inactive (2026-12-24, request #3577: McCloy suspended, Barnes on workers' comp, both shown as "Left"):
// a leftInfo entry with an endDate = left (why 'roster'); a blank endDate = off Amazon's active list, departure not
// confirmed (why 'amazon') — never worded as "left". Both are truthy = can't work, so the build leaves out both.

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const flKey = (s) => { const t = fold(s).replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean); return t.length ? t[0] + '|' + t[t.length - 1] : ''; };

// active = activeListOnce()'s answer {drivers: [name], info: {name: {tid, hireDate, cert, endDate?}}, left?: {name: {tid, endDate, aliases}}} | null
// -> (name, tid, dateISO) => false | {why: 'roster' | 'amazon' | 'end', endDate?}   (pure)
export function inactiveIndex(active) {
  if (!active || !Array.isArray(active.drivers) || !active.drivers.length) return () => false;
  const info = active.info && typeof active.info === 'object' ? active.info : {};
  const byName = new Map(), byFl = new Map(), byTid = new Map();
  for (const n of active.drivers) {
    const d = info[n] && typeof info[n] === 'object' ? info[n] : {};
    const end = /^\d{4}-\d{2}-\d{2}/.test(String(d.endDate || '')) ? String(d.endDate).slice(0, 10) : '';
    // two people sharing a first|last: the later end date (none = still here) wins
    const keep = (m, k) => { if (!k) return; const had = m.get(k); m.set(k, had === undefined ? end : !had || !end ? '' : had > end ? had : end); };
    keep(byName, fold(n));
    keep(byFl, flKey(n));
    if (d.tid) keep(byTid, String(d.tid).trim().toUpperCase());
  }
  // the positive sign: the roster's former / offboarded drivers (null = an older list without it -> the old rule)
  const leftOf = active.left && typeof active.left === 'object' ? active.left : null;
  const lTid = new Map(), lName = new Map(), lFl = new Map();   // TID / name / first|last -> {tid ('' = none), why}
  for (const [n, d0] of Object.entries(leftOf || {})) {
    const d = d0 && typeof d0 === 'object' ? d0 : {};
    const lt = String(d.tid || '').trim().toUpperCase();
    const e = { tid: lt, why: /^\d{4}-\d{2}-\d{2}/.test(String(d.endDate || '')) ? 'roster' : 'amazon' };
    if (lt && !lTid.has(lt)) lTid.set(lt, e);
    for (const a of [n, ...(Array.isArray(d.aliases) ? d.aliases : [])]) {
      if (!lName.has(fold(a))) lName.set(fold(a), e);
      if (flKey(a) && !lFl.has(flKey(a))) lFl.set(flKey(a), e);
    }
  }
  const left = (name, t) => {     // -> the why, or '' = still here
    if (!leftOf) return 'roster';
    if (t && lTid.has(t)) return lTid.get(t).why;
    const e = lName.has(fold(name)) ? lName.get(fold(name)) : lFl.get(flKey(name));
    return e && (!t || !e.tid || e.tid === t) ? e.why : '';     // a different Transporter ID = someone else
  };
  return (name, tid, dateISO) => {
    const t = String(tid || '').trim().toUpperCase();
    const end = t && byTid.has(t) ? byTid.get(t) : byName.has(fold(name)) ? byName.get(fold(name)) : byFl.get(flKey(name));
    if (end === undefined) { const why = left(name, t); return why ? { why } : false; }
    return end && dateISO && end < dateISO ? { why: 'end', endDate: end } : false;
  };
}

// The weekly build (Amazon's availability export): the names gone for the whole week — offboarded /
// former, or their end date before its Sunday; and (2026-12-13) someone being let go (driverInfo.pendingTerm, no
// last day on file — a last day is handled by the end-date rules). -> [name]   (pure)
export function goneForWeek(names, active, weekStartISO) {
  const gone = inactiveIndex(active);
  const info = (active && active.info) || {};
  const isHeld = (n) => !!(info[n] && info[n].pendingTerm === true && !info[n].endDate);
  const held = new Set(), heldFl = new Set();
  for (const n of Object.keys(info)) if (isHeld(n)) { held.add(fold(n)); if (flKey(n)) heldFl.add(flKey(n)); }
  // a first|last someone still working shares matches nobody (never a guess against someone)
  for (const n of (active && active.drivers) || []) if (!isHeld(n)) heldFl.delete(flKey(n));
  return (names || []).filter((n) => gone(n, '', weekStartISO) || held.has(fold(n)) || heldFl.has(flKey(n)));
}

// ... and the ones whose last day falls inside the week (2026-11-22, card #1733): here on its Sunday, gone by
// its Saturday. -> {name: endDate 'YYYY-MM-DD'} — the build makes every day after endDate a hard day off.  (pure)
export function lastDaysInWeek(names, active, weekStartISO) {
  const gone = inactiveIndex(active);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(weekStartISO || ''));
  if (!m) return {};
  const sat = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 6)).toISOString().slice(0, 10);
  const out = {};
  for (const n of names || []) {
    const g = !gone(n, '', weekStartISO) && gone(n, '', sat);
    if (g && g.why === 'end') out[n] = g.endDate;
  }
  return out;
}

// A day on the schedule that is real work to cover: a route, backup, training, dispatch or meeting.
// Empty, Unavailable and a call-out / no-show / day-off mark are not.
export function isWorkCell(v) {
  const s = String(v || '');
  return !!s && s !== 'Unavailable' && !/^(Called out|No-show|Day off)$/.test(s);
}

// A shift a driver who left still leaves to cover (2026-11-28, card #3195): a day from today on, and either
//   * the shift the board's "left the company" took off (leftWas, the mark's `was`) while that day is still short —
//     a backup: backup_filled < backup, else routes_filled < routes (someone given it = covered), or
//   * a shift still on the schedule under them (a work cell): they won't come, so it is open as long as it's there.
// Past days never count. The caller passes only the days the driver is gone on.  (pure)
// dd = a view day {date, routes, routes_filled, backup, backup_filled}
export function openLeftShift(cellValue, leftWas, dd, todayISO) {
  if (!dd || !dd.date || (todayISO && dd.date < todayISO)) return false;
  if (isWorkCell(cellValue)) return true;
  if (!leftWas) return false;
  return /backup/i.test(String(leftWas)) ? (Number(dd.backup_filled) || 0) < (Number(dd.backup) || 0)
    : (Number(dd.routes_filled) || 0) < (Number(dd.routes) || 0);
}

// off Amazon's active list, but nobody confirmed they left (suspended, on leave, workers' comp…)
export const isInactive = (g) => !!g && g.why === 'amazon';
export const leftChip = (g) => (isInactive(g) ? 'Inactive on Amazon' : 'Left');

export const leftTip =(g) => (g && g.why === 'end' ? `Left the company (last day ${g.endDate}) — give this shift to someone else`
  : g && g.why === 'left' ? 'Left the company — give this shift to someone else'
  : isInactive(g) ? "Amazon doesn't have this driver as active, so they can't take a route. Take the shift off or give it to someone else."
  : 'No longer with us (Amazon offboarded or marked former on the roster) — give this shift to someone else');

// the same chip where there is no shift to give away: Driver preferences and a week not built yet (2026-12-24, #3593)
export const INACTIVE_NOTE = "Amazon doesn't have this driver as active (suspended, on leave…). The build leaves them out; their preferences and days off are kept.";

// A day's head counts without the drivers who left (2026-12-08, Jose: JoeDon Nippert): someone offboarded on the
// roster keeps their shifts in the schedule (only the board's "Left the company" takes them off), so they were
// counted in "N/M drivers · N/M backups" at the top. From today on, a gone driver's route / backup that day is
// taken out of routes_filled / backup_filled. Past days stay as they are (they may have worked them).
// dd = a view day {day, date, routes_filled, backup_filled}; drivers = [{cells: {day: text}}];
// goneOn(x, ISO) truthy = gone that day -> a copy of dd   (pure)
export function countsWithoutGone(dd, drivers, goneOn, todayISO) {
  if (!dd || !dd.date || (todayISO && dd.date < todayISO)) return dd;
  let r = 0, b = 0;
  for (const x of drivers || []) {
    const v = String(((x && x.cells) || {})[dd.day] || '');
    if (!/^\d{1,2}:\d{2}/.test(v) || !goneOn(x, dd.date)) continue;
    if (/Backup/.test(v)) b++;
    else if (!/TRAIN helper|meeting/i.test(v)) r++;
  }
  return r || b ? { ...dd, routes_filled: Math.max(0, (Number(dd.routes_filled) || 0) - r),
    backup_filled: Math.max(0, (Number(dd.backup_filled) || 0) - b) } : dd;
}
