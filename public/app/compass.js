// compass.js — 🧭 Compass, the Hub's dispatch & scheduling agent, in the Schedule Builder (2026-11-28).
//
// The chat panel itself is the Hub's shared agent chat (/agent-chat/agent-chat.js + .css, ported from Wrench's: one stream,
// plan, chats, ⚙, reply, new topic, files, questions, quick replies, cards, stop, side chats, search, dictation,
// alerts). This file only describes Compass to it and does Compass's cards with the page's OWN functions:
//   open-draft — opens the week's Hub draft on the Build page (hub-draft-ui.js openHubDraft); the person then reviews
//                and presses Publish themselves. Compass never publishes.
//   day-off    — saves one day off exactly like Driver preferences' "Add day off" (api.js saveTimeoff), only for a
//                week that isn't published, under the person's own sign-in.
//   live-change — (2026-11-30, card #3587) a change to a PUBLISHED week Compass proposed (payload.proposal = the Hub's
//                schedule_live_proposals id): drawn from the proposal doc; Apply re-checks it on the current board and
//                makes it with the Live board's own edit + save (the proposal turns applied in that same save). Compass
//                never changes the Live board itself.
//                A batch card (2026-12-12, idea #jw6q0pWLxfDgaegLQGUl, kind 'batch'): several changes, one row each with
//                a tick box; ONE Apply makes the ticked rows in order, each with the single card's own edit + save (its
//                own log line and undo); a row whose cells changed meanwhile is skipped (live/proposal-model.js
//                batchDecide), then JAJB.finishScheduleBatch closes the card with the skipped / unticked rows.
//   route-fix  — (2026-12-10, idea #ODP9PqRuK3Trm6ueT9LN) a fix to a Route Tracker day Compass proposed (payload.proposal
//                = the Hub's rt_proposals id): drawn from the doc (live/rtfix-model.js); Approve opens Route Tracker
//                (/routes/?rtfix=<id>), which re-reads the day and saves it; Reject marks it declined. The card turns
//                done once the doc leaves pending, wherever it was decided.
// Every question (ask, side chat, question form, plan) carries `screen`: what the person has on screen (lib/screen.js).
// Firebase only (window.JAJB with agentCall). Shown to the owner, or logins with the Schedule Builder + apps.compass.
import { getState, setState, toast } from './store.js';
import { canDrafts, saveTimeoff, liveWeeks, canLive, liveWeek, liveCameIn } from './api.js';
import { openHubDraft } from './hub-draft-ui.js';
import { agentTab } from './agent-tab.js';
import { editRequest } from './solver-client.js';
import { loadEngine, saveWeek, logLines } from './live/live-model.js';
import { propSentence, propSides, propPlan, propRules, dayLabel, isBatch, batchTotal, batchItem, batchDecide, BATCH_STALE }
  from './live/proposal-model.js';
import { rtFixRows, rtFixDecided, rtFixUrl } from './live/rtfix-model.js';
import { loadDriverIds } from './lib/driver-identity.js';
import { readScreen } from './lib/screen.js';

// what's on screen right now (lib/screen.js): the page, week, day, driver, filters, an open pop-up, and its text
export const screenOf = () => readScreen(document, getState());

// ---- live-change cards ----
// The engine slot an Apply works in: its own, so the week open on the Live board is never swapped under it.
const SLOT = 'live_compass';
const LOG_KIND = { apply: 'edit', set_role: 'edit', apply_add: 'extra' };   // as the Live board logs them
const STALE = 'The board changed since this was proposed. Ask Compass again.';
const PROPS = new Map();      // proposal id -> {doc: undefined (loading) | null (gone) | {…}, un}
const applying = new Set();   // ids whose Apply is running
const UNTICKED = new Map(); // batch proposal id -> Set of the rows (0-based) the person unticked
const propId = (c) => String((c.payload || {}).proposal || '');
const canProps = () => !!(window.JAJB && typeof window.JAJB.watchScheduleProposal === 'function');
const canBatch = () => !!(window.JAJB && typeof window.JAJB.finishScheduleBatch === 'function');
// a batch row already decided: {status: applied|stale|left out, why?} | null
const rowResult = (p, i) => ((p && p.results) || {})[i] || null;
const rowsApplied = (p) => p.items.filter((x, i) => (rowResult(p, i) || {}).status === 'applied').length;

// the proposal doc, watched once per id; a change redraws that card's box (and its buttons)
function propOf(c) {
  const id = propId(c);
  if (!id || !canProps()) return null;
  let e = PROPS.get(id);
  if (!e) {
    e = { doc: undefined, un: null };
    PROPS.set(id, e);
    e.un = window.JAJB.watchScheduleProposal(id, (d) => { e.doc = d; redrawProp(id); });
  }
  return e.doc;
}
function setProp(p) { const e = PROPS.get(p.id); if (e) { e.doc = p; redrawProp(p.id); } }

// why the card can't be applied (shown instead of the buttons), or ''
function propNote(c) {
  if (!canLive() || !canProps()) return canLive() ? 'This page is older than that card — reload it.'
    : 'Only people who can edit the Live board can apply this.';
  const p = propOf(c);
  if (p === null) return 'That proposed change is gone. Ask Compass again.';
  if (isBatch(p) && !canBatch() && p.status === 'pending') return 'This page is older than that card — reload it.';
  return decided(p);
}
// a decided proposal in words ('' while pending / loading)
function decided(p) {
  if (!p || p.status === 'pending') return '';
  if (p.status === 'declined') return `Declined${p.declinedBy ? ' by ' + p.declinedBy : ''}`;
  if (isBatch(p)) {
    const k = rowsApplied(p);
    return k ? `Applied ${k} of ${p.items.length}${p.appliedBy ? ' by ' + p.appliedBy : ''}` : 'Nothing applied — ask Compass again';
  }
  if (p.status === 'applied') return `Applied${p.appliedBy ? ' by ' + p.appliedBy : ''}`;
  return p.staleWhy || STALE;
}
const appliedMark = (p) => (isBatch(p) ? p.status !== 'declined' && rowsApplied(p) > 0 : p.status === 'applied');

// a batch card: the total, then one row per change — a tick box (or what became of it), day + wave, old → new, warnings
function batchBody(p) {
  const off = UNTICKED.get(p.id) || new Set(), open = p.status === 'pending';
  const rows = p.items.map((x, i) => {
    const it = batchItem(p, i), s = propSides(it), res = rowResult(p, i);
    const warns = (it.warnings || []).filter(Boolean);
    const said = !res ? '' : res.status === 'applied' ? '<span style="color:#079455;font-weight:600">✓ applied</span>'
      : res.status === 'stale' ? `<span style="color:#dc6803;font-weight:600">${esc(res.why || BATCH_STALE)}</span>`
        : '<span class="wr-muted">left out</span>';
    const tick = res || !open ? '' : `<input type="checkbox" data-batch-item="${i}" aria-label="Apply change ${i + 1}"
      style="flex:none;width:18px;height:18px;margin:2px 0 0"${off.has(i) ? '' : ' checked'}>`;
    return `<label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0;border:1px solid rgba(127,127,127,.35);border-radius:8px;padding:6px 8px${off.has(i) && !res ? ';opacity:.6' : ''}">
      ${tick}<div style="min-width:0;overflow-wrap:anywhere;flex:1">
        <div style="font-size:12px;opacity:.75">${i + 1}. ${esc(dayLabel(it))}${it.wave ? ' · ' + esc(it.wave) : ''}${said ? ' · ' + said : ''}</div>
        <div>${esc(s.old)} → <b>${esc(s.new)}</b></div>
        ${warns.length ? `<div style="color:#d92d20;font-size:13px">${warns.map((w) => `⚠ ${esc(w)}`).join('<br>')}</div>` : ''}
      </div></label>`;
  }).join('');
  return `<div class="wr-card-why"><b>${esc(batchTotal(p))}</b>${open ? ' · untick any you don\'t want' : ''}</div>${rows}`;
}

function propBody(p) {
  if (p === undefined) return '<div class="wr-card-why">Loading the change…</div>';
  if (!p) return '<div class="wr-card-why">This proposed change can\'t be read.</div>';
  if (isBatch(p)) return batchBody(p);
  const s = propSides(p), warns = (p.warnings || []).filter(Boolean);
  const box = (h, t) => `<div style="min-width:0;overflow-wrap:anywhere;border:1px solid rgba(127,127,127,.35);border-radius:8px;padding:6px 8px">
    <div style="font-size:11px;letter-spacing:.04em;text-transform:uppercase;opacity:.7">${h}</div><b>${esc(t)}</b></div>`;
  return `<div class="wr-card-why">${esc(propSentence(p))}</div>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;margin:6px 0">${box('Old', s.old)}${box('New', s.new)}</div>
    ${warns.length ? `<div style="color:#d92d20;font-size:13px">${warns.map((w) => `⚠ ${esc(w)}`).join('<br>')}</div>`
      : '<div class="wr-muted">No rule problems</div>'}`;
}

function redrawProp(id) {
  const p = (PROPS.get(id) || {}).doc;
  for (const el of document.querySelectorAll('[data-prop]')) {
    if (el.getAttribute('data-prop') !== id) continue;
    el.innerHTML = propBody(p);
    // a proposal decided somewhere else: its buttons give way to the note at once (the chat redraws it the same way)
    const btns = el.closest('.wr-card') && el.closest('.wr-card').querySelector('.wr-card-b');
    const note = btns ? propNote({ payload: { proposal: id } }) : '';
    if (btns && note) btns.outerHTML = `<div class="wr-muted">${esc(note)}</div>`;
  }
}

// Apply: the proposal as it stands, on the week as it stands — same rules and the same edit + save as the Live board.
async function applyLive(c, done) {
  const J = window.JAJB, id = propId(c);
  if (!canLive()) { toast('Only people who can edit the Live board can apply this.', 'err'); return; }
  if (!canProps() || !id) { toast('This page is older than that card — reload it.', 'err'); return; }
  if (applying.has(id)) return;
  applying.add(id);
  try {
    const p = await J.scheduleProposal(id);
    if (!p) { toast('That proposed change is gone. Ask Compass again.', 'err'); return; }
    setProp(p);
    if (p.status !== 'pending') { toast(propNote(c) || 'That change was already decided.', 'warn'); return; }
    if (isBatch(p)) { await applyBatch(p, id, done); return; }
    toast('Checking the change on the current board…');
    const r = await applyOne(p, id, null);
    if (r.stale) {
      try { await J.decideScheduleProposal(id, 'stale', r.stale); } catch { /* the toast still says it */ }
      toast(r.stale, 'warn');
      return;
    }
    if (!r.log) return;
    try { const x = await J.scheduleProposal(id); if (x) setProp(x); } catch { /* the watch brings it */ }
    toast('Applied — ' + r.log[r.log.length - 1].text);
    await done();
  } finally {
    applying.delete(id);
  }
}

// One change on the week as it stands, with the Live board's own rules, edit + save. p = a single proposal, or a
// batch row (batchItem) with item = its number: then its `was` is checked first and the save writes only that row.
// -> {log} saved | {stale: why} nothing done | {} stopped (a toast said why, or the person said no)
async function applyOne(p, id, item, label = '') {
  const J = window.JAJB;
  const d = await liveWeek(p.week);
  if (!d) { toast('That week is no longer on the Live board.', 'err'); return {}; }
  let summary = null;
  try { summary = JSON.parse(d.summary); } catch { /* the engine reads the week itself */ }
  const rep0 = await loadEngine(p.week, d.engine, SLOT, summary ? { summary } : {});
  if (item != null) {
    const board = {};
    for (const x of rep0.drivers || []) board[x.name] = { ...(x.cells || {}) };
    if (batchDecide({ items: [p] }, board).rows[0].status === 'stale') return { stale: BATCH_STALE };
  }
  // the drivers' other names (2026-12-02): Compass may name a driver as Route Tracker spells them
  const ids = await loadDriverIds().catch(() => null);
  const plan = propPlan(p, rep0, ids);
  if (plan.stale) return { stale: item != null ? BATCH_STALE : plan.stale };
  // the rules for whoever takes the shift, on this board (Route Tracker's hours included, as the Live board checks)
  let flags = {}, warnings = [];
  if (plan.check && !plan.check.inRun) {
    const o = await editRequest('add_options', { name: plan.check.name }, SLOT);
    if (!o.ok) throw new Error(o.error.message);
    const r = propRules(o.data, p.day, plan.check.role);
    if (r.blocked) {
      toast(`${label}Can't apply — ${r.blocked.join('; ')}. That's a compliance rule; it can't be overridden.`, 'err');
      return {};
    }
    if (r.breaks.length && !window.confirm(`${label}This breaks: ${r.breaks.join('; ')}\n\nApply anyway?`)) return {};
    flags = r.flags || {};
    warnings = r.breaks;
  }
  // one edit, or (to_road at another wave) several in order in this slot — nothing is saved unless all go through
  let m = null;
  for (const s of plan.ops || [{ op: plan.op, payload: plan.payload }]) {
    m = await editRequest(s.op, { ...s.payload, ...flags }, SLOT);
    // inRun: the engine names what breaks (a day off / 6-day / overtime) — a pop-up, then the same edit OK'd
    while (!m.ok && plan.check && plan.check.inRun && (m.error.kind === 'needs_confirm' || m.error.kind === 'needs_limits')) {
      const flag = m.error.kind === 'needs_confirm' ? 'confirm_unavailable' : 'confirm_limits';
      if (flags[flag]) break;
      const why = m.error.kind === 'needs_confirm' ? [m.error.message.replace(/ Confirm the override first\.$/, '')]
        : (m.error.limits || [m.error.message]);
      if (!window.confirm(`${label}This breaks: ${why.join('; ')}\n\nApply anyway?`)) return {};
      flags = { ...flags, [flag]: true };
      warnings = [...warnings, ...why];
      m = await editRequest(s.op, { ...s.payload, ...flags }, SLOT);
    }
    if (!m.ok) { toast(label + m.error.message, 'err'); return {}; }
  }
  const log = logLines(rep0.edits, m.report.edits, LOG_KIND[plan.op] || 'edit');
  try {
    await saveWeek({ slot: SLOT, weekISO: p.week, meta: d.meta, report: m.report, expectRev: d.meta.rev, log,
      proposal: { id, warnings, ...(item != null ? { item } : {}) } });
  } catch (e) {
    toast(label + (e.code === 'conflict' ? 'Someone changed the week at the same moment — nothing was applied. Tap Apply again.'
      : `Not applied — ${e.message || e}`), e.code === 'conflict' || e.code === 'proposal' ? 'warn' : 'err');
    J.scheduleProposal(id).then((x) => x && setProp(x), () => {});
    return {};
  }
  return { log };
}

// A batch card's Apply: the ticked rows not done yet, in order, each its own save (log line, undo). A row whose cells
// changed meanwhile is skipped and the rest still go; anything else stops here and leaves the later rows pending.
async function applyBatch(p, id, done) {
  const J = window.JAJB;
  if (!canBatch()) { toast('This page is older than that card — reload it.', 'err'); return; }
  const off = UNTICKED.get(id) || new Set();
  const todo = p.items.map((x, i) => i).filter((i) => !rowResult(p, i));
  const ticked = todo.filter((i) => !off.has(i));
  if (!ticked.length) { toast('Tick at least one change, or tap Decline.', 'warn'); return; }
  const marks = [];
  let applied = 0;
  for (const i of ticked) {
    const it = batchItem(p, i), label = `Change ${i + 1} (${dayLabel(it)}${it.wave ? ' ' + it.wave : ''}): `;
    toast(`Checking change ${i + 1} of ${p.items.length} on the current board…`);
    const r = await applyOne(it, id, i, label);
    if (r.stale) { marks.push({ item: i, status: 'stale', why: r.stale }); continue; }
    if (!r.log) {   // the toast (labelled with this change) says why; the rows done so far show ✓ applied
      try { const x = await J.scheduleProposal(id); if (x) setProp(x); } catch { /* the watch brings it */ }
      return;
    }
    applied++;
  }
  for (const i of todo) if (off.has(i)) marks.push({ item: i, status: 'left out' });
  marks.sort((a, b) => a.item - b.item);
  await J.finishScheduleBatch(id, marks);
  try { const x = await J.scheduleProposal(id); if (x) setProp(x); } catch { /* the watch brings it */ }
  const stale = marks.filter((x) => x.status === 'stale').length;
  toast(`Applied ${applied} of ${p.items.length}${stale ? ` — ${stale} changed since, ask Compass again` : ''}`, stale ? 'warn' : 'ok');
  await done();
}

// ---- route-fix cards ----
const RTP = new Map();        // rt_proposals id -> {doc: undefined (loading) | null (gone) | {…}, un, cards: Map(card id -> card)}
const rejecting = new Set();  // ids rejected from this page (that card turns dismissed, not done)
const marked = new Set();     // card ids already marked done here
const canRt = () => !!(window.JAJB && typeof window.JAJB.watchRtProposal === 'function'
  && typeof window.JAJB.decideRtProposal === 'function');

// the fix doc, watched once per id; a change redraws the card's box, and a decided fix marks its open cards done
function rtOf(c) {
  const id = propId(c);
  if (!id || !canRt()) return null;
  let e = RTP.get(id);
  if (!e) {
    e = { doc: undefined, un: null, cards: new Map() };
    RTP.set(id, e);
    e.un = window.JAJB.watchRtProposal(id, (d) => { e.doc = d; redrawRt(id); rtDone(id); });
  }
  if (c.id) e.cards.set(c.id, c);
  return e.doc;
}
function rtDone(id) {
  const e = RTP.get(id);
  if (!e || !e.doc || e.doc.status === 'pending' || rejecting.has(id) || !window.AGENTCHAT) return;
  for (const c of e.cards.values()) {
    if (c.status !== 'open' || marked.has(c.id)) continue;
    marked.add(c.id);
    window.AGENTCHAT.card(c.id, 'done');
  }
}

// why the card can't be approved (shown instead of the buttons), or ''
function rtNote(c) {
  if (!canRt()) return 'This page is older than that card — reload it.';
  const p = rtOf(c);
  return p === null ? 'That proposed fix is gone. Ask Compass again.' : rtFixDecided(p);
}

function rtBody(p) {
  if (p === undefined) return '<div class="wr-card-why">Loading the fix…</div>';
  if (!p) return '<div class="wr-card-why">This proposed fix can\'t be read.</div>';
  const box = 'min-width:0;overflow-wrap:anywhere;border:1px solid rgba(127,127,127,.35);border-radius:8px;padding:6px 8px';
  const rows = rtFixRows(p).map((r) => `<div style="${box};margin:6px 0">
    <div>${r.what ? `${esc(r.what)} · ` : ''}<b>${esc(r.code)}</b>${r.code && r.driver ? ' · ' : ''}${esc(r.driver)}</div>
    ${r.fields.map((f) => `<div style="font-size:13px"><span style="opacity:.7">${esc(f.label)}:</span> ${esc(f.was)} → <b>${esc(f.will)}</b></div>`).join('')}
  </div>`).join('');
  return `<div class="wr-card-why">Route Tracker · ${esc(fmtDay(p.date || ''))}</div>${rows}
    ${p.why ? `<div style="${box}"><div style="font-size:11px;letter-spacing:.04em;text-transform:uppercase;opacity:.7">Why?</div>${esc(p.why)}</div>` : ''}`;
}

function redrawRt(id) {
  const p = (RTP.get(id) || {}).doc;
  for (const el of document.querySelectorAll('[data-rtfix]')) {
    if (el.getAttribute('data-rtfix') !== id) continue;
    el.innerHTML = rtBody(p);
    const btns = el.closest('.wr-card') && el.closest('.wr-card').querySelector('.wr-card-b');
    const note = btns ? rtNote({ payload: { proposal: id } }) : '';
    if (btns && note) btns.outerHTML = `<div class="wr-muted">${esc(note)}</div>`;
  }
}

// Approve: Route Tracker re-reads the day and saves the fix with its own edits (nothing is saved from here)
function approveRt(c) {
  const J = window.JAJB, id = propId(c);
  if (!canRt() || !id) { toast('This page is older than that card — reload it.', 'err'); return; }
  if (!J.has('routes') && !J.isOwner()) { toast('Only people with Route Tracker can approve this. Reject still works.', 'err'); return; }
  const note = rtNote(c);
  if (note) { toast(note, 'warn'); return; }
  window.open(rtFixUrl(id), '_blank', 'noopener');
}

const fmtDay = (iso) => {
  try { return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' }); }
  catch { return iso; }
};
const sundayOf = (iso) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - d.getDay());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function allowedCompass() {
  if (agentTab()) return false;                   // an HQ errand tab never talks to Compass under the person's sign-in
  const J = window.JAJB;
  if (!J || typeof J.agentCall !== 'function') return false;
  const me = J.me && J.me();
  if (!me || !me.active) return false;
  // 2026-12-09 (Jose): Compass is open to every login with the Schedule Builder. The per-person apps.compass switch
  // plays no part any more (the Hub's access list saved every unticked box as false, so it can't be an off switch).
  return !!J.has('schedule');
}

let mounted = false;
export function mountCompass() {
  if (mounted || agentTab() || !allowedCompass()) return;
  mounted = true;
  const J = window.JAJB;
  // a batch card's tick boxes: the unticked rows are remembered per card, so a redraw (the doc changing) keeps them
  document.addEventListener('change', (e) => {
    const box = e.target && e.target.closest && e.target.closest('input[data-batch-item]');
    const host = box && box.closest('[data-prop]');
    if (!host) return;
    const id = host.getAttribute('data-prop'), i = +box.getAttribute('data-batch-item');
    const off = UNTICKED.get(id) || new Set();
    if (box.checked) off.delete(i); else off.add(i);
    UNTICKED.set(id, off);
    redrawProp(id);
  });
  const ready = [];
  window.AGENT_CHAT = {
    agent: 'compass', name: 'Compass', icon: '🧭', role: 'your scheduling assistant',
    placeholder: 'Ask Compass… (e.g. build next week)',
    hello: 'I build next week\'s schedule with this app — the same steps and engine — and leave it as a draft on the '
      + 'Build page for you to check and publish. Give me the route counts (or a screenshot of the portal), the trainees, '
      + 'and anyone benched. I never publish: that stays your button.',
    examples: ['Where does next week stand?', 'Build next week — I\'ll send the route counts', 'Who is off on Tuesday?'],
    working: 'working on the schedule…', hqName: 'Chief', hqCls: 'fleet', ideaApp: 'schedule',
    fixExample: 'e.g. Kristi was still in class Monday — check the trainees\' class days before giving a training day',
    routineExample: '“every Thursday at 3 PM, tell me where next week stands”',
    homeUrl: '/', homeLabel: 'Hub',
    // 🖥 (2026-12-04, HQ #2239) what the person has on screen goes with every question, so Compass reads the page too
    call: (op, data) => J.agentCall('compass', op, ['ask', 'side', 'answer_questions', 'plan', 'plan_revise'].includes(op)
      ? { ...(data || {}), screen: screenOf() } : data),
    allowed: allowedCompass,
    me: () => ((J.me && J.me()) || {}).name || '',
    owner: () => !!J.isOwner(),
    upload: (file, name) => J.uploadApp('compass', file, name),
    fileUrl: (path) => J.appFileUrl(path),
    pushState: () => J.appPushState(), pushOn: () => J.appPushOn(), pushOff: () => J.appPushOff(),
    addIdea: (i) => J.addIdea(i),
    signOut: () => J.signOut(),
    toast: (m, bad) => toast(m, bad ? 'err' : 'ok'),
    onChange: (cb) => { ready.push(cb); setTimeout(cb, 0); },
    // what a Compass card says, and its button
    cardHtml: (c) => {
      const p = c.payload || {};
      if (c.action === 'open-draft') return `<div class="wr-card-why">Week of ${fmtDay(p.week || '')} — review it on the Build page, then press Publish there.</div>`;
      if (c.action === 'day-off') return `<div class="wr-card-why"><b>${esc(p.driver)}</b> · ${offDates(p).map(fmtDay).join(', ')}${p.note ? ` · ${esc(p.note)}` : ''}</div>`;
      if (c.action === 'live-change') return `<div data-prop="${esc(propId(c))}">${propBody(canProps() ? propOf(c) : null)}</div>`;
      if (c.action === 'route-fix') return `<div data-rtfix="${esc(propId(c))}">${rtBody(canRt() ? rtOf(c) : null)}</div>`;
      // "came in after all" (2026-12-10): called off / no-show, then worked — one tap takes it off everywhere
      if (c.action === 'came-in') return `<div class="wr-card-why"><b>${esc(p.driver)}</b> · ${fmtDay(p.date || '')} · came in and worked`
        + ` — takes the call-off off the Live board, Route Tracker and the Discipline points; the dispatch report gets a correction.</div>`;
      return '';
    },
    cardButton: (c) => (c.action === 'open-draft' ? 'Open on the Build page' : c.action === 'day-off' ? (offDates(c.payload || {}).length > 1 ? 'Add the days off' : 'Add the day off')
      : c.action === 'live-change' ? 'Apply' : c.action === 'route-fix' ? 'Approve'
      : c.action === 'came-in' ? 'Take the call-off off' : ''),
    dismissButton: (c) => (c.action === 'live-change' ? 'Decline' : c.action === 'route-fix' ? 'Reject' : ''),
    // Decline: the proposal turns declined (nothing on the board changes); one already decided just closes
    onDismiss: async (c) => {
      // Reject a route fix: nothing on Route Tracker changes; one already decided just closes
      if (c.action === 'route-fix') {
        const id = propId(c);
        if (!canRt() || !id) return true;
        rejecting.add(id);
        try { await J.decideRtProposal(id, 'declined'); } catch (e) { rejecting.delete(id); throw e; }
        return true;
      }
      if (c.action !== 'live-change' || !canLive() || !canProps() || !propId(c)) return true;
      await J.decideScheduleProposal(propId(c), 'declined');
      return true;
    },
    cardReadOnly: (c) => (c.action === 'live-change' ? propNote(c) : c.action === 'route-fix' ? rtNote(c) : ''),
    doneLabel: (c) => {
      if (c.action === 'route-fix') {
        const p = canRt() ? rtOf(c) : null;
        return rtFixDecided(p) ? (p.status === 'applied' ? '✓ ' : '') + rtFixDecided(p) : c.status === 'dismissed' ? 'Rejected' : '';
      }
      if (c.action !== 'live-change') return '';
      const p = canProps() ? propOf(c) : null;
      return decided(p) ? (appliedMark(p) ? '✓ ' : '') + decided(p) : c.status === 'dismissed' ? 'Declined' : '';
    },
    openCard: async (c, done, panel) => {
      const p = c.payload || {};
      if (c.action === 'live-change') { await applyLive(c, done); return true; }
      if (c.action === 'route-fix') { approveRt(c); return true; }
      if (c.action === 'open-draft') {
        if (!canDrafts()) { toast('This page is older than that card — reload it.', 'err'); return true; }
        panel.close();
        const ok = await openHubDraft(String(p.week || ''));
        if (ok) await done(); else panel.open();
        return true;
      }
      if (c.action === 'came-in') {
        const date = String(p.date || ''), name = String(p.driver || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) { toast('That card is missing the driver or the date.', 'err'); return true; }
        if (date > todayISO()) { toast("That day hasn't happened yet — clear the call-off on the Live board instead.", 'err'); return true; }
        try {
          const r = await liveCameIn(date, name);
          if (!r || !r.ok) { toast(`Not taken off: ${(r && r.why) || 'unknown'}`, 'err'); return true; }
          toast(`${r.name || name}: taken off — came in after all${r.reported ? ' (the dispatch report has a correction)' : ''}.`);
          await done();
        } catch (e) { toast(`Not taken off: ${e.message || e}`, 'err'); }
        return true;
      }
      if (c.action === 'day-off') {
        const dates = offDates(p), name = String(p.driver || '').trim();
        if (!dates.length || !name) { toast('That card is missing the driver or the date.', 'err'); return true; }
        if (dates.some((d) => d < todayISO())) { toast('One of those days is already past.', 'err'); return true; }
        const pub = new Set(((await liveWeeks(80)) || []).map((w) => w && w.week));
        if (dates.some((d) => pub.has(sundayOf(d)))) { toast('One of those weeks is already published — mark the days off on the Live schedule instead.', 'err'); return true; }
        const added = [];
        try {
          for (const d of dates) { await saveTimeoff(sundayOf(d), name, d, String(p.note || '').slice(0, 300)); added.push(d); }
        } catch (e) {
          toast(`Added ${added.length} of ${dates.length} days, then: ${e.message || e}. Press the button again for the rest.`, 'err');
          return true;
        }
        toast(`Day${dates.length > 1 ? 's' : ''} off added: ${name}, ${dates.map(fmtDay).join(', ')}`);
        await done();
        return true;
      }
      return false;
    },
  };
  for (const href of ['/agent-chat/agent-chat.css']) {
    if (!document.querySelector(`link[href^="${href}"]`)) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
    }
  }
  const s = document.createElement('script');
  s.src = '/agent-chat/agent-chat.js';
  s.onload = () => {
    // a push alert opens /schedule/?compass=1: open the panel straight away
    if (/[?&]compass=1\b/.test(location.search)) setTimeout(() => { const b = document.getElementById('wrBtn'); if (b) b.click(); }, 1800);
  };
  document.body.appendChild(s);
  setState({ compass: true });
  return getState;
}

// a day-off card's days: payload.dates (several on one card) or payload.date (one)
function offDates(p) {
  const raw = Array.isArray(p && p.dates) ? p.dates : [];
  return [...new Set(raw.concat([p && p.date]).map((d) => String(d || '')).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort().slice(0, 14);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
