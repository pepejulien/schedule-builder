// limits.js max7IfSent + liveRisks (2026-12-06): the Live board's risks in one copy, shared with
// Route Tracker's Clock out view. liveRisks = what live-board.js Board built itself before.
//   node tests/live_risks_test.mjs
import { max7IfSent, worst7IfSent, liveRisks, overRisk, runRisk, openTodayRisk, addUnscheduled, withOpenDays } from '../public/app/live/limits.js';
import { cellInfo, withRouteTracker, placedOffTag, unavailReason } from '../public/app/live/live-model.js';

let pass = 0, fail = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) pass++;
  else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
}

// the inline backup test reads cells the way cellInfo(v).kind === 'bk' does
const dates = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
const days = dates.map((date, i) => ({ date, day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i] }));
const lim = { primary_hours: 10, backup_hours: 2, max_hours_7days: 60, max_days_in_7: 5 };
for (const v of ['', 'Backup', '10:45 AM Backup', '10:45 AM', 'Called out', 'Day off', '1:00 PM Meeting', 'Backup meeting',
  '10:45 AM TRAIN helper (w/ A B) Backup', '10:45 AM TRAIN drives (w/ A B)', 'Unavailable', 'Dispatch']) {
  const d = { cells: { Wed: v }, day_hours: { '2026-12-06': 10, '2026-12-07': 10, '2026-12-08': 10 } };
  const want = cellInfo(v).kind === 'bk' ? 40 : null;
  eq(`max7IfSent "${v}"`, max7IfSent(d, days, '2026-12-06', lim), want);
}
eq('worked backup day not counted', max7IfSent({ cells: { Wed: 'Backup' }, act_dates: ['2026-12-09'] }, days, '2026-12-06', lim), null);
eq('past backup day not counted', max7IfSent({ cells: { Sun: 'Backup' } }, days, '2026-12-07', lim), null);

// #4628 (Hailey, Mon 12/07): today's backup already has its 2h of real hours, yet still counts as a full
// route - the assign check counts today as max(real, full): 52.92h + 8h = 60.92h, Fri 12/04-Thu 12/10
const hailey = { cells: { Mon: '11:05 AM Backup', Tue: '10:45 AM', Wed: '10:45 AM', Thu: '10:45 AM' },
  day_hours: { '2026-12-04': 10.46, '2026-12-05': 10.46, '2026-12-07': 2, '2026-12-08': 10, '2026-12-09': 10, '2026-12-10': 10 },
  act_dates: ['2026-12-04', '2026-12-05', '2026-12-07'], max7: 52.92 };
eq('backup today counted', worst7IfSent(hailey, days, '2026-12-07', lim), { hours: 60.92, start: '2026-12-04', end: '2026-12-10' });
eq('backup today counted (number)', max7IfSent(hailey, days, '2026-12-07', lim), 60.92);
eq('today sent out already past a full route keeps the real hours',
  max7IfSent({ ...hailey, day_hours: { ...hailey.day_hours, '2026-12-07': 11 } }, days, '2026-12-07', lim), 61.92);
// a backup later in the week (not worked yet): a full route, as before
const later = { cells: { Mon: '10:45 AM', Thu: '11:05 AM Backup' }, day_hours: { '2026-12-07': 10, '2026-12-10': 2 }, act_dates: ['2026-12-07'] };
eq('backup later in the week', worst7IfSent(later, days, '2026-12-07', lim), { hours: 20, start: '2026-12-04', end: '2026-12-10' });
eq('yesterday\'s backup stays as worked', max7IfSent({ ...hailey, cells: { Mon: '11:05 AM Backup' } }, days, '2026-12-08', lim), null);

// liveRisks = withRouteTracker + the board's risk lines
const today = '2026-12-10', now = Date.parse('2026-12-10T15:00:00');
const heavy = { name: 'Heavy One', cells: { Sun: '10:45 AM', Mon: '10:45 AM', Tue: '10:45 AM', Wed: '10:45 AM', Thu: '10:45 AM', Fri: '10:45 AM Backup' },
  day_hours: { '2026-12-06': 11, '2026-12-07': 11, '2026-12-08': 11, '2026-12-09': 11, '2026-12-10': 10, '2026-12-11': 2 },
  worked_dates: dates.slice(0, 5), act_dates: dates.slice(0, 4), max7: 56, streak: 4 };
const light = { name: 'Light One', cells: { Mon: '10:45 AM' }, day_hours: { '2026-12-07': 9 }, worked_dates: ['2026-12-07'], act_dates: ['2026-12-07'], max7: 9 };
const view = { days, limits: { ...lim, shake_7day_hours: 56 }, drivers: [heavy, light] };
const actList = [{ name: 'Heavy One', keys: ['heavy|one'], days: { '2026-12-06': 11, '2026-12-07': 11, '2026-12-08': 11, '2026-12-09': 11 }, open: ['2026-12-10'], start: { '2026-12-10': '10:45' } },
  { name: 'Not Scheduled', keys: ['not|scheduled'], tid: 'A1', days: { '2026-12-08': 10 } }];
const got = liveRisks(view, actList, today, now);
eq('viewRT = withRouteTracker', got.viewRT, withRouteTracker(view, actList, today));
eq('viewRT = withOpenDays(addUnscheduled)', got.viewRT, withOpenDays(addUnscheduled(view, actList, today), actList));
const L = view.limits;
const want = Object.fromEntries(got.viewRT.drivers.map((x) => {
  const hours = overRisk(x, days, today, L);
  const run0 = runRisk(x, days, today, L);
  const ifs = max7IfSent(x, days, today, L);
  const run = run0 && (ifs != null ? ifs : Number(x.max7 ?? 0)) > 56.005 ? run0 : null;
  if (hours) hours.backupH = 2;
  const nw = openTodayRisk(x, days, today, L, now);
  return [x.name, hours || run || nw ? { hours, run, hot: [...new Set([...(hours ? hours.hot : []), ...(run ? run.hot : [])])], now: nw } : null];
}));
eq('risks = the board\'s lines', got.risks, want);
eq('every driver has an entry', Object.keys(got.risks).sort(), ['Heavy One', 'Light One', 'Not Scheduled']);
eq('heavy shakes', !!(got.risks['Heavy One'] && got.risks['Heavy One'].hot.length), true);
eq('light is quiet', got.risks['Light One'], null);
eq('backupH set', got.risks['Heavy One'].hours ? got.risks['Heavy One'].hours.backupH : 2, 2);

// the three day-off marks (2026-12-13): Asked off / Prefers off / ⛔ Unavailable with its reason
eq('mark: asked off', cellInfo('Unavailable', 'timeoff').top, 'Asked off');
eq('mark: preferred day off', [cellInfo('Unavailable', 'days').top, cellInfo('Unavailable', 'days').title], ['Prefers off', 'Preferred day off (preference)']);
const um = cellInfo('Unavailable', 'unavail:school');
eq('mark: unavailable + reason', [um.top, um.sub, um.unavail, um.bg !== cellInfo('Unavailable', 'days').bg], ['⛔ Unavailable', 'school', true, true]);
eq('mark: unavailable, no reason', [cellInfo('Unavailable', 'unavail').top, cellInfo('Unavailable', 'unavail').sub], ['⛔ Unavailable', '']);
eq('mark: no reason known', cellInfo('Unavailable').top, 'Unavailable');
eq('unavailReason', [unavailReason('unavail:second job'), unavailReason('unavail'), unavailReason('days'), unavailReason(undefined)], ['second job', '', null, null]);
eq('placed on a preferred day off', placedOffTag('days').text, 'Prefers off');
eq('placed on an unavailable day', [placedOffTag('unavail:school').text, placedOffTag('unavail:school').title], ['⛔ Unavailable', 'Placed on an Unavailable day — school']);
eq('placed: no day off', placedOffTag(undefined), null);

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
