// A renamed driver (request #1714, 2026-11-27): public/app/lib/driver-identity.js and every place a per-driver record
// meets the roster — weekUnavailable, the build's config (extra_unavailable, limits, locks), lockConflicts and the
// Requests page model. Cara Lea Amos became Cara Lea Wildman at Amazon, same Transporter ID; her 12/5 day off is
// still filed under the old name.   node tests/driver_identity_test.mjs
import { driverIds, whoIs, sameDriver, currentName, renamedTo, renameTimeoff, renameLocks, renamePrefs, renameReviews,
  oldNameRows, oldNameLine } from '../public/app/lib/driver-identity.js';
import { weekUnavailable } from '../public/app/lib/driver-prefs.js';
import { lockConflicts, locksForBuild, lockOf } from '../public/app/lib/locks.js';
import { assembleConfig } from '../public/app/lib/config-assemble.js';
import { inactiveIndex } from '../public/app/lib/inactive.js';
import { renameOffByWeek, oldNames, conflictsOf, requestRows, withoutGone, dayViews } from '../public/app/live/requests-model.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

const OLD = 'Cara Lea Amos', NEW = 'Cara Lea Wildman', TID = 'AFFT86ZE35OBV';
const W = '2026-11-29', SAT = '2026-12-05';
// dispatch/lists.driverInfo as the Hub sends it (aliases = the roster's old names)
const info = {
  [NEW]: { tid: TID, hireDate: '2025-04-01', cert: 'CDV', endDate: '', aliases: [OLD] },
  'Aaron Bell': { tid: 'A1', aliases: [] },
  'Jessica Jett': { tid: 'J1' },
  // an old name two drivers both had matches neither; someone's current name is never another's old one
  'Pat One': { tid: 'P1', aliases: ['Pat Smith'] }, 'Pat Two': { tid: 'P2', aliases: ['Pat Smith', 'Aaron Bell'] },
};
const ids = driverIds(info);

// ---- the resolver: TID, then the current name, then an old name ----
eq('by TID', whoIs(ids, 'anything', ' afft86ze35obv '), { name: NEW, via: 'tid' });
eq('by current name, case / spaces folded', whoIs(ids, '  cara  lea WILDMAN ', ''), { name: NEW, via: 'name' });
eq('by old name', whoIs(ids, 'cara lea amos'), { name: NEW, via: 'alias' });
eq('TID wins over a name', whoIs(ids, 'Aaron Bell', TID).name, NEW);
eq('unknown name', whoIs(ids, 'Nobody Here'), null);
eq('shared old name: nobody', whoIs(ids, 'Pat Smith'), null);
eq("a current name isn't an old one", currentName(ids, 'Aaron Bell'), 'Aaron Bell');
eq('currentName falls back to the name as filed', currentName(ids, ' Nobody Here '), 'Nobody Here');
eq('no ids: name as filed', [currentName(null, ' Cara Lea Amos '), renamedTo(null, OLD)], [OLD, '']);
eq('renamedTo', [renamedTo(ids, OLD), renamedTo(ids, NEW), renamedTo(ids, 'Nobody')], [NEW, '', '']);
ok('driverIds passes an ids through', driverIds(ids) === ids);
eq('no info: knows nobody', whoIs(driverIds(null), OLD), null);

// ---- weekUnavailable: the day off and a preference both land on the current name ----
const timeoff = { [`${SAT}|${OLD}`]: { name: OLD, day: SAT, note: 'Approved Nov 3', by: 'Misty', at: null } };
const prefsDoc = { v: 1, drivers: { [OLD]: { days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].filter((d) => d !== 'Wed'), maxDays: 4 } } };
const wu = weekUnavailable(prefsDoc, timeoff, W, ids);
eq('weekUnavailable: under the current name only', Object.keys(wu), [NEW]);
eq('weekUnavailable: the day off + the preference', wu[NEW], { Wed: { why: 'days' }, Sat: { why: 'timeoff', note: 'Approved Nov 3' } });
eq('weekUnavailable without ids: as before (old name)', Object.keys(weekUnavailable(prefsDoc, timeoff, W)), [OLD]);
// edited since the rename (saved under the current name): that one wins, the old one no longer adds days
const both = { v: 1, drivers: { [OLD]: prefsDoc.drivers[OLD], [NEW]: { maxDays: 5 } } };
eq('weekUnavailable: the current name\'s own preference wins', weekUnavailable(both, timeoff, W, ids), { [NEW]: { Sat: { why: 'timeoff', note: 'Approved Nov 3' } } });
eq('config: the current name\'s own limits win', assembleConfig({ week: { startISO: W }, availabilityRosterNames: [NEW], driverPrefs: both, driverInfo: info,
  demand: { Mon: [{ portalTime: '11:05 AM', count: '1' }] } }).config.driver_max_days, { [NEW]: 5 });

// ---- the build: extra_unavailable, the limits, a lock — all on the current name; the warning ----
const roster = [NEW, 'Aaron Bell', 'Jessica Jett', 'Bianca Cole', 'Alex Keller', 'Grace Nolan'];
const tierByDriver = Object.fromEntries(roster.map((n) => [n, { tier: 'Fair', routes: 12, rate: -20, groupValue: 'free' }]));
const day = (a, b) => [{ portalTime: '11:05 AM', count: String(a) }, { portalTime: '11:25 AM', count: String(b) }];
const locks = { [`2026-12-01|${OLD}`]: { driverKey: OLD, date: '2026-12-01', note: '', training: false, trainer: '', by: 'Jose', at: null } };
const state = {
  week: { num: '49', startISO: W, label: 'Week-49' },
  availabilityRosterNames: roster, tierByDriver,
  demand: { Sun: day(2, 1), Mon: day(2, 1), Tue: day(2, 1), Wed: day(2, 1), Thu: day(2, 1), Fri: day(2, 1), Sat: day(2, 1) },
  backups: { mode: 'pct', pct: 0.15 },
  standing: { exclude: [], bench: [], dispatch: {}, trainers: [], trainingPairs: [] },
  advanced: {}, priorWeekAvailable: false,
  driverPrefs: prefsDoc, weekTimeoff: timeoff, weekLocks: locks, driverInfo: info,
};
const built = assembleConfig(state);
eq('config: Saturday off for the current name', built.config.extra_unavailable, { [NEW]: { Wed: 'days', Sat: 'timeoff' } });
eq('config: the preference\'s max days', built.config.driver_max_days, { [NEW]: 4 });
eq('config: the lock', built.config.locked_days.map((l) => [l.name, l.day]), [[NEW, 'Tue']]);
eq('config: nothing unmatched', built.prefsInfo.unmatched, []);
eq('config: no name problems', built.nameProblems, []);
const warn = built.warnings.filter((w) => w.startsWith('Filed under an old name'));
eq('build review: one line per record', warn, [
  `Filed under an old name: ${OLD} is now ${NEW} — driver preferences`,
  `Filed under an old name: ${OLD} is now ${NEW} — locked day on Tue 12/1`,
  `Filed under an old name: ${OLD} is now ${NEW} — day off on Sat 12/5`]);
ok('build review: no "not on this week\'s roster" line', !built.warnings.some((w) => /^Locked, but not on/.test(w)), built.warnings.join(' | '));
const before = assembleConfig({ ...state, driverInfo: null });
eq('no roster info: matched by name as before (old name unmatched)', [Object.keys(before.config.extra_unavailable), before.prefsInfo.unmatched],
  [[OLD], [OLD]]);
ok('no roster info: no old-name lines', !before.warnings.some((w) => w.startsWith('Filed under')));

// ---- locks ----
const fb = locksForBuild(locks, W, roster, {}, ids);
eq('locksForBuild: the current name', [fb.locked_days[0].name, fb.unmatched], [NEW, []]);
eq('locksForBuild without ids: unmatched', locksForBuild(locks, W, roster).unmatched, [OLD]);
const reviews = [{ id: `${TID}_${SAT}`, tid: TID, name: OLD, week: W, day: SAT, status: 'pending', note: 'wedding' }];
eq('lockConflicts: the old-name day off + the review by TID', lockConflicts(NEW, SAT, { timeoff, reviews, ids }).map((c) => c.kind), ['timeoff', 'review']);
eq('lockConflicts without ids: none (the old bug)', lockConflicts(NEW, SAT, { timeoff, reviews }), []);
const rl = renameLocks({ ...locks, t: { driverKey: 'Aaron Bell', date: '2026-12-02', training: true, trainer: OLD } }, ids);
ok('renameLocks: the row + filedAs, a trainer too', lockOf(rl, NEW, '2026-12-01') && lockOf(rl, NEW, '2026-12-01').filedAs === OLD
  && rl.t.trainer === NEW && rl.t.driverKey === 'Aaron Bell' && !('filedAs' in rl.t), JSON.stringify(rl));
ok('renameLocks: the stored map untouched', locks[`2026-12-01|${OLD}`].driverKey === OLD);

// ---- renames are copies: nothing stored changes ----
const rt = renameTimeoff(timeoff, ids);
ok('renameTimeoff: current name, filedAs = the record', rt[`${SAT}|${OLD}`].name === NEW && rt[`${SAT}|${OLD}`].filedAs === OLD);
ok('renameTimeoff: the input untouched', timeoff[`${SAT}|${OLD}`].name === OLD && !('filedAs' in timeoff[`${SAT}|${OLD}`]));
eq('renamePrefs: moved when the current name has none', Object.keys(renamePrefs(prefsDoc, ids).drivers), [NEW]);
eq('renamePrefs: the current name\'s own wins', renamePrefs({ drivers: { [OLD]: { maxDays: 2 }, [NEW]: { maxDays: 5 } } }, ids).drivers, { [NEW]: { maxDays: 5 } });
eq('renameReviews: by TID', renameReviews(reviews, ids)[0].name, NEW);

// ---- the read-only list ----
const rows = oldNameRows(ids, { timeoff, reviews, locks, prefs: prefsDoc }, W);
eq('oldNameRows', rows.map((r) => [r.what, r.date]), [['driver preferences', ''], ['locked day', '2026-12-01'],
  ['day off', SAT], ['day-off request waiting', SAT]]);
eq('oldNameRows: from a day on', oldNameRows(ids, { timeoff }, '2026-12-06'), []);
eq('oldNameLine', oldNameLine(rows[2]), `Filed under an old name: ${OLD} is now ${NEW} — day off on Sat 12/5`);

// ---- the Requests page: the published W49 shows the conflict under the current name ----
const today = '2026-11-27';
const WEEK_DATES = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', SAT];
const summary = { days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => ({ day: d, date: WEEK_DATES[i], open: true })),
  drivers: [{ name: NEW, tid: TID, cells: { Sat: '10:45 AM Backup' } }, { name: 'Aaron Bell', cells: {} }] };
eq('fixture dates', summary.days.map((d) => d.date), ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', SAT]);
const offByWeek = { [W]: timeoff }, smByWeek = { [W]: summary };
eq('before (no ids): the day off looks "off" — the bug', requestRows(offByWeek, smByWeek)[0].status.state, 'off');
const offR = renameOffByWeek(offByWeek, ids);
const rr = requestRows(offR, smByWeek);
eq('requestRows: current name, still scheduled, filedAs for Remove', [rr[0].name, rr[0].status, rr[0].filedAs, rr[0].key],
  [NEW, { state: 'scheduled', what: '10:45 AM backup' }, OLD, `${SAT}|${OLD}`]);
const gone = inactiveIndex({ drivers: [NEW, 'Aaron Bell'], info });
eq('withoutGone (raw): the old name is taken for someone who left — the bug', Object.keys(withoutGone(offByWeek, [], gone, today).off[W]), []);
const open = withoutGone(offR, renameReviews(reviews, ids), gone, today);
eq('withoutGone after the rename: kept', Object.keys(open.off[W]), [`${SAT}|${OLD}`]);
const cf = conflictsOf(open.off, smByWeek, today, open.reviews);
eq('conflictsOf: "asked off but still on the schedule"', [cf.drivers, cf.groups.map((g) => [g.date, g.names])], [1, [[SAT, [NEW]]]]);
const dv = dayViews(SAT, SAT, { offByWeek: open.off, smByWeek, reviews: open.reviews })[SAT];
eq('dayViews: the conflict chip + the review under the current name', [dv.chips.map((c) => c.text), dv.waiting.map((r) => r.name)], [['⊘ 1 sched', '⏱ 1 wait', '✓ 1 req'], [NEW]]);
// a VET take made under the old name is found by searching the current name (the take carries the TID); stored take untouched
{
  const offer = { id: 'o1', date: SAT, kind: 'vet', status: 'open' };
  const takes = [{ tid: TID, name: OLD, status: 'waiting', at: 1 }];
  const find = (driver, withIds) => dayViews(SAT, SAT, { offers: [offer], takesById: { o1: takes }, ids: withIds ? ids : null }, { show: 'vet', driver })[SAT];
  eq('dayViews: take under the old name, found by the new name', find(NEW, true).offers.map((o) => o.id), ['o1']);
  eq('dayViews: counted as waiting under the new name', find(NEW, true).chips.some((c) => c.kind === 'pending'), true);
  eq('dayViews: without ids the new name misses it — the bug', find(NEW, false).offers.length, 0);
  eq('dayViews: the old name still finds it', find(OLD, true).offers.length, 1);
  eq('dayViews: the stored take untouched', takes[0].name, OLD);
}
eq('oldNames: from the raw feeds', oldNames(ids, { offByWeek, reviews, locksByWeek: { [W]: locks }, prefs: prefsDoc }, today).length, 4);
ok('renameOffByWeek keeps loading / failed weeks', (() => { const x = renameOffByWeek({ a: undefined, b: null }, ids); return x.a === undefined && x.b === null; })());

// 2026-12-02: aliases are the shared "other names" list (roster old names + Route Tracker spellings) — an alias also
// matches by first + last, never a guess between two drivers. Made-up names.
{
  const ai = driverIds({
    'Cora Lyn Vance': { tid: 'C1', aliases: ['Cora Lyn Pike', 'Cora Pike'] },
    'Abigail Rae Morrow': { tid: 'M1', aliases: ['Gale Morrow', 'Abigail R Morrow'] },
    'Ned A Shaw': { tid: 'N1', aliases: ['Ned Q Ross'] }, 'Ned B Shaw': { tid: 'N2', aliases: ['Ned Z Ross'] },
    'Ola Own': { tid: 'O1', aliases: ['Ned Shaw', 'Gale Jo Morrow'] },
  });
  eq('alias exact', whoIs(ai, 'Gale Morrow'), { name: 'Abigail Rae Morrow', via: 'alias' });
  eq('alias first|last', whoIs(ai, 'Cora Ann Pike'), { name: 'Cora Lyn Vance', via: 'alias' });
  eq('alias first|last, two drivers: nobody', whoIs(ai, 'Ned Ross'), null);
  eq("another driver's first|last is no alias", whoIs(ai, 'Ned Shaw'), null);
  eq("own first|last is left to the callers' own matching", [whoIs(ai, 'Abigail R Morrow').name, whoIs(ai, 'Abigail Morrow')],
    ['Abigail Rae Morrow', null]);
  eq('exact alias still wins; first|last of two drivers\' aliases: nobody', [whoIs(ai, 'Gale Jo Morrow').name, whoIs(ai, 'Gale X Morrow')],
    ['Ola Own', null]);
  eq('currentName via alias first|last', currentName(ai, 'Cora Pike'), 'Cora Lyn Vance');
  ok('sameDriver: alias = current name', sameDriver(ai, 'Gale Morrow', 'Abigail Rae Morrow'));
  ok('sameDriver: two aliases of one driver', sameDriver(ai, 'Cora Lyn Pike', 'Cora Pike'));
  ok('sameDriver: by Transporter ID', sameDriver(ai, 'Gale Morrow', 'Someone Else', '', 'M1'));
  ok('sameDriver: different drivers', !sameDriver(ai, 'Gale Morrow', 'Cora Lyn Vance'));
  ok('sameDriver: unknown names only exactly', sameDriver(ai, 'Zed Q', ' zed  q') && !sameDriver(ai, 'Zed Q', 'Zed R'));
  ok('sameDriver: no ids', !sameDriver(null, 'Gale Morrow', 'Abigail Rae Morrow'));
}

console.log(`driver_identity: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
