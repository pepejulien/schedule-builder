// Compass sees the screen (2026-12-04, HQ #2239): lib/screen.js readScreen() on a small fake page — the page name,
// an open pop-up first, the week / day / driver, filters, never a password or hidden value, never the chat or the
// nav, and the 60,000-character cap (agent_kit's SCREEN_TEXT_MAX) with cut = what was left out.
//   node tests/screen_test.mjs
import { readScreen, SCREEN_CAP } from '../public/app/lib/screen.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`FAIL ${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

// ---- a tiny DOM: just what screen.js uses ----
const BLOCK = new Set(['div', 'main', 'aside', 'nav', 'header', 'h1', 'h2', 'h3', 'li', 'ul', 'form', 'p', 'body', 'table', 'tr']);
class El {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase(); this.attrs = {}; this.children = []; this.parent = null;
    this.hidden = false; this.value = ''; this.checked = false; this.selectedIndex = 0;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'hidden') this.hidden = v;
      else if (k === 'value' || k === 'checked' || k === 'selectedIndex') this[k] = v;
      else this.attrs[k] = String(v);
    }
    for (const c of kids) { if (c instanceof El) c.parent = this; this.children.push(c); }
  }
  get id() { return this.attrs.id || ''; }
  get className() { return this.attrs.class || ''; }
  get type() { return this.attrs.type || (this.tagName === 'INPUT' ? 'text' : ''); }
  get options() { return this.children.filter((c) => c instanceof El && c.tagName === 'OPTION').map((o) => ({ text: o.textContent, value: o.attrs.value || o.textContent })); }
  get labels() { const l = this.closest('label'); return l ? [l] : []; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  isHidden() { for (let e = this; e; e = e.parent) if (e.hidden) return true; return false; }
  getClientRects() { return this.isHidden() ? [] : [{}]; }
  get textContent() { return this.children.map((c) => (c instanceof El ? c.textContent : c)).join(''); }
  get innerText() {
    if (this.isHidden()) return '';
    if (this.tagName === 'SELECT') return this.options.map((o) => o.text).join('\n');   // as Chrome gives it: every option
    if (['INPUT', 'TEXTAREA'].includes(this.tagName)) return '';
    let out = '';
    for (const c of this.children) {
      if (!(c instanceof El)) { out += c; continue; }
      const t = c.innerText;
      if (!t) continue;
      out += BLOCK.has(c.tagName.toLowerCase()) ? (out && !out.endsWith('\n') ? '\n' : '') + t + '\n' : t;
    }
    return out.replace(/\n+$/, '');
  }
  contains(o) { for (let e = o; e; e = e.parent) if (e === this) return true; return false; }
  *walk() { for (const c of this.children) if (c instanceof El) { yield c; yield* c.walk(); } }
  matches(sel) { return sel.split(',').some((s) => matchChain(this, s.trim().split(/\s+/))); }
  closest(sel) { for (let e = this; e; e = e.parent) if (e.matches(sel)) return e; return null; }
  querySelectorAll(sel) { return [...this.walk()].filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function matchOne(el, s) {
  const m = s.match(/^([a-z0-9]*)(.*)$/i);
  if (m[1] && el.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
  for (const p of m[2].match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) || []) {
    if (p[0] === '#' && el.id !== p.slice(1)) return false;
    if (p[0] === '.' && !el.className.split(/\s+/).includes(p.slice(1))) return false;
    if (p[0] === '[') {
      const [k, v] = p.slice(1, -1).split('=');
      if (!(k in el.attrs)) return false;
      if (v !== undefined && el.attrs[k] !== v.replace(/^["']|["']$/g, '')) return false;
    }
  }
  return true;
}
function matchChain(el, parts) {
  if (!matchOne(el, parts[parts.length - 1])) return false;
  if (parts.length === 1) return true;
  for (let e = el.parent; e; e = e.parent) if (matchChain(e, parts.slice(0, -1))) return true;
  return false;
}
const h = (tag, attrs, ...kids) => new El(tag, attrs || {}, kids.flat());
const docOf = (body) => ({ title: 'Schedule Builder', querySelector: (s) => body.querySelector(s), querySelectorAll: (s) => body.querySelectorAll(s) });

// ---- the Live board with a day pop-up open ----
function livePage(extra = []) {
  return h('body', {},
    h('aside', { class: 'sidebar' }, h('nav', {}, 'Live schedule', 'Build a week')),
    h('div', { class: 'maincol' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Live schedule')),
      h('main', {},
        h('div', { class: 'hubdraft' }, 'Compass left a draft for the week of Dec 13'),
        h('select', { class: 'lv-wksel', 'aria-label': 'Week', value: '2026-12-06', selectedIndex: 1 },
          h('option', { value: '2026-11-29' }, 'Nov 29'), h('option', { value: '2026-12-06' }, 'Week of Dec 6')),
        h('input', { type: 'search', 'aria-label': 'Search a driver by name', value: 'ana' }),
        h('input', { type: 'password', 'aria-label': 'PIN', value: 'hunter2' }),
        h('input', { type: 'hidden', name: 'tok', value: 'eyJsecret' }),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Sort drivers' },
          h('button', { class: 'on' }, 'A–Z'), h('button', {}, 'By tier')),
        h('label', {}, h('input', { type: 'checkbox', checked: true }), 'Backups only'),
        h('table', {}, h('tr', {}, 'Ana Diaz\tRoute\tRoute\tOff')),
        h('div', { hidden: true }, 'SECRET HIDDEN ROW'),
        h('div', { class: 'edit-overlay' },
          h('div', { class: 'edit-modal card daymodal', role: 'dialog', 'aria-label': 'Ana Diaz, Tuesday, December 8',
            'data-day': '2026-12-08', 'data-driver': 'Ana Diaz' },
            h('div', { class: 'dm-name' }, 'Ana Diaz'), h('div', {}, 'On route · 10:25 AM wave'),
            h('select', { 'aria-label': 'Wave', selectedIndex: 0 }, h('option', {}, '10:25 AM')))),
        ...extra)),
    h('div', { id: 'wrBtn' }, '🧭'),
    h('div', { id: 'wrPanel' }, h('div', {}, 'Compass chat: who is off on Tuesday?')),
    h('div', { id: 'wrDm' }, h('div', { class: 'wr-dm', role: 'dialog', 'aria-label': 'Their messages' }, 'HQ said hi')));
}

{
  const s = readScreen(docOf(livePage()), { route: 'live', wizard: { week: { startISO: '2026-12-13' } } });
  const all = JSON.stringify(s);
  eq('app', s.app, 'Schedule Builder');
  eq('page is the top bar title', s.page, 'Live schedule');
  eq('week from the Live board picker', s.week, '2026-12-06');
  eq('day from the open day pop-up', s.day, '2026-12-08');
  eq('driver from the open day pop-up', s.driver, 'Ana Diaz');
  eq('dialog title', s.dialog, 'Ana Diaz, Tuesday, December 8');
  ok('pop-up first', s.text.startsWith('── Open pop-up: Ana Diaz, Tuesday, December 8 ──\nAna Diaz'), s.text.slice(0, 80));
  ok('pop-up fields with it', /\[fields\] Wave: 10:25 AM/.test(s.text), s.text);
  ok('pop-up text not twice', s.text.split('On route · 10:25 AM wave').length === 2, s.text);
  ok('the page after it (draft bar + table)', /The page[\s\S]*Compass left a draft[\s\S]*Ana Diaz\tRoute\tRoute\tOff/.test(s.text), s.text);
  ok('no password value', !all.includes('hunter2'), all);
  ok('no hidden field value', !all.includes('eyJsecret'), all);
  ok('no hidden element', !all.includes('SECRET HIDDEN ROW'), all);
  ok('no chat panel / chat pop-up', !all.includes('Compass chat') && !all.includes('HQ said hi') && !all.includes('Their messages'), all);
  ok('no nav', !all.includes('Build a week'), all);
  ok('a dropdown shows only its pick', s.text.includes('Week of Dec 6') && !s.text.includes('Nov 29'), s.text);
  ok('filters: week, sort, checkbox', /Week: Week of Dec 6/.test(s.filters) && /Sort drivers: A–Z/.test(s.filters) && /Backups only: yes/.test(s.filters), s.filters);
  ok('filters leave out the pop-up fields', !/Wave:/.test(s.filters), s.filters);
  eq('search', s.search, 'ana');
  eq('sort', s.sort, 'A–Z');
  eq('nothing cut', s.cut, 0);
}

// ---- Requests: a picked day, no pop-up ----
{
  const body = h('body', {},
    h('header', { class: 'topbar' }, h('h1', {}, 'Requests')),
    h('main', {},
      h('div', { class: 'rq-filter' }, h('input', { class: 'rq-drv', 'aria-label': 'Driver', value: 'Ben Ortiz' })),
      h('div', { class: 'rq-cal', role: 'grid' },
        h('button', { role: 'gridcell', 'aria-selected': 'false', 'data-date': '2026-12-09' }, '9'),
        h('button', { role: 'gridcell', 'aria-selected': 'true', 'data-date': '2026-12-10', class: 'rq-cell sel' }, '10')),
      h('div', { class: 'card rq-panel' }, h('h2', {}, 'Thursday, December 10'), h('div', {}, '22 off, 2 wait'))));
  const s = readScreen(docOf(body), { route: 'requests', wizard: { week: { startISO: '2026-12-13' } } });
  eq('Requests page', s.page, 'Requests');
  eq('Requests picked day', s.day, '2026-12-10');
  eq('Requests week = the picked day\'s Sunday', s.week, '2026-12-06');
  eq('Requests driver filter', s.driver, 'Ben Ortiz');
  ok('picked day panel first', s.text.startsWith('── Selected ──\nThursday, December 10\n22 off, 2 wait'), s.text);
  eq('no dialog', s.dialog, '');
}

// ---- a wizard step: the wizard's week ----
{
  const body = h('body', {}, h('header', { class: 'topbar' }, h('h1', {}, 'Routes & backups')),
    h('main', {}, h('div', {}, 'Sun 12 routes')));
  const s = readScreen(docOf(body), { route: 'wizard', wizard: { week: { startISO: '2026-12-13' } } });
  eq('wizard page', s.page, 'Routes & backups');
  eq('wizard week', s.week, '2026-12-13');
  eq('wizard text', s.text, 'Sun 12 routes');
}

// ---- the cap ----
{
  eq('the cap matches agent_kit', SCREEN_CAP, 60000);
  const mid = readScreen(docOf(livePage([h('div', {}, 'x'.repeat(20000))])), { route: 'live' });
  eq('20,000 characters are not cut', mid.cut, 0);
  ok('20,000 characters all sent', mid.text.length > 20000, mid.text.length);
  const big = 'x'.repeat(70000);
  const s = readScreen(docOf(livePage([h('div', {}, big)])), { route: 'live' });
  eq('text cut to the cap', s.text.length, SCREEN_CAP);
  const full = readScreen(docOf(livePage()), { route: 'live' }).text.length + 1 + 70000;
  eq('cut = what was left out', s.cut, full - SCREEN_CAP);
  ok('the pop-up survives the cut', s.text.startsWith('── Open pop-up'), s.text.slice(0, 40));
}

// ---- never throws ----
eq('a broken page gives null', readScreen({ querySelector() { throw new Error('boom'); } }, {}), null);
eq('no document gives null', readScreen(null, null), null);

console.log(`screen: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
