// Compass's Live-change cards (2026-11-30, card #3587): public/app/live/proposal-model.js — the card's sentence and
// Old | New, the "board changed since" check and the Live board edit each kind makes, and the rule check.
//   node tests/live_change_test.mjs
import { propSentence, propSides, propPlan, propRules, dayLabel } from '../public/app/live/proposal-model.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

const W = '2026-11-29';
const base = { week: W, date: '2026-12-02', day: 'Wed', wave: '10:45 AM', warnings: [], status: 'pending' };
const swap = { ...base, kind: 'swap', before: { driver: 'Driver A' }, after: { driver: 'Driver B' } };
const report = { edits: [], drivers: [
  { name: 'Driver A', cells: { Wed: '10:45 AM', Thu: '11:05 AM Backup' } },
  { name: 'Driver Quinn B', cells: { Wed: '' } },            // "Driver B" by first|last
  { name: 'Cara Busy', cells: { Wed: '10:25 AM' } },
  { name: 'Dan Off', cells: { Wed: 'Unavailable' } },
] };
const report2 = { ...report, drivers: [{ name: 'Driver A', cells: { Wed: '10:45 AM' } }, { name: 'Driver B', cells: { Wed: '' } },
  ...report.drivers.slice(2)] };

eq('day label', dayLabel(base), 'Wed 12/2');
eq('swap sentence', propSentence(swap), 'Wed 12/2 10:45: drop Driver A, give to Driver B');
eq('swap old | new', propSides(swap), { old: 'Driver A · 10:45 route', new: 'Driver B · 10:45 route' });
eq('to_backup sentence', propSentence({ ...base, kind: 'to_backup', before: { driver: 'Driver A' } }), 'Wed 12/2 10:45: move Driver A to backup');
eq('add backup old | new', propSides({ ...base, kind: 'add', before: {}, after: { driver: 'Dan Off', role: 'backup' } }),
  { old: 'Dan Off · not working', new: 'Dan Off · 10:45 backup' });
eq('remove new = open', propSides({ ...base, kind: 'remove', before: { driver: 'Driver A' } }).new, 'Open — no one');
eq('a cell Compass gave is shown', propSides({ ...swap, before: { driver: 'Driver A', cell: '10:45 AM' } }).old, 'Driver A · 10:45 AM');

// the edits, on the current board
eq('swap -> apply', propPlan(swap, report2), { op: 'apply', payload: { day: 'Wed', role: 'road', from_name: 'Driver A', to_name: 'Driver B' },
  check: { name: 'Driver B', role: 'road' } });
eq('swap: B matched by first|last', propPlan(swap, report).payload.to_name, 'Driver Quinn B');
ok('swap: A no longer on that wave = stale', !!propPlan({ ...swap, wave: '11:05 AM' }, report2).stale);
ok('swap: B now works that day = stale', !!propPlan({ ...swap, after: { driver: 'Cara Busy' } }, report2).stale);
ok('swap: exact cell changed = stale', !!propPlan({ ...swap, before: { driver: 'Driver A', cell: '10:45 AM Backup' } }, report2).stale);
eq('to_backup -> set_role', propPlan({ ...base, kind: 'to_backup', before: { driver: 'Driver A' } }, report2),
  { op: 'set_role', payload: { name: 'Driver A', day: 'Wed', to: 'backup' }, check: null });
eq('add with a wave -> apply_add wave', propPlan({ ...base, kind: 'add', after: { driver: 'Driver B', role: 'road' } }, report2),
  { op: 'apply_add', payload: { name: 'Driver B', day: 'Wed', role: 'road', wave: '10:45 AM' }, check: { name: 'Driver B', role: 'road' } });
eq('add, no wave -> one more route (as the finder)', propPlan({ ...base, wave: '', kind: 'add', after: { driver: 'Driver B' } }, report2).payload,
  { name: 'Driver B', day: 'Wed', role: 'road', extra_route: true, keep_counts: true });
ok('add a day off is allowed (pop-up later)', !propPlan({ ...base, kind: 'add', after: { driver: 'Dan Off', role: 'backup' } }, report2).stale);
ok('add someone already working = stale', !!propPlan({ ...base, kind: 'add', after: { driver: 'Cara Busy' } }, report2).stale);
eq('remove -> apply, no to_name', propPlan({ ...base, kind: 'remove', before: { driver: 'Driver A' } }, report2),
  { op: 'apply', payload: { day: 'Wed', role: 'road', from_name: 'Driver A', to_name: '' }, check: null });
eq('remove a backup -> role backup', propPlan({ ...base, day: 'Thu', wave: '11:05 AM', kind: 'remove', before: { driver: 'Driver A' } }, report).payload.role, 'backup');
ok('a driver not on the week = stale', !!propPlan({ ...swap, after: { driver: 'Nobody Here' } }, report2).stale);
ok('an unknown kind is not applied', !!propPlan({ ...base, kind: 'teleport' }, report2).stale);

// 2026-12-02 (card #3975): to_road — a backup moves up to a road shift, on its own wave or another one
{
  const rep = { edits: [], drivers: [{ name: 'Driver A', cells: { Wed: '10:45 AM Backup' } },
    { name: 'Cara Busy', cells: { Wed: '10:25 AM' } }] };
  const up = { ...base, kind: 'to_road', before: { driver: 'Driver A', cell: '10:45 AM Backup', role: 'backup' },
    after: { driver: 'Driver A', role: 'road' } };
  const up2 = { ...up, wave: '11:05 AM', after: { driver: 'Driver A', role: 'road', wave: '11:05 AM' } };
  eq('to_road sentence', propSentence(up), 'Wed 12/2 10:45: move Driver A up from backup to a road shift');
  eq('to_road sentence, other wave', propSentence(up2), 'Wed 12/2 11:05: move Driver A up from backup to a road shift at 11:05');
  eq('to_road old | new', propSides(up), { old: 'Driver A · 10:45 AM Backup', new: 'Driver A · 10:45 route' });
  eq('to_road old | new, other wave', propSides(up2), { old: 'Driver A · 10:45 AM Backup', new: 'Driver A · 11:05 route' });
  eq('to_road -> set_role road', propPlan(up, rep), { op: 'set_role', payload: { name: 'Driver A', day: 'Wed', to: 'road' },
    check: { name: 'Driver A', role: 'road', inRun: true } });
  eq('to_road, after.wave = its own wave -> set_role only', propPlan({ ...up, after: { ...up.after, wave: '10:45 AM' } }, rep).op, 'set_role');
  eq('to_road, other wave -> apply_wave then set_role', propPlan(up2, rep), { ops: [
    { op: 'apply_wave', payload: { day: 'Wed', name: 'Driver A', wave: '11:05 AM' } },
    { op: 'set_role', payload: { name: 'Driver A', day: 'Wed', to: 'road' } }], check: { name: 'Driver A', role: 'road', inRun: true } });
  ok('to_road: backup cell changed = stale', !!propPlan({ ...up, before: { ...up.before, cell: '11:05 AM Backup' } }, rep).stale);
  ok('to_road: a route, not a backup = stale', !!propPlan({ ...up, before: { driver: 'Cara Busy', cell: '10:25 AM Backup' } }, rep).stale);
  ok('to_road: no cell, still a backup = ok', !propPlan({ ...up2, before: { driver: 'Driver A' } }, rep).stale);
  ok('to_road: no cell, on a route = stale', !!propPlan({ ...up, before: { driver: 'Cara Busy' }, wave: '10:25 AM' }, rep).stale);
}

// 2026-12-02: one driver, several names — Compass says Route Tracker's spelling ("Gale Morrow"), the row is the
// schedule name ("Abigail Rae Morrow"); driverInfo aliases tie them. Made-up names.
{
  const info = { 'Abigail Rae Morrow': { tid: 'TM1', aliases: ['Gale Morrow'] }, 'Driver A': { tid: 'TA' },
    'Wes Old': { tid: 'TW', aliases: ['Wes Lea Newer'] } };
  const rep = { edits: [], drivers: [{ name: 'Driver A', cells: { Wed: '10:45 AM' } },
    { name: 'Abigail Rae Morrow', cells: { Wed: '' } }, { name: 'Wes Lea Newer', cells: { Wed: '' } }] };
  const sw = { ...swap, after: { driver: 'Gale Morrow' } };
  eq('alias: the row under the schedule name', propPlan(sw, rep, info).payload.to_name, 'Abigail Rae Morrow');
  ok('alias: no driverInfo = stale (no guess)', !!propPlan(sw, rep).stale);
  eq('alias: the row still under the old name', propPlan({ ...swap, after: { driver: 'Wes Old' } }, rep, info).payload.to_name, 'Wes Lea Newer');
  eq('alias: first|last of an alias', propPlan({ ...swap, after: { driver: 'Wes Newer' } }, rep, info).payload.to_name, 'Wes Lea Newer');
}

// the rules (add_options' day entry)
const opts = (road, backup) => ({ days: [{ day: 'Wed', road, backup }] });
eq('ok: nothing to ask', propRules(opts({ status: 'ok', reasons: [], limits: [] }), 'Wed', 'road'), { breaks: [], flags: {} });
eq('full is still fine', propRules(opts({ status: 'full', reasons: [], limits: [] }), 'Wed', 'road').breaks, []);
eq('6 in 7 / overtime: a confirm', propRules(opts({ status: 'confirm', reasons: ['6-day: would work 6 days in 7'], limits: ['6-day: would work 6 days in 7'] }), 'Wed', 'road'),
  { breaks: ['6-day: would work 6 days in 7'], flags: { confirm_limits: true } });
eq('day off: a confirm', propRules(opts(null, { status: 'unavail', reasons: ['asked for the day off'], limits: [] }), 'Wed', 'backup').flags, { confirm_unavailable: true });
eq('12h / 60h / rest: blocked', propRules(opts({ status: 'blocked', reasons: ['over 60h in 7 days'], limits: [] }), 'Wed', 'road'), { blocked: ['over 60h in 7 days'] });

console.log(`live-change: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of fails) console.error('  FAIL ' + f); process.exit(1); }
