// Agent tab (2026-11-28, request #1723): a tab opened with ?agent=hq keeps the flag in sessionStorage and
// public/app/api.js refuses every database write there but the build's own and Driver preferences' —
// default-deny, through window.JAJB itself, so code that goes around api.js is refused too. A normal tab
// is unchanged. Each case runs in its own node process (the flag is read once, when the module loads).
//   node tests/agent_tab_test.mjs
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODE = process.env.AGENT_TEST_MODE;

if (!MODE) {
  let pass = 0, fail = 0;
  for (const mode of ['agent', 'reload', 'late', 'normal', 'normal-new-tab']) {
    let out;
    try {
      out = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, AGENT_TEST_MODE: mode }, encoding: 'utf8' });
    } catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
    const m = out.match(/RESULT (\d+) (\d+)/);
    if (!m) { fail++; console.log(`${mode}: crashed\n${out}`); continue; }
    pass += +m[1]; fail += +m[2];
    for (const line of out.split('\n')) if (line.startsWith('FAIL')) console.log(`${mode}: ${line}`);
  }
  console.log(`agent tab: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

// ---- one case: a fake browser tab, a recording JAJB, then api.js ----
let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`FAIL ${name} — ${detail || ''}`); } }

const store = {};
globalThis.window = globalThis;
globalThis.sessionStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
globalThis.location = { search: MODE === 'agent' || MODE === 'late' ? '?agent=hq' : '' };
if (MODE === 'reload') store['jajb.agentTab'] = 'hq';            // the same tab, reloaded without the address flag
const listeners = [];
globalThis.addEventListener = (type, fn, capture) => listeners.push({ type, fn, capture });
globalThis.document = { documentElement: { classList: { add() {} } } };
const realOpen = () => 'opened';
globalThis.open = realOpen;

const calls = [];
const rec = (name, ret) => (...a) => { calls.push(name); return ret === undefined ? Promise.resolve(name) : ret; };
function fakeJAJB() {
  const J = { ready: Promise.resolve(), user: () => ({ uid: 'u1', email: 'jose@example.com' }), me: () => ({ name: 'Jose' }),
    has: () => true, waitMe: () => Promise.resolve(), isOwner: () => true, onMe: rec('onMe', undefined),
    watch: rec('watch', () => {}), ideaNudges: rec('ideaNudges', () => {}) };
  for (const n of ['scheduleGet', 'scheduleWeeks', 'scheduleWeekData', 'scheduleTraining', 'driverBoardData']) J[n] = rec(n);
  for (const n of ['watchScheduleWeek', 'watchScheduleLog', 'watchScheduleNotes', 'watchScheduleTimeoff', 'watchScheduleLocks',
    'watchScheduleOffers', 'watchTimeoffReviews', 'watchBlockedDays']) J[n] = rec(n, () => {});
  for (const n of ['schedulePut', 'saveScheduleTraining', 'saveScheduleWeek', 'deleteScheduleWeek', 'saveScheduleNote',
    'saveScheduleConfirm', 'saveScheduleLate', 'saveScheduleTimeoff', 'deleteScheduleTimeoff', 'saveScheduleLock',
    'deleteScheduleLock', 'blockDay', 'unblockDay', 'saveScheduleOffer', 'closeScheduleOffer', 'editScheduleOffer',
    'deleteScheduleOffer', 'decideCounter', 'decideTimeoffReview', 'offerPreview', 'signOut', 'sendApp', 'hubAgent',
    'someWriteAddedLater']) J[n] = rec(n);
  return J;
}
const RAW = fakeJAJB();
if (MODE !== 'late') window.JAJB = RAW;

const api = await import('../public/app/api.js');
const { agentTab, AGENT_NOTE, AGENT_BANNER } = await import('../public/app/agent-tab.js');
if (MODE === 'late') window.JAJB = RAW;                            // the sign-in bundle arrives after the app's modules

// did it reach the database? -> 'wrote' | 'refused: <message>'
async function tryIt(name, fn) {
  const before = calls.length;
  try { await fn(); } catch (e) {
    return calls.length > before ? 'wrote (and threw)' : e.code === 'agent-tab' ? 'refused: ' + e.message : 'other error: ' + e.message;
  }
  return calls.length > before ? 'wrote' : 'nothing';
}
const W = '2026-12-06';
const writes = {
  // what a build needs
  standing: () => api.storePutJSON('standing/config.json', { exclude: [] }),
  aliases: () => api.storePutJSON('standing/aliases.json', {}),
  driverPrefs: () => api.storePutJSON('standing/drivers.json', { v: 1 }),
  training: () => api.saveTrainingWeek(W, 'Week-50', []),
  driverDayOff: () => api.saveDriverDayOff(W, 'Ann Lee', '2026-12-08', ''),
  driverDayOffClear: () => api.clearDriverDayOff(W, 'Ann Lee', '2026-12-08'),
  // everything else
  saveLiveWeek: () => api.saveLiveWeek(W, { expectRev: 0, publish: true }),
  deleteLiveWeek: () => api.deleteLiveWeek(W),
  liveNote: () => api.saveLiveNote(W, 'Ann Lee', '2026-12-08', 'hi'),
  liveConfirm: () => api.saveLiveConfirm(W, 'Ann Lee', '2026-12-08', 'callout', true),
  liveLate: () => api.saveLiveLate(W, 'Ann Lee', '2026-12-08', '10:30'),
  timeoffElsewhere: () => api.saveTimeoff(W, 'Ann Lee', '2026-12-08', ''),
  timeoffClearElsewhere: () => api.clearTimeoff(W, 'Ann Lee', '2026-12-08'),
  lock: () => api.saveLock(W, { driverKey: 'Ann Lee', date: '2026-12-08' }),
  unlock: () => api.clearLock(W, 'Ann Lee', '2026-12-08'),
  review: () => api.decideReview('T1_2026-12-08', 'approved', ''),
  block: () => api.blockDay('2026-12-08', 'busy'),
  unblock: () => api.unblockDay('2026-12-08'),
  offer: () => api.saveOffer({ kind: 'vet' }),
  closeOffer: () => api.closeOffer('o1'),
  editOffer: () => api.editOffer('o1', {}),
  deleteOffer: () => api.deleteOffer('o1'),
  counter: () => api.decideCounter('o1', 'T1', true),
  prefsCsv: () => api.storeText('standing/prefs.csv', 'x'),
  importSettings: () => api.importSettings({ kind: 'jajb-schedule-settings', standing: { exclude: [] } }),
  logout: () => api.logout(),
  // around api.js, straight to the bundle
  directPublish: () => window.JAJB.saveScheduleWeek(W, { publish: true }),
  directDayOff: () => window.JAJB.saveScheduleTimeoff(W, 'Ann Lee', '2026-12-08', ''),
  directPut: () => window.JAJB.schedulePut('prefs', { text: 'x' }),
  directSend: () => window.JAJB.sendApp('x'),
  directNew: () => window.JAJB.someWriteAddedLater(),
};
const BUILD = new Set(['standing', 'aliases', 'driverPrefs', 'training', 'driverDayOff', 'driverDayOffClear']);
// logout navigates away off the agent tab; replace the real location jump with nothing to check
globalThis.location.href = '';

const agent = MODE === 'agent' || MODE === 'reload' || MODE === 'late';
ok('flag', agentTab() === agent, String(agentTab()));
if (agent) {
  ok('kept for the tab', store['jajb.agentTab'] === 'hq', JSON.stringify(store));
  ok('words', /Built by an agent\. Open the Schedule Builder in your own tab to review and publish\./.test(AGENT_NOTE)
    && AGENT_BANNER === 'Agent tab: publishing is off here');
  for (const [k, fn] of Object.entries(writes)) {
    const got = await tryIt(k, fn);
    if (BUILD.has(k)) ok(`${k} saves`, got === 'wrote', got);
    else ok(`${k} refused`, got.startsWith('refused: '), got);
  }
  const msg = await tryIt('m', writes.saveLiveWeek);
  ok('clear message', /Agent tab: saveScheduleWeek is off here/.test(msg) && /your own tab/.test(msg), msg);
  ok('nothing published', !calls.includes('saveScheduleWeek') && !calls.includes('deleteScheduleWeek'), calls.join(','));
  ok('reads work', (await api.liveWeeks(5)) === 'scheduleWeeks' && (await api.liveWeek(W)) === 'scheduleWeekData'
    && typeof api.watchLiveWeek(W, () => {}) === 'function' && api.whoAmI() === 'Jose');
  ok('Live board still shows', api.canLive() && api.onFirebase());
  ok('no offers to post, no counters, no lock buttons', !api.canOffers() && !api.canEditOffers() && !api.canDecideCounter() && !api.canEditLocks());
  ok('locks still read for the build', api.canLocks());
  ok('idea pop-ups off', typeof window.JAJB.ideaNudges() === 'function' && !calls.includes('ideaNudges'));
  window.JAJB = RAW;                                             // can't be swapped back to the raw bundle
  ok('stays wrapped', (await tryIt('again', writes.directPublish)).startsWith('refused: '));
  ok('no new windows', window.open('/routes/') === null);
  ok('links out stopped', listeners.some((l) => l.type === 'click' && l.capture));
  // a link out (the hub's menu) vs a link inside the page
  const click = (href, target) => {
    const a = { getAttribute: () => href, target: target || '' };
    const e = { target: { closest: () => a }, prevented: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} };
    listeners.filter((l) => l.type === 'click').forEach((l) => l.fn(e));
    return e.prevented;
  };
  ok('a link to another Hub app does nothing', click('/') && click('https://jajb-ops.web.app/routes/') && click('/schedule/', '_blank'));
  ok('a link inside the page works', !click('#') && !click('#requests'));
} else {
  ok('nothing kept', !('jajb.agentTab' in store));
  for (const [k, fn] of Object.entries(writes)) {
    if (k === 'logout' || k === 'importSettings') continue;
    const got = await tryIt(k, fn);
    ok(`${k} goes through`, got === 'wrote', got);
  }
  ok('offers / counters / locks as before', api.canOffers() && api.canEditOffers() && api.canDecideCounter() && api.canEditLocks());
  ok('window.JAJB is the bundle itself', window.JAJB === RAW);
  ok('new windows as before', window.open('/x') === 'opened');
  ok('no link guard', !listeners.length);
}
console.log(`RESULT ${pass} ${fail}`);
