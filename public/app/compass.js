// compass.js — 🧭 Compass, the Hub's dispatch & scheduling agent, in the Schedule Builder (2026-11-28).
//
// The chat panel itself is the Hub's shared agent chat (/agent-chat/agent-chat.js + .css, ported from Wrench's: one stream,
// plan, chats, ⚙, reply, new topic, files, questions, quick replies, cards, stop, side chats, search, dictation,
// alerts). This file only describes Compass to it and does Compass's cards with the page's OWN functions:
//   open-draft — opens the week's Hub draft on the Build page (hub-draft-ui.js openHubDraft); the person then reviews
//                and presses Publish themselves. Compass never publishes.
//   day-off    — saves one day off exactly like Driver preferences' "Add day off" (api.js saveTimeoff), only for a
//                week that isn't published, under the person's own sign-in.
// Firebase only (window.JAJB with agentCall). Shown to the owner, or logins with the Schedule Builder + apps.compass.
import { getState, setState, toast } from './store.js';
import { canDrafts, saveTimeoff, liveWeeks } from './api.js';
import { openHubDraft } from './hub-draft-ui.js';
import { agentTab } from './agent-tab.js';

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
  return !!(J.has('schedule') && ((me.apps || {}).compass || J.isOwner()));
}

let mounted = false;
export function mountCompass() {
  if (mounted || agentTab() || !allowedCompass()) return;
  mounted = true;
  const J = window.JAJB;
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
    call: (op, data) => J.agentCall('compass', op, data),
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
      if (c.action === 'day-off') return `<div class="wr-card-why"><b>${esc(p.driver)}</b> · ${fmtDay(p.date || '')}${p.note ? ` · ${esc(p.note)}` : ''}</div>`;
      return '';
    },
    cardButton: (c) => (c.action === 'open-draft' ? 'Open on the Build page' : c.action === 'day-off' ? 'Add the day off' : ''),
    openCard: async (c, done, panel) => {
      const p = c.payload || {};
      if (c.action === 'open-draft') {
        if (!canDrafts()) { toast('This page is older than that card — reload it.', 'err'); return true; }
        panel.close();
        const ok = await openHubDraft(String(p.week || ''));
        if (ok) await done(); else panel.open();
        return true;
      }
      if (c.action === 'day-off') {
        const date = String(p.date || ''), name = String(p.driver || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) { toast('That card is missing the driver or the date.', 'err'); return true; }
        if (date < todayISO()) { toast('That day is already past.', 'err'); return true; }
        const week = sundayOf(date);
        const pub = new Set(((await liveWeeks(80)) || []).map((w) => w && w.week));
        if (pub.has(week)) { toast('That week is already published — mark the day off on the Live schedule instead.', 'err'); return true; }
        await saveTimeoff(week, name, date, String(p.note || '').slice(0, 300));
        toast(`Day off added: ${name}, ${fmtDay(date)}`);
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

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
