// The driver search (request #3593, Kelly Lee Barnes): public/app/lib/driver-search.js — the name match, and the people a
// list hides (left / inactive on Amazon) found by a typed name on the Live board, Driver preferences and a future week.
//   node tests/driver_search_test.mjs
import { registerHooks } from 'node:module';
import { nameMatch, rowShown, otherNames, missingInactive } from '../public/app/lib/driver-search.js';
import { inactiveIndex, isInactive, openLeftShift, leftChip, INACTIVE_NOTE } from '../public/app/lib/inactive.js';
import { markActive } from '../public/app/lib/driver-prefs.js';
import { driverMatch } from '../public/app/live/requests-model.js';
import { driverIds } from '../public/app/lib/driver-identity.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

// ---- the match ----
const KLB = 'Kelly Lee Barnes';
for (const q of ['Kelly Barnes', 'barnes kelly', 'Barnes', 'kel bar', 'KELLY LEE BARNES', '  kelly   barnes ', 'lee']) ok(`"${q}" finds her`, nameMatch(q, KLB));
for (const q of ['Kelly Burns', 'kelly barnes jr', 'xyz']) ok(`"${q}" doesn't`, !nameMatch(q, KLB));
ok('accents, both ways', nameMatch('jose lopez', 'María José López') && nameMatch('JOSÉ', 'Jose Lopez'));
ok('nothing typed = everyone', nameMatch('', KLB) && nameMatch('   ', KLB) && nameMatch(null, KLB));
ok('another name of theirs', nameMatch('greyson turner', 'Grace Ann Turner', ['Greyson Turner']) && !nameMatch('greyson turner', 'Grace Ann Turner'));
ok('words of two different names never add up', !nameMatch('amos wildman', 'Cara Lea Wildman', ['Cara Lea Amos']));
eq('rowShown: hidden only without a search', [rowShown('', KLB, true), rowShown('  ', KLB, true), rowShown('', KLB, false),
  rowShown('kelly barnes', KLB, true), rowShown('bob', KLB, false)], [false, false, true, true, false]);

// ---- dispatch/lists as the cloud writes it: Kelly offboarded with no end date, Carl really left ----
const active = {
  drivers: ['Alex Keller', 'Grace Ann Turner', 'Dana Let Go'],
  info: { 'Alex Keller': { tid: 'A1' }, 'Grace Ann Turner': { tid: 'G1', aliases: ['Greyson Turner', 'Alex Keller'] }, 'Dana Let Go': { tid: 'D1', pendingTerm: true } },
  left: { [KLB]: { tid: 'K1', endDate: '', aliases: ['Kelly Lee Moss'] }, 'Carl Former': { tid: 'C1', endDate: '2026-10-01' },
    'Mc Cloy': { tid: 'M1', endDate: '' } },
};
const of = otherNames(active);
eq('other names, by name and by Transporter ID', [of('Grace Ann Turner'), of('Whoever', 'g1')], [['Grace Ann Turner', 'Greyson Turner'], ['Grace Ann Turner', 'Greyson Turner']]);
eq('someone inactive keeps theirs; filed under the old name too', [of(KLB), of('Kelly Lee Moss')], [[KLB, 'Kelly Lee Moss'], [KLB, 'Kelly Lee Moss']]);
eq("another driver's current name is no alias", of('Alex Keller'), ['Alex Keller']);
eq('nobody known / no list', [of('New Hire'), otherNames(null)(KLB)], [[], []]);
eq('missing: only who is inactive, not who left', missingInactive(active, ['Alex Keller']), [KLB, 'Mc Cloy']);
eq('missing: already listed (exact, first + last, old name)', [missingInactive(active, [KLB, 'Mc Cloy']), missingInactive(active, ['Kelly Barnes', 'Mc Cloy']),
  missingInactive(active, ['Kelly Lee Moss', 'Mc Cloy'])], [[], [], []]);
eq('missing: no list = nobody', missingInactive(null, []), []);
ok('the note never says they left', leftChip({ why: 'amazon' }) === 'Inactive on Amazon' && !/\bleft\b|no longer|former/i.test(INACTIVE_NOTE), INACTIVE_NOTE);

// ---- the Live board: Kelly has two backups, both on past days ----
const T = '2026-12-24';
const gone = inactiveIndex(active);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const view = {
  days: DAYS.map((day, i) => ({ day, date: `2026-12-${20 + i}`, open: true, routes: 1, routes_filled: 1, backup: 0, backup_filled: 0, waves: {} })),
  drivers: [{ name: 'Alex Keller', cells: { Thu: '10:25 AM' } }, { name: KLB, tid: 'K1', cells: { Sun: '10:45 AM Backup', Wed: '11:05 AM Backup' } }],
};
const goneOn = (x, iso) => gone(x.name, x.tid, iso);
{
  const toCover = (x) => view.days.filter((dd) => goneOn(x, dd.date) && openLeftShift(x.cells[dd.day], null, dd, T));
  const goneIdle = (x) => !!goneOn(x, '2026-12-26') && !toCover(x).length;
  const week = (q, showGone = false) => view.drivers.filter((x) => rowShown(q, x.name, !showGone && goneIdle(x), of(x.name, x.tid))).map((x) => x.name);
  eq('week grid, no search: hidden', week(''), ['Alex Keller']);
  eq('week grid, the switch: as before', week('', true), ['Alex Keller', KLB]);
  eq('week grid, searched: shown', week('kelly barnes'), [KLB]);
}
{
  // the phone's day view itself, as a tree of elements (no page needed)
  const at = (f) => new URL('../public/vendor/' + f, import.meta.url).href;
  const MAP = { preact: at('preact.module.js'), 'preact/hooks': at('hooks.module.js'), htm: at('htm.module.js') };
  registerHooks({ resolve: (s, c, next) => (MAP[s] ? { url: MAP[s], format: 'module', shortCircuit: true } : next(s, c)) });
  const { DayList } = await import('../public/app/live/day-list.js');
  const text = (n) => (n == null || typeof n === 'boolean' ? '' : Array.isArray(n) ? n.map(text).join(' ')
    : typeof n === 'object' ? (typeof n.type === 'function' ? '' : text(n.props && n.props.children)) : String(n));
  const day = (d, q) => text(DayList({ view, viewRT: view, day: d, searching: !!q, match: (n) => nameMatch(q, n), Block: () => '', subLine: () => '',
    routeFor: () => undefined, bkFor: () => undefined, markOf: () => undefined, notes: {}, lates: {}, locks: {}, risks: {}, ready: true, busy: false,
    onCell() {}, onCounts() {}, onFind() {}, goneOn, showGone: !!q, today: T, leftHide: null, onLeftHide: null }));
  ok('phone, today, no search: hidden', !day('Thu', '').includes(KLB));
  ok('phone, today, searched: shown with the chip', /Kelly Lee Barnes\s+Inactive on Amazon/.test(day('Thu', 'kelly barnes')), day('Thu', 'kelly barnes'));
  ok('phone, her past backup day', day('Wed', 'kelly barnes').includes(KLB));
}

// ---- Driver preferences and a future week, from the same roster read ----
const roster = markActive([{ name: 'Alex Keller' }, { name: KLB, tid: 'K1' }, { name: 'Carl Former', tid: 'C1' }, { name: 'Dana Let Go' }], active.drivers, active.info);
const why = (r) => (r.active !== false ? '' : isInactive(gone(r.name, r.tid)) ? 'inactive' : 'former');
eq('who is what', Object.fromEntries(roster.map((r) => [r.name, why(r)])),
  { 'Alex Keller': '', 'Carl Former': 'former', 'Dana Let Go': 'former', 'Grace Ann Turner': '', [KLB]: 'inactive' });
{
  const prefs = (q, showFormer = false) => roster.filter((r) => rowShown(q, r.name, r.active === false && !showFormer, of(r.name, r.tid))).map((r) => r.name);
  eq('preferences, no search: hidden', prefs(''), ['Alex Keller', 'Grace Ann Turner']);
  eq('preferences, searched', [prefs('kelly barnes'), prefs('carl'), prefs('greyson')], [[KLB], ['Carl Former'], ['Grace Ann Turner']]);
}
{
  const hidden = new Set([...roster.filter((r) => why(r) === 'inactive').map((r) => r.name), ...missingInactive(active, roster.map((r) => r.name))]);
  const all = [...roster.filter((r) => r.active !== false).map((r) => r.name), ...hidden];
  const future = (q) => all.filter((n) => rowShown(q, n, hidden.has(n), of(n)));
  eq('future week, no search: hidden', future(''), ['Alex Keller', 'Grace Ann Turner']);
  eq('future week, searched: inactive found, off the newest week too', [future('kelly barnes'), future('cloy')], [[KLB], ['Mc Cloy']]);
  eq('future week: who left is never found', [future('carl'), future('dana')], [[], []]);
}

// ---- the Requests page's driver box ----
eq('Requests driver box', [driverMatch(KLB, 'kelly barnes'), driverMatch(KLB, ''), driverMatch(KLB, 'kelly burns'),
  driverMatch('Grace Ann Turner', 'greyson', driverIds(active.info)), driverMatch('Alex Keller', 'greyson', driverIds(active.info))], [true, true, false, true, false]);

console.log(`driver_search: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of fails) console.error('  FAIL ' + f); process.exit(1); }
