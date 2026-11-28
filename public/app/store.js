// Minimal reactive store for the wizard — no framework beyond Preact hooks.
import { useState, useEffect } from 'preact/hooks';
import { nextSunday, toISODate, weekNumberOf, weekLabel } from './lib/weeks.js';
import { saveDraft, clearDraft, checkDraft, onDraftSaved } from './draft.js';

function freshWizard() {
  const startISO = toISODate(nextSunday());  // next week: it's built before it starts
  return {
    flow: 2,                       // 2 = the 5-step flow (2026-10); drafts without it used 9 steps
    step: 0,                       // 0..4 wizard steps
    week: { num: String(weekNumberOf(startISO)), startISO, label: weekLabel(weekNumberOf(startISO), startISO) },
    availability: null,            // { fileName, bytes(ArrayBuffer), drivers, counts, rosterNames, source?: 'live' }
    tierByDriver: {},              // rosterName -> { tier, routes, rate, groupValue, conflict }
    tierMeta: { asof: null, fetched: false, warnings: [] },
    priorWeek: { bytes: null, source: null }, // the week before (= the current week): source 'blobs'|'upload'|'none'
    demand: {},                    // day -> [{ portalTime, count }]
    demandConfirmedClosed: {},     // day -> bool (explicit closed confirmation)
    backups: { mode: 'pct', pct: 0.15, perDay: {} },
    standing: null,                // loaded from Blobs: { exclude, bench, dispatch, trainers, trainingPairs, hasPrefs }
    trainerHistory: {},            // loaded from Blobs: { weekStartISO: [[trainer, trainee, day]] } - trainer rotation
    advanced: {},                  // config overrides
    driverPrefs: null,             // live: the Drivers-page prefs doc (ensureDriverPrefs; not resumed from a draft)
    weekTimeoff: null,             // live: requested days off for weekTimeoffISO
    weekTimeoffISO: null,
    driverPrefsFailed: false,      // the prefs read failed -> build without them, warn
    timeoffFailed: false,          // the time-off read failed / timed out -> build without it, warn
    nameAliases: {},               // confirmed name matches (standing/aliases.json)
    driverInfo: null,              // live: dispatch/lists.driverInfo — Transporter IDs + old names (ensureDriverPrefs, #1714)
    build: idleBuild(),
  };
}

const idleBuild = () => ({ status: 'idle', report: null, xlsx: null, error: null, savedName: null });

// The Sunday a finished build is for (its report's first day). A build made for
// another week must not show under this week's header (2026-10-23: a Week-42 build
// stayed on the Build step after the week was changed to 44).
const builtFor = (b) => (b && b.report && (b.report.days || []).length ? b.report.days[0].date : null);
const staleBuild = (b, startISO) => !!builtFor(b) && builtFor(b) !== startISO;

let state = {
  auth: 'unknown',                 // 'unknown' | 'in' | 'out'
  route: 'home',                   // 'home' (= the Live schedule when there is one) | 'wizard' | 'settings' | 'live' | 'requests' | 'drivers'
  driversOpen: null,               // a driver name: the Drivers page opens their editor, then clears this
  requestsDay: null,               // a day (#requests/YYYY-MM-DD): the Requests page picks it, then clears this
  wizard: freshWizard(),
  toast: null,
  engineStale: false,              // another tab's draft was taken: the engine still holds this tab's old build
};

const subs = new Set();

export function getState() { return state; }

export function setState(patch) {
  const next = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...next };
  subs.forEach((f) => f(state));
}

// Debounced auto-save of the in-progress wizard to IndexedDB.
let draftTimer = null;
function scheduleDraftSave() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => saveDraft(state.wizard).then((r) => { if (r) takeNewer(r.newer); }), 600);
}

// Another tab saved the draft since this one loaded it (an agent's build, a tab left open, 2026-11-28):
// this tab takes that copy instead of saving its older one over it. The Build step puts the build
// back into the engine before its next call (engineStale).
function takeNewer(rec) {
  if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; }
  if (rec && rec.wizard) hydrateWizard(rec.wizard);
  else setState({ wizard: freshWizard() });              // cleared there (Start over)
  setState({ engineStale: true });
  toast('This schedule was changed in another tab — showing the newer copy.', 'warn');
}
async function draftElsewhere() {
  if (state.auth !== 'in') return;                       // the app loads the draft itself once signed in
  const r = await checkDraft();
  if (r) takeNewer(r.newer);
}
if (typeof document !== 'undefined') {
  onDraftSaved(draftElsewhere);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') draftElsewhere(); });
}

// Update wizard sub-state conveniently.
export function setWizard(patch) {
  const w = state.wizard;
  const nextW = { ...w, ...(typeof patch === 'function' ? patch(w) : patch) };
  // a new week starts with no build
  if (nextW.week?.startISO !== w.week?.startISO && nextW.build?.status !== 'idle') nextW.build = idleBuild();
  // ...and asks again about 6-day rules (the button on the build page, 2026-11-23)
  if (nextW.week?.startISO !== w.week?.startISO && nextW.advanced?.six_day_rebuild) {
    nextW.advanced = { ...nextW.advanced, six_day_rebuild: false };
  }
  setState({ wizard: nextW });
  scheduleDraftSave();
}

// Restore a saved draft (merged onto a fresh wizard so new fields exist).
export function hydrateWizard(wizard) {
  const merged = { ...freshWizard(), ...wizard };
  // Drafts saved under the old 9-step flow: map the step to its new home.
  if (!wizard.flow) {
    merged.step = [0, 0, 1, 0, 2, 2, 3, 4, 4][wizard.step] ?? 0;
    merged.flow = 2;
  }
  // Driver preferences + time off are live data: drop any saved copy so the
  // build step reads them fresh (ensureDriverPrefs).
  merged.driverPrefs = null;
  merged.weekTimeoff = null;
  merged.weekTimeoffISO = null;
  merged.driverPrefsFailed = false;
  merged.timeoffFailed = false;
  merged.driverInfo = null;
  // A 'building' status saved mid-build has no live engine after a page reload,
  // so nothing would ever finish it — reset to 'idle' so the user sees the
  // Build button instead of a frozen spinner.
  if (merged.build && merged.build.status === 'building') merged.build = idleBuild();
  if (staleBuild(merged.build, merged.week?.startISO)) merged.build = idleBuild();
  setState({ wizard: merged });
}

// Continue the current draft.
export function continueWizard() {
  setState({ route: 'wizard' });
}

// Start a brand-new schedule, discarding any saved draft.
export async function startFresh() {
  await clearDraft();
  setState({ wizard: freshWizard(), route: 'wizard' });
}

export function useStore(selector = (s) => s) {
  const [v, setV] = useState(() => selector(state));
  useEffect(() => {
    const f = (s) => setV(() => selector(s));
    subs.add(f);
    f(state);
    return () => subs.delete(f);
  }, []);
  return v;
}

let toastTimer = null;
export function toast(message, kind = 'ok') {
  setState({ toast: { message, kind } });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), 4000);
}
