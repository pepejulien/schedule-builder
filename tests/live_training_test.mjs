// #3728: a published week's trainer pairs are its Live board's — pairs changed, added or ended by hand after the
// build count in the training history and the trainer rotation instead of the pairs saved at build time.
//   node tests/live_training_test.mjs
import { livePairs } from '../public/app/lib/live-training.js';
import { loadTrainingHistory, loadTrainingRecords } from '../public/app/api.js';
import { trainerRotation } from '../public/app/lib/config-assemble.js';

let pass = 0, fail = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) pass++;
  else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
}

// week 49 as the Live board has it: the build saved Zachary + Kristi only; three pairs were added by hand
const W = '2026-11-29';
const drv = (name, cells) => ({ name, cells });
const summary = {
  v: 1, week: W,
  pairlog: [['Zachary Markham', 'Kristi Myers', 'Mon'], ['Brandon Underwood', 'Douglas Walters', 'Tue'],
    ['Taylor Nicole Miller', 'Preshus Adams', 'Tue'], ['Taylor Nicole Miller', 'Preshus Adams', 'Tue'],   // twice in the log
    ['Ended Trainer', 'Gone Trainee', 'Thu']],                                                               // called out: no trainer shift
  drivers: [
    drv('Zachary Markham', { Mon: '10:45 AM (TRAIN helper w/ Kristi Myers)' }),
    drv('Kristi Myers', { Mon: '10:45 AM (TRAIN drives w/ Zachary Markham)' }),
    drv('Brandon Underwood', { Tue: '11:05 AM (TRAIN helper w/ Douglas Walters)' }),
    drv('Douglas Walters', { Tue: '11:05 AM (TRAIN drives w/ Brandon Underwood)' }),
    drv('Taylor Nicole Miller', { Tue: '10:25 AM (TRAIN helper w/ Preshus Adams)' }),
    drv('Preshus Adams', { Tue: '10:25 AM (TRAIN drives w/ Taylor Miller)' }),
    // an older save: no log entry, the cells name each other
    drv('Barry Len Hughes', { Wed: '10:45 AM (TRAIN helper w/ Dylan Beardmore)' }),
    drv('Dylan Beardmore', { Wed: '10:45 AM (TRAIN drives w/ Barry Hughes)' }),
    drv('Ended Trainer', { Thu: 'Called out' }),
    drv('Solo Rider', { Fri: '10:45 AM (TRAIN helper w/ ride-along)' }),
  ],
};
const pairs = livePairs(summary, W);
eq('live pairs: each once, called-out and ride-along left out', pairs.map((p) => [p.trainer, p.trainee, p.day, p.date, p.wave]), [
  ['Zachary Markham', 'Kristi Myers', 'Mon', '2026-11-30', '10:45 AM'],
  ['Brandon Underwood', 'Douglas Walters', 'Tue', '2026-12-01', '11:05 AM'],
  ['Taylor Nicole Miller', 'Preshus Adams', 'Tue', '2026-12-01', '10:25 AM'],
  ['Barry Len Hughes', 'Dylan Beardmore', 'Wed', '2026-12-02', '10:45 AM']]);
eq('no summary: no pairs', livePairs(null, W), []);

// the data layer: schedule_training + the published weeks' Live summaries
const training = [
  { week: '2026-11-22', label: 'Week 48', pairs: [{ trainer: 'Taylor Nicole Miller', trainee: 'Old', day: 'Sun', date: '2026-11-22', picked: 'auto' }] },
  { week: W, label: 'Week 49', pairs: [{ trainer: 'Zachary Markham', trainee: 'Kristi Myers', day: 'Mon', date: '2026-11-30', wave: '10:45 AM', picked: 'auto' }] },
  { week: '2026-11-15', label: 'Week 47', pairs: [{ trainer: 'Aaron Bell', trainee: 'Z', day: 'Mon', picked: 'auto' }] },
];
const summaries = { [`schedule_weeks/${W}/data/summary`]: { json: JSON.stringify(summary), rev: 4 } };
globalThis.window = globalThis;
globalThis.location = { search: '' };
globalThis.sessionStorage = { getItem: () => null, setItem() {} };
globalThis.JAJB = {
  scheduleTraining: async () => training,
  // week 47 is published but its summary can't be read: it keeps the build's pairs
  scheduleWeeks: async () => [{ week: W, label: 'Week 49' }, { week: '2026-11-15', label: 'Week 47' }],
  watch: (path, cb) => { setTimeout(() => cb(path in summaries ? summaries[path] : null), 0); return () => {}; },
};

const recs = await loadTrainingRecords();
const r49 = recs.find((r) => r.week === W);
eq('week 49 is the Live board', r49.pairs.map((p) => [p.trainer, p.trainee, p.picked]), [
  ['Zachary Markham', 'Kristi Myers', 'auto'], ['Brandon Underwood', 'Douglas Walters', 'live'],
  ['Taylor Nicole Miller', 'Preshus Adams', 'live'], ['Barry Len Hughes', 'Dylan Beardmore', 'live']]);
eq('week 49 keeps its label', [r49.label, r49.live], ['Week 49', true]);
eq('unread summary keeps the build pairs', recs.find((r) => r.week === '2026-11-15').pairs.map((p) => p.trainer), ['Aaron Bell']);

const hist = await loadTrainingHistory();
eq('history week 49', hist[W].length, 4);
eq('history week 48 unchanged', hist['2026-11-22'], [['Taylor Nicole Miller', 'Old', 'Sun']]);
// the rotation for week 50: the listed names match the Live board's longer ones (#3668); Brandon (not listed) isn't added
const line = trainerRotation(['Barry Hughes', 'Taylor Miller', 'Zachary Markham', 'Joshua Workman'], hist, '2026-12-06');
eq('rotation counts week 49 Live pairs', line.map((x) => [x.name, x.lastWeek, x.times]), [
  ['Joshua Workman', null, 0], ['Barry Hughes', W, 1], ['Zachary Markham', W, 1], ['Taylor Miller', W, 2]]);

// a page with no Live board (older jajb.js / no watch): the build records as before
delete globalThis.JAJB.watch;
eq('no Live board: build records', (await loadTrainingHistory())[W], [['Zachary Markham', 'Kristi Myers', 'Mon']]);

console.log(`live training: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
