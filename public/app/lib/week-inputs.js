// week-inputs.js — the wizard's inputs, read and built WITHOUT the screens (2026-11-28).
//
// The page's steps used to do this inline (StepFiles fromPrefs/fromLive, Step 2's tier fetch,
// ensureStanding / ensureDriverPrefs, the Build step's runBuild). It lives here now so the page and
// the Hub's cloud builder (JAJB-Hub firebase/schedule-functions, used by the Compass agent) run the
// SAME code: a week built in the cloud is built from exactly the inputs the page would have used.
// No Preact, no store: every function takes the wizard (a plain object) and returns a patch.
import { storeGet, loadTrainingHistory, timeoffOnce, locksOnce, liveWeek, activeListOnce, canActiveRoster,
  actualHoursOnce } from '../api.js';
import { readDriverPrefs } from './driver-prefs.js';
import { loadDriverInfo } from './driver-identity.js';
import { liveAvailability, missingActive, withExtraDrivers } from './live-availability.js';
import { goneForWeek, lastDaysInWeek } from './inactive.js';
import { demandFromPrevSchedule } from './demand-prefill.js';
import { computeTiers, validateDb, sanityWarnings } from './board-metrics.js';
import { matchName } from './names.js';
import { deriveGroup, groupToValue, hasTierOverlap } from './config-assemble.js';
import { assembleFromWizard } from '../build-inputs.js';
import { loadEngine, prevISO, actualList, prevWorkedFrom, prevDutyFrom } from '../live/live-model.js';
import { editRequest } from '../solver-client.js';

// ── Step 4's standing settings (schedule/standing) — the defaults before anything was saved ──
export const DEFAULT_STANDING = {
  exclude: ['Zackary McDonald', 'Rachel Rhoades', 'Greyson Turner'],
  bench: [],
  dispatch: { 'Connor Stephenson': ['Fri', 'Sat'] },
  trainers: ['Alex Keller', 'Barry Hughes', 'Joseph Gebczyk', 'Jade Oakes',
    'Lexie McMillan', 'Connor Stephenson', 'Matthew Dutton'],
  trainingPairs: [],
};

export async function readStanding() {
  let cfg = null, hasPrefs = false;
  try { cfg = await storeGet('standing/config.json'); } catch { /* defaults */ }
  try { hasPrefs = !!(await storeGet('standing/prefs.csv')); } catch { /* none */ }
  return { ...DEFAULT_STANDING, ...(cfg || {}), hasPrefs };
}

// ── Driver preferences, this week's days off and locks (ensureDriverPrefs) ──
// A failed read never blocks: driverPrefsFailed / timeoffFailed / locksFailed (the review warns).
export async function readLiveInputs(w, { force = false } = {}) {
  const weekISO = w.week && w.week.startISO;
  let doc = null, failed = false;
  try { doc = await readDriverPrefs(); } catch { failed = true; }
  let aliases = w.nameAliases || {};
  try { const a = await storeGet('standing/aliases.json'); if (a && typeof a === 'object') aliases = a; } catch { /* keep */ }
  const patch = { driverPrefs: doc, driverPrefsFailed: failed, nameAliases: aliases, driverInfo: await loadDriverInfo() };
  if (weekISO && (force || w.timeoffFailed || w.weekTimeoffISO !== weekISO || !w.weekTimeoff)) {
    let t = null;
    try { t = await timeoffOnce(weekISO); } catch { t = null; }
    patch.weekTimeoff = t;
    patch.weekTimeoffISO = weekISO;
    patch.timeoffFailed = !t;
  }
  if (weekISO && (force || w.locksFailed || w.weekLocksISO !== weekISO || !w.weekLocks)) {
    let l = null;
    try { l = await locksOnce(weekISO); } catch { l = null; }
    patch.weekLocks = l;
    patch.weekLocksISO = weekISO;
    patch.locksFailed = !l;
  }
  return patch;
}

// ── Step 1: the two inputs from the Live board ──
const noDemand = (demand) => !Object.values(demand || {}).some((rows) => (rows || []).some((r) => (parseInt(r.count, 10) || 0) > 0));

// Next week's availability from Driver preferences + the days off asked for (liveAvailability).
export async function availabilityFromPrefs(week) {
  const a = await liveAvailability(week.startISO);
  return { ...a, source: 'live', weekISO: week.startISO,
    fileName: `${week.label || 'Next week'} — from Driver preferences + the Live board` };
}

// The current week as it really ran: its Live-board state in the 'hist' engine slot, written out as
// the same workbook HR would upload. -> {priorWeek, demand?} | {missing: true} (not on the board)
export async function priorFromLive(week, demand) {
  const prev = prevISO(week.startISO);
  const d = await liveWeek(prev);
  if (!d) return { missing: true, prev };
  await loadEngine(prev, d.engine, 'hist');
  const m = await editRequest('export_xlsx', {}, 'hist');
  if (!m.ok || !m.xlsx) throw new Error(m.error ? m.error.message : 'no workbook came back');
  const patch = { priorWeek: { bytes: m.xlsx, source: 'upload', weekISO: week.startISO, fileName: `${d.meta.label} — from the Live board` } };
  if (noDemand(demand)) {
    try {
      const dem = demandFromPrevSchedule(m.xlsx);
      if (Object.keys(dem).length) patch.demand = dem;
    } catch { /* fill by hand */ }
  }
  return patch;
}

// The export path: active drivers the file doesn't have join, the ones who left are left out.
// -> the new availability, or null when nothing changes.
export async function withActiveRoster(av, weekISO) {
  if (!canActiveRoster() || !av) return null;
  const active = await activeListOnce();
  const extra = missingActive(av.rosterNames, active, weekISO);
  const leftOut = goneForWeek(av.rosterNames, active, weekISO);
  const leftAfter = lastDaysInWeek([...av.rosterNames, ...extra.map((x) => x.name)], active, weekISO);
  if (!extra.length && !leftOut.length && !Object.keys(leftAfter).length) return null;
  return { ...withExtraDrivers(av, extra, weekISO), leftOut, leftAfter };
}

// ── Step 2: tiers from the Driver Dashboard → each driver's day target ──
// db = the board's standings (fetchBoardFromDashboard / fetchBoardDb). Every roster driver gets a row;
// a driver not on the board defaults to Unrated, "Exactly 3". -> {rows, unmatched, meta}
export function tierRows(db, roster, aliases, current = {}, source = 'dashboard') {
  const probs = validateDb(db);
  if (probs.length) throw Object.assign(new Error('Board data format changed: ' + probs.join('; ')), { code: 'format' });
  const tiers = computeTiers(db, 30);
  const rows = { ...current };
  for (const name of roster) {
    if (!rows[name]) rows[name] = { tier: 'Unrated', routes: null, rate: null, groupValue: 'exact:3', touched: false, onBoard: false };
  }
  const unmatched = [];
  const usedRoster = new Set();
  for (const t of tiers) {
    const m = matchName(t.name, roster, aliases || {});
    if (m.match && !usedRoster.has(m.match)) {
      usedRoster.add(m.match);
      const g = deriveGroup(t.tier, t.routes);
      rows[m.match] = {
        tier: t.tier, routes: t.routes, rate: t.rate,
        groupValue: groupToValue(g),
        conflict: hasTierOverlap(t.tier, t.routes),
        touched: false, onBoard: true, boardName: t.name,
      };
    } else {
      unmatched.push({ boardName: t.name, tier: t.tier, routes: t.routes, rate: t.rate, chosen: '' });
    }
  }
  return { rows, unmatched, count: tiers.length,
    meta: { asof: db.asof, fetched: true, warnings: sanityWarnings(tiers, db.asof), source } };
}

// ── Build: the engine's files for this wizard (runBuild before the engine call) ──
async function bytesToText(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  return new TextDecoder('utf-8').decode(new Uint8Array(v));
}

// -> {config, files, trainerHistory} | {error: {kind, message}}
export async function buildFiles(wizard) {
  let trainerHistory = wizard.trainerHistory || {};
  try {
    const h = await loadTrainingHistory();
    if (h && typeof h === 'object') trainerHistory = h;
  } catch { /* use the cached copy */ }
  const { config } = assembleFromWizard({ ...wizard, trainerHistory });
  if (!Object.keys(config.waves || {}).length) {
    return { error: { kind: 'noroutes', message: 'No routes made it into this week.' }, trainerHistory };
  }
  if (wizard.week && wizard.week.startISO) {
    try {
      const act = await actualHoursOnce(prevISO(wizard.week.startISO));
      const list = actualList(act);
      if (list.length) config.actual = list;
    } catch { /* last week counts as planned */ }
    try {
      const p = await liveWeek(prevISO(wizard.week.startISO));
      if (p) {
        const sm = JSON.parse(p.summary);
        config.prev_worked = prevWorkedFrom(sm);
        const duty = prevDutyFrom(sm);       // last week's meetings / Dispatch (2026-12-04)
        if (duty) config.prev_duty = duty;
      }
    } catch { /* not published: the uploaded prior week (if any) is used */ }
  }
  let prefsText = null;
  if (config.prefs_csv) {
    try { prefsText = await bytesToText(await storeGet('standing/prefs.csv')); } catch { prefsText = null; }
  }
  return {
    config, trainerHistory,
    files: {
      availBytes: wizard.availability.bytes,
      prevBytes: (wizard.priorWeek && wizard.priorWeek.bytes) || null,
      prefsText,
      configJson: JSON.stringify(config),
    },
  };
}

// ── The week's training record (schedule_training/{week}) from a finished build ──
const DAY_IDX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export function trainingRows(r, startISO) {
  const auto = {};
  for (const n of (r.notes || [])) {
    const m = n.match(/^Auto-picked trainer for (.+): (.+) \(rotation\)$/);
    if (m) auto[m[1]] = m[2];
  }
  const row = Object.fromEntries((r.drivers || []).map((d) => [d.name, d]));
  const isoOf = (day) => {
    if (!startISO || DAY_IDX[day] == null) return '';
    const [y, mo, d] = startISO.split('-').map(Number);
    const dt = new Date(y, mo - 1, d + DAY_IDX[day]);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };
  // a locked training day with the trainer the manager picked (2026-11-20)
  const manual = new Set((r.locks || []).filter((l) => l.training && l.trainer).map((l) => `${l.name}|${l.day}|${l.trainer}`));
  return (r.pairlog || []).map(([trainer, trainee, day]) => {
    const cell = (row[trainee]?.cells || {})[day] || '';
    return {
      trainer, trainee, day, date: isoOf(day),
      wave: (cell.match(/^\d{1,2}:\d{2} [AP]M/) || [''])[0],
      picked: manual.has(`${trainee}|${day}|${trainer}`) ? 'manual' : auto[trainee] === trainer ? 'auto' : 'chosen',
      solo: (row[trainee]?.road_days || []).filter((x) => x !== day).sort((a, b) => DAY_IDX[a] - DAY_IDX[b]),
    };
  });
}
