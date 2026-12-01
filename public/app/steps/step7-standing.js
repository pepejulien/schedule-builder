import { html } from '../preact-setup.js';
import { useState, useEffect } from 'preact/hooks';
import { useStore, setWizard, getState, toast } from '../store.js';
import { StepNav, goStep } from '../app.js';
import { Banner } from '../ui.js';
import { DAYS } from '../lib/waves.js';
import { storeGet, storePutJSON, loadTrainingHistory, timeoffOnce, locksOnce } from '../api.js';
import { readDriverPrefs } from '../lib/driver-prefs.js';
import { AUTO_TRAINER, trainerRotation } from '../lib/config-assemble.js';
import { resolveFuzzy } from '../lib/names.js';
import { DEFAULT_STANDING, readStanding, readLiveInputs } from '../lib/week-inputs.js';
import { loadDriverRoster } from '../lib/driver-prefs.js';
import { loadDriverInfo } from '../lib/driver-identity.js';

// the defaults live with the other wizard inputs (lib/week-inputs.js), shared with the cloud builder
export { DEFAULT_STANDING };

function NameChips({ names, roster, onChange, placeholder }) {
  const [sel, setSel] = useState('');
  const add = (n) => { if (n && !names.includes(n)) onChange([...names, n]); setSel(''); };
  // a saved short name ('Barry Hughes') already stands for the full roster name ('Barry Len Hughes')
  const left = roster.filter((r) => !names.includes(r) && !names.some((n) => resolveFuzzy(n, [r]).length));
  return html`
    <div class="row">
      ${names.map((n) => html`<span class="chip blue">${n}
        <a href="#" onClick=${(e) => { e.preventDefault(); onChange(names.filter((x) => x !== n)); }}> ✕</a></span>`)}
      <select value=${sel} onChange=${(e) => add(e.target.value)}>
        <option value="">${placeholder || '+ add'}</option>
        ${left.map((r) => html`<option value=${r}>${r}</option>`)}
      </select>
    </div>`;
}

function DayPicker({ days, onChange }) {
  const toggle = (d) => onChange(days.includes(d) ? days.filter((x) => x !== d) : [...days, d]);
  return html`<div class="row">${DAYS.map((d) => html`
    <label class="chip ${days.includes(d) ? 'green' : 'gray'}" style="cursor:pointer">
      <input type="checkbox" checked=${days.includes(d)} onChange=${() => toggle(d)} style="display:none"/>${d}</label>`)}</div>`;
}

// Load the saved standing settings (exclusions, trainers, dispatch...) into the build. They live in
// the shared database (Firestore schedule/standing), not in this browser: the first call on each page
// load reads them again, so a copy kept in this browser's draft (or a Hub draft) never hides what
// someone changed on another computer (Jose 2026-11-30). `force` reads them again anyway (each build).
// A failed read keeps whatever this tab already has (or the defaults). Safe to call repeatedly.
let readThisPage = false;
let edits = 0;
export async function ensureStanding({ force = false } = {}) {
  if (getState().wizard.standing && readThisPage && !force) return;
  await flushStanding();                       // an edit waiting to save goes out first
  const editsBefore = edits;
  let cfg, hasPrefs = !!getState().wizard.standing?.hasPrefs;
  try { cfg = await storeGet('standing/config.json'); } catch { cfg = undefined; }
  try { hasPrefs = !!(await storeGet('standing/prefs.csv')); } catch { /* keep */ }
  if (edits !== editsBefore) return;          // edited meanwhile: keep the edit (it saves by itself)
  if (cfg !== undefined) {
    readThisPage = true;
    setWizard({ standing: { ...DEFAULT_STANDING, ...(cfg || {}), hasPrefs } });
  } else if (!getState().wizard.standing) {
    setWizard({ standing: await readStanding() });
  }
}

// Every edit on this page saves to the shared database by itself, a moment after the last change.
let saveTimer = null;
let saving = Promise.resolve(true);
function saveStandingNow() {
  clearTimeout(saveTimer); saveTimer = null;
  const st = getState().wizard.standing;
  if (!st) return saving;
  const { hasPrefs: _h, ...toSave } = st;
  saving = saving.then(() => storePutJSON('standing/config.json', toSave)
    .then(() => { readThisPage = true; return true; }, () => false));
  return saving;
}
function scheduleStandingSave(onDone) {
  edits++;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveStandingNow().then(onDone); }, 700);
}
function flushStanding() { return saveTimer ? saveStandingNow() : saving; }

// Load the Drivers-page preferences and this week's requested days off into
// the build. Prefs are read every call (they change on another page); time off
// is re-read when the week changes, after a failed read, or with force. A
// failed read never blocks a build: it sets driverPrefsFailed / timeoffFailed
// (the review shows a warning) and the build runs with whatever did load.
let prefsLoading = null;
export function ensureDriverPrefs({ force = false } = {}) {
  if (prefsLoading) return prefsLoading.then(() => ensureDriverPrefs({ force }));
  prefsLoading = (async () => {
    // the reads are shared with the cloud builder (lib/week-inputs.js readLiveInputs)
    setWizard(await readLiveInputs(getState().wizard, { force }));
  })().finally(() => { prefsLoading = null; });
  return prefsLoading;
}

export function Step7Standing() {
  const avail = useStore((s) => s.wizard.availability);
  const standing = useStore((s) => s.wizard.standing);
  const history = useStore((s) => s.wizard.trainerHistory);
  const weekISO = useStore((s) => s.wizard.week.startISO);
  // The weekly roster; with no availability loaded yet, the current active roster, so new hires
  // can still be picked.
  const [activeNames, setActiveNames] = useState([]);
  const weekRoster = avail?.rosterNames || [];
  const roster = weekRoster.length ? weekRoster : activeNames;
  const [hasPrefs, setHasPrefs] = useState(false);
  const [saveState, setSaveState] = useState('');   // '' | 'saving' | 'saved' | 'failed'

  useEffect(() => {
    if (weekRoster.length) return;
    loadDriverRoster({ active: true }).then((all) => {
      const act = all.some((r) => 'active' in r) ? all.filter((r) => r.active) : all;
      setActiveNames(act.map((r) => r.name).filter(Boolean));
    }).catch(() => { /* picker stays empty; saved names still show */ });
  }, [weekRoster.length]);

  useEffect(() => {
    (async () => {
      await ensureStanding({ force: true });
      setHasPrefs(!!getState().wizard.standing?.hasPrefs);
      try { const p = await storeGet('standing/prefs.csv'); setHasPrefs(!!p); } catch { setHasPrefs(false); }
      try {
        const h = await loadTrainingHistory();
        if (h && typeof h === 'object') setWizard({ trainerHistory: h });
      } catch { /* rotation falls back to the marked order */ }
    })();
  }, []);

  if (!standing) return html`<div class="card"><p>Loading standing settings…</p></div>`;

  const set = (patch) => {
    setWizard((w) => ({ standing: { ...w.standing, ...patch } }));
    setSaveState('saving');
    scheduleStandingSave((ok) => setSaveState(ok ? 'saved' : 'failed'));
  };
  // roster + any standing names not on this week's roster, for the dropdowns.
  const nameOptions = [...new Set([...roster, ...standing.exclude, ...standing.bench,
    ...Object.keys(standing.dispatch), ...standing.trainers])].sort();

  const save = async () => {
    setSaveState('saving');
    const ok = await saveStandingNow();
    setSaveState(ok ? 'saved' : 'failed');
    if (!ok) toast('Could not save settings', 'err');
    return ok;
  };

  const dispatchRows = Object.entries(standing.dispatch);
  const trainers = standing.trainers || [];
  // Rotation line for this week's roster (who the engine tries first).
  const lineup = trainerRotation(trainers.filter((t) => roster.includes(t) || resolveFuzzy(t, roster).length === 1), history, weekISO);
  const setPair = (i, patch) => {
    const t = standing.trainingPairs.slice(); t[i] = { ...t[i], ...patch }; set({ trainingPairs: t });
  };

  return html`
    <div class="card">
      <h2>Trainers & settings</h2>
      <p class="hint">These are shared: every computer that builds the schedule uses the same ones. Changes save by themselves.</p>

      <h3>Excluded (removed from the sheet)</h3>
      <p class="hint">Dispatch / management names that should not appear on the schedule at all.</p>
      <${NameChips} names=${standing.exclude} roster=${nameOptions}
        onChange=${(v) => set({ exclude: v })} placeholder="+ exclude a name" />

      <h3>Benched (kept on the sheet, 0 shifts)</h3>
      <${NameChips} names=${standing.bench} roster=${roster}
        onChange=${(v) => set({ bench: v })} placeholder="+ bench a driver" />

      <h3>Dispatch duty (counts as worked, no route)</h3>
      ${dispatchRows.map(([nm, days]) => html`
        <div class="card" style="margin:8px 0; padding:10px 12px">
          <div class="row" style="justify-content:space-between">
            <b>${nm}</b>
            <button class="ghost small" onClick=${() => { const d = { ...standing.dispatch }; delete d[nm]; set({ dispatch: d }); }}>remove</button>
          </div>
          <${DayPicker} days=${days} onChange=${(v) => set({ dispatch: { ...standing.dispatch, [nm]: v } })} />
        </div>`)}
      <select value="" onChange=${(e) => { if (e.target.value) set({ dispatch: { ...standing.dispatch, [e.target.value]: ['Fri', 'Sat'] } }); }}>
        <option value="">+ add a dispatch driver</option>
        ${roster.filter((r) => !(r in standing.dispatch)).map((r) => html`<option value=${r}>${r}</option>`)}
      </select>

      <h3>Trainers</h3>
      <p class="hint">Mark who can train new hires. A training pair set to <b>Auto</b> picks from this list,
        taking turns so the same person isn't always riding along.</p>
      <${NameChips} names=${trainers} roster=${nameOptions}
        onChange=${(v) => set({ trainers: v })} placeholder="+ mark a trainer" />
      ${lineup.length ? html`<p class="muted" style="margin-top:6px">${'Next up: '}${lineup.map((x, i) => html`${i ? ', ' : ''}<b>${x.name}</b>${x.lastWeek
          ? html` <span class="muted">(last trained wk of ${x.lastWeek})</span>` : ' (not yet)'}`)}</p>` : ''}
      ${trainers.length && !lineup.length ? html`<${Banner} kind="warn">None of the marked trainers are on this
        week's roster, so Auto pairs can't be filled.<//>` : ''}

      <h3>Training pairs (this week)</h3>
      <p class="hint">A brand-new hire gets one training day: they drive with the trainer riding along.
        After that they're scheduled like a regular driver. Leave the trainer on <b>Auto</b> to let the
        system pick the next trainer in the rotation who can work that day.</p>
      ${standing.trainingPairs.map((p, i) => html`
        <div class="row" style="margin:6px 0">
          <select value=${p.trainer} onChange=${(e) => setPair(i, { trainer: e.target.value })}>
            <option value=${AUTO_TRAINER}>Auto — rotate trainers</option>
            <option value="">trainer…</option>
            ${trainers.length ? html`<optgroup label="Trainers">
              ${trainers.map((r) => html`<option value=${r}>${r}</option>`)}</optgroup>` : ''}
            <optgroup label="Everyone else">
              ${nameOptions.filter((r) => !trainers.includes(r)).map((r) => html`<option value=${r}>${r}</option>`)}
            </optgroup>
          </select>
          <span class="muted">trains</span>
          <select value=${p.trainee} onChange=${(e) => setPair(i, { trainee: e.target.value })}>
            <option value="">trainee…</option>
            ${roster.map((r) => html`<option value=${r}>${r}</option>`)}
          </select>
          <button class="ghost small" onClick=${() => set({ trainingPairs: standing.trainingPairs.filter((_, j) => j !== i) })}>remove</button>
        </div>`)}
      <button class="small" onClick=${() => set({ trainingPairs: [...standing.trainingPairs, { trainer: AUTO_TRAINER, trainee: '' }] })}>+ add a training pair</button>

      ${!hasPrefs ? html`<${Banner} kind="info">No Driver-Preferences.csv is saved yet. You can upload one in
        <b>Settings</b> to add week-to-week "usual day" stickiness. It's optional.<//>` : ''}

      <div class="row" style="margin-top:14px">
        <button onClick=${save}>Save standing settings</button>
        <span class="hint" style="margin-left:10px">${saveState === 'saving' ? 'Saving…'
          : saveState === 'saved' ? 'Saved for everyone ✓'
          : saveState === 'failed' ? html`<b style="color:var(--red, #c0392b)">Not saved — check the connection and press Save</b>` : ''}</span>
      </div>

      <${StepNav} onNext=${() => { save(); setWizard({ standing: { ...standing, hasPrefs } }); goStep(4); }} />
    </div>`;
}
