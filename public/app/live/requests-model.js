// The Requests page (Jose 2026-10-19: it replaces the Today page) — the pure part: days off drivers
// asked for (schedule_timeoff) checked against the published Live schedule, and the VET / VTO offers
// lists. Imports only plain-node modules (offers-model.js, lib/driver-prefs.js's pure helpers), so node
// tests/requests_test.mjs can load it.
//
// Inputs as the page's listeners hand them over:
//   offByWeek  {weekSunday: {"<day>|<name>": {name, day, note, by, at (ISO | null)}} | null (read failed) | undefined (loading)}
//   smByWeek   {weekSunday: summary (the published week's per-driver JSON, parsed) | null (not published) | undefined (loading)}
//   blocked    {day: {day, week, reason, by, at}} — days closed to drivers' requests (blackout, 2026-10-19)
//   prefs      the Driver preferences doc {v, drivers: {name: Pref}} + activeNames (the active roster) — only
//              read with filter.counts 'weekly' / 'both' (the "Off counts" selector, 2026-10-19)
// A day off with by == 'Driver app' was asked in the drivers' app (Driver App timeoff.ts); any other by
// is the manager who typed it in (Driver preferences / this page).
import { dayLabel, timeLabel, offerWhat, offerCounts, stripStatus, dayOffers, isCancelled } from './offers-model.js';
import { normPref, prefOffDays } from '../lib/driver-prefs.js';
import { renameTimeoff, renameReviews, oldNameRows, currentName } from '../lib/driver-identity.js';
import { nameMatch } from '../lib/driver-search.js';

export const APP_BY = 'Driver app';
export const SPAN = 14;     // "Next 14 days" / "Past 14 days"

// case- and accent-insensitive, like the Live board's search and Driver preferences
export const fold = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

const parse = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, m - 1, d, 12); };
const isoOf = (t) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
export const shiftISO = (iso, n) => { const t = parse(iso); t.setDate(t.getDate() + n); return isoOf(t); };
export const sundayOf = (iso) => shiftISO(iso, -parse(iso).getDay());

// The dates a range shows: 'next' = today and the 13 days after; 'past' = the 14 days before today.
export function rangeOf(today, range) {
  return range === 'past' ? { from: shiftISO(today, -SPAN), to: shiftISO(today, -1) }
    : { from: today, to: shiftISO(today, SPAN - 1) };
}

// The week Sundays a date span touches, earliest first.
export function weeksBetween(from, to) {
  const out = [];
  for (let w = sundayOf(from); w <= to; w = shiftISO(w, 7)) out.push(w);
  return out;
}

// Who put the day off in: {app: true, label: 'Driver app'} | {app: false, label: the manager's first name}.
export function sourceOf(t) {
  if (t && t.by === APP_BY) return { app: true, label: APP_BY };
  const first = String((t && t.by) || '').trim().split(/\s+/)[0];
  return { app: false, label: first || 'Office' };
}

// "asked Mon 3:12 PM" ('' when the time isn't known yet — a save still on its way). at = ISO or ms.
export function askedLabel(at) {
  const ms = typeof at === 'number' ? (at > 0 ? at : NaN) : at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? `asked ${timeLabel(ms)}` : '';
}

// A Live schedule cell in words when it puts the driver to work: "10:45 AM", "10:45 AM backup",
// "10:45 AM trainee", "10:45 AM trainer", "dispatch", "1:00 PM Meeting" — '' when it is a day off
// (blank, Unavailable, Called out, No-show, Day off). Same cell words as live-model.js cellInfo.
export function shiftWords(v) {
  const s = String(v || '').trim();
  if (!s || s === 'Unavailable' || /^(Called out|No-show|Day off)$/.test(s)) return '';
  const time = (s.match(/^\d{1,2}:\d{2} [AP]M/) || [''])[0];
  if (/meeting/i.test(s)) return s;
  if (/TRAIN helper/.test(s)) return `${time} trainer`.trim();
  if (/TRAIN drives/.test(s)) return `${time} trainee`.trim();
  if (/Backup/.test(s)) return `${time} backup`.trim();
  if (time) return time;
  if (s === 'Dispatch') return 'dispatch';
  return s;
}

// A day off against the published Live week -> {state, what}:
//   'scheduled' (what = the shift, e.g. "10:45 AM") — still on the schedule that day, not marked off
//   'off'       — off that day on the Live schedule (or not on it at all, or the station is closed)
//   'unbuilt'   — that week has no Live schedule yet: the weekly build will use the day off
//   'loading'   — the week isn't read yet
export function scheduleStatus(summary, name, date) {
  if (summary === undefined) return { state: 'loading', what: '' };
  if (!summary || !Array.isArray(summary.days)) return { state: 'unbuilt', what: '' };
  const day = summary.days.find((x) => x && x.date === date);
  if (!day) return { state: 'unbuilt', what: '' };
  if (day.open === false) return { state: 'off', what: '' };
  const f = fold(name);
  const d = (summary.drivers || []).find((x) => x && fold(x.name) === f);
  const what = d ? shiftWords((d.cells || {})[day.day]) : '';
  return what ? { state: 'scheduled', what } : { state: 'off', what: '' };
}

// --- A shift picked up through a drivers' trade (idea from Misty, 2026-12-14): someone who asked off and then took
// another driver's give-away / backup / swap that day is on the Live schedule because of it — not a mistake.
// trades = applied driver_trades rows (jajb.js watchDriverTrades: {giver: {tid, name}, date, status, deal: {kind,
// taker: {tid, name}, date? (a swap: the taker's own day)}, agreedAt, appliedAt}, times ms or ISO). Read only.
const msOf = (v) => (typeof v === 'number' ? v : v ? Date.parse(v) : NaN);
const NY_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'numeric',
  day: 'numeric', hour: 'numeric', minute: '2-digit' });
// "Mon 12/14 10:57 AM" in the station's time (New York); '' for none
export function stationTime(at) {
  const ms = msOf(at);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const p = Object.fromEntries(NY_TIME.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.month}/${p.day} ${p.hour}:${p.minute} ${p.dayPeriod}`;
}
const tidOf = (p) => String((p && p.tid) || '').trim().toUpperCase();
// The applied trade that put this driver on `date` -> {from: the other driver's name, at (ms), after: picked up after
// asking off (asked = the day off's at)} | null. The driver now working the date: the taker on the post's own day;
// in a swap, the giver on the taker's day (deal.date). Transporter ID first, the name (current name, #1714) as fallback.
export function pickupOf(trades, { name, tid, date, asked, ids } = {}) {
  const me = (p) => {
    if (!p) return false;
    if (tidOf(p) && String(tid || '').trim()) return tidOf(p) === String(tid).trim().toUpperCase();
    return fold(currentName(ids, p.name, p.tid)) === fold(name) || fold(p.name) === fold(name);
  };
  let best = null;
  for (const t of trades || []) {
    if (!t || t.status !== 'applied' || !t.deal) continue;
    const d = t.deal;
    const mine = t.date === date && me(d.taker) ? t.giver
      : d.kind === 'swap' && d.date === date && me(t.giver) ? d.taker : null;
    if (!mine) continue;
    const at = msOf(t.agreedAt) || msOf(t.appliedAt) || 0;
    if (!best || at > best.at) best = { from: (mine && (mine.name || mine.tid)) || 'another driver', at };
  }
  if (!best) return null;
  const a = msOf(asked);
  return { ...best, after: Number.isFinite(a) && best.at > a };
}
// scheduleStatus, then a 'scheduled' that came from a pickup turns 'pickup' {state, what, from, at, after}
export function liveStatus(summary, row, trades, ids) {
  const st = scheduleStatus(summary, row.name, row.day);
  if (st.state !== 'scheduled' || !trades) return st;
  const p = pickupOf(trades, { name: row.name, tid: row.tid, date: row.day, asked: row.at, ids });
  return p ? { ...st, state: 'pickup', ...p } : st;
}
// The badge's words: "Picked up from Michele Marie Reed · Mon 12/14 10:57 AM (10:45 AM backup) · picked up after asking off"
export function pickupText(s) {
  const when = stationTime(s.at);
  return `Picked up from ${s.from}${when ? ` · ${when}` : ''}${s.what ? ` (${s.what})` : ''}${s.after ? ' · picked up after asking off' : ''}`;
}

// Every day off in [from, to] (source: 'all' | 'app' | 'office'), each with its source and Live status:
// [{key, week, name, tid, day, note, by, at, src, status}] by date, then name. trades / ids (optional): a shift the
// driver picked up through an applied trade is status 'pickup' instead of 'scheduled' (liveStatus).
export function requestRows(offByWeek, smByWeek, { from, to, source = 'all', trades, ids } = {}) {
  const out = [];
  for (const [week, docs] of Object.entries(offByWeek || {})) {
    const end = shiftISO(week, 6);
    for (const t of Object.values(docs || {})) {
      if (!t || !t.name || !t.day || t.day < week || t.day > end) continue;
      if ((from && t.day < from) || (to && t.day > to)) continue;
      const src = sourceOf(t);
      if ((source === 'app' && !src.app) || (source === 'office' && src.app)) continue;
      // filedAs: still under a renamed driver's old name (renameOffByWeek) — Remove goes to that record
      out.push({ key: `${t.day}|${t.filedAs || t.name}`, week, name: t.name, ...(t.tid ? { tid: t.tid } : {}), day: t.day,
        note: String(t.note || '').trim(), by: t.by || '', at: t.at || null, src,
        status: liveStatus((smByWeek || {})[week], { name: t.name, tid: t.tid, day: t.day, at: t.at }, trades, ids),
        ...(t.filedAs ? { filedAs: t.filedAs } : {}) });
    }
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.name.localeCompare(b.name)));
}

// "this week" / "next week" / "week of Nov 2"
export function weekWord(week, today) {
  const w0 = sundayOf(today);
  if (week === w0) return 'this week';
  if (week === shiftISO(w0, 7)) return 'next week';
  return `week of ${dayLabel(week).slice(4)}`;
}

// rows -> day groups: [{date, label: 'Tue Oct 21', n, unbuilt: '' | 'next week, not built yet', rows}].
// newestFirst: the past range lists the latest day first.
export function groupByDay(rows, smByWeek, today, newestFirst = false) {
  const by = new Map();
  for (const r of rows || []) {
    if (!by.has(r.day)) by.set(r.day, []);
    by.get(r.day).push(r);
  }
  const dates = [...by.keys()].sort();
  if (newestFirst) dates.reverse();
  return dates.map((date) => {
    const week = sundayOf(date);
    const unbuilt = (smByWeek || {})[week] === null ? `${weekWord(week, today)}, not built yet` : '';
    return { date, label: dayLabel(date), n: by.get(date).length, unbuilt, rows: by.get(date) };
  });
}

// Drivers who asked off but are still on the Live schedule, from today through the next 13 days:
// {drivers: how many different drivers, groups: [{date, label, names}]} (the alert line and the nav badge).
// reviews (optional): an approved day-off review whose day didn't go on the schedule counts too.
// trades / ids (optional): a shift the driver picked up through a trade isn't a conflict (liveStatus).
export function conflictsOf(offByWeek, smByWeek, today, reviews, trades, ids) {
  const { from, to } = rangeOf(today, 'next');
  const rows = requestRows(offByWeek, smByWeek, { from, to, trades, ids });
  const have = new Set(rows.map((r) => `${r.day}|${fold(r.name)}`));
  for (const r of reviews || []) {
    if (!r || r.status !== 'approved' || !r.day || r.day < from || r.day > to || have.has(`${r.day}|${fold(r.name)}`)) continue;
    have.add(`${r.day}|${fold(r.name)}`);
    rows.push({ name: r.name, day: r.day, status: liveStatus((smByWeek || {})[r.week || sundayOf(r.day)], r, trades, ids) });
  }
  rows.sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : x.name.localeCompare(y.name)));
  const hit = rows.filter((r) => r.status.state === 'scheduled');
  const groups = groupByDay(hit, smByWeek, today).map((g) => ({ date: g.date, label: g.label, names: g.rows.map((r) => r.name) }));
  return { drivers: new Set(hit.map((r) => fold(r.name))).size, groups };
}

// --- VET / VTO offers (schedule_offers rows as watchScheduleOffers(null) hands them over)

// {open: not closed / expired and dated today or later (earliest first), closed: closed, expired or past (latest first)}
export function offerLists(rows, today) {
  const open = [], closed = [];
  for (const o of rows || []) {
    if (!o) continue;
    (o.status !== 'closed' && o.status !== 'expired' && String(o.date || '') >= today ? open : closed).push(o);
  }
  const at = (a, b) => (Number(a.at) || 0) - (Number(b.at) || 0);
  open.sort((a, b) => String(a.date).localeCompare(String(b.date)) || at(a, b));
  closed.sort((a, b) => String(b.date).localeCompare(String(a.date)) || at(a, b));
  return { open, closed };
}

// "road · 10:45 AM" / "backup · any wave" / "day off"
export function offerRole(o) {
  if (!o || o.kind !== 'vet') return offerWhat(o || {});
  return `${o.role === 'backup' ? 'backup' : 'road'} · ${o.wave || 'any wave'}`;
}

// "2 of 3 taken · open · first come" / "0 of 1 taken · open · picks at Fri 6 PM" (takes as offerCounts reads them)
// today: a past day's open offer says expired (stripStatus)
export function offerLine(o, takes, today) {
  const c = offerCounts(o, takes);
  const st = stripStatus(o, c, today).word;
  const how = o.mode === 'window' ? (o.decideAt ? `picks at ${timeLabel(o.decideAt)}` : 'waits, then picks') : 'first come';
  return `${c.taken} of ${c.offered} taken · ${st} · ${how}`;
}

// A take's colour: 'ok' (approved / on the board), 'wait' (waiting / pending), 'gray' (refused / declined / other)
export function takeTone(t) {
  const s = t && t.status;
  if (s === 'approved' || s === 'applied') return 'ok';
  if (s === 'waiting' || s === 'pending') return 'wait';
  return 'gray';
}

// --- The calendar (Jose 2026-10-19: a month grid like Paycom's time-off calendar, a day panel beside it)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// 'YYYY-MM' of a date; a month moved by n
export const monthOf = (iso) => String(iso).slice(0, 7);
export function shiftMonth(ym, n) {
  const [y, m] = String(ym).split('-').map(Number);
  const t = new Date(y, m - 1 + n, 1, 12);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
}

// "Wednesday, October 14, 2026"
export function longDate(iso) {
  const t = parse(iso);
  return `${WEEKDAYS[t.getDay()]}, ${MONTHS[t.getMonth()]} ${t.getDate()}, ${t.getFullYear()}`;
}

// The month as the calendar draws it: Sunday first, always 6 rows (42 days, the days of the months
// around it greyed). -> {label: 'October 2026', weeks: [6 Sundays], cells: [{date, num, inMonth}]}
export function monthGrid(ym) {
  const first = `${ym}-01`;
  const start = sundayOf(first);
  const cells = Array.from({ length: 42 }, (_, i) => {
    const date = shiftISO(start, i);
    return { date, num: Number(date.slice(8)), inMonth: monthOf(date) === ym };
  });
  const [y, m] = ym.split('-').map(Number);
  return { label: `${MONTHS[m - 1]} ${y}`, weeks: [0, 1, 2, 3, 4, 5].map((k) => shiftISO(start, 7 * k)), cells };
}

// The driver filter: '' = everyone; else the shared search (lib/driver-search.js: every word typed is in the name,
// or in one of their other names when `ids`, the roster's driver ids, are given).
export const driverMatch = (name, driver, ids) => nameMatch(driver, name,
  driver && ids && ids.byAlias ? [...ids.byAlias].filter(([, n]) => n === name).map(([a]) => a) : []);

const PENDING = new Set(['waiting', 'pending']);   // a counter is a 'pending' take too
const offerDone = (o, c) => o.status === 'closed' || o.status === 'filled' || o.status === 'expired' || (c.offered > 0 && c.taken >= c.offered);

// --- Day-off reviews (Driver App SPEC-v4, Jose 2026-10-19): a day off the Driver app refused (the day was
// full, or requests closed) that the driver sent for review. timeoff_reviews rows as jajb.js
// watchTimeoffReviews hands them over: {id, tid, name, week, day, note, refused: full|closed,
// status: pending|approved|denied|cancelled, at (ms), decidedBy?, decidedAt?, why?, appliedAt?,
// applyResult? {ok, how: timeoff|none, text}}. Cancelled ones are never shown.
// Once the review's WEEK IS PUBLISHED it can't be approved (Jose 2026-10-19: missing a day then is a call-off):
// the rules refuse it, the server closes pending ones on publish; the page offers only "Close it" (= deny with
// CALL_OFF_WHY, the same words the server uses).

const REFUSED = { full: 'the day was full', closed: 'requests were closed for that week', weekend: 'it would be a 2nd full weekend off that month' };
export const refusedText = (r) => REFUSED[r && r.refused] || 'the app said no';

// what the driver reads when a review is closed because its week is published (= hub schedule_reviews.BLOCK_WHY)
export const CALL_OFF_WHY = "The schedule for that week is already out. To miss a day you're scheduled, call off.";
export const PUBLISHED_NOTE = "Week already published — it's a call-off now";

// Is this week on the Live schedule? smByWeek[week]: summary (yes) | null (not published) | undefined (loading:
// treated as not known yet -> false; the rules still refuse an approval of a published week).
export const weekPublished = (smByWeek, week) => {
  const s = (smByWeek || {})[week];
  return !!s && typeof s === 'object';
};

// What a waiting review offers: {approve, deny, close, note}. Week published -> only "Close it" (deny with
// CALL_OFF_WHY) and the note; else Approve / Deny… (a reason the manager writes).
export function reviewActions(r) {
  if (r && r.published) return { approve: false, deny: false, close: true, note: PUBLISHED_NOTE };
  return { approve: true, deny: true, close: false, note: '' };
}

// --- Drivers who left (2026-11-22, card #1511): the same "inactive driver" test as the Live board
// (lib/inactive.js gone(name, tid, date)). From today on, their days off and their waiting / approved reviews
// drop out of the feed, the off counts, the alert and the nav badge; so does a day off the hub closed
// (closed: LEFT_WHY — it stays closed if the driver comes back). Past days and denied reviews stay as history.
// Nothing is deleted or written here. offByWeek values undefined (loading) / null (read failed) pass through.
export const LEFT_WHY = 'driver no longer active';
export function withoutGone(offByWeek, reviews, gone, today) {
  const g = typeof gone === 'function' ? gone : () => false;
  const out = (t, tid) => !!t && String(t.day || '') >= today && (!!t.closed || !!g(t.name, tid || '', t.day));
  const off = {};
  for (const [w, docs] of Object.entries(offByWeek || {})) {
    off[w] = docs && typeof docs === 'object' ? Object.fromEntries(Object.entries(docs).filter(([, t]) => !out(t))) : docs;
  }
  const rv = (reviews || []).filter((r) => !(r && (r.status === 'pending' || r.status === 'approved') && out(r, r.tid)));
  return { off, reviews: rv };
}

// --- A renamed driver (request #1714, 2026-11-27): days off and reviews still filed under their old name count
// for their current name (lib/driver-identity.js: Transporter ID, then the current name, then a roster old name).
// Read time only — run BEFORE withoutGone, so an old name isn't taken for someone who left. Nothing is written.
export function renameOffByWeek(offByWeek, ids) {
  if (!ids) return offByWeek;
  const out = {};
  for (const [w, docs] of Object.entries(offByWeek || {})) out[w] = docs && typeof docs === 'object' ? renameTimeoff(docs, ids) : docs;
  return out;
}
export { renameReviews };
// The read-only warning's rows from `from` on: [{old, current, what, date}] (driver-identity oldNameRows).
// offByWeek / locksByWeek as the feeds hand them over (raw, not renamed); prefs = the Driver preferences doc.
export function oldNames(ids, { offByWeek, reviews, locksByWeek, prefs } = {}, from = '') {
  const flat = (byWeek) => Object.assign({}, ...Object.values(byWeek || {}).map((d) => (d && typeof d === 'object' ? d : {})));
  return oldNameRows(ids, { timeoff: flat(offByWeek), reviews, locks: flat(locksByWeek), prefs }, from);
}

// The ones still to answer (from a day on, '' = every day), by day then sent time.
export function pendingReviews(reviews, from = '') {
  return (reviews || []).filter((r) => r && r.status === 'pending' && r.day && String(r.day) >= from)
    .sort((a, b) => String(a.day).localeCompare(String(b.day)) || (Number(a.at) || 0) - (Number(b.at) || 0));
}

// The alert's second line: {n, groups: [{date, label, names}]} of the reviews waiting, from today on.
export function reviewsWaiting(reviews, today) {
  const rows = pendingReviews(reviews, today);
  const by = new Map();
  for (const r of rows) { if (!by.has(r.day)) by.set(r.day, []); by.get(r.day).push(r.name); }
  return { n: rows.length, groups: [...by.entries()].map(([date, names]) => ({ date, label: dayLabel(date), names })) };
}

// The red line under a day off approved from a review that couldn't go on the schedule ('' = fine / not yet).
export function applyProblem(r) {
  const a = r && r.applyResult;
  if (!a || a.ok !== false) return '';
  return `Couldn't put it on the schedule: ${String(a.text || '').replace(/[.\s]+$/, '')} — fix it on the Live schedule`;
}

// A deny reason: one line, required, at most 200 characters -> {why} | {error}
export function denyReason(text) {
  const why = String(text || '').replace(/\s+/g, ' ').trim();
  if (!why) return { error: 'Write the reason — the driver sees it.' };
  if (why.length > 200) return { error: 'Keep the reason to 200 characters.' };
  return { why };
}

// --- Blocked days ("blackout", Jose 2026-10-19): days managers closed to drivers' day-off requests
// (schedule_blocked_days). The Drivers app refuses a request or a review for them; days off already on file
// stay, and a manager can still add one by hand (a one-line warning, no hard stop).
export const BLOCKED_WARN = "This day is blocked — drivers can't ask for it. You can still add a day off by hand.";
export const BLOCK_REASON_MAX = 120;
// An optional block reason (managers only): one line, at most 120 characters -> {reason} | {error}
export function blockReason(text) {
  const reason = String(text || '').replace(/\s+/g, ' ').trim();
  if (reason.length > BLOCK_REASON_MAX) return { error: `Keep the reason to ${BLOCK_REASON_MAX} characters.` };
  return { reason };
}
// The blocked entry of a day, or null ({day: entry} map | null | undefined).
export const blockedOf = (blocked, date) => {
  const b = (blocked || {})[date];
  return b && typeof b === 'object' ? b : null;
};

// --- Weekly preference (the "Off counts" selector, Jose 2026-10-19): who can't work a day because of their
// Driver preferences going forward (the same rule the build reads: prefOffDays — weekday rules, and every
// other weekend when it falls on that date), active roster only.
const FULL_DAY = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// The rule in plain words, for a day they can't work: why 'days' (the days they can work) or 'weekend'
// (every other weekend, this one off).
export function unavailRule(pref, why) {
  if (why === 'weekend') return 'every other weekend — this one is off';
  if (why === 'altday') return 'every other week — this one is off';
  const p = normPref(pref);
  if (why === 'unavail') {             // an Unavailable day (2026-12-13), with its reason
    return `unavailable ${((p && p.unavail) || []).map((x) => FULL_DAY[x.day] + 's' + (x.reason ? ` (${x.reason})` : '')).join(', ')}`;
  }
  const can = (p && p.days) || WEEK;
  const un = ((p && p.unavail) || []).map((x) => x.day);
  const missing = WEEK.filter((d) => !can.includes(d) && !un.includes(d));
  if (!missing.length) return "can't work this day";
  if (missing.length === 1) return `never works ${FULL_DAY[missing[0]]}s`;
  const idx = missing.map((d) => WEEK.indexOf(d));
  const run = idx[idx.length - 1] - idx[0] + 1 === idx.length;
  if (can.length === 1) return `only works ${FULL_DAY[can[0]]}s`;
  return run ? `not available ${missing[0]}–${missing[missing.length - 1]}` : `not available ${missing.join(', ')}`;
}
// [{name, why, rule}] of the active drivers their preferences keep off `date`, by name. prefsDoc = {drivers};
// activeNames = the active roster (folded match; null/undefined = everyone in the prefs).
export function standingUnavailable(prefsDoc, activeNames, date) {
  const active = Array.isArray(activeNames) ? new Set(activeNames.map(fold)) : null;
  const day = WEEK[parse(date).getDay()];
  const out = [];
  for (const [name, pref] of Object.entries((prefsDoc && prefsDoc.drivers) || {})) {
    if (active && !active.has(fold(name))) continue;
    const why = prefOffDays(pref, sundayOf(date))[day];
    if (why) out.push({ name, why, rule: unavailRule(pref, why) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// --- "Off counts" (filter card, Jose 2026-10-19): which days off the calendar counts —
//   requested  the days off on file that day (drivers' requests, the office's, approved reviews)
//   weekly     drivers whose Driver preferences keep them off that weekday going forward
//   both       the two together, each driver once (requested wins)
// The Live schedule's own blanks / days off are never counted (they inflated the numbers); the panel only
// shows "Live schedule: N working" for context.
export const OFF_MODES = ['requested', 'weekly', 'both'];
export const offMode = (m) => (OFF_MODES.includes(m) ? m : 'requested');

// The day's off counts under a mode -> {mode, requested: [names], weekly: [{name, why, rule}], also, total}.
// offNames = the day's days-off names (already driver-filtered); weekly is driver-filtered here.
// Both: `also` = the drivers on BOTH lists (asked off AND their preferences keep them off) — counted once, as
// requested, so they're left out of `weekly`; the panel lists them greyed so 10 + 16 − 1 = 25 adds up on screen
// (Jose 2026-10-19). [] in the other modes.
export function offCounts(mode, offNames, prefsDoc, activeNames, date, driver = '', ids = null) {
  const m = offMode(mode);
  const seen = new Set();
  const requested = (offNames || []).filter((n) => { const f = fold(n); if (!f || seen.has(f)) return false; seen.add(f); return true; });
  const weeklyAll = m === 'requested' ? [] : standingUnavailable(prefsDoc, activeNames, date).filter((u) => driverMatch(u.name, driver, ids));
  const weekly = m === 'both' ? weeklyAll.filter((u) => !seen.has(fold(u.name))) : weeklyAll;
  const also = m === 'both' ? weeklyAll.filter((u) => seen.has(fold(u.name))) : [];
  const shownRequested = m === 'weekly' ? [] : requested;
  return { mode: m, requested: shownRequested, weekly, also, total: shownRequested.length + weekly.length };
}

// Both: the sum in words — "24 people off: 10 requested + 15 weekly − 1 on both lists" ("Requested 4 + Weekly 9 = 13"
// when nobody is on both lists). Weekly here = everyone their preferences keep off (the Weekly preference mode's
// number). '' outside Both.
export function bothLine(c) {
  if (!c || c.mode !== 'both') return '';
  const n = c.requested.length, w = c.weekly.length, a = (c.also || []).length;
  return a ? `${c.total} people off: ${n} requested + ${w + a} weekly − ${a} on both lists` : `${c.total} people off: ${n} requested + ${w} weekly`;
}

// The calendar chip for a day's counts, or null (nothing to count). `long` = the full words ("✓ 4 requested",
// "↻ 9 weekly off", "Σ 13 people off: 4 requested + 10 weekly − 1 on both lists": the screen reader's and the
// tooltip's); `text` = what fits a day cell (71 px at 1440 wide, measured 2026-10-19: the full words were cut) —
// "✓ 4 req", "↻ 9 wkly", "Σ 13 off".
export function offChip(c) {
  if (!c || !c.total) return null;
  const n = c.requested.length, w = c.weekly.length;
  const s = (k) => (k === 1 ? '' : 's');
  if (c.mode === 'weekly') {
    const long = `↻ ${w} weekly off`;
    return { kind: 'weekly', text: `↻ ${w} wkly`, long, title: `${long} — ${w} driver${s(w)} off this weekday every week (Driver preferences)` };
  }
  if (c.mode === 'both') {
    const long = `Σ ${bothLine(c)}`;
    return { kind: 'both', text: `Σ ${c.total} off`, long, title: long };
  }
  const long = `✓ ${n} requested`;
  return { kind: 'off', text: `✓ ${n} req`, long, title: `${long} — ${n} driver${s(n)} asked for the day off` };
}

// Context for the day panel: drivers on the published Live week with a shift that day (any shift, Dispatch,
// meeting; not blank / Unavailable / Day off / called out / no-show / marked), active roster only when known.
// null when the week isn't published (or not read yet) or has no such day.
export function liveWorking(summary, activeNames, date) {
  if (!summary || !Array.isArray(summary.days)) return null;
  const di = summary.days.find((x) => x && x.date === date);
  if (!di) return null;
  if (di.open === false) return 0;
  const active = Array.isArray(activeNames) ? new Set(activeNames.map(fold)) : null;
  const marked = new Set((summary.marks || []).filter((m) => m && m.day === di.day).map((m) => fold(m.name)));
  let n = 0;
  for (const d of summary.drivers || []) {
    if (!d || !d.name || (active && !active.has(fold(d.name))) || marked.has(fold(d.name))) continue;
    if (shiftWords((d.cells || {})[di.day])) n++;
  }
  return n;
}

// Every date in [from, to] -> {waiting, offs, denied, offers, chips} under the filter
// {show: 'all'|'off'|'vet'|'vto', driver, counts: 'requested'|'weekly'|'both'} ("Days off" includes the
// reviews and the off counts; VET / VTO don't).
// src = {offByWeek, smByWeek, offers: schedule_offers rows, takesById: {offerId: takes | undefined}, reviews,
//        trades: driver_trades rows (a shift picked up through an applied trade: status 'pickup', not a conflict),
//        ids: the roster's driver ids (driver-identity driverIds) so a take under an old name is found by the current one,
//        blocked: {day: entry}, prefs: Driver preferences doc, activeNames: the active roster's names}.
//   blocked  the day's blocked entry ({reason, by, at}) or null — whatever the filter
//   counts   offCounts() under filter.counts (null with VET / VTO only); working = liveWorking() (context)
//   waiting the day-off reviews still to answer that date (+ live: their Live status, as for offs; published:
//           their week is on the Live schedule -> only "Close it", see reviewActions)
//   offs    the days off that date (requestRows rows, with their Live status); an approved review adds
//           approvedBy / review to the same driver's day off, or is a row of its own (fromReview: the Live
//           week was marked instead, or not yet — no schedule_timeoff doc, so nothing to remove)
//   denied  the reviews answered no that date (the "Answered" list)
//   offers  that date's offers that aren't cancelled (VET first, then by wave) — with a driver picked, only those
//           they took
//   cancelled  that date's cancelled offers, same order and filter (hidden behind "Show cancelled (N)", no chip —
//           Jose 2026-10-20: no clutter)
//   chips   what the calendar cell shows, one short line each ({kind, text, title = the long words}), in this
//           order: blocked (dark), still scheduled (red), waiting (grey: day-off reviews + VET / VTO takes), the
//           off count of the mode (offChip: "✓ 4 requested" orange / "↻ 9 weekly off" / "Σ 13 off" blue-grey), then one per offer:
//           VET (green) / VTO (amber) taken/spots, faded once full (cancelled ones get none).
// A day off itself has no pending state (the Driver app approves it at once); only a review waits.
export function dayViews(from, to, src, filter = {}) {
  const show = filter.show || 'all', driver = filter.driver || '';
  const s = src || {};
  const takesOf = (o) => (s.takesById || {})[o.id];
  // a take made under a driver's old name is theirs under the current one (#1714; Transporter ID first) — read only
  const takeMatch = (t) => driverMatch(currentName(s.ids, t.name, t.tid), driver, s.ids) || driverMatch(t.name, driver);
  const out = {};
  for (let d = from; d <= to; d = shiftISO(d, 1)) {
    out[d] = { waiting: [], offs: [], denied: [], offers: [], cancelled: [], chips: [], blocked: blockedOf(s.blocked, d), counts: null,
      working: liveWorking((s.smByWeek || {})[sundayOf(d)], s.activeNames, d) };
  }
  if (show === 'all' || show === 'off') {
    for (const r of requestRows(s.offByWeek, s.smByWeek, { from, to, trades: s.trades, ids: s.ids })) {
      if (out[r.day] && driverMatch(r.name, driver, s.ids)) out[r.day].offs.push(r);
    }
    for (const r of s.reviews || []) {
      if (!r || !out[r.day] || !driverMatch(r.name, driver, s.ids)) continue;
      const v = out[r.day];
      const week = r.week || sundayOf(r.day);
      const live = scheduleStatus((s.smByWeek || {})[week], r.name, r.day);
      if (r.status === 'pending') v.waiting.push({ ...r, live, published: weekPublished(s.smByWeek, week) });
      else if (r.status === 'denied') v.denied.push(r);
      else if (r.status === 'approved') {
        const same = v.offs.find((x) => fold(x.name) === fold(r.name));
        if (same) { same.approvedBy = r.decidedBy || ''; same.review = r; continue; }
        v.offs.push({ key: `${r.day}|${r.name}|review`, week, name: r.name, day: r.day, note: String(r.note || '').trim(),
          by: APP_BY, at: r.at || null, src: sourceOf({ by: APP_BY }), status: liveStatus((s.smByWeek || {})[week], r, s.trades, s.ids),
          approvedBy: r.decidedBy || '', review: r, fromReview: true });
      }
    }
    const byAt = (a, b) => (Number(a.at) || 0) - (Number(b.at) || 0);
    for (const v of Object.values(out)) {
      v.waiting.sort(byAt); v.denied.sort(byAt);
      v.offs.sort((a, b) => a.name.localeCompare(b.name));
    }
    // the off counts of the selected mode (the offs are already driver-filtered; offCounts filters the weekly)
    for (const [date, v] of Object.entries(out)) {
      v.counts = offCounts(filter.counts, v.offs.map((r) => r.name), s.prefs, s.activeNames, date, driver, s.ids);
    }
  }
  const kinds = show === 'all' ? ['vet', 'vto'] : show === 'vet' || show === 'vto' ? [show] : [];
  const byDate = {};
  for (const o of s.offers || []) {
    if (!o || !out[o.date] || !kinds.includes(o.kind === 'vto' ? 'vto' : 'vet')) continue;
    if (driver) {
      const t = takesOf(o);
      if (!Array.isArray(t) || !t.some((x) => x && takeMatch(x))) continue;
    }
    (byDate[o.date] = byDate[o.date] || []).push(o);
  }
  for (const [date, v] of Object.entries(out)) {
    const all = dayOffers(byDate[date] || [], date);
    v.offers = all.filter((o) => !isCancelled(o));
    v.cancelled = all.filter(isCancelled);
    const conflicts = v.offs.filter((r) => r.status.state === 'scheduled').length;
    let takesWaiting = 0;
    for (const o of v.offers) {
      for (const t of takesOf(o) || []) if (t && PENDING.has(t.status) && takeMatch(t)) takesWaiting++;
    }
    const reviewsW = v.waiting.length;
    const pending = takesWaiting + reviewsW;
    const waitWords = [reviewsW ? `${reviewsW} day-off review${reviewsW === 1 ? '' : 's'}` : '',
      takesWaiting ? `${takesWaiting} VET / VTO take${takesWaiting === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    // one short line each (icon, count, word); title = the long words for the tooltip
    if (v.blocked) v.chips.push({ kind: 'blocked', text: '⛔ Blocked',
      title: `Blocked — no day-off requests from the drivers' app${v.blocked.reason ? ` (${v.blocked.reason})` : ''}` });
    if (conflicts) v.chips.push({ kind: 'conflict', text: `⊘ ${conflicts} sched`,
      title: `${conflicts} driver${conflicts === 1 ? '' : 's'} asked off but ${conflicts === 1 ? 'is' : 'are'} still on the schedule` });
    if (pending) v.chips.push({ kind: 'pending', text: `⏱ ${pending} wait`,
      title: `${waitWords} waiting for an answer` });
    const oc = offChip(v.counts);
    if (oc) v.chips.push(oc);
    for (const k of ['vet', 'vto']) {
      for (const o of v.offers.filter((x) => (x.kind === 'vto' ? 'vto' : 'vet') === k)) {
        const c = offerCounts(o, takesOf(o));
        v.chips.push({ kind: k, text: `${k.toUpperCase()} ${c.taken}/${c.offered}`, faded: offerDone(o, c), id: o.id,
          title: `${k.toUpperCase()} · ${offerRole(o)} · ${offerLine(o, takesOf(o))}` });
      }
    }
  }
  return out;
}
