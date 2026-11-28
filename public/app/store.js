// Minimal reactive store for the wizard — no framework beyond Preact hooks.
import { useState, useEffect } from 'preact/hooks';
import { saveDraft, clearDraft } from './draft.js';
import { freshWizard, idleBuild } from './lib/wizard-state.js';

// the empty wizard lives in lib/wizard-state.js (no Preact): the cloud builder starts from the same one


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
  draftTimer = setTimeout(() => saveDraft(state.wizard), 600);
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
