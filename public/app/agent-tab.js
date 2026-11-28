// Agent tab (2026-11-28, request #1723): a tab HQ's PC errand opened with ?agent=hq. Publishing sends
// drivers their schedule and notices, so it is Jose's click only — in an agent tab the app itself
// refuses it, whatever the errand clicks. The flag is read here at boot, before anything renders, and
// kept in sessionStorage: it holds through reloads and moving around in this tab, a normal new tab
// doesn't get it, and nothing in the page switches it off (closing the tab ends it).
//   * api.js refuses every database write but the build's own and Driver preferences' (agentRefusal)
//   * the Build step shows AGENT_NOTE instead of Publish; the Live board / Requests post no offers
//   * a thin banner on every page (app.js); links out of the page and new windows do nothing here
const KEY = 'jajb.agentTab';

function boot() {
  let asked = '';
  try { asked = new URLSearchParams(location.search).get('agent') || ''; } catch { /* no location (tests) */ }
  let kept = '';
  try {
    if (asked) sessionStorage.setItem(KEY, asked);
    kept = sessionStorage.getItem(KEY) || '';
  } catch { /* storage off: the address alone still counts for this page */ }
  return asked || kept;
}
const AGENT = typeof window === 'undefined' ? '' : boot();

export const agentTab = () => !!AGENT;
export const agentName = () => AGENT;

export const AGENT_BANNER = 'Agent tab: publishing is off here';
export const AGENT_NOTE = 'Built by an agent. Open the Schedule Builder in your own tab to review and publish.';
// the note on a Hub draft an agent tab saves (schedule_drafts meta.note; the Hub bar and Open list show it)
export const AGENT_DRAFT_NOTE = 'Built in an agent tab; a person reviews and publishes.';

// What api.js throws for a refused write (code 'agent-tab').
export function agentRefusal(what) {
  return Object.assign(new Error(`Agent tab: ${what || 'this change'} is off here — only the build and Driver preferences save. `
    + 'Open the Schedule Builder in your own tab to do it.'), { code: 'agent-tab' });
}

// Links out of the page (other Hub apps, Route Tracker, the hub's menu) and new windows do nothing in an
// agent tab: a new tab wouldn't carry the flag. Links inside the page (#...) still work.
function stayHere() {
  const stop = (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (href.startsWith('#') && !a.target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('click', stop, true);
  window.addEventListener('auxclick', stop, true);
  window.open = () => null;
}
if (AGENT) {
  stayHere();
  if (document.documentElement) document.documentElement.classList.add('agent-tab');
}
