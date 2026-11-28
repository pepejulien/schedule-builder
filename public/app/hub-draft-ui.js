// hub-draft-ui.js — saving the built week to the Hub and opening a saved one (2026-11-28).
// Every build and hand edit (saveEngine) also saves the week to Firestore schedule_drafts/{week} (lib/hub-draft.js),
// so it opens on any device, and a draft the Compass agent built in the cloud opens here like one built on this page.
// The bar above the page says when the Hub has a newer draft of the week than this browser: Open it / Keep mine.
// Publishing is unchanged: only the Build page's Publish button, by a person.
// An agent tab (?agent=hq) saves too, marked with AGENT_DRAFT_NOTE, but never forced: no Keep mine there, and
// api.js refuses a save over a draft the tab didn't save or open — the bar then says so (no toast per edit).
import { html } from './preact-setup.js';
import { useEffect, useState } from 'preact/hooks';
import { getState, setState, setWizard, useStore, hydrateWizard, toast } from './store.js';
import { canDrafts, watchDraft, draftData, saveDraftHub, whoAmI } from './api.js';
import { agentTab, AGENT_DRAFT_NOTE } from './agent-tab.js';
import { packWizard, unpackWizard, draftSummary, savedLine } from './lib/hub-draft.js';
import { restoreEngine } from './steps/build-editor.js';

let timer = null;
let saving = null;

// Save the current build to the Hub (debounced). force = replace whatever is there (Keep mine).
export function saveToHub({ force = false, now = false } = {}) {
  if (!canDrafts() || (force && agentTab())) return;
  const w = getState().wizard;
  if (!w || !w.build || w.build.status !== 'done' || !w.build.engine || !w.week || !w.week.startISO) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    saving = (saving || Promise.resolve()).then(() => doSave(force)).catch(() => {});
  }, now ? 0 : 1500);
}

async function doSave(force) {
  const w = getState().wizard;
  if (!w.build || w.build.status !== 'done' || !w.build.engine) return;
  const week = w.week.startISO;
  const hd = w.hubDraft && w.hubDraft.week === week ? w.hubDraft : null;
  const { wizard, engine } = packWizard(w);
  const expectRev = force ? (getState().hubConflict && getState().hubConflict.rev) ?? null : hd ? hd.rev : 0;
  try {
    const rev = await saveDraftHub(week, { expectRev, label: w.week.label, num: w.week.num,
      summary: draftSummary(w), note: agentTab() ? AGENT_DRAFT_NOTE : '', wizard, engine });
    setWizard({ hubDraft: { week, rev, by: whoAmI() || '', source: 'page', at: new Date().toISOString() } });
    if (getState().hubConflict) setState({ hubConflict: null });
  } catch (e) {
    if (e && e.code === 'conflict') setState({ hubConflict: { week, by: e.by || '' } });
    else if (e && e.code === 'agent-tab') setState({ hubConflict: { week, by: (hd && hd.by) || '' } });
    else toast("Couldn't save this draft to the Hub — it's still saved in this browser.", 'warn');
  }
}

// Open the Hub's draft of a week here (replaces this browser's draft of the wizard).
export async function openHubDraft(week) {
  const d = await draftData(week);
  if (!d) { toast('That draft is gone from the Hub.', 'warn'); return false; }
  const w = unpackWizard(d.wizard, d.engine);
  w.hubDraft = { week, rev: d.meta.rev, by: d.meta.by, source: d.meta.source, at: d.meta.at };
  hydrateWizard({ ...w, step: 4 });
  setState({ route: 'wizard', hubConflict: null });
  setWizard({ hubDraft: w.hubDraft });           // also saves it to this browser's draft
  await restoreEngine();                         // the engine picks the week up where the draft left it
  toast(`Opened the draft saved by ${savedLine(d.meta)}`);
  return true;
}

// The bar: a newer draft of this week is in the Hub than the one in this browser.
export function HubDraftBar() {
  const week = useStore((s) => s.wizard.week && s.wizard.week.startISO);
  const hd = useStore((s) => s.wizard.hubDraft);
  const built = useStore((s) => s.wizard.build && s.wizard.build.status === 'done');
  const conflict = useStore((s) => s.hubConflict);
  const [meta, setMeta] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => (canDrafts() && week ? watchDraft(week, setMeta) : undefined), [week]);
  if (!canDrafts() || !meta || meta.week !== week) return '';
  const mine = hd && hd.week === week && hd.rev === meta.rev;
  if (mine && !conflict) return '';
  const open = async () => { setBusy(true); try { await openHubDraft(week); } finally { setBusy(false); } };
  const keep = () => { setState({ hubConflict: { week, rev: meta.rev, by: meta.by } }); saveToHub({ force: true, now: true }); };
  const s = meta.summary || {};
  const fill = s.routes ? ` — ${s.routes_filled}/${s.routes} routes, ${s.backups_filled}/${s.backups} backups` : '';
  const agent = agentTab();
  if (agent && conflict) {
    return html`<div class="card hubdraft" role="status">
      <div>The Hub already has a draft of this week saved by ${savedLine(meta) || conflict.by || 'someone'}. An agent tab can't replace it.</div>
    </div>`;
  }
  return html`<div class="card hubdraft" role="status">
    <div><b>${meta.label || 'This week'}</b> has a ${built ? 'newer ' : ''}draft saved in the Hub by ${savedLine(meta)}${fill}.
      ${meta.note ? html`<div class="hint">${meta.note}</div>` : ''}
      ${built ? html`<div class="hint">Opening it replaces the build in this browser${hd ? '' : ' (not saved to the Hub)'}.</div>` : ''}</div>
    <div class="row">
      <button class="accent" disabled=${busy} onClick=${open}>${busy ? 'Opening…' : 'Open it'}</button>
      ${built && !agent ? html`<button class="ghost" disabled=${busy} onClick=${keep}>Keep mine</button>` : ''}
    </div>
  </div>`;
}
