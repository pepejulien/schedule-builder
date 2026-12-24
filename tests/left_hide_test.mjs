// The Live board's "Left the company — shifts to cover" box (card #3195): which shifts still need covering
// (lib/inactive.js openLeftShift) and its Hide / Show store (public/app/live/left-hide.js).   node tests/left_hide_test.mjs
import { openLeftShift } from '../public/app/lib/inactive.js';
import { leftKeys, newLeftKeys, loadLeftHide, saveLeftHide, staysShown } from '../public/app/live/left-hide.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

const mem = {};
globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };

// ---- openLeftShift ----
const T = '2026-11-28';
const day = (date, x = {}) => ({ date, routes: 10, routes_filled: 10, backup: 2, backup_filled: 2, ...x });
eq('past day: never', openLeftShift('', '10:45 AM', day('2026-11-27', { routes_filled: 8 }), T), false);
eq('past day with a work cell: never', openLeftShift('10:45 AM', null, day('2026-11-26'), T), false);
eq('route left, day still short: open', openLeftShift('', '10:45 AM', day(T, { routes_filled: 9 }), T), true);
eq('route left, someone took it: covered', openLeftShift('', '10:45 AM', day('2026-11-30'), T), false);
eq('backup left, backups short: open', openLeftShift('', '10:45 AM Backup', day('2026-11-30', { backup_filled: 1 }), T), true);
eq('backup left, routes short but backups full: covered', openLeftShift('', '10:45 AM backup', day('2026-11-30', { routes_filled: 7 }), T), false);
eq('route left, backups short but routes full: covered', openLeftShift('', '10:45 AM', day('2026-11-30', { backup_filled: 0 }), T), false);
eq('a future shift still under them: open', openLeftShift('11:05 AM', null, day('2026-12-01'), T), true);
eq('nothing left, blank day: no', openLeftShift('', null, day('2026-12-01', { routes_filled: 1 }), T), false);
eq('called out / unavailable is no shift', [openLeftShift('Called out', null, day(T), T), openLeftShift('Unavailable', null, day(T), T)], [false, false]);
eq('no day: no', openLeftShift('10:45 AM', null, null, T), false);

// ---- keys ----
eq('leftKeys: sorted, unique', leftKeys([{ name: 'Bo Lee', date: '2026-12-01' }, { name: 'Ana Diaz', date: '2026-11-30' },
  { name: 'Bo Lee', date: '2026-12-01' }, null, { name: '', date: 'x' }]), ['Ana Diaz|2026-11-30', 'Bo Lee|2026-12-01']);
eq('newLeftKeys: shown = none new', newLeftKeys({ hidden: false, keys: [] }, ['A|1']), []);
eq('newLeftKeys: a shift not there when hidden', newLeftKeys({ hidden: true, keys: ['A|1'] }, ['A|1', 'B|2']), ['B|2']);
eq('newLeftKeys: shifts that went away don\'t count', newLeftKeys({ hidden: true, keys: ['A|1', 'C|3'] }, ['A|1']), []);

// ---- Hide never folds an inactive-on-Amazon driver's shift today or tomorrow (request #3577) ----
{
  const am = { why: 'amazon' };
  eq('inactive: today and tomorrow stay', [staysShown(am, T, T), staysShown(am, '2026-11-29', T)], [true, true]);
  eq('inactive: a later or past day folds', [staysShown(am, '2026-11-30', T), staysShown(am, '2026-11-27', T)], [false, false]);
  eq('tomorrow across a year end', staysShown(am, '2027-01-01', '2026-12-31'), true);
  eq('left the company: folds, today too', ['left', 'roster', 'end'].map((why) => staysShown({ why }, T, T)), [false, false, false]);
  eq('still here / no today: no', [staysShown(false, T, T), staysShown(am, T, '')], [false, false]);
}

// ---- store, per login ----
eq('nothing saved: shown', loadLeftHide('u1'), { hidden: false, keys: [] });
saveLeftHide('u1', { hidden: true, keys: ['B|2', 'A|1', 'A|1'] });
eq('hidden, keys sorted', loadLeftHide('u1'), { hidden: true, keys: ['A|1', 'B|2'] });
eq('another login: its own', loadLeftHide('u2'), { hidden: false, keys: [] });
saveLeftHide('u1', { hidden: false, keys: [] });
eq('Show clears it', [loadLeftHide('u1'), 'sb-live-hide-left:u1' in mem], [{ hidden: false, keys: [] }, false]);
saveLeftHide('', { hidden: true, keys: ['A|1'] });
eq('no login: nothing remembered', [loadLeftHide(''), Object.keys(mem).length], [{ hidden: false, keys: [] }, 0]);
mem['sb-live-hide-left:u3'] = '{bad json';
eq('a broken value reads as shown', loadLeftHide('u3'), { hidden: false, keys: [] });

console.log(`left_hide: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of fails) console.log('  FAIL ' + f); process.exit(1); }
