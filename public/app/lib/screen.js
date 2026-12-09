// screen.js — 🖥 what the person has on screen, sent to Compass with each question (2026-12-04, HQ #2239: Jose
// "I want it to be able to see everything").
//   readScreen(document, getState()) -> {app, page, week, day, driver, filters, search, sort, dialog, text, cut} | null
// A pure DOM read that never throws. text is the page as rendered (innerText: table cells tab-separated, hidden parts
// left out) with what's open first — an open pop-up, then the open driver / picked day — then the rest of <main>
// (the Hub draft bar included). Never the chat itself or the nav; never a password or hidden field's value.
// Cut at SCREEN_CAP characters; cut = how many were left out. No Preact here, so a node test can run it.
// 60,000 = agent_kit's SCREEN_TEXT_MAX (2026-12-08, HQ #4768): Compass reads past the first 15,000 with screen_more.
export const SCREEN_CAP = 60000;
// the agent chat's own boxes (/agent-chat/agent-chat.js) — never sent back to it
const CHAT = '#wrPanel,#wrBtn,#wrView,#wrDm,#wrSidePick,#wrNo';
const DIALOGS = '[role=dialog],.edit-modal,.daymodal';
// the open / picked thing on a page: Driver preferences' open driver, Requests' picked day
const SELECTED = '.dv-item.open,.rq-panel';
const LIST_CAP = 40;
const VAL_CAP = 80;

const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const textOf = (el) => String((el && (el.innerText != null ? el.innerText : el.textContent)) || '').replace(/\n{3,}/g, '\n\n').trim();
const tag = (el) => String(el.tagName || '').toLowerCase();
function shown(el) {
  try { return !!el && el.getClientRects().length > 0 && !el.closest(CHAT); } catch { return false; }
}
const sundayOf = (iso) => {
  const d = new Date(iso + 'T12:00:00');
  if (isNaN(d)) return '';
  d.setDate(d.getDate() - d.getDay());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function labelOf(el) {
  const a = el.getAttribute('aria-label');
  if (a) return a;
  const l = el.labels && el.labels.length ? textOf(el.labels[0]) : '';
  return l || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || el.id || tag(el);
}

// a field's shown value ('' = nothing to say); passwords, hidden and file fields never get here
function valueOf(el) {
  if (tag(el) === 'select') {
    const o = el.options && el.options[el.selectedIndex];
    return o ? (o.text || o.value) : el.value;
  }
  const type = String(el.type || el.getAttribute('type') || '').toLowerCase();
  if (type === 'checkbox') return el.checked ? 'yes' : 'no';
  if (type === 'radio') return el.checked ? 'yes' : '';
  return el.value;
}

// "label: value" for the visible inputs, selects and picked toggle buttons in root (not inside skip)
function fieldsIn(root, skip) {
  const out = [];
  for (const el of root.querySelectorAll('input,select,textarea,[role=group]')) {
    if (out.length >= LIST_CAP) break;
    if (!shown(el) || skip.some((s) => s !== root && s.contains(el))) continue;
    if (tag(el) === 'input' && /^(password|hidden|file)$/.test(String(el.type || el.getAttribute('type') || '').toLowerCase())) continue;
    let v;
    if (el.getAttribute('role') === 'group') {
      // a row of toggle buttons (Show / Sort drivers / Day): the one that's on
      const on = [...el.querySelectorAll('button')].filter((b) => /(^|\s)on(\s|$)/.test(b.className || '') || b.getAttribute('aria-pressed') === 'true');
      v = on.map((b) => textOf(b)).join(', ');
    } else v = valueOf(el);
    v = clip(v, VAL_CAP);
    if (v) out.push(`${clip(labelOf(el), 60)}: ${v}`);
  }
  return out;
}

// an element's text with each dropdown's list of options (innerText gives them all) cut to the one picked
function plain(el) {
  let t = textOf(el);
  for (const s of el.querySelectorAll('select')) {
    const all = textOf(s), i = all && all.includes('\n') ? t.indexOf(all) : -1;
    if (i >= 0) t = t.slice(0, i) + valueOf(s) + t.slice(i + all.length);
  }
  return t;
}

function titleOf(d) {
  const h = d.querySelector('h2,h3,h4,.dm-name,.fw-menu-head b');
  return clip(d.getAttribute('aria-label') || (h && textOf(h)) || '', 120);
}

export function readScreen(doc, state) {
  try {
    const main = doc.querySelector('main');
    const h1 = doc.querySelector('.topbar h1');
    const st = state || {};
    // open pop-ups (outermost only), then the page's open / picked thing
    const dialogs = [...doc.querySelectorAll(DIALOGS)].filter(shown);
    const dlg = dialogs.filter((d) => !dialogs.some((o) => o !== d && o.contains(d)));
    const sel = main ? [...main.querySelectorAll(SELECTED)].filter((s) => shown(s) && !dlg.some((d) => d.contains(s))) : [];
    const open = [...dlg, ...sel];

    const parts = [];
    for (const el of open) {
      const f = fieldsIn(el, []);
      const head = dlg.includes(el) ? `── Open pop-up: ${titleOf(el) || 'untitled'} ──` : '── Selected ──';
      parts.push(`${head}\n${plain(el)}${f.length ? `\n[fields] ${f.join(' · ')}` : ''}`);
    }
    let rest = main ? plain(main) : '';
    for (const el of [...open, ...(main ? main.querySelectorAll(CHAT) : [])]) {
      const t = plain(el), i = t ? rest.indexOf(t) : -1;
      if (i >= 0) rest = rest.slice(0, i) + (open.includes(el) ? '[shown above]' : '') + rest.slice(i + t.length);
    }
    if (rest.trim()) parts.push(`${parts.length ? '── The page ──\n' : ''}${rest.trim()}`);
    let text = parts.join('\n\n');
    let cut = 0;
    if (text.length > SCREEN_CAP) { cut = text.length - SCREEN_CAP; text = text.slice(0, SCREEN_CAP); }

    const filters = main ? fieldsIn(main, open) : [];
    const pick = (re) => filters.find((f) => re.test(f.split(':')[0])) || '';
    // the day: an open day pop-up's, else the picked one (Requests' calendar, the Live board's day pills)
    const withDay = dlg.find((d) => d.getAttribute('data-day'));
    const picked = doc.querySelector('[data-date][aria-selected="true"]');
    const day = (withDay && withDay.getAttribute('data-day')) || (picked && picked.getAttribute('data-date')) || '';
    const withDrv = dlg.find((d) => d.getAttribute('data-driver'));
    const dvOpen = main && main.querySelector('.dv-item.open .dv-name');
    const rqDrv = main && main.querySelector('input.rq-drv');
    const driver = (withDrv && withDrv.getAttribute('data-driver')) || (dvOpen && textOf(dvOpen)) || (rqDrv && rqDrv.value) || '';
    // the week: the Live board's week picker, else the week the picked day is in, else the wizard's week
    const wk = doc.querySelector('select.lv-wksel');
    const route = st.route || '';
    const week = (wk && wk.value) || (day ? sundayOf(day) : '')
      || (/^(wizard|home|settings)$/.test(route) ? ((st.wizard || {}).week || {}).startISO || '' : '');

    return {
      app: 'Schedule Builder',
      page: clip((h1 && textOf(h1)) || doc.title || '', 80),
      week, day, driver: clip(driver, 80),
      filters: filters.join(' · '),
      search: pick(/search/i).replace(/^[^:]*:\s*/, ''),
      sort: pick(/sort/i).replace(/^[^:]*:\s*/, ''),
      dialog: dlg.map(titleOf).filter(Boolean).join(' / '),
      text, cut,
    };
  } catch {
    return null;
  }
}
