// Last week's meeting / Dispatch days (2026-12-04): prevDutyFrom hands them to the engine, and
// mergeActual doesn't zero a duty_dates day Route Tracker has no clock-out for.
//   node tests/prev_duty_test.mjs
import { prevDutyFrom } from '../public/app/live/live-model.js';
import { mergeActual } from '../public/app/live/limits.js';

let pass = 0, fail = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) pass++;
  else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
}

const prev = {
  days: [{ day: 'Sun', date: '2026-11-29' }, { day: 'Mon', date: '2026-11-30' }, { day: 'Tue', date: '2026-12-01' }],
  limits: { backup_hours: 2, dispatch_hours: 12 },
  drivers: [{ name: 'A B', meeting_days: ['Mon'], dispatch_days: [], day_hours: { '2026-11-30': 2 } },
    { name: 'C D', meeting_days: [], dispatch_days: ['Tue'], day_hours: {} },
    { name: 'E F', meeting_days: [], dispatch_days: [] }],
};
eq('meeting + dispatch days', prevDutyFrom(prev), { 'A B': { '2026-11-30': 2 }, 'C D': { '2026-12-01': 12 } });
eq('none -> null', prevDutyFrom({ days: [], drivers: [{ name: 'x' }] }), null);

const dates = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
const days = dates.map((date, i) => ({ date, day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i] }));
const tail = { '2026-11-30': 2, '2026-12-01': 9, '2026-12-02': 9, '2026-12-03': 9, '2026-12-04': 10, '2026-12-05': 10, '2026-12-06': 10 };
const drv = (dd) => ({ name: 'Anthony Beal', cells: { Sun: '10:45 AM' }, worked_dates: ['2026-12-06'], day_hours: tail, streak: 7, duty_dates: dd });
// Route Tracker: someone else clocked out 11-30, Anthony has no clock-out there (a meeting)
const list = [{ name: 'Anthony Beal', keys: ['anthony|beal'], days: { '2026-12-01': 9 } },
  { name: 'Other One', keys: ['other|one'], days: { '2026-11-30': 10 } }];
const with_ = mergeActual({ days, limits: {}, drivers: [drv(['2026-11-30'])] }, list).drivers[0];
eq('duty day keeps its 2h', with_.day_hours['2026-11-30'], 2);
eq('7 in 7 seen', with_.max_days7, 7);
const without = mergeActual({ days, limits: {}, drivers: [drv([])] }, list).drivers[0];
eq('old behaviour: zeroed', without.day_hours['2026-11-30'], 0);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
