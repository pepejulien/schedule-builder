// "Doesn't match Amazon" on the Live board (2026-12-04, card #4010 / #4234): the board list handed to the Hub's
// cortexMismatches (road cells only, the schedule wave, the Assigner's route codes), the push lines, the trade pairs,
// the days watched, and api.js's wrappers around stubbed window.JAJB functions (who may push; an agent tab never).
// Each case runs in its own node process (api.js reads the agent-tab flag once, when it loads).
//   node tests/cortex_check_test.mjs
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODE = process.env.CX_TEST_MODE;
if (!MODE) {
  let pass = 0, fail = 0;
  for (const mode of ['normal', 'agent']) {
    let out;
    try {
      out = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, CX_TEST_MODE: mode }, encoding: 'utf8' });
    } catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
    const m = out.match(/RESULT (\d+) (\d+)/);
    if (!m) { fail++; console.log(`${mode}: crashed\n${out}`); continue; }
    pass += +m[1]; fail += +m[2];
    for (const line of out.split('\n')) if (line.startsWith('FAIL')) console.log(`${mode}: ${line}`);
  }
  console.log(`cortex check: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`FAIL ${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

// ---- a fake browser tab with stubbed JAJB functions ----
const store = {};
globalThis.window = globalThis;
globalThis.sessionStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
globalThis.location = { search: MODE === 'agent' ? '?agent=hq' : '' };
globalThis.addEventListener = () => {};
globalThis.document = { documentElement: { classList: { add() {} } } };
const calls = [];
let roles = ['schedule'];
const compared = [];
window.JAJB = {
  ready: Promise.resolve(), user: () => ({ uid: 'u1' }), me: () => ({ name: 'Dispatcher' }), waitMe: () => Promise.resolve(),
  has: (a) => roles.includes(a), isOwner: () => false, watch: () => () => {},
  watchCortexCheck: (day, cb) => { calls.push(['watchCortexCheck', day]); cb({ cortex: null, swaps: [], byhand: [] }); return () => calls.push(['unwatch', day]); },
  watchAssignerWork: (day, cb) => { calls.push(['watchAssignerWork', day]); cb(null, {}); return () => {}; },
  cortexMismatches: (board, check, opts) => { compared.push({ board, check, opts }); return { checked: true, readAt: 1, changedAt: 1, items: [] }; },
  sendCortexSwap: (day, moves) => { calls.push(['sendCortexSwap', day, moves]); return Promise.resolve('job1'); },
};

const api = await import('../public/app/api.js');
const M = await import('../public/app/live/cortex-check-model.js');
const { driverIds } = await import('../public/app/lib/driver-identity.js');

// ---- api.js wrappers ----
ok('can check', api.canCortexCheck());
let got = null;
const un = api.watchCortexCheck('2026-12-03', (c) => { got = c; });
eq('watch passes through', got, { cortex: null, swaps: [], byhand: [] });
un();
ok('unwatch reaches jajb', calls.some((c) => c[0] === 'unwatch'));
let work = 'none';
api.watchAssignerWork('2026-12-03', (w) => { work = w; });
eq('assigner work passes through', work, null);
const r = api.cortexMismatches([{ name: 'A B', wave: '11:05 AM' }], {}, { toPortal: (x) => x });
eq('cortexMismatches works in this tab too (pure read)', r && r.checked, true);

if (MODE === 'normal') {
  ok('a Schedule-only login may not push', !api.canPushCortex());
  roles = ['schedule', 'assigner'];
  ok('an Assigner login may push', api.canPushCortex());
  roles = ['schedule', 'fleet'];
  ok('a Fleet login may push', api.canPushCortex());
  const mv = { code: 'CX12', off: 'Zachary Slater', on: 'Daniel Lynch' };
  const id = await api.pushCortex('2026-12-03', [mv]);
  eq('push = one sendCortexSwap job', [id, calls.filter((c) => c[0] === 'sendCortexSwap')], ['job1', [['sendCortexSwap', '2026-12-03', [mv]]]]);
} else {
  roles = ['schedule', 'assigner', 'fleet'];
  ok('an agent tab never pushes (no button)', !api.canPushCortex());
  let refused = false;
  try { await api.pushCortex('2026-12-03', [{ code: 'CX12', off: '', on: 'Daniel Lynch' }]); } catch { refused = true; }
  ok('an agent tab push is refused', refused);
  ok('... and never reaches jajb', !calls.some((c) => c[0] === 'sendCortexSwap'));
}

// ---- the board list (Compass _road_cell: a wave, not a backup, not a training helper) ----
const view = { days: [{ day: 'Thu', date: '2026-12-03' }, { day: 'Fri', date: '2026-12-04' }], drivers: [
  { name: 'Daniel Lynch', cells: { Thu: '11:05 AM', Fri: '10:45 AM Backup' } },
  { name: 'Zachary Slater', cells: { Thu: '10:45 am' } },
  { name: 'Ann Trainer', cells: { Thu: '11:05 AM TRAIN helper (w/ Ted New)' } },
  { name: 'Ted New', cells: { Thu: '11:05 AM TRAIN drives (w/ Ann Trainer)' } },
  { name: 'Bea Backup', cells: { Thu: '10:25 AM Backup' } },
  { name: 'Meg Meeting', cells: { Thu: 'Dispatch' } },
  { name: 'Rita Tracker', notScheduled: true, cells: { Thu: '11:05 AM' } },
] };
const codes = M.routeCodes({ routes: { CX12: { driver: 'Zachary Slater', wave: '10:45 AM' }, CX14: { driver: 'Daniel Lee jr Lynch' } } });
eq('route codes: {driver: code}', codes, { 'Zachary Slater': 'CX12', 'Daniel Lee jr Lynch': 'CX14' });
eq('route codes: a list too', M.routeCodes({ routes: [{ code: 'CX1', driver: 'A B' }] }), { 'A B': 'CX1' });
eq('route codes: no routes = null', [M.routeCodes(null), M.routeCodes({ routes: {} })], [null, null]);
eq('board list', M.boardList(view, 'Thu', codes), [
  { name: 'Daniel Lynch', wave: '11:05 AM', code: 'CX14' },    // "Daniel Lee jr Lynch" in the Assigner = the same person
  { name: 'Zachary Slater', wave: '10:45 AM', code: 'CX12' },
  { name: 'Ted New', wave: '11:05 AM' },                       // the trainee drives; the trainer and the backup don't count
]);
eq('board list: a backup day has no road drivers', M.boardList(view, 'Fri', codes), []);

// ---- what the Hub is handed ----
compared.length = 0;
const check = { cortex: { at: 1, services: [] }, swaps: [], byhand: [] };
const res = M.dayResult(window.JAJB.cortexMismatches, view, 'Thu', check, codes, null);
const c0 = compared[0];
ok('compared once', compared.length === 1 && res && res.checked);
eq('handed the board list', c0.board.map((b) => b.name), ['Daniel Lynch', 'Zachary Slater', 'Ted New']);
eq('toPortal = schedule + 20 min (lib/waves.js)', c0.opts.toPortal('11:05 AM'), '11:25 AM');
ok('no roster: no key (the Hub uses its own)', !('key' in c0.opts));
ok('Amazon still loading: nothing yet', M.dayResult(window.JAJB.cortexMismatches, view, 'Thu', { cortex: undefined }, codes, null) === null);
const ids = driverIds({ 'Grace Ann Turner': { tid: 'T9', aliases: ['Greyson Turner'] }, 'Daniel Lynch': { tid: 'T1' } });
const key = M.aliasKey(ids);
M.dayResult(window.JAJB.cortexMismatches, view, 'Thu', check, codes, key);
ok('with the roster: its alias key', compared[1].opts.key === key);
eq('alias key: other names are the same person', [key('Greyson Turner'), key('Grace Ann Turner'), key('Daniel Lee jr Lynch')],
  ['grace|turner', 'grace|turner', 'daniel|lynch']);
ok('alias key: none without the roster', M.aliasKey(null) === null);

// ---- today: a driver who called off is still on Amazon's roster - not a mismatch (2026-12-04) ----
{
  const v2 = { drivers: [{ name: 'Ariell Shirley', cells: { Thu: 'Called out' } }, { name: 'Neil McCoy', cells: { Thu: 'No-show' } }, { name: 'Ann Other', cells: { Thu: 'Day off' } }] };
  const fake = () => ({ checked: true, items: ['ariell|shirley', 'neil|mccoy', 'ann|other'].map((k) => ({ key: k, kind: 'not_on_board' })) });
  eq('today: called out / no-show left out, anyone else still said', M.dayResult(fake, v2, 'Thu', check, codes, null, true).items.map((i) => i.key), ['ann|other']);
  eq('tomorrow: all said (the Roster button takes them off)', M.dayResult(fake, v2, 'Thu', check, codes, null, false).items.length, 3);
}

// ---- Dismiss: hidden in this browser while the warning says the same thing (2026-12-04) ----
{
  const mem = {};
  globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  const it = { key: 'neil|mccloy', says: 'Amazon has Neil at 11:05 AM portal; the board does not have them on the road.' };
  ok('not dismissed yet', !M.isDismissed('2026-12-04', it));
  M.dismiss('2026-12-04', it, '2026-12-04');
  ok('dismissed', M.isDismissed('2026-12-04', it));
  ok('a new difference shows again', !M.isDismissed('2026-12-04', { ...it, says: 'something else' }));
  ok('another day is its own', !M.isDismissed('2026-12-05', it));
  M.dismiss('2026-12-05', it, '2026-12-05');
  ok('old days are dropped', !M.isDismissed('2026-12-04', it));
}

// ---- push lines ----
eq('push lines', [
  { state: 'none' }, { state: 'waiting', by: 'Ana' }, { state: 'failed', why: 'route not found' },
  { state: 'done_differs', by: 'Ana' }, { state: 'done_differs', by: 'Ana', afterRead: true }, { state: 'by_hand', by: 'Bo' },
].map(M.pushLine), [
  'Not pushed to Amazon', 'Push waiting (by Ana)', 'Push failed: route not found',
  'Pushed by Ana, but Amazon still differs',
  'Pushed by Ana, but Amazon still differs — Amazon\'s roster was read before the push; read it again',
  'Marked done in Cortex by Bo',
]);

// ---- the 12/3 case: Daniel Lynch / Zachary Slater traded routes; Amazon still has them the other way ----
const dl = { name: 'Daniel Lynch', kind: 'route', move: { code: 'CX14', off: 'Zachary Slater', on: 'Daniel Lynch' }, push: { state: 'none' } };
const zs = { name: 'Zachary Slater', kind: 'route', move: { code: 'CX12', off: 'Daniel Lee Lynch', on: 'Zachary Slater' }, push: { state: 'none' } };
const lone = { name: 'Ted New', kind: 'time', move: { code: 'CX20', off: 'Someone Else', on: 'Ted New' }, push: { state: 'none' } };
const pairs = M.tradePairs([dl, zs, lone, { name: 'X Y', kind: 'not_on_board', move: null }]);
ok('a trade: each the other\'s partner', pairs.get(dl) === zs && pairs.get(zs) === dl);
ok('a lone move has no partner', !pairs.has(lone));
eq('the question', M.pushAsk([dl.move, zs.move]), 'Push Daniel Lynch onto CX14 and Zachary Slater onto CX12 in Amazon?');
eq('the question, one move', M.pushAsk([dl.move]), 'Push Daniel Lynch onto CX14 in Amazon?');

// ---- the days watched: today and tomorrow, only inside the shown week ----
eq('mid-week', M.cortexDates('2026-11-29', '2026-12-03'), ['2026-12-03', '2026-12-04']);
eq('Saturday: tomorrow is next week', M.cortexDates('2026-11-29', '2026-12-05'), ['2026-12-05']);
eq('next week shown on Saturday: its Sunday', M.cortexDates('2026-12-06', '2026-12-05'), ['2026-12-06']);
eq('an older week: none', M.cortexDates('2026-11-22', '2026-12-03'), []);

// ---- rostered in Amazon (2026-12-08): who Amazon's roster has on a day ----
{
  const cx = { services: [{ name: 'Standard Parcel', rows: [{ driver: 'Daniel Lee jr  Lynch', time: '11:25 AM', route: 'CX12', tid: 'A1' }, { driver: '', time: '10:45 AM' }] },
    { name: 'Hub', rows: [{ driver: 'Zack Slater', time: '10:05 AM', tid: 'Z9' }] }] };
  const f = M.rosteredIndex(cx);
  eq('by name (jr / spaces)', f({ name: 'Daniel Lynch' }), { name: 'Daniel Lee jr Lynch', time: '11:25 AM', route: 'CX12', svc: 'Standard Parcel' });
  eq('by Transporter ID', (f({ name: 'Zachary Slater', tid: 'Z9' }) || {}).svc, 'Hub');
  eq('not rostered', f({ name: 'Ted New' }), undefined);
  eq('day not read', M.rosteredIndex(null), null);
  eq('empty day read: nobody', M.rosteredIndex({ services: [] })({ name: 'Daniel Lynch' }), undefined);
  eq('hover words', M.rosteredTip(f({ name: 'Daniel Lynch' })), 'Rostered in Amazon · 11:25 AM · CX12 · Standard Parcel');
}

console.log(`RESULT ${pass} ${fail}`);
