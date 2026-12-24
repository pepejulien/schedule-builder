// The Live board's plumbing, kept apart from the screens: what a published
// week looks like in Firestore, and how one change travels engine -> Firestore.
//
// A published week is saved three ways (see jajb.js schedule_weeks):
//   meta     {week, label, num, rev, stats, by, at, publishedBy, publishedAt}
//   summary  the per-driver week as JSON (cells, hours, streak, worked dates) —
//            draws the board before the engine loads, gives next week its real
//            days-in-a-row tail, and is what a drivers' app will read later
//   engine   the schedule engine's whole state (runner.export_state)
import { editRequest } from '../solver-client.js';
import { liveWeek, saveLiveWeek, actualHoursOnce, confirmsOnce, liveSummaryOnce } from '../api.js';
import { parseISODate, toISODate, addDays } from '../lib/weeks.js';
// the limit checks + actual-hours merge live in limits.js (no app imports), so the
// Vehicle Assigner can load them too
import { actualList, missingDays, withConfirmed, addUnscheduled, withOpenDays, rtMismatches } from './limits.js';
export { actualList, flKey, mergeActual, overRisk, runRisk, riskCardHtml, roomOn, clockOutBy, missingDays, withConfirmed,
  addUnscheduled, withOpenDays, openTodayRisk, doneDates, HARD_RUN } from './limits.js';

// The week as the hours checks see it on screen (2026-10-10): the summary (or the engine's
// report) plus a "not on the schedule" stand-in for every Route Tracker driver no schedule row
// matches, and today's route with no clock-out yet counted as still ahead. Live board + Today
// page only — the rules engine and the saved week never get these rows.
export function withRouteTracker(summary, list, today = todayISO()) {
  return withOpenDays(addUnscheduled(summary, list, today), list);
}

// Today's week with no published schedule (2026-10-10): an empty week (7 open days, no schedule
// drivers, the limits given) with a stand-in for every Route Tracker driver who worked or is out
// this week — so drivers on a route today still get the hours checks (overRisk / runRisk /
// openTodayRisk). list = actualList(...) of that week and the one before.
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function rtOnlyWeek(weekISO, limits, list, today = todayISO()) {
  const days = DAY_NAMES.map((day, i) => ({ day, date: toISODate(addDays(parseISODate(weekISO), i)), open: true,
    routes: 0, backup: 0, routes_filled: 0, backup_filled: 0, waves: {} }));
  const empty = { v: 1, week: weekISO, label: '', days, limits: limits || {}, drivers: [], marks: [], rtOnly: true };
  return withRouteTracker(empty, withConfirmed(list || [], [], limits || {}), today);
}

// Route Tracker people on a route today that can't be told apart from a schedule driver (a name /
// key or Transporter ID two people share, rtMismatches kind 'shared'): no hours checks run for
// them, so the Today page says so in red (2026-10-10). -> [{name, code, line}]
export function sharedTodayLines(summary, list, today = todayISO()) {
  return rtMismatches(summary, list, today).filter((r) => r.kind === 'shared' && r.date === today && r.rt === 'route')
    .map((r) => ({ name: r.name, code: r.code || '',
      line: `Can't tell which driver ${r.name} (${r.code ? `route ${r.code}` : 'on a route'}) is - check their hours by hand` }));
}

// Route Tracker's hours didn't load (2026-10-10), the Vehicle Assigner's rule (hoursLoadLines):
// JAJB.watch answers a read error with null, the same as a missing doc, so — no answer for this
// week's or last week's actual_hours within waitMs of the watches starting, or both answered
// null (Route Tracker always has last week's once anyone worked it). act = {cur, prev} as the
// watches answered (a key missing = no answer yet); startedAt / now = ms.
export const ACT_WAIT_MS = 20000;
export function actualLoadFailed(act, startedAt, now = Date.now(), waitMs = ACT_WAIT_MS) {
  const a = act || {};
  const got = 'cur' in a && 'prev' in a;
  return (!got && now - startedAt > waitMs) || (got && !a.cur && !a.prev);
}

export const prevISO = (iso) => toISODate(addDays(parseISODate(iso), -7));
export const todayISO = () => toISODate(new Date());

// The week (its Sunday) that contains a date.
export function sundayOf(iso) {
  const d = parseISODate(iso);
  return toISODate(addDays(d, -d.getDay()));
}

const DRIVER_KEYS = ['name', 'cls', 'target', 'hours', 'streak', 'road_days', 'backup_days',
  'helper_days', 'dispatch_days', 'meeting_days', 'unavailable', 'cells', 'worked_dates',
  'day_hours', 'clock_hours', 'max7', 'max_days7', 'act_dates', 'tid',   // tid: Route Tracker match (Jose 2026-10-08)
  'left',    // left: the first day they don't work any more - left the company (2026-10-09)
  'unav_why',    // why each Unavailable day is off: asked off vs a standing preference (2026-11-27)
  'duty_dates']; // meeting / Dispatch dates, last week's too: mergeActual keeps their hours (2026-12-04)

export function summaryFromReport(r, meta) {
  const chk = r.check || {};
  return {
    v: 1,
    week: meta.week, label: meta.label, num: meta.num,
    days: r.days || [],
    limits: r.limits || {},
    drivers: (r.drivers || []).map((d) => Object.fromEntries(DRIVER_KEYS.map((k) => [k, d[k] ?? null]))),
    marks: r.marks || [],
    infeasible: r.infeasible || [],
    errors: chk.errors || [],
    overridden: chk.overridden || [],
    max_consec: chk.max_consec ?? null,
    pairlog: r.pairlog || [],
    notes: r.notes || [],
  };
}

// The few numbers the week list shows without loading the week.
export function statsFromReport(r) {
  const days = (r.days || []).filter((d) => d.open);
  return {
    drivers: (r.drivers || []).filter((d) => d.hours > 0).length,
    routes: days.reduce((a, d) => a + d.routes, 0),
    open: days.reduce((a, d) => a + Math.max(0, d.routes - d.routes_filled), 0),
    marks: (r.marks || []).length,
  };
}

// {name: [ISO dates worked]} from a saved summary — next week's tail.
export function prevWorkedFrom(summary) {
  return Object.fromEntries((summary.drivers || []).map((d) => [d.name, d.worked_dates || []]));
}

// {name: {ISO date: hours}} — last week's meeting / Dispatch days. Route Tracker doesn't track
// those, so the engine must not read "no clock-out" there as "didn't work" (2026-12-04: a Monday
// meeting dropped out and a 7th day in a row got through). null when there are none.
export function prevDutyFrom(summary) {
  const dateOf = Object.fromEntries((summary.days || []).map((x) => [x.day, x.date]));
  const lim = summary.limits || {};
  const out = {};
  for (const d of (summary.drivers || [])) {
    const m = {};
    for (const [days, h] of [[d.meeting_days, lim.backup_hours || 2], [d.dispatch_days, lim.dispatch_hours || 12]]) {
      for (const day of days || []) {
        const iso = dateOf[day];
        if (iso) m[iso] = Number((d.day_hours || {})[iso]) || h;
      }
    }
    if (Object.keys(m).length) out[d.name] = m;
  }
  return Object.keys(out).length ? out : null;
}

// {name: {ISO date: hours}} — last week's on-the-clock hours, for the 60h rule.
export function prevHoursFrom(summary) {
  const out = {};
  for (const d of (summary.drivers || [])) if (d.day_hours) out[d.name] = d.day_hours;
  return Object.keys(out).length ? out : null;
}

// route codes alone don't change hours: left out so they don't reload the engine (Jose 2026-10-08)
export const actualSig = (doc) => JSON.stringify((doc && doc.drivers)
  ? Object.fromEntries(Object.entries(doc.drivers).map(([id, d]) => { const { routes, ...rest } = d || {}; return [id, rest]; }))
  : null);
// only the "they worked" answers change the hours (the engine reloads when they do)
export const workedSig = (confirms) => JSON.stringify(Object.keys(confirms || {}).filter((k) => confirms[k].answer === 'worked').sort());

// What each week's engine was last loaded with: {cur, prev, confirm (signatures), prevRev}.
export const ACT_LOADED = {};

// Last week's tail ({rev, prev, prevHours}), kept per week (2026-10-08): a week that's over rarely
// changes, so it's read once — its summary doc only, not its engine state — and again only when its
// rev moves. The Live board keeps a listener on it that feeds notePrevSummary.
const NO_TAIL = { rev: null, prev: null, prevHours: null, prevDuty: null };
const TAILS = {};
// doc = {json, rev} | null (not published). true = the tail changed.
export function notePrevSummary(weekISO, doc) {
  const rev = doc && typeof doc.rev === 'number' ? doc.rev : null;
  const c = TAILS[weekISO];
  if (c && c.rev === rev) return false;
  if (rev === null) { TAILS[weekISO] = NO_TAIL; return true; }
  let sm;
  try { sm = JSON.parse(doc.json); } catch { return false; }
  TAILS[weekISO] = { rev, prev: prevWorkedFrom(sm), prevHours: prevHoursFrom(sm), prevDuty: prevDutyFrom(sm) };
  return true;
}
export const prevTailRev = (weekISO) => (TAILS[weekISO] ? TAILS[weekISO].rev : undefined);

// known = that week's rev as the week list showed it (null: not published, undefined: not known)
async function prevTail(weekISO, known) {
  const c = TAILS[weekISO];
  if (known === null) return c || NO_TAIL;
  if (typeof known === 'number') {
    if (c && c.rev != null && c.rev >= known) return c;
    // a cached copy older than the list can come first: wait for the current one
    const doc = await liveSummaryOnce(weekISO, (d) => !d || d.rev >= known);
    if (doc !== undefined) { notePrevSummary(weekISO, doc); return TAILS[weekISO] || NO_TAIL; }
  }
  // not known (or no answer): read the week, as before
  try {
    const p = await liveWeek(weekISO);
    notePrevSummary(weekISO, p ? { json: p.summary, rev: p.meta.rev } : null);
    return TAILS[weekISO] || NO_TAIL;
  } catch { return c || NO_TAIL; /* no history for last week — keep the builder's tail */ }
}

// Load a saved week into an engine slot. Last week's REAL worked days and
// hours (from its own Live board, if it was published) replace the uploaded
// file's tail.
// opts (the Live board, 2026-10-08): summary = this week's saved summary when the caller has it (no
// second read of the week); prevRev = last week's rev from the week list (see prevTail); live() =
// false once a newer load was asked for — then nothing reaches the engine and this resolves null.
// Every read here runs at once (the board's own listeners usually answer them without a round trip).
export async function loadEngine(weekISO, engineJson, slot = 'live', opts = {}) {
  const pw = prevISO(weekISO);
  // the real hours of days already worked (Route Tracker), this week and last
  const [tail, actCur, actPrev, confirms, cur] = await Promise.all([prevTail(pw, opts.prevRev),
    actualHoursOnce(weekISO), actualHoursOnce(pw), confirmsOnce(weekISO),
    opts.summary ? null : liveWeek(weekISO).catch(() => null)]);
  // a "they worked" answer counts the scheduled hours until Route Tracker has the clock-out
  let actual = actualList(actPrev, actCur);
  try {
    const sm = opts.summary || (cur ? JSON.parse(cur.summary) : null);
    if (sm) actual = withConfirmed(actual, missingDays(sm, actual, confirms), sm.limits || {});
  } catch { /* keep the clock-outs */ }
  if (opts.live && !opts.live()) return null;
  ACT_LOADED[weekISO] = { cur: actualSig(actCur), prev: actualSig(actPrev), confirm: workedSig(confirms), prevRev: tail.rev };
  const m = await editRequest('load_state',
    { state: engineJson, out: `/work/${slot}.xlsx`, prev_worked: tail.prev, prev_hours: tail.prevHours,
      prev_duty: tail.prevDuty, actual }, slot);
  if (!m.ok) throw Object.assign(new Error(m.error.message), { kind: m.error.kind });
  return m.report;
}

// What changed between two engine reports, as change-log lines.
export function logLines(before, after, kind) {
  const a = before || [], b = after || [];
  if (b.length > a.length) return b.slice(a.length).map((text) => ({ text, kind }));
  if (b.length < a.length) return [{ text: 'Undid: ' + a[a.length - 1], kind: 'undo' }];
  return [{ text: 'Changed the schedule', kind }];
}

// Save the slot's current schedule as `weekISO`. expectRev = the version this
// page last loaded (0 for a week that must not exist yet); a mismatch throws
// err.code === 'conflict'. Resolves {rev, engine} (the saved engine state).
// proposal = {id, warnings} (2026-11-30): this save is the Apply of a Compass Live-change card — jajb.js marks it
// applied in the same transaction (a proposal no longer pending throws err.code 'proposal', nothing saved)
export async function saveWeek({ slot = 'live', weekISO, meta, report, expectRev, log, publish = false, proposal = null }) {
  const ex = await editRequest('export_state', {}, slot);
  if (!ex.ok) throw new Error(ex.error.message);
  const m = { week: weekISO, label: meta.label || '', num: parseInt(meta.num, 10) || 0 };
  const rev = await saveLiveWeek(weekISO, {
    expectRev, label: m.label, num: m.num, publish,
    stats: statsFromReport(report),
    summary: JSON.stringify(summaryFromReport(report, m)),
    engine: ex.data.state,
    log,
    ...(proposal ? { proposal } : {}),
  });
  return { rev, engine: ex.data.state };
}

// Amazon's own shift colors (logistics.amazon.com scheduling, 2026-10-06).
export const WAVE_COLORS = { '10:05': '#B5EBF3', '10:25': '#FCDE4D', '10:45': '#FFB5CA', '11:05': '#78D9CF', '11:25': '#FCDE4D' };
export const SHIFT_COLORS = { trainer: '#FFA28A', disp: '#C3EB5E', meet: '#E9C6E4', off: '#D5DBDB',
  pref: '#EDF0F2', unavail: '#FBD9C9', mark: 'rgba(255,121,121,.73)', other: '#DCE3F0' };
const waveColor = (w) => WAVE_COLORS[w] || SHIFT_COLORS.other;

// An Unavailable day (2026-12-13, Driver preferences): unav_why 'unavail' or 'unavail:<reason>' -> the reason ('' = none)
// | null when it isn't one.
export const unavailReason = (why) => {
  const s = String(why || '');
  return s === 'unavail' ? '' : s.startsWith('unavail:') ? s.slice(8).trim() : null;
};

// Why an Unavailable day is off (Jose 2026-11-27): a day off the driver ASKED for (a request)
// reads "Asked off"; a standing preference (days they can't work, off weekend, every other day)
// reads "Prefers off" in a lighter grey. Anything else (no reason known, left, not hired yet)
// stays "Unavailable". Display only - the schedule treats them all the same.
// 2026-12-13: an Unavailable day from Driver preferences (school, second job…) reads "⛔ Unavailable" in peach with
// its reason under it — never placed by the build, even in a 6-day week; a Preferred day off keeps "Prefers off".
const PREF_WHY = new Set(['days', 'weekend', 'altday']);
export function offLabel(why) {
  if (why === 'timeoff') return { top: 'Asked off', bg: SHIFT_COLORS.off, title: 'Asked for this day off (a request)' };
  const un = unavailReason(why);
  if (un != null) {
    return { top: '⛔ Unavailable', sub: un, bg: SHIFT_COLORS.unavail, unavail: true,
      title: `Unavailable day${un ? ` — ${un}` : ''} (Driver preferences). Never scheduled by the build, even in a 6-day week.` };
  }
  if (PREF_WHY.has(why)) {
    const t = why === 'weekend' ? 'Off weekend (preference)' : why === 'altday' ? 'Every-other-day pattern (preference)'
      : 'Preferred day off (preference)';
    return { top: 'Prefers off', bg: SHIFT_COLORS.pref, title: t };
  }
  return null;
}

// A shift placed by hand on one of the driver's days off (2026-12-13): which kind, so the Build tab can tell a
// Preferred day off (fine in a 6-day week) from an Unavailable day. -> {text, title, cls} | null
export function placedOffTag(why) {
  const un = unavailReason(why);
  if (un != null) return { text: '⛔ Unavailable', cls: 'unavail', title: `Placed on an Unavailable day${un ? ` — ${un}` : ''}` };
  if (why === 'timeoff') return { text: 'Asked off', cls: 'off', title: 'Placed on a day they asked off' };
  if (PREF_WHY.has(why)) return { text: 'Prefers off', cls: 'pref', title: 'Placed on a preferred day off' };
  return null;
}

// One grid cell as Amazon draws it: {kind, top, sub, bg, partner}.
// kind: road | bk | trainee | trainer | disp | meet | off | mark | empty
// why: the driver's unav_why for that day (optional) - only changes how an off day reads.
export function cellInfo(v, why) {
  const s = String(v || '');
  if (!s) return { kind: 'empty', top: '', sub: '' };
  const m = s.match(/^(\d{1,2}:\d{2}) ([AP]M)/);
  const wave = m ? m[1] : null;
  const time = m ? `${m[1]} ${m[2]}` : '';
  const partner = (s.match(/w\/ ([^)]+)\)/) || [])[1] || '';
  if (/^(Called out|No-show|Day off)$/.test(s)) return { kind: 'mark', top: s, sub: '', bg: SHIFT_COLORS.mark };
  // "1:00 PM Meeting" has a time but is no route
  if (/meeting/i.test(s)) return { kind: 'meet', top: time || 'Meeting', sub: time ? 'Meeting' : '', bg: SHIFT_COLORS.meet };
  if (/TRAIN helper/.test(s)) return { kind: 'trainer', top: time, sub: 'Trainer', partner, bg: SHIFT_COLORS.trainer };
  if (/TRAIN drives/.test(s)) return { kind: 'trainee', top: time, sub: 'Trainee', partner, bg: waveColor(wave) };
  if (/Backup/.test(s)) return { kind: 'bk', top: time || 'Backup', sub: time ? 'Backup' : '', bg: waveColor(wave) };
  if (wave) return { kind: 'road', top: time, sub: '', bg: waveColor(wave) };
  if (s === 'Unavailable') {
    const o = offLabel(why);
    return o ? { kind: 'off', top: o.top, sub: o.sub || '', bg: o.bg, title: o.title, ...(o.unavail ? { unavail: true } : {}) }
      : { kind: 'off', top: 'Unavailable', sub: '', bg: SHIFT_COLORS.off };
  }
  if (s === 'Dispatch') return { kind: 'disp', top: 'Dispatch', sub: '', bg: SHIFT_COLORS.disp };
  return { kind: 'meet', top: s, sub: '', bg: SHIFT_COLORS.meet };
}

// Routes driven per wave on a day, from the grid (trainees drive). skip(x) true = leave that driver out.
export function waveFills(view, day, skip) {
  const out = {};
  for (const x of view.drivers) {
    const c = cellInfo((x.cells || {})[day]);
    if ((c.kind === 'road' || c.kind === 'trainee') && !(skip && skip(x))) out[c.top] = (out[c.top] || 0) + 1;
  }
  return out;
}

// The fills the board shows for a day (cards #6626, #6644: the counts box and the wave buttons): from today on,
// a driver gone that day (goneOn(x, ISO): left, or inactive on Amazon) isn't filling their wave.
export function openWaveFills(view, dd, goneOn, today) {
  return waveFills(view, dd.day, (x) => dd.date >= today && goneOn(x, dd.date));
}

// Who a training-pair picker lists (card #6647): the engine's candidates without whoever gone(name, day) says
// left or is inactive that day — a typed search (match) doesn't bring them back.
export function pairList(candidates, day, gone, match) {
  return candidates.filter((c) => !gone(c.name, day) && match(c));
}

// Short text for a grid cell.
export function cellText(v) {
  const s = String(v || '');
  if (!s) return '';
  if (/TRAIN drives/.test(s)) return 'Train ' + (s.match(/^\d{1,2}:\d{2}/) || [''])[0];
  if (/TRAIN helper/.test(s)) return 'Trainer ' + (s.match(/^\d{1,2}:\d{2}/) || [''])[0];
  let m = s.match(/^(\d{1,2}:\d{2}) [AP]M Backup$/);
  if (m) return 'Bk ' + m[1];
  m = s.match(/^(\d{1,2}:\d{2}) [AP]M$/);
  if (m) return m[1];
  if (s === 'Unavailable') return 'off';
  return s;
}

export function cellKind(v) {
  const s = String(v || '');
  if (!s) return 'empty';
  if (/^(Called out|No-show|Day off)$/.test(s)) return 'mark';
  if (/TRAIN/.test(s)) return 'train';
  if (/Backup/.test(s)) return 'bk';
  if (/^\d{1,2}:\d{2} [AP]M/.test(s)) return 'road';
  if (s === 'Unavailable') return 'off';
  if (s === 'Dispatch') return 'disp';
  return 'meet';
}
