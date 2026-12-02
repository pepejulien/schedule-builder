// rosterForDay (public/app/roster-send.js): who goes in Amazon's DA boxes for a day.
//   node tests/roster_send_test.mjs
import { rosterForDay, rosterHashDate, dayLabel, checkApplyMsg, tagEdv, edvMatcher } from '../public/app/roster-send.js';
import { certIndex } from '../public/app/lib/van-certs.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => ({
  day, date: `2026-10-${String(4 + i).padStart(2, '0')}`, open: day !== 'Sun', routes: 3, waves: {} }));
const drv = (name, sat, tid = '') => ({ name, tid, cells: { Sat: sat, Fri: '' } });
const summary = {
  v: 1, week: '2026-10-04', label: 'Week-41 (Oct 4 - Oct 10, 2026)', num: 41, days,
  drivers: [
    drv('Zed Late', '11:05 AM', 'TZ9'),
    drv('Barry Len Hughes', '10:25 AM (TRAIN helper w/ Tina Trainee)'),
    drv('Tina Trainee', '10:25 AM (TRAIN drives w/ Barry Hughes)'),
    drv('Cara Amos', '10:05 AM Backup'),
    drv('Dan Disp', 'Dispatch'),
    drv('Una Off', 'Unavailable'),
    drv('Bea Blank', ''),
    drv('Cal Callout', 'Called out'),
    drv('Mel Meeting', '1:00 PM Meeting'),
    drv('Amy Early', '10:05 AM', ' A1B2 '),
    drv('Ann Also', '11:05 AM'),
  ],
};

const r = rosterForDay(summary, '2026-10-10');
eq('dayName', r.dayName, 'Sat');
eq('no error', r.error, null);
eq('week + label carried', [r.week, r.label], ['2026-10-04', 'Week-41 (Oct 4 - Oct 10, 2026)']);
eq('order: wave, then summary order', r.drivers.map((d) => d.name), ['Amy Early', 'Tina Trainee', 'Zed Late', 'Ann Also']);
const amy = r.drivers[0];
eq('plain route', amy, { name: 'Amy Early', tid: 'A1B2', sched: '10:05 AM', portal: '10:25 AM', trainee: false, trainer: null });
const tina = r.drivers[1];
eq('trainee in, portal +20', [tina.sched, tina.portal, tina.trainee], ['10:25 AM', '10:45 AM', true]);
eq('trainee carries the trainer\'s full name', tina.trainer, 'Barry Len Hughes');
eq('no tid -> null', tina.tid, null);
eq('11:05 -> 11:25', r.drivers[2].portal, '11:25 AM');
eq('skipped: trainer + backup', r.skipped, [{ name: 'Barry Len Hughes', why: 'Trainer' }, { name: 'Cara Amos', why: 'Backup' }]);
ok('dispatch / unavailable / blank / mark / meeting ignored',
  !JSON.stringify(r).match(/Dan Disp|Una Off|Bea Blank|Cal Callout|Mel Meeting/), JSON.stringify(r));

// trainer not found by name: the cell's short name stays
const s2 = { ...summary, drivers: [drv('Tina Trainee', '10:25 AM (TRAIN drives w/ Someone Else)')] };
eq('trainer fallback to cell text', rosterForDay(s2, '2026-10-10').drivers[0].trainer, 'Someone Else');

// a day with nobody on routes
const fri = rosterForDay(summary, '2026-10-09');
eq('nobody: no drivers', fri.drivers, []);
ok('nobody: plain-words error', /Nobody is on a route Friday Oct 9/.test(fri.error || ''), fri.error);
// closed day / not in the week
ok('closed day error', /closed/.test(rosterForDay(summary, '2026-10-04').error || ''));
ok('date not in week error', /isn't in this Live board week/.test(rosterForDay(summary, '2026-10-11').error || ''));

// helpers
eq('dayLabel', dayLabel('2026-10-10'), 'Saturday Oct 10');
eq('hash date', rosterHashDate('#roster=2026-10-10'), '2026-10-10');
eq('hash other', rosterHashDate('#foo'), null);
eq('hash bad', rosterHashDate('#roster=2026-10-1'), null);

// the ticked Live board changes from Amazon's page (Jose 2026-11-12)
const A = (picks, date = '2026-10-10') => checkApplyMsg({ type: 'jajb-roster-apply', date, rev: 3, picks }, '2026-10-10');
eq('apply: good', A([{ kind: 'backup', name: ' Ann Lee ' }, { kind: 'six', name: 'Bo Ray', with: 'Cy Dee' }, { kind: 'route', name: 'Di Eve', with: 'x' }]),
  { picks: [{ kind: 'backup', name: 'Ann Lee' }, { kind: 'six', name: 'Bo Ray', with: 'Cy Dee' }, { kind: 'route', name: 'Di Eve' }], rev: 3 });
eq('apply: six without a taker', A([{ kind: 'six', name: 'Bo Ray', with: null }]).picks, [{ kind: 'six', name: 'Bo Ray' }]);
ok('apply: other day refused', !!A([{ kind: 'backup', name: 'Ann' }], '2026-10-11').error);
ok('apply: unknown kind refused', !!A([{ kind: 'delete', name: 'Ann' }]).error);
ok('apply: empty refused', !!A([]).error);
ok('apply: blank name refused', !!A([{ kind: 'route', name: '  ' }]).error);
ok('apply: wrong type refused', !!checkApplyMsg({ type: 'x', date: '2026-10-10', picks: [] }, '2026-10-10').error);

// EDV routes (Jose 2026-11-24): the Assigner's EDV list + Amazon's certifications -> edv tags
{
  const ds = [{ name: 'Alex Christopher Keller', tid: 'T1' }, { name: 'Mark Barker', tid: 'T2' }, { name: 'Eva Cert', tid: 'T3' },
    { name: 'Ron Reg', tid: 'T4' }, { name: 'Tina Trainee', tid: 'T5', trainee: true }, { name: 'Nell New', tid: '' }];
  const certOf = certIndex({ 'Alex Keller': { tid: 'T1', cert: 'EDV' }, 'Mark Barker': { tid: 'T2', cert: 'CDV' },
    'Eva Cert': { tid: 'T3', cert: 'EDV' }, 'Ron Reg': { tid: 'T4', cert: '' }, 'Tina Trainee': { tid: 'T5', cert: 'EDV' } });
  const names = ['Alex Keller', 'Mark Barker', 'Tina Trainee', 'Nell New'];
  const tag = (n, c) => tagEdv(ds, n, c).map((d) => d.edv);
  eq('edv: list + cert', tag(names, certOf), ['list', 'nocert', 'cert', '', '', 'list']);   // Nell: not on Amazon's list -> trust the EDV list
  eq('edv: no cert data -> the list as it is', tag(names, null), ['list', 'list', '', '', '', 'list']);
  eq('edv: list unreadable -> certified only', tag(null, certOf), ['cert', '', 'cert', '', '', '']);
  ok('edv: first + last matches', edvMatcher(['Alex Keller'])('Alex Christopher Keller'));
  ok('edv: two list names share first + last -> no guess', !edvMatcher(['Sam A Lee', 'Sam B Lee'])('Sam Lee'));
  ok('edv: accents / case', edvMatcher(['José Núñez'])('jose nunez'));
  eq('edv: keeps the other fields', tagEdv([{ name: 'Eva Cert', tid: 'T3', portal: '10:45 AM' }], [], certOf)[0], { name: 'Eva Cert', tid: 'T3', portal: '10:45 AM', edv: 'cert' });
}

// 2026-12-02: one driver, several names — the EDV list writes Route Tracker's spelling ("Gale Morrow") for the
// schedule's "Abigail Rae Morrow" (driverInfo aliases). Made-up names.
{
  const info = { 'Abigail Rae Morrow': { tid: 'TM1', cert: 'EDV', aliases: ['Gale Morrow'] },
    'Wes Lea Newer': { tid: 'TW', cert: 'EDV', aliases: ['Wes Lea Older'] },
    'Kim A Pratt': { tid: 'K1', aliases: ['Kip Shared'] }, 'Kim B Pratt': { tid: 'K2', aliases: ['Kip Shared'] },
    'Ola Own': { tid: 'O1', aliases: ['Kim Pratt'] } };
  const certOf = certIndex(info);
  ok('edv alias: list alias -> schedule name', edvMatcher(['Gale Morrow'], info)('Abigail Rae Morrow', 'TM1'));
  ok('edv alias: no driverInfo -> no match', !edvMatcher(['Gale Morrow'])('Abigail Rae Morrow'));
  ok('edv alias: by Transporter ID alone', edvMatcher(['Gale Morrow'], info)('Abby M', 'TM1'));
  ok('edv alias: list current name, schedule old name', edvMatcher(['Wes Lea Newer'], info)('Wes Lea Older'));
  ok('edv alias: first + last of an alias', edvMatcher(['Wes Older'], info)('Wes Lea Newer'));
  ok('edv alias: shared alias matches nobody', !edvMatcher(['Kip Shared'], info)('Kim A Pratt'));
  ok("edv alias: another driver's first + last is no alias", !edvMatcher(['Kim Pratt'], info)('Ola Own'));
  eq('edv alias: tagged list (EDV-certified)', tagEdv([{ name: 'Abigail Rae Morrow', tid: 'TM1' }], ['Gale Morrow'], certOf, info)[0].edv, 'list');
}

console.log(`${pass}/${pass + fail} passed`);
if (fail) { console.log(fails.join('\n')); process.exit(1); }
console.log('ALL PASS');
