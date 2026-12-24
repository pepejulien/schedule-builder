// Drivers who left (2026-11-22, card #1426): public/app/lib/inactive.js — the one "inactive driver" test,
// plus the build's exclude of the ones left out.
//   node tests/inactive_test.mjs
import { inactiveIndex, goneForWeek, lastDaysInWeek, isWorkCell, leftTip, leftChip, countsWithoutGone } from '../public/app/lib/inactive.js';
import { assembleFromWizard } from '../public/app/build-inputs.js';
import { withoutGone, dayViews, conflictsOf, reviewsWaiting } from '../public/app/live/requests-model.js';
import { weekUnavailable } from '../public/app/lib/driver-prefs.js';
import { waveFills, openWaveFills, pairList } from '../public/app/live/live-model.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

// dispatch/lists as the cloud writes it: Austin Bowen (Amazon offboarded) and Carl Former (status former)
// aren't on `drivers` at all; Dana Leaving has an end date (pendingTerm, Amazon still active)
const active = {
  drivers: ['Alex Keller', 'Dana Leaving', 'Maria José Lopez', 'Pat Dispatcher'],
  info: {
    'Alex Keller': { tid: 'A1B2', hireDate: '2025-01-01', cert: 'EDV' },
    'Dana Leaving': { tid: 'D9', hireDate: '2024-05-01', cert: '', endDate: '2026-11-25' },
    'Maria José Lopez': { tid: '', hireDate: '', cert: 'CDV' },
  },
};
const gone = inactiveIndex(active);

// ---- the rule ----
eq('offboarded (not on the list) = gone', gone('Austin Edward Bowen', '', '2026-11-22'), { why: 'roster' });
eq('former = gone', gone('Carl Former', '', '2026-11-22'), { why: 'roster' });
eq('active driver', gone('Alex Keller', '', '2026-11-22'), false);
eq('dispatcher on the list (no driverInfo)', gone('Pat Dispatcher', '', '2026-11-22'), false);
eq('end date not passed yet', gone('Dana Leaving', '', '2026-11-25'), false);
eq('day after the end date', gone('Dana Leaving', '', '2026-11-26'), { why: 'end', endDate: '2026-11-25' });
eq('no day given: only the roster counts', gone('Dana Leaving', '', ''), false);
eq('first|last match (middle name on the schedule)', gone('Alex J. Keller', '', '2026-11-22'), false);
eq('accents / spaces folded', gone('maria  jose lopez', '', '2026-11-22'), false);
eq('Transporter ID wins over the name', gone('Somebody Else', 'a1b2', '2026-11-22'), false);
eq('no list read = nobody gone', inactiveIndex(null)('Austin Edward Bowen', '', '2026-11-22'), false);
eq('empty list = nobody gone', inactiveIndex({ drivers: [], info: {} })('Austin Edward Bowen', '', '2026-11-22'), false);
{
  // two people share a first|last name: one still here -> the name counts as still here
  const g2 = inactiveIndex({ drivers: ['Sam Lee', 'Sam B Lee'], info: { 'Sam Lee': { endDate: '2026-01-01' }, 'Sam B Lee': {} } });
  eq('shared first|last, one with no end date', g2('Sam X Lee', '', '2026-11-22'), false);
}
{
  // only a positive sign (2026-12-15, Misty: new hires of 12/15 under "Left the company"): with the Hub's leftInfo,
  // off the list = gone only when the roster has them former / offboarded
  const a3 = { ...active, left: { 'Austin Edward Bowen': { tid: 'AB7', endDate: '' },
    'Carl Former': { tid: '', endDate: '2026-10-01', aliases: ['Carl Old'] } } };
  const g3 = inactiveIndex(a3);
  eq('new hire not on Amazon yet = still here', g3('Jade Alina Ybarra', '', '2026-12-16'), false);
  eq('new hire with a TID = still here', g3('Jamei Darlene Myers', 'NEW1', '2026-12-16'), false);
  // blank endDate = inactive on Amazon, not confirmed left (2026-12-24, request #3577); endDate set = left
  eq('offboarded, no end date = inactive on Amazon', g3('Austin Edward Bowen', '', '2026-12-16'), { why: 'amazon' });
  eq('inactive, first|last + TID', g3('Austin Bowen', 'ab7', '2026-12-16'), { why: 'amazon' });
  eq('inactive, TID alone', g3('Somebody Renamed', 'AB7', '2026-12-16'), { why: 'amazon' });
  eq('build leaves out both kinds', goneForWeek(['Carl Former', 'Austin Edward Bowen', 'Alex Keller'], a3, '2026-12-13'),
    ['Carl Former', 'Austin Edward Bowen']);
  eq('last days: neither kind has one inside the week', lastDaysInWeek(['Carl Former', 'Austin Edward Bowen'], a3, '2026-12-13'), {});
  eq('last days: a real end date still works', lastDaysInWeek(['Dana Leaving', 'Austin Edward Bowen'], a3, '2026-11-22'), { 'Dana Leaving': '2026-11-25' });
  const cd = { day: 'Wed', date: '2026-12-16', routes: 5, routes_filled: 5, backup: 1, backup_filled: 1 };
  eq('counts leave out both kinds', countsWithoutGone(cd, [{ name: 'Carl Former', cells: { Wed: '10:25 AM' } },
    { name: 'Austin Edward Bowen', cells: { Wed: '10:25 AM Backup' } }], (x, iso) => g3(x.name, '', iso), '2026-12-16'), { ...cd, routes_filled: 4, backup_filled: 0 });
  ok('inactive is never worded as left', leftChip(g3('Austin Edward Bowen')) === 'Inactive on Amazon'
    && !/left|no longer/i.test(leftTip(g3('Austin Edward Bowen'))), leftTip(g3('Austin Edward Bowen')));
  eq('left keeps its chip', leftChip(g3('Carl Former')), 'Left');
  eq('same name, other TID = someone else', g3('Austin Bowen', 'ZZ9', '2026-12-16'), false);
  eq('former = gone', g3('Carl Former', '', '2026-12-16'), { why: 'roster' });
  eq('former by an old name', g3('Carl Old', '', '2026-12-16'), { why: 'roster' });
  eq('on the list beats leftInfo', g3('Alex Keller', '', '2026-12-16'), false);
  eq('empty leftInfo = nobody gone by absence', inactiveIndex({ ...active, left: {} })('Austin Edward Bowen', '', '2026-12-16'), false);
  eq('build: new hire kept, offboarded left out', goneForWeek(['Jade Alina Ybarra', 'Austin Edward Bowen', 'Alex Keller'], a3, '2026-12-13'),
    ['Austin Edward Bowen']);
}

// ---- work cells ----
ok('route is work', isWorkCell('10:05 AM'));
ok('backup is work', isWorkCell('10:25 AM Backup'));
ok('training is work', isWorkCell('10:45 AM TRAIN helper (w/ Bo)'));
ok('dispatch is work', isWorkCell('Dispatch'));
ok('empty is not', !isWorkCell(''));
ok('Unavailable is not', !isWorkCell('Unavailable'));
ok('call-out is not', !isWorkCell('Called out') && !isWorkCell('No-show') && !isWorkCell('Day off'));
ok('tips', /offboarded/.test(leftTip({ why: 'roster' })) && /2026-11-25/.test(leftTip({ why: 'end', endDate: '2026-11-25' })));

// ---- the weekly build ----
eq('gone for the whole week', goneForWeek(['Alex Keller', 'Austin Edward Bowen', 'Dana Leaving'], active, '2026-11-22'),
  ['Austin Edward Bowen']);
eq('end date before the Sunday = gone', goneForWeek(['Dana Leaving'], active, '2026-11-29'), ['Dana Leaving']);
{
  // being let go, no last day (2026-12-13): gone for the build; a shared first|last with someone working matches nobody
  const a2 = { drivers: ['Adam James Scott', 'Sam Lee', 'Sam B Lee', 'Dana Leaving'],
    info: { 'Adam James Scott': { pendingTerm: true }, 'Sam Lee': { pendingTerm: true }, 'Sam B Lee': {},
      'Dana Leaving': { pendingTerm: true, endDate: '2026-11-25' } } };
  eq('pending term = gone', goneForWeek(['Adam Scott', 'Sam Lee', 'Sam X Lee', 'Dana Leaving'], a2, '2026-11-22'), ['Adam Scott', 'Sam Lee']);
}
{
  const roster = ['Alex Keller', 'Austin Edward Bowen'];
  const w = {
    week: { num: 48, startISO: '2026-11-22', label: 'Week 48' },
    availability: { source: 'export', rosterNames: roster, drivers: roster.map((name) => ({ name, days: {} })), leftOut: ['Austin Edward Bowen'] },
    demand: {}, standing: { exclude: [], bench: [], dispatch: {}, trainingPairs: [] },
  };
  const out = assembleFromWizard(w);
  ok('build excludes who left', out.config && out.config.exclude.includes('Austin Edward Bowen'), JSON.stringify(out.config && out.config.exclude));
  eq('saved standing settings untouched', w.standing.exclude, []);
  const live = assembleFromWizard({ ...w, availability: { ...w.availability, source: 'live' } });
  ok('live availability: not re-excluded here', live.config && !live.config.exclude.includes('Austin Edward Bowen'));
}

// ---- time-off requests of drivers who left (card #1511): requests-model withoutGone ----
{
  const T = '2026-11-22', W = '2026-11-22', P = '2026-11-15';
  const off = {
    [P]: { '2026-11-17|Austin Edward Bowen': { name: 'Austin Edward Bowen', day: '2026-11-17', by: 'Driver app' } },
    [W]: {
      '2026-11-24|Austin Edward Bowen': { name: 'Austin Edward Bowen', day: '2026-11-24', by: 'Driver app' },
      '2026-11-24|Alex Keller': { name: 'Alex Keller', day: '2026-11-24', by: 'Driver app' },
      '2026-11-26|Dana Leaving': { name: 'Dana Leaving', day: '2026-11-26', by: 'Driver app' },   // after her last day
      '2026-11-25|Dana Leaving': { name: 'Dana Leaving', day: '2026-11-25', by: 'Driver app' },   // her last day
      '2026-11-27|Eve Back': { name: 'Eve Back', day: '2026-11-27', by: 'Driver app', closed: 'driver no longer active' },
    },
    '2026-11-29': undefined, '2026-12-06': null,
  };
  const reviews = [
    { id: 'r1', tid: 'X9', name: 'Austin Edward Bowen', week: W, day: '2026-11-25', status: 'pending', at: 1 },
    { id: 'r2', tid: 'A1B2', name: 'Alex Keller', week: W, day: '2026-11-25', status: 'pending', at: 2 },
    { id: 'r3', tid: 'X9', name: 'Austin Edward Bowen', week: W, day: '2026-11-26', status: 'denied', at: 3 },
    { id: 'r4', tid: 'X9', name: 'Austin Edward Bowen', week: P, day: '2026-11-18', status: 'approved', at: 4 },
    { id: 'r5', tid: 'X9', name: 'Austin Edward Bowen', week: W, day: '2026-11-27', status: 'approved', at: 5 },
  ];
  const r = withoutGone(off, reviews, gone, T);
  eq('future day off of a driver who left: dropped', Object.keys(r.off[W]).sort(),
    ['2026-11-24|Alex Keller', '2026-11-25|Dana Leaving']);
  eq('past day off stays as history', Object.keys(r.off[P]), ['2026-11-17|Austin Edward Bowen']);
  ok('loading / failed weeks pass through', r.off['2026-11-29'] === undefined && '2026-11-29' in r.off && r.off['2026-12-06'] === null);
  eq('reviews: pending + future approved dropped; denied + past approved kept', r.reviews.map((x) => x.id), ['r2', 'r3', 'r4']);
  eq('nothing changed in place', Object.keys(off[W]).length, 5);
  eq('the same driver back on the list: a closed day off stays closed',
    Object.keys(withoutGone(off, [], inactiveIndex({ drivers: ['Eve Back', 'Alex Keller'], info: {} }), T).off[W]).includes('2026-11-27|Eve Back'), false);
  eq('no roster read: only hub-closed ones drop', Object.keys(withoutGone(off, reviews, undefined, T).off[W]).length, 4);
  // the page: the day's list, its off count, the waiting reviews and the alert
  const v = dayViews('2026-11-24', '2026-11-25', { offByWeek: r.off, smByWeek: { [W]: null }, reviews: r.reviews }, { counts: 'requested' });
  eq('Tue: only Alex off', v['2026-11-24'].offs.map((x) => x.name), ['Alex Keller']);
  eq('Tue off count: 1', v['2026-11-24'].counts && v['2026-11-24'].counts.total, 1);
  eq('Wed: only Alex waits', v['2026-11-25'].waiting.map((x) => x.name), ['Alex Keller']);
  eq('waiting alert: 1', reviewsWaiting(r.reviews, T).n, 1);
  eq('conflicts still run', conflictsOf(r.off, { [W]: null }, T, r.reviews).drivers, 0);
  // the weekly build ignores a closed day off (it was closed — not reopened if they come back)
  eq('build: closed day off not used', Object.keys(weekUnavailable(null, off[W], W)).sort(), ['Alex Keller', 'Austin Edward Bowen', 'Dana Leaving']);
}

{ // the top counts leave out drivers who left (2026-12-08, JoeDon Nippert): from today on only
  const dd = { day: 'Wed', date: '2026-12-09', routes: 41, routes_filled: 41, backup: 3, backup_filled: 3 };
  const drs = [{ name: 'Gone G', cells: { Wed: '11:05 AM', Tue: '10:25 AM Backup' } }, { name: 'Here H', cells: { Wed: '10:25 AM' } },
    { name: 'Gone T', cells: { Wed: '9:45 AM TRAIN helper (w/ X)' } }];
  const g = (x) => /^Gone/.test(x.name);
  eq('gone route not counted', countsWithoutGone(dd, drs, g, '2026-12-08').routes_filled, 40);
  eq('gone backup not counted', countsWithoutGone({ ...dd, day: 'Tue', date: '2026-12-08' }, drs, g, '2026-12-08').backup_filled, 2);
  eq('past day unchanged', countsWithoutGone({ ...dd, date: '2026-12-01' }, drs, g, '2026-12-08').routes_filled, 41);
  eq('nobody gone: same object', countsWithoutGone(dd, drs, () => false, '2026-12-08') === dd, true);
}

{ // the counts box (card #6626): its "Have" numbers match the day's header; what it saves stays the week's own counts
  const T = '2026-12-24';
  const a = { drivers: ['Here H', 'Also A'], info: {}, left: { 'Gone Route': { endDate: '' }, 'Gone Backup': { endDate: '' } } };
  const idx = inactiveIndex(a);
  const g = (x, iso) => idx(x.name, '', iso);
  const view = { drivers: [{ name: 'Here H', cells: { Thu: '10:25 AM' } }, { name: 'Also A', cells: { Thu: '10:45 AM' } },
    { name: 'Gone Route', cells: { Thu: '10:45 AM' } }, { name: 'Gone Backup', cells: { Thu: '10:45 AM Backup' } }] };
  const dd = { day: 'Thu', date: T, routes: 3, routes_filled: 3, backup: 1, backup_filled: 1, waves: { '10:25 AM': 1, '10:45 AM': 2 } };
  const box = (d) => ({ info: countsWithoutGone(d, view.drivers, g, T),
    fills: waveFills(view, d.day, (x) => d.date >= T && g(x, d.date)) });
  const now = box(dd);
  eq('inactive route driver off their wave', now.fills, { '10:25 AM': 1, '10:45 AM': 1 });
  eq('routes in all + backups match the header', [now.info.routes_filled, now.info.backup_filled], [2, 0]);
  eq('waves add up to routes in all', Object.values(now.fills).reduce((t, n) => t + n, 0), now.info.routes_filled);
  eq('saved counts untouched (Save check)', [now.info.waves, now.info.backup, now.info.routes], [dd.waves, 1, 3]);
  const past = box({ ...dd, date: '2026-12-23' });
  eq('past day keeps its waves', past.fills, { '10:25 AM': 1, '10:45 AM': 2 });
  eq('past day keeps its totals', [past.info.routes_filled, past.info.backup_filled], [3, 1]);
}

{ // the wave buttons in both day menus (card #6644): openWaveFills, the same numbers as the counts box
  const T = '2026-12-24';
  const idx = inactiveIndex({ drivers: ['Here H', 'Also A', 'Third T'], info: {}, left: { 'Gone G': { endDate: '' } } });
  const g = (x, iso) => idx(x.name, '', iso);
  const view = { drivers: ['Here H', 'Also A', 'Gone G'].map((name) => ({ name, cells: { Wed: '10:25 AM', Thu: '10:25 AM' } }))
    .concat({ name: 'Third T', cells: { Thu: '10:45 AM' } }) };
  const thu = { day: 'Thu', date: T };
  eq('wave of 3 with one inactive: 2 filled', openWaveFills(view, thu, g, T), { '10:25 AM': 2, '10:45 AM': 1 });
  eq('nobody gone: unchanged', openWaveFills(view, thu, () => false, T), waveFills(view, 'Thu'));
  eq('past day unchanged', openWaveFills(view, { day: 'Wed', date: '2026-12-23' }, g, T), { '10:25 AM': 3 });
}

{ // the training pair picker (card #6647): pairList over the roster's own test
  const idx = inactiveIndex({ drivers: ['Here H', 'Last Day'], info: { 'Last Day': { endDate: '2026-12-24' } },
    left: { 'Ina Ctive': { endDate: '' }, 'Gone Forgood': { endDate: '2026-12-01' } } });
  const dates = { Thu: '2026-12-24', Fri: '2026-12-25' };
  const gone = (name, day) => !!idx(name, '', dates[day]);
  const all = ['Here H', 'Ina Ctive', 'Gone Forgood', 'Last Day', 'New Hire'].map((name) => ({ name }));
  const names = (day, q) => pairList(all, day, gone, (c) => c.name.toLowerCase().includes(q)).map((c) => c.name);
  eq('inactive and left are out, a new hire stays', names('Thu', ''), ['Here H', 'Last Day', 'New Hire']);
  eq('gone after their last day', names('Fri', ''), ['Here H', 'New Hire']);
  eq('a search does not bring them back', [names('Thu', 'ina'), names('Thu', 'gone')], [[], []]);
}

console.log(`inactive: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of fails) console.error('  FAIL ' + f); process.exit(1); }
