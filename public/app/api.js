// Backend client. The app runs in two places while it moves (2026-10-03):
//   * jajb-ops.web.app/schedule/ (Firebase) — window.JAJB is the shared JAJB
//     sign-in bundle (build_site.py injects it). One login for every JAJB app;
//     settings live in Firestore schedule/*, training records in
//     schedule_training/{weekStart} (shaped so other JAJB apps can read them later).
//   * the old Netlify site — shared password + Netlify Functions (/api/*).
// Every caller uses the same functions below and never needs to know which.
import { agentTab, agentRefusal } from './agent-tab.js';
import { livePairs } from './lib/live-training.js';

export const onFirebase = () => typeof window !== 'undefined' && !!window.JAJB;

// ------------------------------------------------------------- agent tab --
// An agent tab (agent-tab.js, ?agent=hq) writes nothing to the database but what a build needs: the
// wizard's own saves (standing settings, name matches, the week's training record, the week's Hub draft)
// and Driver preferences (schedule/drivers, the specific days off its page adds). Default-deny: window.JAJB
// itself is wrapped, so every other write — publish (saveScheduleWeek), deleteScheduleWeek,
// deleteScheduleDraft, notes, offers, review and counter decisions, day blocks, locks, sign-out, and any
// added later — is refused with a clear message, from api.js or from code that goes around it. Reads go
// through unchanged.
// The Hub draft (saveScheduleDraft, schedule_drafts/{week}, 2026-11-28): only a normal save that carries
// its expectRev — 0 (a week with no Hub draft) or the rev this tab itself last saved or opened (kept in
// sessionStorage, so a reload keeps it). Never a forced save (expectRev null), never over a draft this tab
// didn't save or open; jajb.js's own check still answers 'conflict' when the Hub holds a newer one.
const AGENT_READS = new Set(['ready', 'user', 'me', 'onMe', 'has', 'isOwner', 'waitMe', 'watch',
  'scheduleGet', 'scheduleWeeks', 'scheduleWeekData', 'scheduleTraining', 'driverBoardData',
  'scheduleDrafts', 'scheduleDraftData', 'scheduleDraftVersions', 'scheduleDraftVersion', 'cortexMismatches']);
const AGENT_WRITES = {
  schedulePut: (name) => ['standing', 'aliases', 'drivers'].includes(name),
  saveScheduleTraining: () => true,
  saveScheduleTimeoff: () => agentDaysOff > 0,      // only from the Driver preferences page (saveDriverDayOff)
  deleteScheduleTimeoff: () => agentDaysOff > 0,
  saveScheduleDraft: (week, d) => typeof week === 'string' && !!d && Number.isInteger(d.expectRev)
    && (d.expectRev === 0 || agentDraftRevs()[week] === d.expectRev),
};
// the draft revs this tab saved (the save's answer) or opened (scheduleDraftData's meta.rev)
const AGENT_AFTER = {
  saveScheduleDraft: ([week], rev) => knowDraftRev(week, rev),
  scheduleDraftData: ([week], d) => d && d.meta && knowDraftRev(week, d.meta.rev),
};
const AGENT_STUBS = { ideaNudges: () => () => {} };  // the hub's idea pop-ups: none in an agent tab
const DRAFT_REVS = 'jajb.agentDrafts';
let agentDaysOff = 0;
let draftRevs = null;
function agentDraftRevs() {
  if (!draftRevs) {
    try { draftRevs = JSON.parse(sessionStorage.getItem(DRAFT_REVS) || '{}') || {}; } catch { draftRevs = {}; }
  }
  return draftRevs;
}
function knowDraftRev(week, rev) {
  if (typeof week !== 'string' || !Number.isInteger(rev)) return;
  agentDraftRevs()[week] = rev;
  try { sessionStorage.setItem(DRAFT_REVS, JSON.stringify(draftRevs)); } catch { /* this page still knows it */ }
}
const refused = (what) => Promise.reject(agentRefusal(what));
function guard(J) {
  if (!J || typeof J !== 'object' || J.__agentTab) return J;
  return new Proxy(J, {
    get(t, k) {
      if (k === '__agentTab') return true;
      const v = t[k];
      if (typeof v !== 'function' || typeof k !== 'string') return v;
      const after = AGENT_AFTER[k];
      if (AGENT_READS.has(k) || /^watch[A-Z]/.test(k)) {
        return after ? (...a) => Promise.resolve(v.apply(t, a)).then((r) => { after(a, r); return r; }) : v;
      }
      if (AGENT_STUBS[k]) return AGENT_STUBS[k];
      const ok = AGENT_WRITES[k];
      if (!ok) return () => refused(k);
      return (...a) => {
        if (!ok(...a)) return refused(k);
        const r = v.apply(t, a);
        return after ? Promise.resolve(r).then((x) => { after(a, x); return x; }) : r;
      };
    },
  });
}
if (agentTab() && typeof window !== 'undefined') {
  // wrapped now, or the moment the sign-in bundle sets it; it can't be swapped back afterwards
  let J = guard(window.JAJB);
  try {
    Object.defineProperty(window, 'JAJB', { configurable: false, enumerable: true,
      get: () => J, set: (v) => { if (!J) J = guard(v); } });
  } catch { window.JAJB = J; }
}
const noAgent = (what) => (agentTab() ? refused(what) : null);

// ---------------------------------------------------------------- Netlify --
async function req(path, opts = {}) {
  return fetch('/api/' + path, { credentials: 'same-origin', ...opts });
}

// ------------------------------------------------------------------- auth --
// Firebase: true once signed in with the Schedule Builder on this login; a
// signed-out visitor is sent to the hub's sign-in and comes back here.
// Returns true | false | 'no-app'.
export async function checkAuth() {
  if (onFirebase()) {
    await window.JAJB.ready;
    if (!window.JAJB.user()) {
      location.replace('/?next=' + encodeURIComponent(location.pathname));
      return new Promise(() => {});            // navigating away
    }
    await window.JAJB.waitMe();
    return window.JAJB.has('schedule') ? true : 'no-app';
  }
  try {
    const res = await req('auth');
    return res.status === 204;
  } catch { return false; }
}

export async function login(password) {
  const res = await req('auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return res.status === 204;
}

export async function logout() {
  if (agentTab()) throw agentRefusal('signing out');
  if (onFirebase()) {
    await window.JAJB.signOut();
    location.href = '/';
    return;
  }
  await req('auth', { method: 'DELETE' });
}

// Who is signed in (Firebase only) — shown in the sidebar.
export function whoAmI() {
  if (!onFirebase()) return null;
  const me = window.JAJB.me();
  return me ? (me.name || window.JAJB.user()?.email || '') : null;
}

// The Live board's Hide button on the Route Tracker alert cards (2026-11-25): the owner and HR
// logins only (the hub's own checks: isOwner, apps.hr). The login's uid keeps each one's own.
export const canHideAlerts = () => onFirebase() && !!window.JAJB.user()
  && (!!(window.JAJB.isOwner && window.JAJB.isOwner()) || window.JAJB.has('hr'));
export const myUid = () => (onFirebase() && window.JAJB.user()?.uid) || '';

// ----------------------------------------------------------------- settings --
// The keys the app has always used, and where each lives in Firestore.
const FB_DOCS = {
  'standing/config.json': ['standing', 'json'],
  'standing/aliases.json': ['aliases', 'json'],
  'standing/prefs.csv': ['prefs', 'text'],
  'standing/drivers.json': ['drivers', 'json'],   // per-driver preferences, the Drivers page (2026-10-09)
};

export async function storeGet(key) {
  if (onFirebase()) {
    if (key === 'standing/training-history.json') return loadTrainingHistory();
    const [name, field] = FB_DOCS[key] || [];
    if (!name) throw new Error('unknown setting: ' + key);
    const d = await window.JAJB.scheduleGet(name);
    if (!d || d[field] == null) return null;
    return field === 'json' ? JSON.parse(d.json) : d.text;
  }
  const res = await req('store?key=' + encodeURIComponent(key));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('store get failed: ' + res.status);
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return res.arrayBuffer();
}

export async function storePutJSON(key, obj) {
  if (onFirebase()) {
    const [name, field] = FB_DOCS[key] || [];
    if (field !== 'json') throw new Error('unknown setting: ' + key);
    return window.JAJB.schedulePut(name, { json: JSON.stringify(obj) });
  }
  const res = await req('store?key=' + encodeURIComponent(key), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(obj),
  });
  if (!res.ok) throw new Error('store put failed: ' + res.status);
}

export async function storeText(key, text) {
  if (onFirebase()) {
    const [name, field] = FB_DOCS[key] || [];
    if (field !== 'text') throw new Error('unknown setting: ' + key);
    return window.JAJB.schedulePut(name, { text: String(text) });
  }
  const res = await req('store?key=' + encodeURIComponent(key), {
    method: 'PUT',
    headers: { 'content-type': 'text/plain' },
    body: text,
  });
  if (!res.ok) throw new Error('store put failed: ' + res.status);
}

// ------------------------------------------------------- training records --
// One record per week: {week (start Sunday ISO), label, pairs: [{trainer,
// trainee, day, date, wave, picked: 'auto'|'chosen'}]}. A rebuild of the same
// week replaces its record. The trainer rotation reads them back as
// {weekISO: [[trainer, trainee, day], ...]}.
// A published week counts its Live board's pairs instead (#3728): loadTrainingRecords.
export async function loadTrainingHistory() {
  if (onFirebase()) {
    const out = {};
    for (const r of await loadTrainingRecords()) {
      out[r.week] = (r.pairs || []).map((p) => [p.trainer, p.trainee, p.day]);
    }
    return out;
  }
  const res = await req('store?key=' + encodeURIComponent('standing/training-history.json'));
  if (!res.ok) return {};
  return res.json();
}

// The training records (Firebase) with each published week's pairs as its Live board has them now — pairs
// changed, added or ended by hand after the build (#3728). The last LIVE_TRAINING_WEEKS published weeks; a week
// whose Live summary can't be read keeps the pairs saved at build time. A Live pair keeps its build-time
// `picked`; one added on the board is picked: 'live'. -> [{week, label, pairs, live?: true}]
export const LIVE_TRAINING_WEEKS = 26;
export async function loadTrainingRecords() {
  const recs = await window.JAJB.scheduleTraining();
  const byWeek = new Map((Array.isArray(recs) ? recs : []).filter((r) => r && r.week).map((r) => [r.week, r]));
  let pub = [];
  try { pub = canActual() ? await liveWeeks(LIVE_TRAINING_WEEKS) : []; } catch { pub = []; }
  const lives = await Promise.all((Array.isArray(pub) ? pub : []).map(async (m) => {
    const week = m && m.week;
    if (!week) return null;
    const doc = await liveSummaryOnce(week).catch(() => undefined);
    let sm = null;
    try { sm = doc && doc.json ? JSON.parse(doc.json) : null; } catch { sm = null; }
    return sm ? { week, label: m.label || '', pairs: livePairs(sm, week) } : null;
  }));
  for (const l of lives) {
    if (!l) continue;
    const old = byWeek.get(l.week);
    const picked = (p) => ((old && old.pairs) || []).find((o) => o.trainer === p.trainer && o.trainee === p.trainee
      && o.day === p.day)?.picked || 'live';
    byWeek.set(l.week, { ...(old || {}), week: l.week, label: (old && old.label) || l.label, live: true,
      pairs: l.pairs.map((p) => ({ ...p, picked: picked(p) })) });
  }
  return [...byWeek.values()];
}

export async function saveTrainingWeek(weekISO, label, pairs) {
  if (!weekISO) return null;
  if (onFirebase()) {
    await window.JAJB.saveScheduleTraining(weekISO, label || '', pairs);
    return loadTrainingHistory();
  }
  let h = {};
  try { h = await loadTrainingHistory(); } catch { /* start fresh */ }
  h[weekISO] = pairs.map((p) => [p.trainer, p.trainee, p.day]);
  const keep = Object.keys(h).sort().slice(-26);           // ~6 months is plenty
  const out = {};
  for (const k of keep) out[k] = h[k];
  await storePutJSON('standing/training-history.json', out);
  return out;
}

// -------------------------------------------------- settings export/import --
// Moving from Netlify to Firebase: download everything on the old site, load
// it on the new one. Same file both ways.
export async function exportSettings() {
  const get = async (k) => { try { return await storeGet(k); } catch { return null; } };
  let prefs = await get('standing/prefs.csv');
  if (prefs && typeof prefs !== 'string') prefs = new TextDecoder('utf-8').decode(new Uint8Array(prefs));
  return {
    kind: 'jajb-schedule-settings', version: 1, exported: new Date().toISOString(),
    standing: await get('standing/config.json'),
    aliases: await get('standing/aliases.json'),
    prefs: prefs || null,
    drivers: await get('standing/drivers.json'),
    trainingHistory: await loadTrainingHistory().catch(() => ({})),
  };
}

export async function importSettings(data) {
  if (agentTab()) throw agentRefusal('loading a settings file');
  if (!data || data.kind !== 'jajb-schedule-settings') throw new Error("That isn't a Schedule Builder settings file.");
  const done = [];
  if (data.standing) { await storePutJSON('standing/config.json', data.standing); done.push('standing settings'); }
  if (data.aliases) { await storePutJSON('standing/aliases.json', data.aliases); done.push('name matches'); }
  if (data.prefs) { await storeText('standing/prefs.csv', data.prefs); done.push('driver preferences'); }
  if (data.drivers) { await storePutJSON('standing/drivers.json', data.drivers); done.push('driver preferences (Drivers page)'); }
  const weeks = Object.entries(data.trainingHistory || {});
  for (const [wk, rows] of weeks) {
    await saveTrainingWeek(wk, '', (rows || []).map((r) => ({ trainer: r[0], trainee: r[1], day: r[2] })));
  }
  if (weeks.length) done.push(`${weeks.length} week(s) of training history`);
  return done;
}

// -------------------------------------------------------- screenshot parse --
// Netlify: its parse-screenshot function. Firebase (2026-12-01): the sched_read_screenshot Cloud
// Function through jajb.js (an older jajb.js without it hides the button, as before).
export const canParseScreenshot = () => !onFirebase() || typeof window.JAJB.readScheduleScreenshot === 'function';

// a big screenshot is shrunk to a JPEG (≤ 2400 px) so it fits the AI's 5 MB per-image limit
async function shrinkImage(base64, mediaType) {
  if (base64.length < 4_000_000) return { base64, mediaType };
  const img = new Image();
  img.src = `data:${mediaType};base64,${base64}`;
  await img.decode();
  const s = Math.min(1, 2400 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { base64: c.toDataURL('image/jpeg', 0.9).split(',')[1], mediaType: 'image/jpeg' };
}

export async function parseScreenshot(base64, mediaType) {
  if (onFirebase()) {
    if (!canParseScreenshot()) throw new Error('Reading a screenshot isn\'t available — reload the page, or type the counts.');
    const img = await shrinkImage(base64, mediaType);
    try {
      return await window.JAJB.readScheduleScreenshot({ image_base64: img.base64, media_type: img.mediaType });
    } catch (err) {
      throw new Error((err && err.message ? err.message : 'Could not read the screenshot') + ' — enter the counts manually.');
    }
  }
  const res = await req('parse-screenshot', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ image_base64: base64, media_type: mediaType }),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    const e = new Error(msg || 'Screenshot parsing is unavailable — enter the counts manually.');
    e.status = res.status;
    throw e;
  }
  return res.json();
}

// ------------------------------------------------------------- live board --
// Published weeks the team works on midweek (Firebase only — Netlify has no
// shared database). Firestore schedule_weeks/{weekStart}: see jajb.js.
export const canLive = () => onFirebase() && typeof window.JAJB.saveScheduleWeek === 'function';
export const liveWeeks = (n) => window.JAJB.scheduleWeeks(n);
export const liveWeek = (weekISO) => window.JAJB.scheduleWeekData(weekISO);
export const watchLiveWeek = (weekISO, cb) => window.JAJB.watchScheduleWeek(weekISO, cb);
export const watchLiveLog = (weekISO, cb) => window.JAJB.watchScheduleLog(weekISO, cb);
// lines in a week's change log with no schedule change (a failed roster-bookmark update, 2026-12-23)
export const addLiveLog = (weekISO, lines) => window.JAJB.addScheduleLog(weekISO, lines);
export const saveLiveWeek = (weekISO, w) => window.JAJB.saveScheduleWeek(weekISO, w);
export const deleteLiveWeek = (weekISO) => window.JAJB.deleteScheduleWeek(weekISO);
// comments on shifts (2026-10-07): {"<ISO day>|<name>": {name, day, text, by, at}}
// Saved drafts in the Hub (2026-11-28): a built week not published yet — schedule_drafts/{weekStart} through jajb.js
// (scheduleDrafts / watchScheduleDraft / scheduleDraftData / saveScheduleDraft / deleteScheduleDraft). An older
// jajb.js has none: canDrafts() is false and the builder keeps its draft in this browser only, as before.
export const canDrafts = () => onFirebase() && typeof window.JAJB.saveScheduleDraft === 'function';
export const listDrafts = (n) => window.JAJB.scheduleDrafts(n);
export const watchDraft = (weekISO, cb) => (canDrafts() ? window.JAJB.watchScheduleDraft(weekISO, cb) : (cb(null), () => {}));
export const draftData = (weekISO) => window.JAJB.scheduleDraftData(weekISO);
export const saveDraftHub = (weekISO, d) => window.JAJB.saveScheduleDraft(weekISO, d);
export const deleteDraftHub = (weekISO) => window.JAJB.deleteScheduleDraft(weekISO);
// Earlier build attempts (2026-12-11, #2861): a full build (saveScheduleDraft {build: true}) or a restore keeps the
// draft it replaces in schedule_drafts/{week}/versions. Restoring keeps the current one as an attempt first; it
// never publishes. An agent tab may look (reads) but not restore (default-deny above).
export const canAttempts = () => canDrafts() && typeof window.JAJB.scheduleDraftVersions === 'function';
export const listDraftVersions = (weekISO, n) => window.JAJB.scheduleDraftVersions(weekISO, n);
export const draftVersion = (weekISO, id) => window.JAJB.scheduleDraftVersion(weekISO, id);
export const restoreDraftVersion = (weekISO, id, o) => window.JAJB.restoreScheduleDraftVersion(weekISO, id, o);

export const watchLiveNotes = (weekISO, cb) => (window.JAJB.watchScheduleNotes
  ? window.JAJB.watchScheduleNotes(weekISO, cb) : (cb({}), () => {}));
export const saveLiveNote = (weekISO, name, day, text) => window.JAJB.saveScheduleNote(weekISO, name, day, text);
// "not in Route Tracker - what happened?" answers: {"<ISO day>|<name>": {name, day, answer, by, at}}
const canConfirm = () => onFirebase() && typeof window.JAJB.watchScheduleConfirms === 'function';
export const watchLiveConfirms = (weekISO, cb) => (canConfirm() ? window.JAJB.watchScheduleConfirms(weekISO, cb) : (cb({}), () => {}));
export const saveLiveConfirm = (weekISO, name, day, answer, excused) => window.JAJB.saveScheduleConfirm(weekISO, name, day, answer, excused);
// late arrivals (2026-10-08): {"<ISO day>|<name>": {name, day, time, by, at}} — the dispatch report carries them
const canLate = () => onFirebase() && typeof window.JAJB.watchScheduleLate === 'function';
export const watchLiveLate = (weekISO, cb) => (canLate() ? window.JAJB.watchScheduleLate(weekISO, cb) : (cb({}), () => {}));
export const saveLiveLate = (weekISO, name, day, time) => window.JAJB.saveScheduleLate(weekISO, name, day, time);
// attendance records (2026-10-08): one per driver per day — [{id, date, week, name, kind: ncns|callout,
// origin: schedule|routes|dispatch, by, reportId}] (null reportId = not on a dispatch report yet).
// Written only by the cloud; dispatch's own NCNS / call-offs get marked on the Live board.
export const watchLiveAttendance = (weekISO, cb) => (onFirebase() && typeof window.JAJB.watchAttendance === 'function'
  ? window.JAJB.watchAttendance(weekISO, (l) => cb((l || []).filter((r) => r.week === weekISO))) : (cb([]), () => {}));
// "Came in after all" (2026-12-10, Lucas Brookover): a call-off / no-show the dispatch report already carried
// comes off everywhere (report correction, Discipline points off, the mark cleared and the shift put back).
export const liveCameIn = (dateISO, name) => (onFirebase() && typeof window.JAJB.attendanceCameIn === 'function'
  ? window.JAJB.attendanceCameIn(dateISO, name) : Promise.reject(new Error('Needs the Hub (jajb-ops.web.app)')));
export function confirmsOnce(weekISO, ms = 6000) {
  if (!canConfirm()) return Promise.resolve({});
  return new Promise((resolve) => {
    let done = false, un = null;
    const finish = (d) => { if (done) return; done = true; clearTimeout(t); setTimeout(() => un && un(), 0); resolve(d || {}); };
    const t = setTimeout(() => finish({}), ms);
    un = window.JAJB.watchScheduleConfirms(weekISO, finish);
  });
}

// Actual hours from Route Tracker's clock-outs (2026-10-07): Firestore actual_hours/{weekStart}
// = {week, drivers: {id: {name, keys, tid, days: {ISO: hours}}}, by, at}. Written by Route Tracker
// a few seconds after each clock-out; read here so days already worked count their real hours.
const canActual = () => onFirebase() && typeof window.JAJB.watch === 'function';
// actual_hours can be read here at all (Firebase); off it the watches never answer (2026-10-10)
export const canActualHours = () => canActual();
export const watchActualHours = (weekISO, cb) => (canActual() ? window.JAJB.watch('actual_hours/' + weekISO, cb) : () => {});
export function actualHoursOnce(weekISO, ms = 6000) {
  if (!canActual()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false, un = null;
    const finish = (d) => { if (done) return; done = true; clearTimeout(t); setTimeout(() => un && un(), 0); resolve(d); };
    const t = setTimeout(() => finish(null), ms);   // no signal: plan with what we have
    un = window.JAJB.watch('actual_hours/' + weekISO, finish);
  });
}

// Everyone working here now (2026-10-09, Jose: "it should have all the people that are active"):
// Firestore dispatch/lists.drivers — the cloud roster's list the dispatch report picks from (on
// the job and on Amazon, plus dispatchers and managers), rebuilt by the cloud every minute.
// -> [name] | null (no answer / not readable). The offline cache can answer first with an old
// copy, so this keeps the newest snapshot until none has come for `settle` ms.
export const canActiveRoster = canActual;
export const activeDriversOnce = (ms, settle) => activeListOnce(ms, settle).then((x) => (x ? x.drivers : null));
// The same list with each driver's {tid, hireDate} (2026-10-22, dispatch/lists.driverInfo: role
// driver only — dispatch / management aren't in it; {} before the cloud wrote it).
// -> {drivers: [name], info: {name: {tid, hireDate}}, left?: {name: {tid, endDate, aliases}}} | null
export function activeListOnce(ms = 6000, settle = 1500) {
  if (!canActiveRoster()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false, un = null, last = null, quiet = null;
    const finish = () => {
      if (done) return;
      done = true; clearTimeout(t); clearTimeout(quiet); setTimeout(() => un && un(), 0);
      const list = last && Array.isArray(last.drivers) ? last.drivers.filter((n) => typeof n === 'string' && n.trim()) : null;
      const info = last && last.driverInfo && typeof last.driverInfo === 'object' ? last.driverInfo : {};
      // leftInfo (2026-12-15): the roster's former / offboarded drivers — lib/inactive.js's positive sign someone left
      const left = last && last.leftInfo && typeof last.leftInfo === 'object' ? { left: last.leftInfo } : {};
      resolve(list && list.length ? { drivers: list, info, ...left } : null);
    };
    const t = setTimeout(finish, ms);
    un = window.JAJB.watch('dispatch/lists', (d) => {
      if (!d) { finish(); return; }     // missing or not allowed
      last = d;
      clearTimeout(quiet); quiet = setTimeout(finish, settle);
    });
  });
}

// The EDV drivers list (Jose 2026-11-24): the Vehicle Assigner's Fleet tab list of who may drive the
// EDVs — Firestore assigner/edv {names, by, at}; before that doc existed it sat in the owner's van
// settings (assigner/vans .vans.edvDrivers.names). -> [name] | null (couldn't read either doc).
function docOnce(path, ms) {
  return new Promise((resolve) => {
    let done = false, un = null;
    const finish = (d) => { if (done) return; done = true; clearTimeout(t); setTimeout(() => un && un(), 0); resolve(d); };
    const t = setTimeout(() => finish(undefined), ms);
    un = window.JAJB.watch(path, finish);
  });
}
export async function edvListOnce(ms = 6000) {
  if (!canActual()) return null;
  const names = (a) => a.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim());
  const d = await docOnce('assigner/edv', ms);
  if (d && Array.isArray(d.names)) return names(d.names);
  const v = await docOnce('assigner/vans', ms);
  const e = v && v.vans && v.vans.edvDrivers;
  if (e && Array.isArray(e.names)) return names(e.names);
  return v ? [] : null;                                   // vans read but no list = nobody listed
}

// A published week's summary doc on its own, kept current (2026-10-08): {json, rev} | null. Another
// dispatcher's save reaches the Live board's grid through this — no need to read the week (and its
// big engine state) again before showing it. Same generic watch as actual_hours.
export const canWatchSummary = canActual;
export const watchLiveSummary = (weekISO, cb) => (canActual()
  ? window.JAJB.watch(`schedule_weeks/${weekISO}/data/summary`, cb) : () => {});
// Once: the first snapshot `accept` takes (a cached copy can come first). undefined = no answer in time.
export function liveSummaryOnce(weekISO, accept = () => true, ms = 6000) {
  if (!canActual()) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let done = false, un = null;
    const finish = (d) => { if (done) return; done = true; clearTimeout(t); setTimeout(() => un && un(), 0); resolve(d); };
    const t = setTimeout(() => finish(undefined), ms);
    un = window.JAJB.watch(`schedule_weeks/${weekISO}/data/summary`, (d) => { if (accept(d)) finish(d); });
  });
}

// Requested days off for weeks not built yet (2026-10-09): Firestore schedule_timeoff/{weekStart}/days.
// {"<ISO day>|<name>": {name, day, note, by, at}} — the weekly build turns them into Unavailable days.
export const canTimeoff = () => onFirebase() && typeof window.JAJB.watchScheduleTimeoff === 'function';
export const watchTimeoff = (weekISO, cb) => (canTimeoff() ? window.JAJB.watchScheduleTimeoff(weekISO, cb) : (cb({}), () => {}));
export const saveTimeoff = (weekISO, name, dayISO, note) => noAgent('saveScheduleTimeoff')
  || window.JAJB.saveScheduleTimeoff(weekISO, name, dayISO, note || '');
export const clearTimeoff = (weekISO, name, dayISO) => noAgent('deleteScheduleTimeoff')
  || window.JAJB.deleteScheduleTimeoff(weekISO, name, dayISO);
// The same two from the Driver preferences page (drivers.js): an agent tab may save these.
function driverDaysOff(run) {
  agentDaysOff++;
  try { return run(); } finally { agentDaysOff--; }
}
export const saveDriverDayOff = (weekISO, name, dayISO, note) => driverDaysOff(() => window.JAJB.saveScheduleTimeoff(weekISO, name, dayISO, note || ''));
export const clearDriverDayOff = (weekISO, name, dayISO) => driverDaysOff(() => window.JAJB.deleteScheduleTimeoff(weekISO, name, dayISO));
// Once: the first snapshot ({} = really no days off), or null when the read failed or
// nothing came back in time — so a failure never looks like "nobody asked off".
// Netlify (no time off at all) is {}.
export function timeoffOnce(weekISO, ms = 6000) {
  if (!canTimeoff()) return Promise.resolve({});
  return new Promise((resolve) => {
    let done = false, un = null;
    const finish = (d) => { if (done) return; done = true; clearTimeout(t); setTimeout(() => un && un(), 0); resolve(d && typeof d === 'object' ? d : null); };
    const t = setTimeout(() => finish(null), ms);
    un = window.JAJB.watchScheduleTimeoff(weekISO, finish);
  });
}

// Locked days (Jose 2026-11-20, card #1360): a driver pinned to work a date in a week not published yet; the
// weekly build places them first and never moves them (lib/locks.js). Firestore schedule_locks/{weekStart}/days/{id}
// through jajb.js, kept apart from the built week so a rebuild never loses them:
//   watchScheduleLocks(week, cb) -> cb({"<ISO day>|<driverKey>": {driverKey, date, note, training, trainer, by, at}})
//                                   | cb(null) when the read failed
//   saveScheduleLock(week, {driverKey, date, note, training, trainer})   (driverKey = the driver's name, as the
//                                   builder matches it; trainer '' = the builder picks; signed + timed by jajb.js)
//   deleteScheduleLock(week, driverKey, date)
// Set / removed only while the week isn't published (the Live board then shows them read-only). Who may: the
// same logins that publish and edit a week. An older jajb.js has none: canLocks() is false, no lock buttons,
// and the build runs without locks.
export const canLocks = () => onFirebase() && typeof window.JAJB.watchScheduleLocks === 'function';
export const canEditLocks = () => canLocks() && !agentTab() && typeof window.JAJB.saveScheduleLock === 'function'
  && typeof window.JAJB.deleteScheduleLock === 'function';
export const watchLocks = (weekISO, cb) => (canLocks() ? window.JAJB.watchScheduleLocks(weekISO, cb) : (cb({}), () => {}));
export const saveLock = (weekISO, lock) => window.JAJB.saveScheduleLock(weekISO, lock);
export const clearLock = (weekISO, driverKey, dayISO) => window.JAJB.deleteScheduleLock(weekISO, driverKey, dayISO);
// Once, like timeoffOnce: {} = really no locks, null = the read failed / no answer in time.
export function locksOnce(weekISO, ms = 6000) {
  if (!canLocks()) return Promise.resolve({});
  return new Promise((resolve) => {
    let done = false, un = null;
    const finish = (d) => { if (done) return; done = true; clearTimeout(t); setTimeout(() => un && un(), 0); resolve(d && typeof d === 'object' ? d : null); };
    const t = setTimeout(() => finish(null), ms);
    un = window.JAJB.watchScheduleLocks(weekISO, finish);
  });
}

// Day-off reviews (Driver App SPEC-v4, 2026-10-19): Firestore timeoff_reviews/{TID_YYYY-MM-DD} — a day off the
// Driver app refused (full / closed / published) that the driver sent for review. Answered on the Requests page
// (approve / deny with a reason); the hub's timeoff_review_apply then puts an approved day on the schedule and
// writes applyResult. Field names: jajb.js watchTimeoffReviews. An older jajb.js has none: canReviews() is false.
export const canReviews = () => onFirebase() && typeof window.JAJB.watchTimeoffReviews === 'function'
  && typeof window.JAJB.decideTimeoffReview === 'function';
// fromISO / toISO ('YYYY-MM-DD' | null = no bound) -> cb(rows sorted by day | null when refused)
export const watchReviews = (fromISO, toISO, cb) => (canReviews()
  ? window.JAJB.watchTimeoffReviews(fromISO || null, toISO || null, cb) : (cb([]), () => {}));
// decision 'approved' | 'denied'; why = the reason the driver sees (≤ 200, '' for an approval)
export const decideReview = (id, decision, why) => window.JAJB.decideTimeoffReview(id, decision, why || '');

// Blocked days ("blackout", Jose 2026-10-19): Firestore schedule_blocked_days/{YYYY-MM-DD} {day, week, reason
// (≤ 120, managers only), by, at}. The Drivers app refuses day-off requests (and reviews) for them; days off
// already on file stay. Set / cleared on the Requests page. An older jajb.js has none: canBlocks() is false.
export const canBlocks = () => onFirebase() && typeof window.JAJB.watchBlockedDays === 'function'
  && typeof window.JAJB.blockDay === 'function' && typeof window.JAJB.unblockDay === 'function';
// fromISO / toISO ('YYYY-MM-DD' | null) -> cb({day: {day, week, reason, by, at (ms)}} | null when refused)
export const watchBlocked = (fromISO, toISO, cb) => (canBlocks()
  ? window.JAJB.watchBlockedDays(fromISO || null, toISO || null, cb) : (cb({}), () => {}));
export const blockDay = (dayISO, reason) => window.JAJB.blockDay(dayISO, reason || '');
export const unblockDay = (dayISO) => window.JAJB.unblockDay(dayISO);

// VET / VTO offers for drivers (Driver App SPEC-v2 §6, 2026-10-12): Firestore schedule_offers/{id}
// + takes/{tid}, posted and closed from the Live board's VET / VTO strip (live/offers.js). Field names:
// jajb.js saveScheduleOffer. An older jajb.js has none of these: canOffers() is false and the strip stays hidden.
export const canOffers = () => onFirebase() && !agentTab() && typeof window.JAJB.watchScheduleOffers === 'function'
  && typeof window.JAJB.saveScheduleOffer === 'function' && typeof window.JAJB.closeScheduleOffer === 'function';
// week (its Sunday) | null (every offer dated from 14 days ago on) -> cb(rows | null when refused)
export const watchOffers = (week, cb) => (canOffers() ? window.JAJB.watchScheduleOffers(week, cb) : (cb([]), () => {}));
export const watchOfferTakes = (offerId, cb) => (onFirebase() && typeof window.JAJB.watchOfferTakes === 'function'
  ? window.JAJB.watchOfferTakes(offerId, cb) : (cb([]), () => {}));
export const saveOffer = (fields) => window.JAJB.saveScheduleOffer(fields);
export const closeOffer = (id) => window.JAJB.closeScheduleOffer(id);
// Edit / Delete (Jose 2026-10-20, run from the Requests tab too): an offer not cancelled -> {slots, audience,
// note} (rejects with code offer/below-taken | offer/closed | offer/gone, or permission-denied when a driver
// took a spot meanwhile); a cancelled one nobody took -> deleted. An older jajb.js: canEditOffers() false, no buttons.
export const canEditOffers = () => canOffers() && typeof window.JAJB.editScheduleOffer === 'function'
  && typeof window.JAJB.deleteScheduleOffer === 'function';
export const editOffer = (id, fields) => window.JAJB.editScheduleOffer(id, fields);
export const deleteOffer = (id) => window.JAJB.deleteScheduleOffer(id);
// "N drivers can see this · N use the app · N get a phone alert" before Post / Save (Driver App drv_offer_preview,
// SPEC-v2 §6.5): fields as saveOffer takes -> {eligible, withApp, withPush, reasons}. An older jajb.js: no line.
export const canPreviewOffer = () => onFirebase() && typeof window.JAJB.offerPreview === 'function';
export const previewOffer = (fields) => window.JAJB.offerPreview(fields);
// a VET counter ("I'd rather do a backup"): yes = approved in the other role, no = declined
export const canDecideCounter = () => onFirebase() && !agentTab() && typeof window.JAJB.decideCounter === 'function';
export const decideCounter = (offerId, tid, yes) => window.JAJB.decideCounter(offerId, tid, yes);

// Drivers' shift giveaways / trades (Driver App SPEC-v3, 2026-10-15): Firestore driver_trades/{id} +
// props/{tid}, written only by the Driver App's server and the hub (agreed deals go on the board by
// themselves). Read only here: the Live board's Trades strip (live/trades.js). An older jajb.js has none:
// canTrades() is false and the strip stays hidden.
export const canTrades = () => onFirebase() && typeof window.JAJB.watchDriverTrades === 'function';
// week (its Sunday) -> cb(rows | null when refused): that week's trades + trades whose other day is in it
export const watchTrades = (week, cb) => (canTrades() ? window.JAJB.watchDriverTrades(week, cb) : (cb([]), () => {}));
export const watchTradeProps = (tradeId, cb) => (onFirebase() && typeof window.JAJB.watchTradeProps === 'function'
  ? window.JAJB.watchTradeProps(tradeId, cb) : (cb([]), () => {}));

// Board vs Amazon (2026-12-04, card #4010): Amazon's roster of a day + the pushes on record (watchCortexCheck ->
// {cortex, swaps, byhand}), the Assigner's route codes (watchAssignerWork), the Hub's comparison (cortexMismatches,
// pure). Every Schedule Builder login may read them; only an Assigner or Fleet login may queue a push
// (sendCortexSwap, the Operations page's "Change in Cortex" job) — never an agent tab. An older jajb.js has none:
// canCortexCheck() is false and the board shows nothing.
export const canCortexCheck = () => onFirebase() && typeof window.JAJB.watchCortexCheck === 'function'
  && typeof window.JAJB.cortexMismatches === 'function';
export const watchCortexCheck = (day, cb) => (canCortexCheck() ? window.JAJB.watchCortexCheck(day, cb) : () => {});
export const watchAssignerWork = (day, cb) => (onFirebase() && typeof window.JAJB.watchAssignerWork === 'function'
  ? window.JAJB.watchAssignerWork(day, cb) : (cb(null), () => {}));
export const cortexMismatches = (board, check, opts) => window.JAJB.cortexMismatches(board, check, opts);
export const canPushCortex = () => canCortexCheck() && !agentTab() && typeof window.JAJB.sendCortexSwap === 'function'
  && typeof window.JAJB.has === 'function' && (window.JAJB.has('assigner') || window.JAJB.has('fleet'));
export const pushCortex = (day, moves) => noAgent('sendCortexSwap') || window.JAJB.sendCortexSwap(day, moves);
// "Read Amazon again" on a warning (2026-12-04): the Week plan's read job (roster_runs, Jose's PC) for that day
export const readCortexAgain = (day) => noAgent('sendRosterRun') || (typeof window.JAJB.sendRosterRun === 'function'
  ? window.JAJB.sendRosterRun(day, 'read', []) : Promise.reject(new Error("this Hub can't ask for a read yet")));
