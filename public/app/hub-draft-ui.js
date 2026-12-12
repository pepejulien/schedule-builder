// hub-draft-ui.js — saving the built week to the Hub and opening a saved one (2026-11-28).
// Every build and hand edit (saveEngine) also saves the week to Firestore schedule_drafts/{week} (lib/hub-draft.js),
// so it opens on any device, and a draft the Compass agent built in the cloud opens here like one built on this page.
// The bar above the page says when the Hub has a newer draft of the week than this browser: Open it / Keep mine.
// Publishing is unchanged: only the Build page's Publish button, by a person.
// An agent tab (?agent=hq) saves too, marked with AGENT_DRAFT_NOTE, but never forced: no Keep mine there, and
// api.js refuses a save over a draft the tab didn't save or open — the bar then says so (no toast per edit).
// Weeks and earlier attempts (2026-12-11, #2861): a full build saves with build: true, so the Hub keeps the draft it
// replaces as an earlier attempt. The Build tab's DraftWeeks card switches between every week with a draft and lists
// the open week's attempts; an opened attempt is marked "Earlier attempt (not the current draft)" (hubDraft.attempt).
// Hand edits to it only mark it changed: "Save as the current draft" / "Use this one" restore it first
// (restoreScheduleDraftVersion, which keeps the current draft as an attempt), then save the edits as a normal save.
import { html } from './preact-setup.js';
import { useEffect, useState } from 'preact/hooks';
import { getState, setState, setWizard, useStore, hydrateWizard, toast } from './store.js';
import { canDrafts, watchDraft, draftData, saveDraftHub, whoAmI, listDrafts, canAttempts, listDraftVersions,
  draftVersion, restoreDraftVersion } from './api.js';
import { agentTab, AGENT_DRAFT_NOTE } from './agent-tab.js';
import { packWizard, unpackWizard, draftSummary, savedLine } from './lib/hub-draft.js';
import { draftWeekRows, weekNeighbors, attemptRows, weekDates, fillLine, unsavedWork, WHY } from './lib/draft-weeks.js';
import { restoreEngine } from './steps/build-editor.js';
import { Spinner } from './ui.js';

let timer = null;
let saving = null;
let inFlight = 0;
let pendingBuild = false;       // a full build waits in the debounce: its save keeps the replaced draft as an attempt

// Save the current build to the Hub (debounced). force = replace whatever is there (Keep mine).
// build = a fresh full build (never a hand edit).
export function saveToHub({ force = false, now = false, build = false } = {}) {
  if (!canDrafts() || (force && agentTab())) return;
  const w = getState().wizard;
  if (!w || !w.build || w.build.status !== 'done' || !w.build.engine || !w.week || !w.week.startISO) return;
  if (build) pendingBuild = true;
  // an earlier attempt open here: a hand edit only marks it changed (it reaches the Hub through saveAttempt)
  const hd = w.hubDraft && w.hubDraft.week === w.week.startISO ? w.hubDraft : null;
  if (!pendingBuild && !force && hd && hd.attempt) {
    if (!hd.attempt.edited) setWizard({ hubDraft: { ...hd, attempt: { ...hd.attempt, edited: true } } });
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    const b = pendingBuild;
    pendingBuild = false;
    inFlight += 1;
    saving = (saving || Promise.resolve()).then(() => doSave(force, b)).catch(() => {}).finally(() => { inFlight -= 1; });
  }, now ? 0 : 1500);
}
// a save waiting in the debounce or still on its way
export const hubSavePending = () => !!timer || inFlight > 0;

async function doSave(force, build) {
  const w = getState().wizard;
  if (!w.build || w.build.status !== 'done' || !w.build.engine) return;
  const week = w.week.startISO;
  const hd = w.hubDraft && w.hubDraft.week === week ? w.hubDraft : null;
  const conflict = getState().hubConflict;
  build = build || !!(force && conflict && conflict.build);   // Keep mine after a build: still a build
  const { wizard, engine } = packWizard(w);
  // an open earlier attempt is replaced by a new build over the CURRENT draft
  const expectRev = force ? (conflict && conflict.rev) ?? null : hd ? (hd.attempt ? hd.currentRev ?? null : hd.rev) : 0;
  try {
    const rev = await saveDraftHub(week, { expectRev, label: w.week.label, num: w.week.num,
      summary: draftSummary(w), note: agentTab() ? AGENT_DRAFT_NOTE : '', wizard, engine, ...(build ? { build: true } : {}) });
    setWizard({ hubDraft: { week, rev, by: whoAmI() || '', source: 'page', at: new Date().toISOString() } });
    if (getState().hubConflict) setState({ hubConflict: null });
    tick();
  } catch (e) {
    if (e && e.code === 'conflict') setState({ hubConflict: { week, by: e.by || '', build } });
    else if (e && e.code === 'agent-tab') setState({ hubConflict: { week, by: (hd && hd.by) || '' } });
    else toast("Couldn't save this draft to the Hub — it's still saved in this browser.", 'warn');
  }
}

// the Build tab's lists read the Hub again
const tick = () => setState({ draftsTick: (getState().draftsTick || 0) + 1 });

// a draft or an attempt from the Hub -> the Build view (replaces this browser's draft of the wizard)
async function loadIntoBuild(d, hubDraft) {
  const w = unpackWizard(d.wizard, d.engine);
  w.hubDraft = hubDraft;
  hydrateWizard({ ...w, step: 4 });
  setState({ route: 'wizard', hubConflict: null });
  setWizard({ hubDraft });                       // also saves it to this browser's draft
  await restoreEngine();                         // the engine picks the week up where the draft left it
}

// Open the Hub's draft of a week here (replaces this browser's draft of the wizard).
export async function openHubDraft(week) {
  const d = await draftData(week);
  if (!d) { toast('That draft is gone from the Hub.', 'warn'); return false; }
  await loadIntoBuild(d, { week, rev: d.meta.rev, by: d.meta.by, source: d.meta.source, at: d.meta.at });
  toast(`Opened the draft saved by ${savedLine(d.meta)}`);
  return true;
}

// Open one earlier attempt of a week to look at it. currentRev = the current draft's rev (Use this one checks it).
export async function openHubAttempt(week, id, currentRev) {
  const d = await draftVersion(week, id);
  if (!d || !d.wizard) { toast('That earlier attempt is gone from the Hub.', 'warn'); return false; }
  const m = d.meta || {};
  await loadIntoBuild(d, { week, rev: m.rev, by: m.by, source: m.source, at: m.at, currentRev: currentRev ?? null,
    attempt: { id, rev: m.rev, by: m.by || '', source: m.source || '', at: m.at || null, note: m.note || '', why: m.why || '',
      edited: false } });
  toast(`Opened an earlier attempt (${savedLine(m)}) — not the current draft`);
  return true;
}

// what leaving the open build would lose, asked first. true = go ahead.
export function okToLeave(what) {
  const st = getState();
  const lose = unsavedWork(st.wizard, { pending: hubSavePending(), conflict: st.hubConflict, hubOn: canDrafts() });
  return !lose || window.confirm(`${lose}\n\n${what} replaces it in this browser. Go ahead?`);
}

// a rev clash: someone saved the week in between. Nothing changed; the lists read the Hub again.
async function clash(week, e) {
  const fresh = await draftData(week).catch(() => null);
  const hd = getState().wizard.hubDraft;
  if (fresh && hd && hd.week === week && hd.attempt) setWizard({ hubDraft: { ...hd, currentRev: fresh.meta.rev } });
  tick();
  toast(`${(e && e.by) || 'Someone'} saved this week in between, so nothing changed. The lists are up to date now — look again.`, 'warn');
}

// "Use this one": the attempt becomes the current draft (the current one is kept as an attempt first). When it's
// the attempt open here with hand edits, the edits then save as a normal save. Never publishes.
export async function useAttempt(week, id, currentRev) {
  const st = getState();
  const hd = st.wizard.hubDraft && st.wizard.hubDraft.week === week ? st.wizard.hubDraft : null;
  const here = !!(hd && hd.attempt && hd.attempt.id === id);
  const edited = here && hd.attempt.edited;
  if (!here && !okToLeave('Opening the current draft')) return false;
  if (!window.confirm('Make this earlier attempt the current draft of the week?\n\nThe current draft is kept as an earlier '
    + 'attempt, so nothing is lost. Nothing is published.' + (edited ? '\n\nYour changes to it are saved too.' : ''))) return false;
  let rev;
  try {
    rev = await restoreDraftVersion(week, id, { expectRev: here ? hd.currentRev ?? currentRev : currentRev });
  } catch (e) {
    if (e && e.code === 'conflict') await clash(week, e);
    else toast((e && e.message) || "Couldn't make it the current draft.", 'err');
    return false;
  }
  if (!here) {
    await openHubDraft(week);
  } else {
    setWizard({ hubDraft: { week, rev, by: whoAmI() || '', source: 'page', at: new Date().toISOString() } });
    if (edited) {                                // his edits, on top of it: a normal save (no attempt)
      inFlight += 1;
      try { await (saving || Promise.resolve()).catch(() => {}); await doSave(false, false); } finally { inFlight -= 1; }
    }
  }
  const now = getState().wizard.hubDraft;
  tick();
  toast(`Done — that attempt is the current draft now (version ${(now && now.week === week && now.rev) || rev}).`);
  return true;
}

// The bar: a newer draft of this week is in the Hub than the one in this browser — or this is an earlier attempt.
export function HubDraftBar() {
  const week = useStore((s) => s.wizard.week && s.wizard.week.startISO);
  const hd = useStore((s) => s.wizard.hubDraft);
  const built = useStore((s) => s.wizard.build && s.wizard.build.status === 'done');
  const conflict = useStore((s) => s.hubConflict);
  const [meta, setMeta] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => (canDrafts() && week ? watchDraft(week, setMeta) : undefined), [week]);
  if (!canDrafts()) return '';
  if (!conflict && hd && hd.week === week && hd.attempt) return html`<${AttemptBar} hd=${hd} meta=${meta && meta.week === week ? meta : null}/>`;
  if (!meta || meta.week !== week) return '';
  const mine = hd && hd.week === week && hd.rev === meta.rev;
  if (mine && !conflict) return '';
  const open = async () => { setBusy(true); try { await openHubDraft(week); } finally { setBusy(false); } };
  const keep = () => { setState({ hubConflict: { ...(conflict || {}), week, rev: meta.rev, by: meta.by } }); saveToHub({ force: true, now: true }); };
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

// An earlier attempt is open: say so plainly, on every page of the wizard.
function AttemptBar({ hd, meta }) {
  const [busy, setBusy] = useState(false);
  const a = hd.attempt;
  const cur = meta ? meta.rev : hd.currentRev;
  const back = async () => {
    if (!okToLeave('Opening the current draft')) return;
    setBusy(true); try { await openHubDraft(hd.week); } finally { setBusy(false); }
  };
  const use = async () => { setBusy(true); try { await useAttempt(hd.week, a.id, cur); } finally { setBusy(false); } };
  return html`<div class="card hubdraft attempt" role="status" data-spark="draft-attempt">
    <div><b>Earlier attempt (not the current draft)</b> — built by ${savedLine(a)}.
      ${a.note ? html`<div class="hint">Note: ${a.note}</div>` : ''}
      ${WHY[a.why] ? html`<div class="hint">${WHY[a.why]}.</div>` : ''}
      ${meta ? html`<div class="hint">The current draft is by ${savedLine(meta)}${fillLine(meta.summary) ? ' — ' + fillLine(meta.summary) : ''}.</div>` : ''}
      ${a.edited ? html`<div class="hint"><b>You changed this attempt.</b> The changes are only in this browser until you save them —
        saving makes it the current draft (the current one is kept as an attempt).</div>` : ''}</div>
    <div class="row">
      ${agentTab() ? '' : html`<button class="accent" disabled=${busy} onClick=${use}>${busy ? 'Working…' : a.edited ? 'Save as the current draft' : 'Use this one'}</button>`}
      <button class="ghost" disabled=${busy} onClick=${back}>Back to the current draft</button>
    </div>
  </div>`;
}

// The Build tab: every week with a draft in the Hub (‹ › and a list), and the open week's earlier attempts.
export function DraftWeeks() {
  const week = useStore((s) => s.wizard.week && s.wizard.week.startISO);
  const hd = useStore((s) => s.wizard.hubDraft);
  const tickN = useStore((s) => s.draftsTick || 0);
  const [drafts, setDrafts] = useState(null);
  const [meta, setMeta] = useState(null);
  const [versions, setVersions] = useState(null);
  const [showWeeks, setShowWeeks] = useState(false);
  const [showAtt, setShowAtt] = useState(false);
  const [busy, setBusy] = useState('');
  const on = canDrafts();
  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    listDrafts().then((d) => { if (alive) setDrafts(d || []); }).catch(() => { if (alive) setDrafts([]); });
    return () => { alive = false; };
  }, [tickN, meta && meta.rev, meta && meta.week]);
  useEffect(() => (on && week ? watchDraft(week, setMeta) : undefined), [week]);
  const curRev = meta && meta.week === week ? meta.rev : null;
  useEffect(() => {
    if (!on || !week || !canAttempts()) { setVersions(null); return undefined; }
    let alive = true;
    listDraftVersions(week).then((v) => { if (alive) setVersions(v || []); }).catch(() => { if (alive) setVersions([]); });
    return () => { alive = false; };
  }, [week, curRev, tickN]);
  if (!on) return '';

  const rows = draftWeekRows(drafts || [], week);
  const nb = weekNeighbors(drafts || [], week);
  const atts = attemptRows(versions || []);
  const openAtt = hd && hd.week === week && hd.attempt ? hd.attempt.id : null;
  const rowOf = (w) => rows.find((r) => r.week === w);
  const cur = meta && meta.week === week ? meta : null;
  const go = async (w, key) => {
    if (busy) return;
    if (w === week && !openAtt && hd && hd.week === week && cur && hd.rev === cur.rev) { setShowWeeks(false); return; }
    if (!okToLeave(`Opening ${rowOf(w) ? rowOf(w).title : 'that week'}`)) return;
    setBusy(key); try { if (await openHubDraft(w)) setShowWeeks(false); } finally { setBusy(''); }
  };
  const look = async (id) => {
    if (busy || id === openAtt || !okToLeave('Opening an earlier attempt')) return;
    setBusy('a' + id); try { await openHubAttempt(week, id, curRev); } finally { setBusy(''); }
  };
  const use = async (id) => {
    if (busy) return;
    setBusy('u' + id); try { await useAttempt(week, id, curRev); } finally { setBusy(''); }
  };
  const arrow = (w, dir) => {
    const r = w && rowOf(w);
    return html`<button class="drw-arrow" disabled=${!w || !!busy} onClick=${() => go(w, dir)}
      aria-label=${dir === 'prev' ? 'Earlier week' : 'Later week'}>
      ${dir === 'prev' ? '‹' : ''}${busy === dir ? html`<${Spinner}/>` : html`<span>${r ? r.title : dir === 'prev' ? 'Earlier' : 'Later'}</span>`}${dir === 'next' ? '›' : ''}</button>`;
  };
  const viewing = openAtt ? 'an earlier attempt (not the current draft)'
    : cur && hd && hd.week === week && hd.rev === cur.rev ? 'the current draft'
    : cur ? "this browser's copy" : 'not saved in the Hub yet';

  return html`<div class="card drw" data-spark="draft-weeks">
    <div class="drw-nav">
      ${arrow(nb.prev, 'prev')}
      <div class="drw-now">
        <b>${rowOf(week) ? rowOf(week).title : week ? 'This week' : 'No week picked'}</b>
        <span class="muted">${weekDates(week)}</span>
        <span class=${'drw-tag' + (openAtt ? ' old' : '')}>Showing ${viewing}</span>
      </div>
      ${arrow(nb.next, 'next')}
    </div>
    <div class="drw-btns">
      <button class="drw-toggle" onClick=${() => setShowWeeks(!showWeeks)} aria-expanded=${showWeeks}>
        ${showWeeks ? '▾' : '▸'} Weeks with a draft ${drafts ? `(${rows.length})` : ''}</button>
      ${canAttempts() ? html`<button class="drw-toggle" onClick=${() => setShowAtt(!showAtt)} aria-expanded=${showAtt}>
        ${showAtt ? '▾' : '▸'} Earlier attempts of this week ${versions ? `(${atts.length})` : ''}</button>` : ''}
    </div>
    ${showWeeks ? html`<div class="drw-list">
      <div class="drw-h">Weeks with a draft in the Hub — tap one to open it</div>
      ${drafts == null ? html`<p class="muted"><${Spinner}/> Reading the Hub…</p>`
        : !rows.length ? html`<p class="muted">No week has a draft in the Hub yet.</p>`
        : rows.map((r) => html`<button class=${'drw-row' + (r.on ? ' on' : '')} disabled=${!!busy} onClick=${() => go(r.week, 'w' + r.week)}>
          <span class="drw-main"><b>${r.title}</b> <span class="muted">${r.dates}</span>${r.on ? html` <span class="drw-tag">open</span>` : ''}</span>
          <span class="drw-sub">${r.who}${r.fill ? ' · ' + r.fill : ''}</span>
          ${busy === 'w' + r.week ? html`<span class="drw-sub"><${Spinner}/> Opening…</span>` : ''}
        </button>`)}
    </div>` : ''}
    ${showAtt ? html`<div class="drw-list">
      <div class="drw-h">${rowOf(week) ? rowOf(week).title : 'This week'}: the current draft and its earlier attempts</div>
      ${cur ? html`<div class="drw-row cur"><span class="drw-main"><b>Current draft</b> <span class="muted">version ${cur.rev}</span></span>
        <span class="drw-sub">${savedLine(cur)}${fillLine(cur.summary) ? ' · ' + fillLine(cur.summary) : ''}</span>
        ${cur.note ? html`<span class="drw-sub">${cur.note}</span>` : ''}</div>` : ''}
      ${versions == null ? html`<p class="muted"><${Spinner}/> Reading the Hub…</p>`
        : !atts.length ? html`<p class="muted">No earlier attempts of this week. A new full build keeps the one it replaces here.</p>`
        : atts.map((a) => html`<div class=${'drw-att' + (a.id === openAtt ? ' on' : '')}>
          <span class="drw-main"><b>${a.who}</b>${a.id === openAtt ? html` <span class="drw-tag old">open now</span>` : ''}</span>
          ${a.fill ? html`<span class="drw-sub">${a.fill}</span>` : ''}
          ${a.note ? html`<span class="drw-sub">${a.note}</span>` : ''}
          ${a.why ? html`<span class="drw-sub muted">${a.why}${a.replacedBy ? ` — ${a.replacedBy}` : ''}</span>` : ''}
          <span class="drw-acts">
            <button disabled=${!!busy || a.id === openAtt} onClick=${() => look(a.id)}>${busy === 'a' + a.id ? 'Opening…' : 'Look at it'}</button>
            ${agentTab() || !cur ? '' : html`<button class="accent" disabled=${!!busy} onClick=${() => use(a.id)}>${busy === 'u' + a.id ? 'Working…' : 'Use this one'}</button>`}
          </span>
        </div>`)}
    </div>` : ''}
  </div>`;
}
