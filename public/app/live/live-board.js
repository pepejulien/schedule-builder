// The Live board (2026-10-06): the published week, worked day to day. Every
// login with the Schedule Builder can change it; every change is saved to
// Firestore as one transaction with a line in the week's change log.
//
// Rules are the builder's own (runner.py _assess): green = safe, yellow =
// policy (allowed, flagged), red = they asked the day off (one-click confirm),
// grey = compliance (locked). Hours are SCHEDULED hours on the clock (route
// 10h, backup 2h, meeting 2h, dispatch 12h). Here only, a 6th day worked in 7
// (last week counts) and overtime go through after a pop-up (orange) -- the
// 6-in-7 days then shake with ways to fix it; 12h a day / 60h in 7 days / 7 days
// in 7 stay locked. Cells use Amazon's own shift colors (2026-10-06).
import { html } from '../preact-setup.js';
import { useState, useEffect, useRef } from 'preact/hooks';
import { setState, setWizard, toast } from '../store.js';
import { Banner, Spinner, Icon, download } from '../ui.js';
import { liveRequest, warmup } from '../solver-client.js';
import { canLive, liveWeeks, liveWeek, watchLiveWeek, watchLiveLog, watchActualHours, watchLiveNotes, saveLiveNote, watchLiveConfirms, saveLiveConfirm, liveCameIn, watchLiveAttendance, watchLiveLate, saveLiveLate,
  watchLiveSummary, canWatchSummary, canOffers, canTrades, activeListOnce, watchLocks, myUid, storeGet, canPushCortex, pushCortex, readCortexAgain } from '../api.js';
import { useCortexWatch, cortexDays, CortexCard } from './cortex-check.js';
import { aliasKey, cortexDates, pushAsk, dismiss as cxDismissOne, rosteredIndex, rosteredTip } from './cortex-check-model.js';
import { notOnWeek } from '../lib/add-to-week.js';
import { lockOf, lockTip } from '../lib/locks.js';
import { loadLeftHide, saveLeftHide, leftKeys, newLeftKeys, staysShown } from './left-hide.js';
import { driverIds, renameLocks } from '../lib/driver-identity.js';
import { certIndex, canDrive, certLabel } from '../lib/van-certs.js';
import { inactiveIndex, leftTip, leftChip, isInactive, openLeftShift, countsWithoutGone } from '../lib/inactive.js';
import { nameMatch, rowShown, otherNames } from '../lib/driver-search.js';
import { AlertCards } from './alert-cards.js';
import { answerNote, dispatchNote } from './answer-note.js';
import { routeDays, backupDays, rtMismatches, rtBackupShown, worst7IfSent, liveRisks } from './limits.js';
import { HoursCheck } from './hours-check.js';
import { driverCsv } from '../lib/driver-csv.js';
import { parseISODate, weekLabel } from '../lib/weeks.js';
import {
  WaveEditor, SlotEditor, ConfirmOverride, LimitConfirm, runConfirmed as runConfirmedAll, overtimeOnly, TIER_META, TIER_ORDER,
} from '../steps/step9-build.js';
import {
  loadEngine, saveWeek, logLines, summaryFromReport, sundayOf, todayISO, cellInfo, openWaveFills, pairList,
  WAVE_COLORS, SHIFT_COLORS, ACT_LOADED, actualSig, prevISO, riskCardHtml, roomOn, clockOutBy, missingDays, workedSig, actualList,
  notePrevSummary, prevTailRev, doneDates, HARD_RUN,
} from './live-model.js';
import { parseISODate as pd, toISODate, addDays } from '../lib/weeks.js';
import { FutureWeek } from './future-week.js';
import { candGroup, groupClass, isOff } from '../lib/cand-groups.js';
import { DayList, DayPills, firstDay } from './day-list.js';
import { OffersStrip, OfferDayLine, OfferDot } from './offers.js';
import { TradesStrip } from './trades.js';
import { CountsEditor } from './counts-editor.js';
import { headCounts } from './offers-model.js';
// Overtime alone is a yes on the Live board, no pop-up (Jose 2026-10-29); a 6-day still asks.
const runConfirmed = (req, setUnav, setLimit, run) => runConfirmedAll(req, setUnav, setLimit, run, { autoOvertime: true });

// Roster bookmark (2026-10-09, docs/roster-bookmarklet.md): the link only injects roster.js (next to
// index.html, absolute, cache-busted), so fixing roster.js fixes every computer's bookmark.
const ROSTER_BOOKMARK = () => `javascript:(function(){var s=document.createElement('script');s.src='${
  new URL('roster.js', location.href.split('#')[0]).href}?'+Date.now();document.body.appendChild(s);})();`;
const ROSTER_HOWTO = 'Drag this button onto your bookmarks bar. Then on Amazon: Dispatch with Legacy view on (the Scheduling page) → pick the day → click the bookmark. It fills the empty Standard Parcel associate rows; you check and press Save.';
// Week bookmark (2026-10-09, docs/week-bookmarklet.md): same idea, schedweek.js on Amazon's Scheduling week view.
const WEEK_BOOKMARK = () => `javascript:(function(){var s=document.createElement('script');s.src='${
  new URL('schedweek.js', location.href.split('#')[0]).href}?'+Date.now();document.body.appendChild(s);})();`;
const WEEK_HOWTO = 'Drag this button onto your bookmarks bar. Then on Amazon: Scheduling → Week view → go to the week → click the bookmark. It fills each driver’s empty days with their shifts from the Live board (applied in Amazon right away, unpublished); you check and press Publish.';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// the discipline engine's driver key: first|last, letters only (attendance records use it)
const nameKey = (s) => { const t = String(s || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean); return t.length ? t[0] + '|' + t[t.length - 1] : ''; };
const MUT = new Set(['apply', 'apply_add', 'apply_wave', 'undo', 'apply_mark', 'clear_mark', 'set_role', 'set_duty', 'set_pair', 'clear_duty', 'set_counts', 'set_left', 'clear_left', 'add_driver']);
const KIND = { apply: 'edit', apply_add: 'extra', add_driver: 'extra', apply_wave: 'wave', undo: 'undo', apply_mark: 'mark', clear_mark: 'mark',
  set_role: 'edit', set_duty: 'duty', set_pair: 'duty', clear_duty: 'duty', set_counts: 'edit', set_left: 'mark', clear_left: 'mark' };
const MARKS = [
  ['callout', 'Called out', 'They called in and won\'t work.'],
  ['noshow', 'No-show', 'They didn\'t show up and didn\'t call.'],
  ['off', 'Day off', 'They asked for the day off during the week.'],
];

// The sort choice is a per-device convenience (Jose 2026-10-06). A-Z is the default (Jose 2026-10-11):
// the new key puts everyone back on it once.
const SORT_KEY = 'lv_sort2';
const readSort = () => { try { return localStorage.getItem(SORT_KEY) === 'tier' ? 'tier' : 'name'; } catch { return 'name'; } };
const saveSort = (v) => { try { localStorage.setItem(SORT_KEY, v); } catch { /* private window */ } };
// a phone (2026-10-11): Day view (one day's list) or the Week grid; the pick is remembered.
// Folded phone width starts on Day, wider starts on Week. A computer always gets the grid.
const MODE_KEY = 'jajb-live-mode';
const SMALL = '(max-width: 1000px)';
const readMode = () => {
  try { const v = localStorage.getItem(MODE_KEY); if (v === 'day' || v === 'week') return v; } catch { /* private window */ }
  return window.matchMedia && window.matchMedia('(max-width: 700px)').matches ? 'day' : 'week';
};
const saveMode = (v) => { try { localStorage.setItem(MODE_KEY, v); } catch { /* private window */ } };
function useSmall() {
  const mq = window.matchMedia ? window.matchMedia(SMALL) : null;
  const [small, setSmall] = useState(() => !!(mq && mq.matches));
  useEffect(() => {
    if (!mq) return undefined;
    const on = () => setSmall(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return small;
}
// "Working" for the day filter (Jose 2026-10-07): any shift on the clock — route, backup,
// trainer / trainee, dispatch, meeting. Not: blank, Unavailable, called out / no-show.
const WORKING = new Set(['road', 'bk', 'trainee', 'trainer', 'disp', 'meet']);
const worksOn = (x, day) => WORKING.has(cellInfo((x.cells || {})[day]).kind);
// "Backups only" (Jose 2026-10-08): a backup shift that day, with or without a wave time
const bkOn = (x, day) => cellInfo((x.cells || {})[day]).kind === 'bk';

// Sum of on-the-clock hours over the 7 days ending `endISO`.
function last7(dayHours, endISO) {
  let t = 0;
  for (let k = 0; k < 7; k++) t += Number((dayHours || {})[toISODate(addDays(pd(endISO), -k))] || 0);
  return Math.round(t * 100) / 100;
}
// max7IfSent ("if sent out": every backup day ahead as a full route) lives in limits.js (2026-12-06)
// "Fri 12/04": the assign check's way of naming its 7 days (runner.py _hour_limits)
const dayMD = (iso) => pd(iso).toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + iso.slice(5, 7) + '/' + iso.slice(8, 10);

// Weeks not built yet (2026-10-09): this week's Sunday through 12 weeks ahead, the published ones
// left out — {week, future: true, label}, newest first. Only their days off show (future-week.js);
// none of the published-week machinery runs for them. The week number counts on from the newest
// published week when all of both weeks fall in one year (the numbers restart each year); else dates only.
const FUTURE_AHEAD = 12;
const mdy = (iso) => pd(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
function futureWeeks(published) {
  const t = sundayOf(todayISO());
  const have = new Set(published.map((w) => w.week));
  const ref = published.find((w) => parseInt(w.num, 10) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(w.week || ''));
  const out = [];
  for (let k = FUTURE_AHEAD; k >= 0; k--) {
    const week = toISODate(addDays(pd(t), 7 * k));
    if (have.has(week)) continue;
    const end = toISODate(addDays(pd(week), 6));
    const yr = week.slice(0, 4);
    const n = ref ? parseInt(ref.num, 10) + Math.round((pd(week) - pd(ref.week)) / (7 * 86400000)) : 0;
    const sameYear = ref && [ref.week, toISODate(addDays(pd(ref.week), 6)), end].every((d) => d.slice(0, 4) === yr);
    out.push({ week, future: true, label: sameYear && n > 0 ? weekLabel(n, week) : `Week of ${mdy(week)} - ${mdy(end)}, ${end.slice(0, 4)}` });
  }
  return out;
}

// The over-the-limit card (hours in 7 days / days in a row): the same HTML the Vehicle
// Assigner's alarm pop-up shows (limits.js riskCardHtml).
// out on a route today with no clock-out yet (2026-10-10): the RTS time / 6th day in 7 on top
function RiskInfo({ d, risk, iso }) {
  const now = risk.now && risk.now.date === iso && risk.now.texts.length ? risk.now : null;
  return html`<div>${now ? html`<div class=${'ov-note ' + (now.level === 'warn' ? 'lv-warn' : 'lv-bad')}><b>Today: ${now.texts.join(' · ')}</b></div>` : ''}
    <div dangerouslySetInnerHTML=${{ __html: riskCardHtml(d, risk, iso,
      d.notScheduled ? '✓ = already worked. Not on the schedule — fix it in Route Tracker or add them to the schedule.' : undefined) }} /></div>`;
}

function Block({ v, route, bk, left, inactive, why, amz }) {
  // left the company (2026-10-09): the shift they had, border only — the slot is open to cover
  // inactive = not active on Amazon, but not known to have left (2026-12-24): the same outline, its own words
  if (left) {
    const w = cellInfo(left);
    return html`<div class="lv-blk b-left" style=${`border-color:${w.bg || SHIFT_COLORS.other}`}
      title=${inactive ? `Inactive on Amazon — still has ${left}. ${leftTip({ why: 'amazon' })}` : `Left the company — was ${left}. The slot is open.`}><span>${w.top || left}</span><small>${w.sub ? w.sub + ' · ' : ''}${inactive ? 'Inactive' : 'Left'}</small></div>`;
  }
  const c = cellInfo(v, why);      // why: asked off vs a preference (2026-11-27)
  const rtTitle = route ? `On route ${route} (Route Tracker)` : 'On a route (Route Tracker)';
  // Unavailable / a mark with a route in Route Tracker: keep the call-off visible, plus a small
  // striped "Route" strip on the right. The mismatch card explains it. (Jose 2026-10-08)
  if (route != null && (c.kind === 'off' || c.kind === 'mark')) {
    return html`<div class=${'lv-blk lv-has-tag b-' + c.kind} style=${c.bg ? `background:${c.bg}` : ''}>
      <span>${c.top}</span>${c.sub ? html`<small>${c.sub}</small>` : ''}<i class="lv-rt-tag" title=${rtTitle}></i></div>`;
  }
  // on a route that day (Route Tracker): Amazon's green stripes, the shift's own color as the
  // border. Not scheduled -> a plain "Route" block. (Jose 2026-10-08)
  if (route != null) {
    const shift = c.kind !== 'empty';
    const sub = shift ? [c.sub, route].filter(Boolean).join(' · ') : route;
    return html`<div class="lv-blk b-route" style=${`border-color:${shift ? c.bg || SHIFT_COLORS.other : SHIFT_COLORS.other}`}>
      <span>${shift ? c.top : 'Route'}</span>${sub ? html`<small>${sub}</small>` : ''}</div>`;
  }
  // a backup in Route Tracker on a blank day: shown right away, until the cloud writer adds it
  // to the schedule (then it's a normal backup block) (Jose 2026-10-08)
  if (c.kind === 'empty' && bk != null) {
    return html`<div class="lv-blk b-rtbk" style=${`border-color:${SHIFT_COLORS.other}`}
      title="Backup in Route Tracker — the schedule will add it"><span>Backup</span><small>Route Tracker</small></div>`;
  }
  // rostered in Amazon (2026-12-08): Amazon's navy strip on the left, until Route Tracker has them on a route (green).
  // Amazon has them but the board doesn't: a dashed "Amazon" block (the "doesn't match Amazon" card says more)
  if (amz) {
    const tip = rosteredTip(amz);
    if (c.kind === 'empty') return html`<div class="lv-blk b-rtbk lv-amz" title=${tip}><span>Amazon</span><small>${amz.time || 'Rostered'}</small></div>`;
    return html`<div class=${'lv-blk lv-amz b-' + c.kind} style=${c.bg ? `background:${c.bg}` : ''} title=${(c.title ? c.title + ' · ' : '') + tip}>
      <span>${c.top}</span>${c.sub ? html`<small>${c.sub}</small>` : ''}</div>`;
  }
  if (c.kind === 'empty') return '';
  return html`<div class=${'lv-blk b-' + c.kind + (c.unavail ? ' b-unavail' : '')} style=${c.bg ? `background:${c.bg}` : ''} title=${c.title || undefined}>
    <span>${c.top}</span>${c.sub ? html`<small>${c.sub}</small>` : ''}</div>`;
}

const shortDate = (iso) => { const d = parseISODate(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-US',
  { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'just now');

function NotHere() {
  return html`<div class="card hero">
    <div class="hero-ico">${Icon('live', 24)}</div>
    <h2>The Live board runs on the JAJB site</h2>
    <p class="hint">Open <a href="https://jajb-ops.web.app/schedule/">jajb-ops.web.app/schedule/</a> — published weeks,
      midweek changes and their history are saved there, shared by everyone with the Schedule Builder.</p>
  </div>`;
}

// "10:05 AM" < "10:25 AM" < "1:05 PM"
const waveMins = (w) => { const m = String(w).match(/(\d{1,2}):(\d{2}) ([AP]M)/); if (!m) return 9999;
  return ((+m[1] % 12) + (m[3] === 'PM' ? 12 : 0)) * 60 + +m[2]; };

// Jose 2026-10-06: clicking a day shows THAT day's choices right away — every
// wave from the color key (a full wave, or one the day has no routes in yet,
// just gets one more route: Amazon may have handed out routes the app
// doesn't know yet), plus trainer / meeting / dispatch. Rule results show up
// front; the day-off and overtime pop-ups still come where they're needed.
const ALL_WAVES = Object.keys(WAVE_COLORS).map((w) => `${w} AM`);
const dayWaves = (info) => [...new Set([...ALL_WAVES, ...Object.keys(info.waves || {})])]
  .sort((a, b) => waveMins(a) - waveMins(b));
const waveBg = (w) => WAVE_COLORS[String(w).replace(/ [AP]M$/, '')] || SHIFT_COLORS.other;

// A rule result in one line: locked (with why), or the notes that come with it.
function RuleNote({ st, first }) {
  if (!st) return '';
  if (st.status === 'blocked') return html`<div class="lv-lock">🔒 ${st.reasons.join('; ')}</div>`;
  const warns = (st.status === 'warn' || st.status === 'full') ? st.reasons.filter((r) => !/^(6-day|overtime)/.test(r)) : [];
  return html`
    ${st.status === 'unavail' ? html`<div class="lv-note unavail">${first} asked for this day off — you'll confirm first.</div>` : ''}
    ${(st.limits || []).length ? html`<div class="lv-note confirm">${st.limits.join('; ')} — a pop-up will ask you first.</div>` : ''}
    ${warns.length ? html`<div class="lv-note warn">Allowed, but flagged: ${warns.join('; ')}</div>` : ''}`;
}

function DayShifts({ name, info, road, fills, busy, onPick, compact }) {
  const first = name.split(/\s+/)[0];
  if (!road) return html`<p class="muted"><${Spinner}/> Checking the rules…</p>`;
  if (road.status === 'blocked') return html`<${RuleNote} st=${road} first=${first} />`;
  return html`<div class="lv-dayshifts">
    <${RuleNote} st=${road} first=${first} />
    <div class=${'lv-wavebtns' + (compact ? ' compact' : '')}>
      ${dayWaves(info).map((w) => {
        const want = (info.waves || {})[w] || 0, got = fills[w] || 0;
        const state = !want ? 'new wave · +1 route' : got >= want ? 'full · +1 route' : `${got} of ${want} filled`;
        return html`<button class="lv-wavebtn" disabled=${busy} style=${`background:${waveBg(w)}`}
          aria-label=${`${w}: ${state}`} title=${state} onClick=${() => onPick(w)}>
          <b>${w}</b><small>${state}</small></button>`;
      })}
    </div>
  </div>`;
}

// One labelled action tile: a big readable title and a short "what it does".
const Act = ({ icon, title, sub, onClick, busy, tone }) => html`<button class=${'dm-act' + (tone ? ' ' + tone : '')}
  disabled=${busy} onClick=${onClick}><span class="dm-ico">${icon}</span>
  <span><b>${title}</b>${sub ? html`<small>${sub}</small>` : ''}</span></button>`;

// "13:00" -> "1:00 PM"
const ampm = (t) => { const [h, m] = String(t || '13:00').split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };

// Hours left on one day under the 7-day max (Jose 2026-10-07: he couldn't see how long a driver
// could still work, to decide on a split route). Only for days not worked yet, and only when a
// long day could reach the max. Clock-out time: the shift's time on the schedule IS the clock-in
// (Jose 2026-10-07; Amazon's departure is 40 min later), 30-min lunch, 30 minutes early — the
// same result as the Vehicle Assigner, which starts from the departure minus 40.
// Out on a route today with no clock-out yet (open_dates, 2026-10-10): today isn't "already
// worked" (doneDates, as overRisk does), and Route Tracker's clock-in times it when there is one.
function HoursLeft({ d, info, v, lim, today }) {
  if (info.date < today || doneDates(d, today).has(info.date)) return '';
  const { room, max } = roomOn(d, info.date, lim);
  const full = lim.primary_hours || 10, maxDay = lim.max_day_hours || 12;
  if (room >= maxDay) return '';
  const first = d.name.split(/\s+/)[0];
  const wd = parseISODate(info.date).toLocaleDateString('en-US', { weekday: 'long' });
  const st = /^(\d{1,2}):(\d{2})/.exec(String((d.rt_start || {})[info.date] || ''));
  const wave = st ? `${((+st[1] + 11) % 12) + 1}:${st[2]} ${+st[1] >= 12 ? 'PM' : 'AM'}`
    : (String(v).match(/^\d{1,2}:\d{2} [AP]M/) || [])[0] || dayWaves(info)[0];
  const by = clockOutBy(st ? +st[1] * 60 + +st[2] : waveMins(wave), room).by;
  const t = `${((Math.floor(by / 60) + 11) % 12) + 1}:${String(by % 60).padStart(2, '0')} ${by >= 720 ? 'PM' : 'AM'}`;
  const h = Math.floor(room * 2) / 2;   // whole or half hours, rounded down
  if (room <= 0.5) return html`<div class="dm-info warn"><b>No hours left on ${wd}.</b> Any work puts ${first} over ${max} hours in 7 days.</div>`;
  return html`<div class=${'dm-info ' + (room < full ? 'warn' : '')}>
    ${room < full
      ? html`<b>${first} can only work about ${h} hours on ${wd}</b> before going over ${max} hours in 7 days — not enough
          for a full route (${full}h). A split route works: back and clocked out by <b>${t}</b> (${wave} start).`
      : html`<b>Up to ${h} hours on ${wd}.</b> A full route fits, but a long day could go over ${max} hours —
          back and clocked out by <b>${t}</b> (${wave} start).`}</div>`;
}

// The 7 days ending the clicked day (Jose 2026-10-07): the 6 days before it, and that 7-day total
// if the driver works a full route that day — e.g. a backup day, "what if she's sent out?".
// Days not worked yet count their scheduled hours; days already worked count the real clock-out.
function SevenDays({ d, info, v, lim }) {
  const dh = d.day_hours || {}, iso = info.date;
  const at = (n) => toISODate(addDays(pd(iso), n));
  const r2 = (x) => Math.round(x * 100) / 100;
  let prior = 0;
  for (let k = 1; k <= 6; k++) prior += Number(dh[at(-k)] || 0);
  prior = r2(prior);
  const full = lim.primary_hours || 10, max = lim.max_7day_hours || 60;
  // today's open route (no clock-out yet) is not "worked" yet (doneDates, 2026-10-10)
  const worked = doneDates(d, todayISO()).has(iso), now = Number(dh[iso] || 0);
  const day = pd(iso).toLocaleDateString('en-US', { weekday: 'long' });
  const span = `${pd(at(-6)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} – ${pd(at(-1)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`;
  const tone = (t) => (t > max ? 'lv-bad' : t >= max - 6 ? 'lv-warn' : '');
  const k = cellInfo(v).kind;
  const line = worked
    ? html`Worked <b>${now}h</b> on ${day} → <b class=${tone(prior + now)}>${r2(prior + now)}h</b> in these 7 days`
    : html`With a ${full}h route on ${day}: <b class=${tone(prior + full)}>${r2(prior + full)}h</b> in 7 days${
        k === 'bk' ? html` <span class="muted">(as a backup: ${r2(prior + now)}h)</span>` : ''}`;
  return html`<div class="dm-seven">
    <div><b>${prior}h</b> in the 6 days before (${span})</div>
    <div>${line} <span class="muted">· max ${max}</span></div>
  </div>`;
}

// A comment on this day (Jose 2026-10-07): on any cell — a shift, Unavailable, an empty day.
function NoteBox({ note, busy, onSave }) {
  const [txt, setTxt] = useState(note ? note.text : '');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setTxt(note ? note.text : ''); }, [note && note.text]);
  const save = async (t) => { setSaving(true); try { await onSave(t); } finally { setSaving(false); } };
  return html`<div class="dm-note">
    ${note ? html`<div class="dm-note-old">💬 ${note.text} <span class="muted">— ${note.by || '—'}${note.at ? ', ' + new Date(note.at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''}</span></div>` : ''}
    <textarea rows="2" maxlength="500" placeholder="Add a comment about this day — everyone with the app sees it"
      value=${txt} onInput=${(e) => setTxt(e.target.value)}></textarea>
    <div class="row">
      <button class="small" disabled=${busy || saving || txt.trim() === (note ? note.text : '')} onClick=${() => save(txt)}>
        ${saving ? 'Saving…' : note ? 'Save changes' : 'Save comment'}</button>
      ${note ? html`<button class="link" disabled=${saving} onClick=${() => save('')}>Delete comment</button>` : ''}
    </div>
  </div>`;
}

// Late arrival (2026-10-08): the time they got in. It goes on the dispatch report's Late section
// (notify-only for discipline); once a report carried it, removing it here doesn't take it off.
function LateBox({ late, rec, busy, onSave }) {
  const [t, setT] = useState(late ? late.time : '');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setT(late ? late.time : ''); }, [late && late.time]);
  const save = async (v) => { setSaving(true); try { await onSave(v); } finally { setSaving(false); } };
  const sent = rec && rec.kind === 'late' && rec.reportId;
  return html`<div class="dm-note">
    ${late ? html`<div class="dm-note-old">⏰ Late — got in at <b>${late.time}</b> <span class="muted">— ${late.by || '—'}${sent ? ' · on the dispatch report' : ' · goes on the next dispatch report'}</span></div>` : ''}
    <div class="row">
      <input type="time" value=${t} onInput=${(e) => setT(e.target.value)} />
      <button class="small" disabled=${busy || saving || !t || t === (late ? late.time : '')} onClick=${() => save(fmtTime(t))}>
        ${saving ? 'Saving…' : late ? 'Change time' : 'Mark late'}</button>
      ${late ? html`<button class="link" disabled=${saving} onClick=${() => {
        if (sent && !window.confirm('This late arrival already went out with the dispatch report — removing it here won\u2019t take it off their record (that\u2019s the Discipline app). Remove it from the schedule anyway?')) return;
        save('');
      }}>Remove</button>` : ''}
    </div>
  </div>`;
}
// "13:05" → "1:05 PM"; anything else as typed
const fmtTime = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(v || ''); if (!m) return v; const h = +m[1]; return `${(h % 12) || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`; };

// "Left the company" (2026-10-09): which day they stop, what comes off, a note.
function LeftConfirm({ d, day, view, busy, onCancel, onConfirm }) {
  const open = view.days.filter((x) => x.open);
  const [from, setFrom] = useState(day);
  const [note, setNote] = useState('');
  const idx = (x) => DAY_ORDER.indexOf(x);
  const off = open.filter((x) => idx(x.day) >= idx(from) && (d.cells || {})[x.day]
    && !/^(Unavailable|Called out|No-show|Day off)$/.test(d.cells[x.day]));
  const first = d.name.split(/\s+/)[0];
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onCancel(); }}>
    <div class="edit-modal card" style="width:460px">
      <h3>${d.name} left the company</h3>
      <p class="hint">Quit or fired. From the day you pick, every shift ${first} has comes off the schedule and stops counting
        (hours, routes filled, the rules). Their name moves to the top, and those days show as an empty outline so you
        can see what to cover. Earlier days stay as they are.</p>
      <label class="fld"><span>First day they don't work</span>
        <select value=${from} onChange=${(e) => setFrom(e.target.value)}>
          ${open.map((x) => html`<option value=${x.day}>${x.day} ${shortDate(x.date)}</option>`)}
        </select></label>
      <p style="margin:8px 0">${off.length
        ? html`Comes off: ${off.map((x, i) => html`${i ? ', ' : ''}<b>${x.day}</b> ${d.cells[x.day]}`)}.`
        : html`<span class="muted">No shifts from ${from} on — nothing to take off.</span>`}</p>
      <label class="fld"><span>Note (optional)</span>
        <input type="text" maxlength="200" value=${note} placeholder="e.g. quit by text / let go"
          onInput=${(e) => setNote(e.target.value)} /></label>
      <div class="row" style="margin-top:12px">
        <button class="accent" disabled=${busy} onClick=${() => onConfirm(from, note.trim())}>${busy ? html`<${Spinner}/> Saving…` : 'Take them off the schedule'}</button>
        <button disabled=${busy} onClick=${onCancel}>Cancel</button>
      </div>
    </div>
  </div>`;
}
const DAY_ORDER = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// What one driver is doing on one day, and everything that can be done about it.
// rt = the same driver as the hours checks see them (withRouteTracker: today's open route), 2026-10-10
function CellMenu({ d, day, info, mark, busy, onClose, act, opt, fills, view, risk, note, onSaveNote, late, rec, onSaveLate, route, rt, rosterGone, inactive }) {
  const gone = mark && mark.kind === 'left';
  const v = (d.cells || {})[day] || '';
  const c = cellInfo(v);
  const kind = c.kind;
  const role = kind === 'road' ? 'road' : kind === 'bk' ? 'backup' : null;
  const first = d.name.split(/\s+/)[0];
  const date = parseISODate(info.date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const lim = view.limits || {};
  const [mtime, setMtime] = useState('13:00');
  const free = info.open && (kind === 'empty' || kind === 'off') && !gone;
  const duties = (opt && opt.duties) || {};
  const duty = (k, extra) => act('duty', { name: d.name, day, kind: k, st: duties[k], ...extra });

  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card daymodal" role="dialog" aria-label=${`${d.name}, ${date}`} data-day=${info.date} data-driver=${d.name}>
      <div class="dm-head">
        <div class="dm-who">
          <div class="dm-name">${d.name}</div>
          <div class="dm-date">${date}</div>
        </div>
        <div class="dm-now">${gone && mark.was ? html`<${Block} left=${mark.was} />`
          : kind === 'empty' && route == null ? html`<span class="muted">${gone ? 'Left the company' : 'Not scheduled'}</span>` : html`<${Block} v=${v} route=${route} why=${(d.unav_why || {})[day]} />`}</div>
        <button class="dm-x" aria-label="Close" onClick=${onClose}>×</button>
      </div>

      <div class="dm-stats">
        <div><b>${d.clock_hours ?? d.hours}h</b><span>this week${(d.act_dates || []).length
          ? html` · <span class="act-note" title="Real hours from Route Tracker's clock-outs for these days; planned hours for the rest">actual through ${new Date(d.act_dates[d.act_dates.length - 1] + 'T12:00').toLocaleDateString('en-US', { weekday: 'short' })}</span>` : ''}</span></div>
        <div class=${(d.max7 ?? 0) > (lim.max_7day_hours || 60) - 6 ? 'hot' : ''}><b>${d.max7 ?? '—'}h</b><span>most in any 7 days (max ${lim.max_7day_hours || 60})</span></div>
        <div class=${d.streak >= (lim.max_consecutive || 5) ? 'hot' : ''}><b>${d.streak}</b><span>days in a row (usual max ${lim.max_consecutive || 5})</span></div>
      </div>

      <${SevenDays} d=${rt || d} info=${info} v=${v} lim=${lim} />
      ${risk && risk.hot.includes(info.date) ? html`<div class="dm-info warn dm-over"><${RiskInfo} d=${d} risk=${risk} iso=${info.date} /></div>` : ''}
      ${info.open && kind !== 'disp' && kind !== 'meet' && kind !== 'mark' ? html`<${HoursLeft} d=${rt || d} info=${info} v=${v} lim=${lim} today=${todayISO()} />` : ''}
      ${kind === 'trainer' || kind === 'trainee' ? html`<div class="dm-info">${kind === 'trainer'
        ? html`<b>Trainer</b> — rides along with <b>${c.partner}</b> on the ${c.top} route.`
        : html`<b>Trainee</b> — drives the ${c.top} route with trainer <b>${c.partner}</b>.`}</div>` : ''}
      ${mark ? html`<div class="dm-info warn"><b>${c.top}</b>${mark.was ? ` — was a ${mark.was}` : ''}${mark.note ? html` · “${mark.note}”` : ''}</div>` : ''}
      ${!info.open ? html`<div class="dm-info">The station is closed this day.</div>` : ''}
      <div class="dm-sec">Comment</div>
      <${NoteBox} note=${note} busy=${busy} onSave=${onSaveNote} />
      ${(role || kind === 'trainer' || kind === 'trainee' || late) && info.date <= todayISO() ? html`
        <div class="dm-sec">Late arrival</div>
        <${LateBox} late=${late} rec=${rec} busy=${busy} onSave=${onSaveLate} />` : ''}

      ${role ? html`
        <div class="dm-sec">Change this shift</div>
        <div class="dm-grid">
          <${Act} icon="⇄" title="Give it to someone else" sub=${`Pick who takes this ${role === 'road' ? 'route' : 'backup'}`} busy=${busy}
            onClick=${() => act('move', { day, role, fromName: d.name })} />
          <${Act} icon="🕑" title="Change wave" sub="Move to another start time — the route count goes along" busy=${busy}
            onClick=${() => act('wave', { day, name: d.name })} />
          ${role === 'road'
            ? html`<${Act} icon="↓" title="Make it a backup" sub="Same wave — the route stays open" busy=${busy}
                onClick=${() => act('role', { name: d.name, day, to: 'backup' })} />`
            : html`<${Act} icon="↑" title="Make it a route" sub="Checked like any new route" busy=${busy}
                onClick=${() => act('role', { name: d.name, day, to: 'road' })} />`}
        </div>
        <div class="dm-sec">${first} isn't coming</div>
        <div class="dm-grid">
          <${Act} icon="☎" title="Called out" sub="They called in — the slot opens" busy=${busy}
            onClick=${() => act('mark', { name: d.name, day, kind: 'callout' })} />
          <${Act} icon="✕" title="No-show" sub="Didn't show, didn't call" busy=${busy}
            onClick=${() => act('mark', { name: d.name, day, kind: 'noshow' })} />
          <${Act} icon="−" title="Remove the shift" sub="Leave the slot open" tone="dm-danger" busy=${busy}
            onClick=${() => act('remove', { day, role, fromName: d.name })} />
        </div>
        <div class="dm-sec">Training</div>
        <div class="dm-grid two">
          <${Act} icon="🎓" title=${`${first} trains someone`} sub=${`Pick the trainee — this ${role === 'road' ? 'route' : 'backup'} becomes the ride-along`}
            busy=${busy} onClick=${() => act('pair', { name: d.name, day, as: 'trainer' })} />
          <${Act} icon="🎓" title=${`${first} is a trainee`} sub=${role === 'road' ? 'Pick the trainer — they ride along on this route' : 'Pick the trainer — the backup becomes their route'}
            busy=${busy} onClick=${() => act('pair', { name: d.name, day, as: 'trainee' })} />
        </div>` : ''}
      ${kind === 'trainer' && c.partner === 'ride-along' ? html`<div class="dm-grid one">
        <${Act} icon="🎓" title="Pick the trainee" sub=${`Who ${first} rides along with`} busy=${busy}
          onClick=${() => act('pair', { name: d.name, day, as: 'trainer' })} /></div>` : ''}

      ${kind === 'trainer' || kind === 'trainee' ? html`<div class="dm-grid">
        <${Act} icon="🕑" title="Change wave" sub=${c.partner && c.partner !== 'ride-along' ? `Moves with ${c.partner} — the route count goes along` : 'Move to another start time'} busy=${busy}
          onClick=${() => act('wave', { day, name: d.name })} />
        <${Act} icon="−" title="End this training pair" sub=${kind === 'trainer' ? `${c.partner} drives alone; ${first} is off that day` : `${first} drives alone; ${c.partner} is off that day`}
          tone="dm-danger" busy=${busy} onClick=${() => act('unduty', { name: d.name, day })} /></div>` : ''}
      ${kind === 'disp' || kind === 'meet' ? html`<div class="dm-grid one">
        <${Act} icon="−" title=${kind === 'disp' ? 'Take off dispatch' : 'Take out of the meeting'} sub="The day becomes free"
          tone="dm-danger" busy=${busy} onClick=${() => act('unduty', { name: d.name, day })} /></div>` : ''}
      ${mark && !gone && mark.was && (mark.kind === 'callout' || mark.kind === 'noshow') ? html`<div class="dm-grid one">
        <${Act} icon="↩" title="Back on the schedule" sub=${`Changed their mind — the ${mark.kind === 'noshow' ? 'no-show' : 'call-off'} comes off and the ${mark.was} goes back to ${first}`}
          busy=${busy} onClick=${() => act('clear', { name: d.name, day, restore: true })} /></div>` : ''}
      ${mark && !gone ? html`<div class="dm-grid one"><${Act} icon="↺" title="Clear this mark" sub="Doesn't put the shift back"
        busy=${busy} onClick=${() => act('clear', { name: d.name, day })} /></div>` : ''}
      ${gone ? html`
        <p class="hint" style="margin:10px 0 6px">${first} left the company${d.left ? ` — off the schedule from ${d.left}` : ''}.
          ${mark.was ? `This ${mark.was.toLowerCase().includes('backup') ? 'backup' : 'shift'} is open: give it to someone from “Who can work extra?”.` : ''}${mark.note ? ` Note: ${mark.note}` : ''}</p>
        <div class="dm-grid one"><${Act} icon="↺" title="Put back on the schedule" sub="Marked by mistake, or they came back — their shifts aren't put back"
          busy=${busy} onClick=${() => act('unleft', { name: d.name })} /></div>` : ''}

      ${free ? html`
        <div class="dm-sec">Put ${first} on a route</div>
        <${DayShifts} name=${d.name} info=${info} road=${opt ? opt.road : null} fills=${fills} busy=${busy}
          onPick=${(w) => act('wave-add', { name: d.name, day, wave: w, road: opt && opt.road })} />

        <div class="dm-sec">Or another duty</div>
        ${!opt ? html`<p class="muted"><${Spinner}/> Checking the rules…</p>` : html`<div class="dm-duties">
          <div class="dm-duty">
            <span class="lv-sw" style=${`background:${SHIFT_COLORS.trainer}`}>Trainer</span>
            ${duties.trainer && duties.trainer.status === 'blocked' ? html`<${RuleNote} st=${duties.trainer} first=${first} />` : html`
              <button class="small" disabled=${busy} onClick=${() => act('pair', { name: d.name, day, as: 'trainer' })}>Pick the trainee…</button>
              <${RuleNote} st=${duties.trainer} first=${first} />`}
          </div>
          <div class="dm-duty">
            <span class="lv-sw" style=${`background:${SHIFT_COLORS.trainer}`}>Trainee</span>
            ${opt.road && opt.road.status === 'blocked' ? html`<${RuleNote} st=${opt.road} first=${first} />` : html`
              <button class="small" disabled=${busy} onClick=${() => act('pair', { name: d.name, day, as: 'trainee' })}>Pick the trainer…</button>
              <span class="muted">${first} drives, the trainer rides along</span>`}
          </div>
          <div class="dm-duty">
            <span class="lv-sw" style=${`background:${SHIFT_COLORS.meet}`}>Meeting</span>
            ${duties.meeting && duties.meeting.status === 'blocked' ? html`<${RuleNote} st=${duties.meeting} first=${first} />` : html`
              <input type="time" value=${mtime} onInput=${(e) => setMtime(e.target.value)} aria-label="Meeting time" />
              <button class="small" disabled=${busy} onClick=${() => duty('meeting', { time: ampm(mtime) })}>Add ${ampm(mtime)} meeting</button>
              <${RuleNote} st=${duties.meeting} first=${first} />`}
          </div>
          <div class="dm-duty">
            <span class="lv-sw" style=${`background:${SHIFT_COLORS.disp}`}>Dispatch</span>
            ${duties.dispatch && duties.dispatch.status === 'blocked' ? html`<${RuleNote} st=${duties.dispatch} first=${first} />` : html`
              <button class="small" disabled=${busy} onClick=${() => duty('dispatch')}>Put on dispatch (${lim.dispatch_hours || 12}h)</button>
              <${RuleNote} st=${duties.dispatch} first=${first} />`}
          </div>
        </div>`}
        ${kind === 'empty' ? html`<div class="dm-grid one" style="margin-top:12px">
          <${Act} icon="☀" title=${`${first} asked for ${day} off`} sub="Marks the day off" busy=${busy}
            onClick=${() => act('mark', { name: d.name, day, kind: 'off' })} /></div>` : ''}` : ''}

      ${kind === 'disp' || kind === 'meet' || kind === 'trainer' || kind === 'trainee' || role || mark || free ? '' : html`<p class="muted">Nothing to change here.</p>`}
      ${info.open && !d.left ? html`<div class="dm-sec">${first} left the company</div>
        ${rosterGone && role && inactive ? html`<div class="dm-info warn">Amazon doesn't have ${first} as active. If this shift isn't happening,
          use “Remove the shift” or “Give it to someone else” above. The button below is only for someone who really left.</div>`
        : rosterGone && role ? html`<div class="dm-info warn">The roster says ${first} no longer works here, but this shift is still under them
          (Route Tracker still lists it). If that's right, take them off below.</div>` : ''}
        <div class="dm-grid one"><${Act} icon="⏏" title="Quit or fired" sub=${`Every shift from ${day} on comes off — the slots open up`}
          tone="dm-danger" busy=${busy} onClick=${() => act('left', { name: d.name, day })} /></div>` : ''}
      ${busy ? html`<p class="muted" style="margin-top:10px"><${Spinner}/> Saving…</p>` : ''}
    </div>
  </div>`;
}

// Click on a name: the driver's week, each free day with its waves.
// onBackup (the "Add a driver to this week" picker, card #3573): a Backup button on each free day too,
// and it stays open so several days can be given one after another.
// fillsOn / counted: a day's wave fills and counts as the board shows them (without gone drivers).
function WeekShifts({ d, view, opts, busy, onClose, onPick, onBackup, fillsOn, counted }) {
  const first = d.name.split(/\s+/)[0];
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card">
      <h3>${onBackup ? `${d.name} is on this week — give them shifts` : `Give ${d.name} a shift`}</h3>
      <p class="hint">${d.clock_hours ?? d.hours}h this week · most in any 7 days ${d.max7 ?? '—'}h. ${onBackup
        ? 'Pick a wave (a route) or Backup on each day they work — a full wave just gets one more route. Close when done.'
        : 'Pick a wave on a free day — a full wave just gets one more route. To make a backup, click the shift in the table afterwards.'}</p>
      ${opts && opts.error ? html`<${Banner} kind="err">${opts.error.message}<//>` : ''}
      <div class="lv-week">
        ${view.days.filter((x) => x.open).map((info) => {
          const v = (d.cells || {})[info.day] || '';
          const k = cellInfo(v).kind;
          const dd = opts && opts.data ? opts.data.days.find((x) => x.day === info.day) : null;
          return html`<div class="lv-weekrow">
            <div class="lv-weekday"><b>${info.day}</b> <span class="muted">${shortDate(info.date)}</span></div>
            <div>${k !== 'empty' && k !== 'off'
              ? html`<div style="max-width:150px"><${Block} v=${v} /></div>`
              : html`<${DayShifts} compact name=${d.name} info=${info} road=${dd ? dd.road : null}
                  fills=${fillsOn(info)} busy=${busy} onPick=${(w) => onPick(info.day, w, dd && dd.road)} />
                ${onBackup && dd && dd.backup && dd.backup.status !== 'blocked' ? html`<button class="small lv-bkadd" disabled=${busy}
                  onClick=${() => onBackup(info.day, dd.backup)}>+ Backup${dd.backup.over_target && counted(info).backup_filled >= info.backup ? ' (over the day’s backups)' : ''}</button>` : ''}`}</div>
          </div>`;
        })}
      </div>
      <div class="row" style="margin-top:12px">
        <button disabled=${busy} onClick=${onClose}>Close</button>
        ${busy ? html`<span><${Spinner}/> Saving…</span>` : ''}
      </div>
    </div>
  </div>`;
}

// "Add a driver to this week" (card #3573): the active drivers who aren't rows of the week
// (lib/add-to-week.js notOnWeek), an "excluded" tag on the standing exclude list's names.
function AddToWeek({ list, busy, ready, loaded, onClose, onPick, namesOf }) {
  const [q, setQ] = useState('');
  const shown = list.filter((c) => nameMatch(q, c.name, namesOf(c.name, c.tid)));
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card">
      <h3>Add a driver to this week</h3>
      <p class="hint">Active drivers who aren't on this week. They join this week only — then pick their days.${' '}
        <b>excluded</b> = on the exclude list: future builds still leave them out.</p>
      <input type="search" placeholder="Search a driver…" value=${q} onInput=${(e) => setQ(e.target.value)}
        aria-label="Search a driver by name" style="width:100%;margin-bottom:8px" />
      ${!loaded ? html`<p class="muted">The active roster couldn't be read — try again in a moment.</p>`
        : !list.length ? html`<p class="muted">Every active driver is already on this week.</p>`
        : !shown.length ? html`<p class="muted">No driver matches “${q}”.</p>` : ''}
      <div class="cand-group">
        ${shown.map((c) => html`<div class="cand">
          <button class="cand-pick" disabled=${busy || !ready} onClick=${() => onPick(c)}>+ ${c.name}</button>
          ${c.excluded ? html`<span class="chip off-chip" title="On the exclude list — added to this week only">excluded</span>` : ''}
        </div>`)}
      </div>
      <div class="row" style="margin-top:12px">
        <button disabled=${busy} onClick=${onClose}>Close</button>
        ${busy ? html`<span><${Spinner}/> Saving…</span>` : !ready ? html`<span class="muted"><${Spinner}/> Loading the rules engine…</span>` : ''}
      </div>
    </div>
  </div>`;
}

// A training pair from either side (Jose 2026-10-29): req = {name, day, as: 'trainer' | 'trainee'}.
// Anyone can be picked, on the schedule that day or not; whatever the two had that day turns
// into the pair (the engine's set_pair). A pick with no route between them asks for the wave.
const PAIR_GROUPS = [['ok', 'No rule breaks'], ['warn', 'Goes past a soft limit (flagged)'],
  ['confirm', 'Overtime — after a pop-up'], ['confirm6', '6 days out of 7 — after a pop-up'],
  ['blocked', 'Can\'t — compliance rule, or already in a pair']];
function PairPicker({ req, info, busy, onClose, onPick, namesOf, gone }) {
  const [st, setSt] = useState({ loading: true });
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState(null);       // a pick that still needs its wave
  const [showBlocked, setShowBlocked] = useState(false);
  useEffect(() => {
    let alive = true;
    liveRequest('pair_options', { name: req.name, day: req.day, as: req.as }).then((m) => {
      if (alive) setSt(m.ok ? { data: m.data } : { error: m.error.message });
    });
    return () => { alive = false; };
  }, [req.name, req.day, req.as]);
  const first = req.name.split(/\s+/)[0];
  const pickWhat = req.as === 'trainer' ? 'trainee' : 'trainer';
  const data = st.data, me = data && data.me;
  const meBlocked = me && me.status === 'blocked';
  const qf = q.trim();
  const list = data ? pairList(data.candidates, req.day, gone, (c) => nameMatch(q, c.name, namesOf(c.name))) : [];
  // what they have that day, and what the pair does with it
  const now = (c) => (c.state === 'road' ? `${c.current} route` : c.current || 'Not scheduled');
  const how = (c) => {
    if (req.as === 'trainer') {
      if (c.state === 'road') return 'keeps this route, drives it';
      if (c.takes) return `takes ${first}'s route`;
      return c.state === 'backup' ? 'the backup becomes their route' : 'gets a route';
    }
    if (c.state === 'road') return c.takes ? `${first} takes this route — ${c.name.split(/\s+/)[0]} rides along` : 'this route is left open — rides along';
    return c.state === 'backup' ? 'the backup becomes the ride-along' : 'rides along';
  };
  const pick = (c) => (c.wave ? onPick(c, null, me) : setChosen(c));
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card pair-modal">
      <h3>${req.as === 'trainer' ? `Who does ${first} train?` : `Who trains ${first}?`} <span class="muted">— ${req.day} ${shortDate(info.date)}</span></h3>
      <p class="hint">${req.as === 'trainer'
        ? html`Pick the trainee — anyone, scheduled that day or not. ${first} rides along with them${data && data.state === 'road' ? html`; ${first}'s route goes to the trainee (or opens up if the trainee already drives one)` : data && data.state === 'backup' ? html`; ${first}'s backup becomes the ride-along` : ''}.`
        : html`Pick the trainer — anyone, scheduled that day or not. ${first} drives, the trainer rides along${data && data.state === 'backup' ? html`; ${first}'s backup becomes the route` : ''}. A trainer already working that day just switches over.`}</p>
      ${st.loading ? html`<p class="muted"><${Spinner}/> Checking every driver…</p>` : ''}
      ${st.error ? html`<${Banner} kind="err">${st.error}<//>` : ''}
      ${meBlocked ? html`<div class="lv-lock">🔒 ${first} can't: ${me.reasons.join('; ')}</div>` : me ? html`<${RuleNote} st=${me} first=${first} />` : ''}
      ${chosen ? html`<div class="pair-wave">
        <b>Which wave does ${req.as === 'trainer' ? chosen.name : first} drive?</b>
        <span class="muted"> Neither of them has a route on ${req.day} yet.</span>
        <div class="lv-wavebtns compact" style="margin-top:8px">
          ${dayWaves(info).map((w) => html`<button class="lv-wavebtn" disabled=${busy} style=${`background:${waveBg(w)}`}
            onClick=${() => onPick(chosen, w, me)}><b>${w}</b></button>`)}
        </div>
        <button class="link" style="margin-top:6px" onClick=${() => setChosen(null)}>← pick someone else</button>
      </div>` : data && !meBlocked ? html`
        <input type="search" placeholder=${`Search for the ${pickWhat}…`} value=${q} onInput=${(e) => setQ(e.target.value)}
          style="width:100%;margin-top:8px" />
        ${PAIR_GROUPS.map(([status, label]) => {
          const g = list.filter((c) => candGroup(c) === status);
          if (!g.length) return '';
          if (status === 'blocked' && !showBlocked && !qf) {
            return html`<p class="muted"><button class="link" onClick=${() => setShowBlocked(true)}>Show the ${g.length} who can't (and why)</button></p>`;
          }
          return html`<div class="cand-group">
            <h4 class=${'cand-h ' + groupClass(status)}>${label} (${g.length})</h4>
            ${g.map((c) => {
              const meta = TIER_META[c.cls] || TIER_META.free;
              return html`<div class=${'cand ' + groupClass(status)}>
                <button class="cand-pick" disabled=${busy || status === 'blocked'} onClick=${() => pick(c)}>${status === 'blocked' ? '🔒 ' : '+ '}${c.name}</button>
                ${isOff(c) ? html`<span class="chip off-chip" title=${(c.reasons || [])[0] || ''}>Unavailable</span>` : ''}
                <span class="chip ${meta.chip}">${meta.short}</span>
                <span class="cand-now"><b>${now(c)}</b> · ${how(c)}</span>
                ${(c.reasons || []).length ? html`<div class="cand-why">${c.reasons.join('; ')}</div>` : ''}
              </div>`;
            })}
          </div>`;
        })}
        ${!list.length ? html`<p class="muted">${qf ? `Nobody matches “${q.trim()}”.` : 'Nobody to list.'}</p>` : ''}` : ''}
      <div class="row" style="margin-top:12px">
        <button disabled=${busy} onClick=${onClose}>Cancel</button>
        ${busy ? html`<span><${Spinner}/> Saving…</span>` : ''}
      </div>
    </div>
  </div>`;
}

function MarkDialog({ req, busy, onClose, onSave }) {
  const [kind, setKind] = useState(req.kind);
  const [note, setNote] = useState('');
  const [excused, setExcused] = useState(false);   // 2026-10-08: on the report, no attendance points
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card">
      <h3>${req.name} — ${req.day}</h3>
      <p class="hint">Their shift that day comes off and the slot shows as <b>open</b>, so you can fill it.
        The day then counts as a day off for the rules.</p>
      ${MARKS.map(([k, label, sub]) => html`<label class="row lv-radio">
        <input type="radio" name="mk" checked=${kind === k} onChange=${() => setKind(k)} />
        <span><b>${label}</b> <span class="muted">${sub}</span></span></label>`)}
      ${kind === 'callout' ? html`<label class="row lv-radio" style="margin-left:24px">
        <input type="checkbox" checked=${excused} onChange=${(e) => setExcused(e.target.checked)} />
        <span><b>Excused</b> <span class="muted">Still goes on the dispatch report, with no attendance points.</span></span></label>` : ''}
      <label class="fld" style="margin-top:10px"><span>Note (optional)</span>
        <input type="text" maxlength="200" value=${note} onInput=${(e) => setNote(e.target.value)}
          placeholder="e.g. sick, family emergency" style="width:100%" /></label>
      <div class="row" style="margin-top:12px">
        <button disabled=${busy} onClick=${onClose}>Cancel</button>
        <button class="primary" disabled=${busy} onClick=${() => onSave(kind, note, kind === 'callout' && excused)}>Save</button>
        ${busy ? html`<span><${Spinner}/> Saving…</span>` : ''}
      </div>
    </div>
  </div>`;
}

// How long the "Undo" bar stays under "Who can work extra?" after a pick (Jose 2026-10-23)
const PICK_UNDO_MS = 10000;
// "Added Ann Lee — Sat route. Undo (8)": stuck to the bottom of the list, counts down, then goes.
// picked = {name, day, role, at}; onUndo takes the shift off again (the engine's undo).
function PickUndo({ picked, busy, onUndo, onGone }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n - picked.at >= PICK_UNDO_MS) onGone();
    }, 250);
    return () => clearInterval(t);
  }, [picked]);
  const left = Math.max(0, Math.ceil((PICK_UNDO_MS - (now - picked.at)) / 1000));
  return html`<div class="cand-undo" role="status">
    <span>Added <b>${picked.name}</b> — ${picked.day} ${picked.role === 'road' ? 'route' : 'backup'}.</span>
    <button class="small" disabled=${busy} onClick=${onUndo}>Undo (${left})</button>
  </div>`;
}

// "Who can work extra?" — every driver checked against the rules for one
// day and role, safest first. picked (optional): the last pick, still undoable (PickUndo).
// extra / onPickExtra (card #3573): active drivers not on the week, below the list (notOnWeek)
function Finder({ view, finder, setFinder, ready, rev, busy, onPick, picked, onUndoPick, onPickGone, gone = () => false,
  extra = [], onPickExtra, counted = (dd) => dd }) {
  const [st, setSt] = useState(null);
  const days = view.days.filter((x) => x.open);
  const info = counted(view.days.find((x) => x.day === finder.day));   // the same counts as the day (without gone drivers)
  useEffect(() => {
    if (!ready || !finder.day) { setSt(null); return undefined; }
    let alive = true;
    setSt({ loading: true });
    liveRequest('candidates', { day: finder.day, role: finder.role }).then((m) => {
      if (alive) setSt(m.ok ? { list: m.data.candidates } : { error: m.error.message });
    });
    return () => { alive = false; };
  }, [ready, rev, finder.day, finder.role]);

  const open = info ? (finder.role === 'road' ? info.routes - info.routes_filled : info.backup - info.backup_filled) : 0;
  const list = ((st && st.list) || []).filter((c) => !gone(c.name, finder.day));   // left the company (2026-11-22)
  const groups = [['ok', 'Can work — no rule breaks'], ['warn', 'Can work — goes past a soft limit (flagged)'],
    ['confirm', 'Overtime — can work after a pop-up'],
    ['confirm6', '6 days out of 7 — can work after a pop-up'],
    ['blocked', 'Can\'t — compliance rule (12h a day, 60h in 7 days, 7 days in 7, clashes)']];
  const [showBlocked, setShowBlocked] = useState(false);
  return html`<div class="card" id="lv-finder">
    <h2>Who can work extra?</h2>
    <div class="row" style="margin:8px 0">
      <select value=${finder.day || ''} onChange=${(e) => setFinder({ ...finder, day: e.target.value })}>
        ${days.map((x) => html`<option value=${x.day}>${x.day} ${shortDate(x.date)}</option>`)}
      </select>
      <select value=${finder.role} onChange=${(e) => setFinder({ ...finder, role: e.target.value })}>
        <option value="road">a route</option><option value="backup">a backup</option>
      </select>
      ${info ? html`<span class=${open > 0 ? 'lv-open' : 'muted'}>${open > 0
        ? `${open} open ${finder.role === 'road' ? 'route' : 'backup'}${open === 1 ? '' : 's'} on ${finder.day}`
        : `${finder.day}'s ${finder.role === 'road' ? `${info.routes} routes` : `${info.backup} backups`} are all filled`}</span>` : ''}
    </div>
    ${!ready ? html`<p class="muted"><${Spinner}/> Loading the rules engine…</p>` : ''}
    ${st && st.loading ? html`<p class="muted"><${Spinner}/> Checking every driver…</p>` : ''}
    ${st && st.error ? html`<${Banner} kind="err">${st.error}<//>` : ''}
    ${groups.map(([status, label]) => {
      const g = list.filter((c) => candGroup(c) === status);
      if (!g.length) return '';
      if (status === 'blocked' && !showBlocked) {
        return html`<p class="muted"><button class="link" onClick=${() => setShowBlocked(true)}>Show the ${g.length} who can't (and why)</button></p>`;
      }
      return html`<div class="cand-group">
        <h4 class=${'cand-h ' + groupClass(status)}>${label} (${g.length})</h4>
        ${g.map((c) => {
          const meta = TIER_META[c.cls] || TIER_META.free;
          return html`<div class=${'cand ' + groupClass(status)}>
            <button class="cand-pick" disabled=${busy || status === 'blocked'}
              onClick=${() => onPick(c, open > 0)}>${status === 'blocked' ? '🔒 ' : '+ '}${c.name}</button>
            ${isOff(c) ? html`<span class="chip off-chip" title=${(c.reasons || [])[0] || ''}>Unavailable</span>` : ''}
            <span class="chip ${meta.chip}">${meta.short}</span>
            <span class="cand-hours"><b>${c.road_days.length + c.backup_days.length} days</b> · ${c.hours}h → ${c.new_hours}h</span>
            ${(c.reasons || []).length ? html`<div class="cand-why">${c.reasons.join('; ')}</div>` : ''}
            ${(c.notes || []).length ? html`<div class="cand-note">${c.notes.join('; ')}</div>` : ''}
          </div>`;
        })}
      </div>`;
    })}
    ${st && st.list && extra.length && onPickExtra ? html`<div class="cand-group">
      <h4 class="cand-h">Not on this week — added by hand (${extra.length})</h4>
      ${extra.map((c) => html`<div class="cand">
        <button class="cand-pick" disabled=${busy} onClick=${() => onPickExtra(c, open > 0)}>+ ${c.name}</button>
        ${c.excluded ? html`<span class="chip off-chip" title="On the exclude list — added to this week only">excluded</span>` : ''}
        <span class="cand-hours">joins this week, then gets this ${finder.role === 'road' ? 'route' : 'backup'}</span>
      </div>`)}
    </div>` : ''}
    ${picked ? html`<${PickUndo} picked=${picked} busy=${busy} onUndo=${onUndoPick} onGone=${onPickGone} />` : ''}
  </div>`;
}

export function LiveBoard() {
  if (!canLive()) return html`<${NotHere} />`;
  return html`<${Board} />`;
}

function Board() {
  const [weeks, setWeeks] = useState(null);      // the published weeks only (knownPrevRev reads them)
  const [futs, setFuts] = useState([]);          // weeks not built yet: futureWeeks()
  const [sel, setSel] = useState(null);
  const [data, setData] = useState(null);      // {meta, summary, rev, remote?} (engine state: engJson below)
  const [rep, setRep] = useState(null);        // the engine's report for data.rev
  const [eng, setEng] = useState({ status: 'idle', rev: null, error: null });
  const [metaLive, setMetaLive] = useState(null);
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [cell, setCell] = useState(null);      // {name, day}
  const [adder, setAdder] = useState(null);    // {name}
  const [waver, setWaver] = useState(null);    // {day, name}
  const [counter, setCounter] = useState(null);  // a day whose route / backup counts are being set
  const [mover, setMover] = useState(null);    // {day, role, fromName}
  const [moverCands, setMoverCands] = useState(null);
  const [marker, setMarker] = useState(null);  // {name, day, kind}
  const [pairer, setPairer] = useState(null);  // {name, day, as}: the training-pair picker
  const [lefter, setLefter] = useState(null);  // {name, day}: the "left the company" dialog
  const [confirm, setConfirm] = useState(null);
  const [limit, setLimit] = useState(null);     // the overtime pop-up
  const [rosterTip, setRosterTip] = useState(false);   // the Roster to Amazon how-to (2026-10-09)
  const [weekTip, setWeekTip] = useState(false);       // the Week to Amazon how-to (2026-10-09)
  const [opts, setOpts] = useState(null);       // add_options for the driver whose day/week is open
  const [finder, setFinder] = useState({ day: null, role: 'road' });
  const [picked, setPicked] = useState(null);  // the last "Who can work extra?" pick, undoable for a few seconds
  const [showLog, setShowLog] = useState(false);
  const [sortBy, setSortBy] = useState(readSort);   // 'tier' | 'name'
  const [q, setQ] = useState('');                   // name search
  const [dayF, setDayF] = useState([]);             // day filter: only drivers working every picked day
  const [postAt, setPostAt] = useState(null);       // the VET / VTO form's day while it's open at the top (null: closed)
  const [bkOnly, setBkOnly] = useState(false);      // "Backups only": on backup every picked day (no day: any day)
  const [vanF, setVanF] = useState('');             // van certification filter (2026-11-11): '' | 'CDV' | 'EDV' (EDV covers CDV)
  const [certOf, setCertOf] = useState(null);       // (name, tid) -> "EDV" | "CDV" | "" | null, from dispatch/lists.driverInfo
  const [goneOf, setGoneOf] = useState(() => () => false);   // (name, tid, ISO) -> left the company? (lib/inactive.js)
  const [showGone, setShowGone] = useState(false);  // "Show drivers who left" (2026-11-22): their empty rows too
  const [active, setActive] = useState(null);       // activeListOnce(): the active drivers (card #3573)
  const [excl, setExcl] = useState([]);             // standing exclude list, read only (the "excluded" tag)
  const [extraPick, setExtraPick] = useState(false);   // the "Add a driver to this week" picker open
  const [leftHide, setLeftHideState] = useState(() => loadLeftHide(myUid()));   // the "Left the company" box folded (left-hide.js)
  const setLeftHide = (v) => { setLeftHideState(v); saveLeftHide(myUid(), v); };
  const [idsOf, setIdsOf] = useState(null);         // lib/driver-identity.js driverIds (null = names as filed)
  const [namesOf, setNamesOf] = useState(() => () => []);    // (name, tid) -> their other names, for the search (lib/driver-search.js)
  const [mode, setMode] = useState(readMode);       // a phone: 'day' (one day's list) | 'week' (the grid)
  const [pday, setPday] = useState(null);           // the day the Day view shows (null: firstDay)
  const small = useSmall();
  const [pop, setPop] = useState(null);             // the over-60 card: {name, iso, left, top, up}
  const [notes, setNotes] = useState({});           // comments on shifts: {"<ISO day>|<name>": {text, by, at}}
  const [confirms, setConfirms] = useState({});     // "not in Route Tracker" answers
  const [actDocs, setActDocs] = useState({});       // Route Tracker's actual_hours docs {cur, prev}
  const [att, setAtt] = useState([]);               // attendance records of the week (call-offs / no-shows)
  const [lates, setLates] = useState({});           // late arrivals: {"<ISO day>|<name>": {time, by, at}}
  const [locks, setLocks] = useState({});           // locked days (2026-11-20): read-only once the week is published
  const autoTried = useRef(new Set());              // dispatch's records already marked (or tried) here
  const confirmsFresh = useRef(false);              // the answers came from the server, not the Hub's cache (#4413)
  // re-checked once a minute (2026-10-10): today's RTS lines (the 12-hour day's shows an hour before)
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNowMs(Date.now()), 60000); return () => clearInterval(t); }, []);
  // Amazon van certifications (2026-11-11): the cloud roster's, via dispatch/lists.driverInfo.cert
  useEffect(() => {
    let alive = true;
    activeListOnce().then((x) => {
      if (alive && x) setGoneOf(() => inactiveIndex(x));   // the roster, read fresh each time the board opens
      if (alive && x) setActive(x);                          // "Add a driver to this week" (card #3573)
      if (alive && x) setIdsOf(driverIds(x.info));            // Transporter IDs + old names (#1714)
      if (alive && x) setNamesOf(() => otherNames(x));
      if (alive && x && x.info && Object.values(x.info).some((d) => d && 'cert' in d)) setCertOf(() => certIndex(x.info));
    })
      .catch(() => {});
    // the standing exclude list: only for the "excluded" tag — read here, never written
    storeGet('standing/config.json').then((c) => { if (alive && c && Array.isArray(c.exclude)) setExcl(c.exclude); }, () => {});
    return () => { alive = false; };
  }, []);

  // async work reads the newest values through refs
  const R = useRef({});
  Object.assign(R.current, { sel, data, rep, eng, metaLive, busy, weeks, futs });
  const isFuture = (w) => !!w && (R.current.futs || []).some((x) => x.week === w);
  // "Doesn't match Amazon" (2026-12-04, card #4010): today's and tomorrow's Amazon roster + pushes, while shown
  // today + tomorrow; a future week too (Saturday: tomorrow is next week's Sunday) - there only for the rostered mark
  const cxSt = useCortexWatch(sel ? cortexDates(sel, todayISO()) : []);
  const [cxSending, setCxSending] = useState(false);
  const saving = useRef(false);
  // Speed (2026-10-08): the grid shows a version as soon as it's known and the engine catches up
  // behind it. data = {meta, summary, rev} on screen; the engine state saved with it is kept apart.
  const engJson = useRef(null);      // {week, rev, json}: the saved engine state of a version
  const smLive = useRef(null);       // {week, rev, json}: the newest summary doc from the watch
  const engGen = useRef(0);          // bumped by every engine load: an older load never lands on a newer one
  const engJob = useRef(null);       // the engine load in flight: {gen, week, promise}
  const pendingSync = useRef(false); // an engine reload asked for while saving / loading: done right after
  const toasted = useRef(0);         // the last rev announced as someone else's change
  const lateT = useRef(null);
  const pre = useRef(null);          // this week, read while the week list loads (the usual pick)

  async function refreshWeeks(pick) {
    try {
      const ws = await liveWeeks(80);
      const fw = futureWeeks(ws);
      R.current.futs = fw; setFuts(fw);
      setWeeks(ws);
      if (pick) {
        const t = sundayOf(todayISO());
        setSel((ws.find((w) => w.week === t) || fw.find((w) => w.week === t) || ws[0] || fw[0] || {}).week || null);
      }
    } catch (e) { setErr('Could not read the published weeks: ' + (e.message || e)); setWeeks([]); }   // no future weeks either: can't tell which are built
  }
  useEffect(() => {
    warmup();   // the rules engine (Python) starts loading now, alongside the reads
    const t = sundayOf(todayISO());
    pre.current = { week: t, p: liveWeek(t).catch(() => null) };
    refreshWeeks(true);
    return () => { engGen.current++; clearTimeout(lateT.current); };
  }, []);

  // last week's rev as the week list showed it: null = not published, undefined = can't tell
  const knownPrevRev = (week) => {
    const pw = prevISO(week), ws = R.current.weeks;
    if (!ws) return undefined;
    const w = ws.find((x) => x.week === pw);
    if (w) return w.rev;
    return ws.length < 80 || ws.some((x) => x.week < pw) ? null : undefined;
  };

  const announce = (ml) => {
    if (!ml || ml.rev <= toasted.current) return;
    toasted.current = ml.rev;
    toast(`${ml.by || 'Someone'} changed this week — showing the latest.`);
  };

  // A version of the week on screen. The grid draws its saved summary until the engine has it.
  function show(week, nd, json) {
    R.current.data = nd; setData(nd);
    R.current.rep = null; setRep(null);
    if (json != null) engJson.current = { week, rev: nd.rev, json };
    if (nd.remote) { const ml = R.current.metaLive; if (ml && ml.rev === nd.rev) announce(ml); }
  }

  // Load the engine with the version on screen. One painted from the summary watch has no engine
  // state yet: that doc is read first (the meta + summary docs come from the open listeners).
  function syncEngine(week) {
    if (R.current.sel !== week || !R.current.data) return Promise.resolve(false);
    const gen = ++engGen.current;
    R.current.eng = { status: 'loading', rev: null, error: null }; setEng(R.current.eng);
    const p = (async () => {
      try {
        let nd = R.current.data;
        let ej = engJson.current;
        if (!ej || ej.week !== week || ej.rev !== nd.rev) {
          let d = await liveWeek(week);
          for (let i = 0; i < 2 && d && d.meta.rev < R.current.data.rev; i++) {   // a read older than the watch: again
            await new Promise((r) => setTimeout(r, 400));
            d = await liveWeek(week);
          }
          if (gen !== engGen.current || R.current.sel !== week) return false;
          if (!d) throw new Error('That week is no longer on the Live board.');
          nd = R.current.data;
          if (d.meta.rev < nd.rev) throw new Error('That week is being changed right now - try again in a moment.');
          if (d.meta.rev > nd.rev) { nd = { meta: d.meta, summary: JSON.parse(d.summary), rev: d.meta.rev, remote: true }; show(week, nd, d.engine); }
          else engJson.current = { week, rev: d.meta.rev, json: d.engine };
          ej = engJson.current;
        }
        const r = await loadEngine(week, ej.json, 'live', { summary: nd.summary, prevRev: knownPrevRev(week),
          live: () => gen === engGen.current && R.current.sel === week });
        if (!r || gen !== engGen.current || R.current.sel !== week || !R.current.data || R.current.data.rev !== nd.rev) return false;
        R.current.rep = r; setRep(r);
        R.current.eng = { status: 'ready', rev: nd.rev, error: null }; setEng(R.current.eng);
        if (pendingSync.current && !saving.current) { pendingSync.current = false; syncEngine(week); }
        return true;
      } catch (e) {
        if (gen === engGen.current && R.current.sel === week) {
          R.current.eng = { status: 'error', rev: null, error: e.message || String(e) }; setEng(R.current.eng);
        }
        return false;
      }
    })();
    engJob.current = { gen, week, promise: p };
    return p;
  }

  // A save that reached the summary watch: on screen at once when it's newer than what's shown,
  // then the engine loads it. true = it put one up.
  function pullSummary(week, quiet) {
    const doc = smLive.current, d = R.current.data;
    if (!doc || doc.week !== week || !d || R.current.sel !== week || saving.current || doc.rev <= d.rev) return false;
    let summary;
    try { summary = JSON.parse(doc.json); } catch { return false; }
    const ml = R.current.metaLive;
    const meta = ml && ml.rev === doc.rev ? ml : { ...d.meta, rev: doc.rev };
    if (quiet) toasted.current = Math.max(toasted.current, doc.rev);
    show(week, { meta, summary, rev: doc.rev, remote: true });
    syncEngine(week);
    return true;
  }

  // The meta said there's a newer save but its summary hasn't come: give the watch a moment, then
  // read the week (no watch on this login's bundle: read it now).
  function laterOpen(week) {
    if (!canWatchSummary()) { openWeek(week); return; }
    clearTimeout(lateT.current);
    lateT.current = setTimeout(() => {
      const d = R.current.data, ml = R.current.metaLive;
      if (R.current.sel !== week || !d || !ml || ml.rev <= d.rev || saving.current) return;
      if (!pullSummary(week)) openWeek(week);
    }, 3000);
  }

  // Route Tracker hours / a "they worked" answer / last week changed: reload the engine. The grid
  // keeps what it shows until the new numbers are in.
  function needSync(week) {
    if (R.current.sel !== week) return;
    const st = R.current.eng.status;
    if (saving.current || st === 'loading') { pendingSync.current = true; return; }
    if (st === 'ready') syncEngine(week);
  }

  // Read the whole week (meta + summary + engine state) and load it.
  async function openWeek(week) {
    try {
      const pf = pre.current && pre.current.week === week ? pre.current.p : null;
      pre.current = null;
      let d = pf ? await pf : null;
      if (!d) d = await liveWeek(week);
      if (R.current.sel !== week) return;
      if (!d) { setErr('That week is no longer on the Live board.'); return; }
      const cur = R.current.data;
      if (cur && cur.rev > d.meta.rev) return;   // a newer version is on screen already (its engine is loading)
      if (cur && cur.rev === d.meta.rev) engJson.current = { week, rev: d.meta.rev, json: d.engine };
      else show(week, { meta: d.meta, summary: JSON.parse(d.summary), rev: d.meta.rev }, d.engine);
      if (pullSummary(week)) return;   // a save that came in while reading
      const ml = R.current.metaLive;
      if (ml && ml.rev > d.meta.rev) laterOpen(week);
      await syncEngine(week);
    } catch (e) {
      if (R.current.sel !== week) return;
      R.current.eng = { status: 'error', rev: null, error: e.message || String(e) }; setEng(R.current.eng);
      if (!R.current.data) setErr('Could not read the week: ' + (e.message || e));
    }
  }

  // run() edits only an engine that holds exactly the version on screen
  async function ensureEngine(week) {
    for (let i = 0; i < 4; i++) {
      const d = R.current.data, e = R.current.eng;
      if (!d || R.current.sel !== week) return false;
      if (e.status === 'ready' && e.rev === d.rev) return true;
      if (e.status === 'error' && i > 0) return false;
      const job = engJob.current;
      await (e.status === 'loading' && job && job.gen === engGen.current && job.week === week ? job.promise : syncEngine(week));
    }
    return false;
  }

  // after a save (ours, or one that failed): a save from someone else that came in meanwhile, and
  // engine reloads asked for meanwhile
  function catchUp(week) {
    if (R.current.sel !== week || !R.current.data) return;
    if (pullSummary(week)) return;
    const ml = R.current.metaLive, d = R.current.data;
    if (ml && ml.rev > d.rev) { laterOpen(week); return; }
    if (ml && ml.rev === d.rev && d.meta !== ml) { const nd = { ...d, meta: ml }; R.current.data = nd; setData(nd); }
    if (pendingSync.current && R.current.eng.status === 'ready') { pendingSync.current = false; syncEngine(week); }
  }

  useEffect(() => {
    if (!sel) return undefined;
    setData(null); setRep(null); setLog([]); setErr(''); setMetaLive(null);
    setEng({ status: 'idle', rev: null, error: null });
    R.current.data = null; R.current.rep = null; R.current.metaLive = null; R.current.eng = { status: 'idle', rev: null, error: null };
    engGen.current++; engJson.current = null; smLive.current = null; pendingSync.current = false; toasted.current = 0;
    clearTimeout(lateT.current);
    // a week not built yet: no week to read, no engine, no watches (future-week.js has its own)
    if (isFuture(sel)) { setNotes({}); confirmsFresh.current = false; setConfirms({}); setActDocs({}); setAtt([]); setLates({}); setLocks({}); return undefined; }
    openWeek(sel);
    const un1 = watchLiveWeek(sel, (m) => { R.current.metaLive = m; setMetaLive(m); });
    // another dispatcher's save: its summary goes on the grid the moment it lands
    const unSm = watchLiveSummary(sel, (doc) => {
      if (!doc || typeof doc.rev !== 'number') return;
      smLive.current = { week: sel, rev: doc.rev, json: doc.json };
      notePrevSummary(sel, doc);   // this week is next week's tail: kept current while it's open
      pullSummary(sel);
    });
    // last week's real days + hours (the 6-in-7 / 60h tail): kept current, reloaded when it changes
    const pw = prevISO(sel);
    const unPrev = watchLiveSummary(pw, (doc) => {
      // null = not published, or the listener failed: the engine load reads it again then
      if (!doc || !notePrevSummary(pw, doc)) return;
      const seen = ACT_LOADED[sel];
      if (seen && seen.prevRev !== prevTailRev(pw)) needSync(sel);
    });
    const un2 = watchLiveLog(sel, (l) => setLog(l));
    setNotes({}); confirmsFresh.current = false; setConfirms({}); setActDocs({}); setAtt([]); setLates({}); setLocks({});
    const unAtt = watchLiveAttendance(sel, (l) => setAtt(l || []));
    const unLate = watchLiveLate(sel, (l) => setLates(l || {}));
    const unNotes = watchLiveNotes(sel, (n) => setNotes(n || {}));
    const unLocks = watchLocks(sel, (l) => setLocks(l || {}));
    const engOk = () => saving.current || ['ready', 'loading'].includes(R.current.eng.status);
    const unConf = watchLiveConfirms(sel, (c, info) => {
      // an old saved copy (the Hub's cache) may still hold an answer deleted since: no marks from it (#4413)
      confirmsFresh.current = !(info && info.fromCache);
      setConfirms(c || {});
      // a "they worked" answer changed: reload so the hours count it
      const seen = ACT_LOADED[sel];
      if (!seen || workedSig(c) === seen.confirm || !engOk()) return;
      seen.confirm = workedSig(c);
      needSync(sel);
    });
    // a clock-out in Route Tracker changed someone's real hours: reload so the limits use them
    const onActual = (which) => (doc) => {
      setActDocs((x) => ({ ...x, [which]: doc }));
      const seen = ACT_LOADED[sel];
      if (!seen || actualSig(doc) === seen[which] || !engOk()) return;
      seen[which] = actualSig(doc);
      toast('Hours updated from Route Tracker clock-outs.');
      needSync(sel);
    };
    const un3 = watchActualHours(sel, onActual('cur'));
    const un4 = watchActualHours(pw, onActual('prev'));
    return () => { unNotes(); unLocks(); unConf(); unAtt(); unLate(); un1(); un2(); un3(); un4(); unSm(); unPrev(); };
  }, [sel]);

  // A No-call-no-show / call-off dispatch put on the report (2026-10-08): mark that day here too —
  // the same "isn't coming" mark, so the slot shows open and the hours drop. One at a time, once.
  // Same for a "Called off" / "No-show" answer to "what happened?" (Route Tracker or this board's
  // own question, 2026-10-08) — before, that answer only zeroed the day's hours.
  useEffect(() => {
    if (!data || eng.status !== 'ready' || busy || saving.current) return;
    const s = data.summary;
    const want = [
      ...att.filter((r) => r.origin === 'dispatch').map((r) => ({ id: r.id, date: r.date, name: r.name,
        kind: r.kind === 'ncns' ? 'noshow' : 'callout', note: dispatchNote(r.kind, r.by) })),
      // answers only once the server has them: a cached copy could re-mark a deleted call-off (#4413)
      ...(confirmsFresh.current ? Object.values(confirms).filter((c) => c.answer === 'callout' || c.answer === 'noshow').map((c) => ({
        id: `confirm|${c.day}|${c.name}`, date: c.day, name: c.name, kind: c.answer,
        note: answerNote(c.answer, c.by, !!c.excused) })) : []),
    ];
    for (const r of want) {
      if (autoTried.current.has(r.id)) continue;
      const di = (s.days || []).find((x) => x.date === r.date);
      const drv = (s.drivers || []).find((x) => nameKey(x.name) === nameKey(r.name));
      if (!di || !drv) { autoTried.current.add(r.id); continue; }
      const cellTxt = String((drv.cells || {})[di.day] || '');
      const marked = (s.marks || []).some((m) => m.name === drv.name && m.day === di.day);
      // someone already took that day's mark off by hand (Clear / Back on the schedule, 2026-12-08):
      // a dispatch record must not put it back each time the board opens
      const cleared = ((R.current.rep && R.current.rep.edits) || []).some((e) => typeof e === 'string'
        && e.startsWith(`Cleared ${drv.name}'s `) && e.endsWith(` mark on ${di.day}`));
      if (marked || cleared || !cellTxt || /^(Called out|No-show|Day off|Unavailable|Dispatch)$/.test(cellTxt) || /TRAIN/.test(cellTxt)) {
        autoTried.current.add(r.id); continue;
      }
      autoTried.current.add(r.id);
      run('apply_mark', { name: drv.name, day: di.day, kind: r.kind, note: r.note }).then((m) => {
        if (m && !m.ok && m.error && m.error.kind !== 'busy') toast(`${drv.name} (${di.day}): ${m.error.message}`, 'warn');
        if (m && !m.ok && m.error && m.error.kind === 'busy') autoTried.current.delete(r.id);
      });
      return;
    }
  }, [data && data.rev, eng.status, busy, att, confirms]);

  // someone else saved this week: its summary normally comes through the summary watch (above);
  // this says who, and reads the week if the summary doesn't come
  useEffect(() => {
    const d = R.current.data;
    if (!metaLive || !d || saving.current) return;
    if (metaLive.rev > d.rev) {
      announce(metaLive);
      if (!pullSummary(R.current.sel)) laterOpen(R.current.sel);
    } else if (metaLive.rev === d.rev) {
      if (d.remote) announce(metaLive);
      // the header's "last change by" from the meta (a summary that came first, or our own save)
      if (d.meta !== metaLive) { const nd = { ...d, meta: metaLive }; R.current.data = nd; setData(nd); }
    }
  }, [metaLive && metaLive.rev]);

  // the finder starts on today (or the first open day)
  useEffect(() => {
    if (!data || finder.day) return;
    const days = (data.summary.days || []).filter((x) => x.open);
    const t = days.find((x) => x.date === todayISO()) || days.find((x) => x.date > todayISO()) || days[0];
    if (t) setFinder((f) => ({ ...f, day: t.day }));
  }, [data]);

  // One change, end to end: engine -> Firestore (+ change-log lines). The
  // engine must hold exactly the saved version first; a save that fails
  // (someone else saved first, or no signal) reloads the saved version so
  // nothing unsaved lingers on screen.
  // 2026-10-08: the grid shows the change as soon as the engine has made it ("Saving…" stays on
  // until Firestore has it); a save that fails puts the saved version straight back.
  async function run(op, payload) {
    const week = R.current.sel;
    if (!R.current.data) return { ok: false, error: { kind: 'busy', message: 'The week is still loading.' } };
    if (R.current.busy) return { ok: false, error: { kind: 'busy', message: 'Still saving the last change…' } };
    setBusy(true); R.current.busy = true; saving.current = true;
    let undo = null, unsaved = false;   // the grid before a change not saved yet
    // back to the saved version: the grid at once, then the engine (it holds the unsaved change)
    const revert = () => {
      unsaved = false;
      if (R.current.sel !== week) return;   // another week is open now
      R.current.rep = undo; setRep(undo);
      R.current.eng = { status: 'loading', rev: null, error: null }; setEng(R.current.eng);
    };
    try {
      if (!(await ensureEngine(week))) {
        const failed = R.current.eng.status === 'error';
        return { ok: false, error: { kind: failed ? 'crash' : 'busy',
          message: failed ? R.current.eng.error : 'The week is still loading.' } };
      }
      const d = R.current.data;
      const before = (R.current.rep && R.current.rep.edits) || [];
      const m = await liveRequest(op, payload);
      if (!m.ok) return m;
      const lines = logLines(before, m.report.edits, KIND[op] || 'edit');
      undo = R.current.rep; unsaved = true;
      R.current.rep = m.report; setRep(m.report);
      let saved;
      try {
        saved = await saveWeek({ weekISO: week, meta: d.meta, report: m.report, expectRev: d.rev, log: lines });
      } catch (e) {
        revert();
        const msg = e.code === 'conflict'
          ? `${e.message} The page now shows the latest version — make your change again if it's still needed.`
          : e.code === 'agent-tab' ? `Not saved — ${e.message}`
          : `Not saved — ${e.message || e}. Check the connection and try again.`;
        toast(msg, e.code === 'conflict' ? 'warn' : 'err');
        saving.current = false;
        if (e.code === 'conflict') {
          toasted.current = Math.max(toasted.current, d.rev + 1);   // the toast above says who
          if (!pullSummary(week, true)) await openWeek(week);
        } else if (!pullSummary(week, true)) await syncEngine(week);
        return { ok: false, error: { kind: 'save', message: msg } };
      }
      unsaved = false;
      if (R.current.sel === week) {
        const nd = { meta: { ...d.meta, rev: saved.rev }, summary: summaryFromReport(m.report, d.meta), rev: saved.rev };
        engJson.current = { week, rev: saved.rev, json: saved.engine };
        setData(nd); R.current.data = nd;
        R.current.eng = { status: 'ready', rev: saved.rev, error: null }; setEng(R.current.eng);
      }
      toast('Saved — ' + lines[lines.length - 1].text);
      return m;
    } catch (e) {
      if (unsaved) { revert(); saving.current = false; syncEngine(week); }
      return { ok: false, error: { kind: 'crash', message: e.message || String(e) } };
    } finally {
      setBusy(false); R.current.busy = false; saving.current = false;
      catchUp(week);
    }
  }
  const req = (op, p) => (MUT.has(op) ? run(op, p) : liveRequest(op, p));

  // rule check of every day for the driver whose cell / week is open
  const optName = (cell && cell.name) || (adder && adder.name) || null;
  useEffect(() => {
    if (!optName || !data) { setOpts(null); return undefined; }
    let alive = true;
    setOpts({ loading: true });
    const go = () => liveRequest('add_options', { name: optName }).then((m) => {
      if (alive) setOpts(m.ok ? { data: m.data } : { error: m.error });
    });
    if (R.current.eng.status === 'ready') go();
    else { const t = setInterval(() => { if (R.current.eng.status === 'ready') { clearInterval(t); go(); } }, 300);
      return () => { alive = false; clearInterval(t); }; }
    return () => { alive = false; };
  }, [optName, data && data.rev, eng.status]);

  // A route in a chosen wave, through whatever pop-ups it needs.
  // keep: the "Add a driver to this week" picker stays open for the next day (card #3573)
  function addWave(name, day, wave, road, keep) {
    runConfirmed({ name, day, role: 'road', unavReasons: road && road.status === 'unavail' ? road.reasons : null,
      limits: road && road.limits }, setConfirm, setLimit, async (flags) => {
      const m = await run('apply_add', { name, day, role: 'road', wave, ...flags });
      if (m.ok) { if (!keep) { setCell(null); setAdder(null); } } else toast(m.error.message, 'err');
    });
  }
  // ... or a backup that day (the same pop-ups)
  function addBackup(name, day, bk) {
    runConfirmed({ name, day, role: 'backup', unavReasons: bk && bk.status === 'unavail' ? bk.reasons : null,
      limits: bk && bk.limits }, setConfirm, setLimit, async (flags) => {
      const m = await run('apply_add', { name, day, role: 'backup', ...flags });
      if (!m.ok) toast(m.error.message, 'err');
    });
  }

  // An active driver who isn't a row of this week (card #3573) joins it by hand — even one on the
  // exclude list (this week only; the list isn't touched). true = they're a row now.
  async function addToWeek(c) {
    const m = await run('add_driver', { name: c.name, ...(c.tid ? { tid: c.tid } : {}),
      ...(c.hire_date ? { hire_date: c.hire_date } : {}), by_hand: true });
    if (!m.ok) { toast(m.error.message, 'err'); return false; }
    return true;
  }
  async function pickToWeek(c) {
    if (!(await addToWeek(c))) return;
    setExtraPick(false);
    setAdder({ name: c.name, byHand: true });   // then the days: a wave or Backup each
  }

  // Any edit; if the engine asks for a pop-up first, show it and try again.
  async function runAsking(op, payload, who) {
    const m = await run(op, payload);
    if (m.ok || !m.error) return m;
    if (m.error.kind === 'needs_confirm') {
      setConfirm({ ...who, reasons: [m.error.message.replace(/ Confirm the override first\.$/, '')],
        run: () => runAsking(op, { ...payload, confirm_unavailable: true }, who) });
    } else if (m.error.kind === 'needs_limits') {
      if (overtimeOnly(m.error.limits)) return runAsking(op, { ...payload, confirm_limits: true }, who);
      setLimit({ ...who, limits: m.error.limits || [], run: () => runAsking(op, { ...payload, confirm_limits: true }, who) });
    } else toast(m.error.message, 'err');
    return m;
  }

  // candidates for "give this shift to someone else"
  useEffect(() => {
    if (!mover) { setMoverCands(null); return undefined; }
    let alive = true;
    setMoverCands({ loading: true, error: null, list: null });
    liveRequest('candidates', { day: mover.day, role: mover.role, from_name: mover.fromName }).then((m) => {
      if (alive) setMoverCands(m.ok ? { loading: false, error: null, list: m.data.candidates } : { loading: false, error: m.error, list: null });
    });
    return () => { alive = false; };
  }, [mover]);

  function moveTo(toName) {
    const c = toName && moverCands && moverCands.list ? moverCands.list.find((x) => x.name === toName) : null;
    const go = async (flags) => {
      const m = await run('apply', { day: mover.day, role: mover.role, from_name: mover.fromName,
        to_name: toName, ...flags });
      if (m.ok) setMover(null);
      else setMoverCands((s) => ({ ...(s || {}), loading: false, error: m.error }));
    };
    if (!c) { go({}); return; }
    runConfirmed({ name: toName, day: mover.day, role: mover.role,
      unavReasons: c.status === 'unavail' ? c.reasons : null, limits: c.limits }, setConfirm, setLimit, go);
  }

  // A training pair from the picker (2026-10-29). The engine names whose pop-up it needs
  // (error.who); each driver's day off / 6-day is OK'd on its own. Overtime alone is a yes.
  function pairPick(c, wave, me) {
    const p = pairer;
    const trainer = p.as === 'trainer' ? p.name : c.name, trainee = p.as === 'trainer' ? c.name : p.name;
    const go = async (flags) => {
      const m = await run('set_pair', { trainer, trainee, day: p.day, ...(wave ? { wave } : {}), ...flags });
      if (m.ok) { setPairer(null); return; }
      const e = m.error, who = e.who, role = e.role === 'trainer' ? 'trainer' : 'road';
      const add = (k) => ({ ...flags, [k]: [...(flags[k] || []), who] });
      if (e.kind === 'needs_confirm' && who) {
        const why = (who === c.name ? c.reasons : me && me.reasons) || [];
        setConfirm({ name: who, day: p.day, role, reasons: why.length ? why : [e.message], run: () => go(add('ok_unav')) });
      } else if (e.kind === 'needs_limits' && who) {
        if (overtimeOnly(e.limits)) go(add('ok_limits'));
        else setLimit({ name: who, day: p.day, role, limits: e.limits || [], run: () => go(add('ok_limits')) });
      } else toast(e.message, 'err');
    };
    go({});
  }

  // a pick from "Who can work extra?"
  function finderPick(c, hasOpen) {
    const { day, role } = finder;
    // a full day still takes the driver (Jose 2026-10-06: Amazon may have handed out
    // routes the app doesn't know yet), but the day's count stays put — it only
    // changes by hand (2026-10-11), so the header shows e.g. 35/34
    runConfirmed({ name: c.name, day, role, unavReasons: c.status === 'unavail' ? c.reasons : null, limits: c.limits },
      setConfirm, setLimit, async (flags) => {
        const m = hasOpen ? await run('apply', { day, role, to_name: c.name, ...flags })
          : await run('apply_add', { name: c.name, day, role, ...(role === 'road' ? { extra_route: true, keep_counts: true } : {}), ...flags });
        if (!m.ok) toast(m.error.message, 'err');
        else setPicked({ name: c.name, day, role, week: R.current.sel, rev: R.current.data && R.current.data.rev, at: Date.now() });
      });
  }
  // ... one of the active drivers not on this week (card #3573): on the week first, then the same call
  // (the engine asks for any day-off / overtime / 6-in-7 pop-up: runAsking)
  async function finderPickExtra(c, hasOpen) {
    const { day, role } = finder;
    if (!(await addToWeek(c))) return;
    const m = await runAsking(hasOpen ? 'apply' : 'apply_add', hasOpen ? { day, role, to_name: c.name }
      : { name: c.name, day, role, ...(role === 'road' ? { extra_route: true, keep_counts: true } : {}) }, { name: c.name, day, role });
    if (m.ok) setPicked({ name: c.name, day, role, week: R.current.sel, rev: R.current.data && R.current.data.rev, at: Date.now() });
  }
  // the Undo under "Who can work extra?": only while this pick is still the last change on the board
  // (same week, same saved version — anyone else's change in between hides it)
  const pickLive = picked && picked.week === sel && data && data.rev === picked.rev && rep && rep.can_undo ? picked : null;
  async function undoPick() {
    setPicked(null);
    const m = await run('undo', {});
    if (!m.ok) toast(m.error.message, 'err');
  }

  async function cellAct(what, p) {
    if (what !== 'wave-add' && what !== 'duty') setCell(null);
    if (what === 'move') setMover(p);
    else if (what === 'wave') setWaver(p);
    else if (what === 'mark') setMarker(p);
    else if (what === 'pair') setPairer(p);
    else if (what === 'left') setLefter(p);
    else if (what === 'unleft') {
      if (!window.confirm(`Put ${p.name} back on the schedule? Their old shifts aren't put back — give them shifts again.`)) return;
      const m = await run('clear_left', p);
      if (!m.ok) toast(m.error.message, 'err');
    }
    else if (what === 'add') setAdder(p);
    else if (what === 'wave-add') addWave(p.name, p.day, p.wave, p.road);
    else if (what === 'role') runAsking('set_role', p, { name: p.name, day: p.day, role: p.to === 'road' ? 'road' : 'backup' });
    else if (what === 'unduty') { const m = await run('clear_duty', p); if (!m.ok) toast(m.error.message, 'err'); }
    else if (what === 'duty') {
      const { st, ...payload } = p;
      runConfirmed({ name: p.name, day: p.day, role: p.kind, unavReasons: st && st.status === 'unavail' ? st.reasons : null,
        limits: st && st.limits }, setConfirm, setLimit, async (flags) => {
        const m = await run('set_duty', { ...payload, ...flags });
        if (m.ok) setCell(null); else toast(m.error.message, 'err');
      });
    }
    else if (what === 'remove') {
      const m = await run('apply', { day: p.day, role: p.role, from_name: p.fromName });
      if (!m.ok) toast(m.error.message, 'err');
    } else if (what === 'clear') {
      // already on a dispatch report: "came in after all" (2026-12-10, Lucas Brookover) takes it off everywhere -
      // the report gets a correction, the Discipline points come off, the cloud clears the mark and puts the shift back
      const di = (R.current.data.summary.days || []).find((x) => x.day === p.day);
      const rec = di && att.find((r) => r.date === di.date && nameKey(r.name) === nameKey(p.name));
      if (rec && rec.reportId && (rec.kind === 'callout' || rec.kind === 'ncns')) {
        const what = rec.kind === 'ncns' ? 'no-call-no-show' : 'call-off';
        if (!window.confirm(`${p.name}'s ${what} on ${p.day} already went out with the dispatch report.\n\n`
          + `Did they come in and work? OK takes the ${what} off everywhere: the report gets a correction, the `
          + `Discipline points come off, and the shift goes back on the schedule.`)) return;
        try {
          await liveCameIn(di.date, rec.name || p.name);
          toast(`${p.name}: ${what} taken off — came in after all.`);
          setCell(null);
        } catch (e) { toast(`Couldn't take ${p.name}'s ${what} off: ` + (e.message || e), 'err'); }
        return;
      }
      const m = await run('clear_mark', p);
      if (!m.ok) { toast(m.error.message, 'err'); return; }
      if (p.restore) {
        const back = ((m.report && m.report.drivers) || []).find((x) => nameKey(x.name) === nameKey(p.name));
        const cell = back && (back.cells || {})[p.day];
        toast(cell ? `${p.name} is back on the schedule ${p.day} (${cell}).`
          : `Mark cleared, but the shift couldn't be put back — see the change log.`, cell ? undefined : 'warn');
        setCell(null);
      }
      // a "Called off" / "No-show" answer for that day would only put the mark back: take it back too
      // (Route Tracker then asks "what happened?" again unless they get a route there)
      const c = di && Object.values(confirms).find((x) => x.day === di.date && nameKey(x.name) === nameKey(p.name)
        && (x.answer === 'callout' || x.answer === 'noshow'));
      if (c) {
        try { await saveLiveConfirm(R.current.sel, c.name, c.day, ''); }
        catch (e) { toast('The "what happened?" answer could not be cleared: ' + (e.message || e), 'warn'); }
      }
    }
  }

  // "Push to Amazon" (card #4010): only after a tap and a yes; the same queue + job as the Operations page's Change in Cortex
  // a warning's way out (2026-12-04): read Amazon again, or let it go
  const [, setCxTick] = useState(0);
  async function cxReadAgain(date) {
    setCxSending(true);
    try { await readCortexAgain(date); toast("Reading Amazon's roster again — about a minute; the warnings update by themselves."); }
    catch (e) { toast('Not sent: ' + (e.message || e), 'err'); }
    finally { setCxSending(false); }
  }
  function cxDismiss(date, item) { cxDismissOne(date, item, today); setCxTick((n) => n + 1); }
  async function pushToAmazon(date, moves) {
    if (!window.confirm(pushAsk(moves))) return;
    setCxSending(true);
    try {
      await pushCortex(date, moves);
      toast('Sent to Amazon\'s queue — it shows "Push waiting" until it\'s done.');
    } catch (e) { toast('Not sent: ' + (e.message || e), 'err'); }
    finally { setCxSending(false); }
  }

  async function downloadXlsx() {
    if (R.current.eng.status !== 'ready') { toast('The engine is still loading — try again in a few seconds.', 'warn'); return; }
    const m = await liveRequest('export_xlsx', {});
    if (!m.ok || !m.xlsx) { toast(m.error ? m.error.message : 'No workbook came back.', 'err'); return; }
    download(m.xlsx, `Week-${data.meta.num}-Schedule.xlsx`, XLSX_MIME);
  }

  // ------------------------------------------------------------- render --
  if (weeks === null) return html`<div class="card"><${Spinner}/> Loading the published weeks…</div>`;
  // published + not built yet, newest first: ◀ ▶ and the list go across both
  const allWeeks = [...weeks, ...futs].sort((a, b) => (a.week < b.week ? 1 : a.week > b.week ? -1 : 0));
  const futSel = futs.find((w) => w.week === sel) || null;
  const noPub = html`<div class="card hero">
      <div class="hero-ico">${Icon('live', 24)}</div>
      <h2>No published weeks yet</h2>
      <p class="hint">Build a schedule, then press <b>Publish to the Live board</b> on the Build step. The week then
        lives here: everyone with the Schedule Builder can work it during the week, and every change is logged.</p>
      ${err ? html`<${Banner} kind="err">${err}<//>` : ''}
      <button class="accent" onClick=${() => { setState({ route: 'wizard' }); setWizard({ step: 4 }); }}>Go to Build ${Icon('arrow', 16)}</button>
    </div>`;
  if (!allWeeks.length) return noPub;

  const idx = allWeeks.findIndex((w) => w.week === sel);
  const thisWeek = sundayOf(todayISO());
  // ◀ week ▶ is the week card's title (Jose 2026-10-11); with no week card (not built yet, loading,
  // load error) it sits in a card of its own so the week can always be changed
  const weekNav = html`<h2 class="lv-weeknav">
    <button class="lv-wkbtn" disabled=${idx >= allWeeks.length - 1} title="Older week" aria-label="Older week" onClick=${() => setSel(allWeeks[idx + 1].week)}>◀</button>
    <select class="lv-wksel" value=${sel || ''} aria-label="Week" onChange=${(e) => setSel(e.target.value)}>
      ${allWeeks.map((w) => html`<option value=${w.week}>${w.label || w.week}${w.week === thisWeek ? ' — this week' : w.week > thisWeek && !w.future ? ' — upcoming' : ''}${w.future ? ' — not built yet' : ''}</option>`)}
    </select>
    <button class="lv-wkbtn" disabled=${idx <= 0} title="Newer week" aria-label="Newer week" onClick=${() => setSel(allWeeks[idx - 1].week)}>▶</button>
  </h2>`;
  const picker = html`<div class="card lv-head">${weekNav}</div>`;

  // a week not built yet: its days off only (the published board's state isn't read for it)
  if (futSel) {
    return html`<div>${picker}
      ${!weeks.length ? html`<${Banner} kind="info"><b>No published weeks yet.</b> Build a schedule, then press <b>Publish to the Live board</b>
        on the Build step. <button class="link" onClick=${() => { setState({ route: 'wizard' }); setWizard({ step: 4 }); }}>Go to Build</button><//>` : ''}
      <${FutureWeek} week=${futSel.week} label=${futSel.label} /></div>`;
  }

  if (!data) {
    return html`<div>${picker}
      ${err ? html`<${Banner} kind="err">${err}<//>` : html`<div class="card"><${Spinner}/> Loading the week…</div>`}</div>`;
  }

  const view = rep ? summaryFromReport(rep, data.meta) : data.summary;
  const ready = eng.status === 'ready' && eng.rev === data.rev;
  const today = todayISO();
  const lim = view.limits || {};
  // who had a route each day, today and before (Route Tracker) (Jose 2026-10-08)
  const actList = actualList(actDocs.prev, actDocs.cur);
  const routeOf = routeDays(actList, view.drivers || []);   // shared entry paints no row (2026-10-10)
  const drvOf = new Map((view.drivers || []).map((d) => [d.name, d]));   // name -> driver, for its tid (Jose 2026-10-08)
  const routeFor = (name, iso) => { const r = iso && iso <= today ? routeOf(drvOf.get(name) || name) : null; return r && iso in r ? r[iso] : undefined; };
  // backup days (Route Tracker) - shown on blank days until the cloud writer adds them (Jose 2026-10-08);
  // tomorrow's too, listed ahead before any hours (2026-10-19)
  const bkOf = backupDays(actList, view.drivers || []);   // (2026-10-10)
  const bkFor = (name, iso) => { const r = rtBackupShown(iso, today) ? bkOf(drvOf.get(name) || name) : null; return r && iso in r ? r[iso] : undefined; };
  // the hours checks see every Route Tracker driver (2026-10-10): not on the schedule = a stand-in
  // row; a route today with no clock-out yet = still ahead. Display only: the engine never sees these.
  // ... and their risks (the shaking days + hover card): limits.js liveRisks, the one copy Route
  // Tracker's Clock out view uses too (2026-12-06)
  const { viewRT, risks } = liveRisks(view, actList, today, nowMs);
  const byName = Object.fromEntries(view.drivers.map((x) => [x.name, x]));
  const markOf = (name, day) => (view.marks || []).find((x) => x.name === name && x.day === day);
  // search + sort: by tier (Top/Solid first, as the builder groups them) or A-Z
  // van certification filter (2026-11-11): "CDV" = CDV or EDV certified, "EDV" = EDV certified
  const certFor = (x) => (certOf ? certOf(x.name, x.tid) : null);
  const vanOk = (x) => !vanF || canDrive(certFor(x) || '', vanF);
  // drivers who left (2026-11-22, card #1426): gone on a day = the roster says so (lib/inactive.js) or the
  // board's own "left the company" from that day on. Their row only shows while they still leave an open shift
  // from today on (toCover, with a tag, so it gets covered) — or with "Show drivers who left or are inactive". Nothing saved changes.
  const wkEnd = view.days[view.days.length - 1].date;
  // x.left is the weekday they stop on ('Fri', runner set_left) — its date in this week (card #3195: it was compared as a date)
  const leftDate = (x) => (/^\d{4}-/.test(String(x.left)) ? x.left : (view.days.find((y) => y.day === x.left) || {}).date);
  // the board's own mark says they left, so it beats "inactive on Amazon" (no end date on the roster yet) on every day
  const goneOn = (x, iso) => { if (x.notScheduled) return false;
    if (x.left && leftDate(x) && iso >= leftDate(x)) return { why: 'left' };
    const g = goneOf(x.name, x.tid, iso);
    return x.left && isInactive(g) ? { why: 'left' } : g; };
  // the shifts a gone driver still leaves to cover (2026-11-28, card #3195): from today on, on a day they're gone,
  // still open (lib/inactive.js openLeftShift) — past days and shifts already given to someone don't count
  const toCover = (x) => (x.notScheduled ? [] : view.days.filter((dd) => {
    if (!goneOn(x, dd.date)) return false;
    const lm = x.left ? markOf(x.name, dd.day) : null;
    return openLeftShift((x.cells || {})[dd.day], lm && lm.kind === 'left' ? lm.was : null, dd, today);
  }));
  const goneIdle = (x) => !!goneOn(x, wkEnd) && !toCover(x).length;
  // a day's counts and wave fills without them, from today on (the day menus, the counts box, "Who can work extra?")
  const counted = (dd) => countsWithoutGone(dd, view.drivers, goneOn, today);
  const fillsOn = (dd) => openWaveFills(view, dd, goneOn, today);
  // and never offered a new shift: left out of "Who can work extra?" / "give this shift to someone else"
  const goneDay = (name, day) => { const dd = view.days.find((y) => y.day === day);
    return !!dd && !!(byName[name] ? goneOn(byName[name], dd.date) : goneOf(name, '', dd.date)); };
  const nGone = view.drivers.filter((x) => goneOn(x, wkEnd)).length;
  // a typed name finds them without the switch too (2026-12-24, #3593): rowShown, and no box stays folded over them
  const searching = !!q.trim();
  const goneCls = searching ? ' gone-chip' : '';       // a phone's grid hides the name column's chips, not this one
  const nameOk = (x) => nameMatch(q, x.name, namesOf(x.name, x.tid));
  const nGoneHid = showGone || searching ? 0 : view.drivers.filter(goneIdle).length;
  const shown = view.drivers.filter((x) => rowShown(q, x.name, !showGone && goneIdle(x), namesOf(x.name, x.tid)) && vanOk(x)
    && (!bkOnly ? dayF.every((day) => worksOn(x, day))
      : dayF.length ? dayF.every((day) => bkOn(x, day)) : view.days.some((y) => bkOn(x, y.day))));
  const filtered = q.trim() || dayF.length || bkOnly || vanF;
  const vanWords = vanF === 'EDV' ? ' EDV certified' : vanF === 'CDV' ? ' CDV certified' : '';
  const nobody = !bkOnly ? `${q.trim() ? `No${vanWords} driver matches “${q}”` : `Nobody${vanWords}`}${dayF.length ? ` working ${dayF.join(' + ')}` : ''}.`
    : !q.trim() && !dayF.length ? `No${vanWords} backups this week.`
    : `${q.trim() ? `No${vanWords} driver matches “${q}” on backup` : `Nobody${vanWords} on backup`} ${dayF.length ? dayF.join(' + ') : 'this week'}.`;
  const toggleDay = (day) => setDayF((f) => (f.includes(day) ? f.filter((y) => y !== day)
    : view.days.map((y) => y.day).filter((y) => y === day || f.includes(y))));
  // who left the company this week goes first (2026-10-09), whatever the sort
  // only while they still leave an open shift (card #3195); a gone driver with none falls under goneIdle above
  const coverOf = new Map(shown.filter((x) => x.left || goneOn(x, wkEnd)).map((x) => [x, toCover(x)]).filter(([, l]) => l.length));
  const goneRows = [...coverOf.keys()].sort((a, b) => a.name.localeCompare(b.name));
  const stay = shown.filter((x) => !coverOf.has(x));
  // Hide / Show on the box (left-hide.js): N = open shifts, not people; a shift not there when it was hidden = "+N new"
  const leftOpen = [...coverOf].flatMap(([x, l]) => l.map((dd) => ({ name: x.name, date: dd.date })));
  const leftNow = leftKeys(leftOpen);
  // two boxes (2026-12-24, request #3577): inactive on Amazon first, then who left. Hide folds both, but a driver
  // inactive on Amazon with a shift today or tomorrow keeps their row (staysShown)
  const leftBoxes = [['inactive', 'Inactive on Amazon', 'amber'], ['left', 'Left the company', 'gray']].map(([key, title, chip]) => {
    const rows = goneRows.filter((x) => isInactive(goneOn(x, wkEnd)) === (key === 'inactive'));
    const keep = rows.filter((x) => coverOf.get(x).some((dd) => staysShown(goneOn(x, dd.date), dd.date, today)));
    const fresh = newLeftKeys(leftHide, leftKeys(leftOpen.filter((o) => rows.some((x) => x.name === o.name) && !keep.some((x) => x.name === o.name))));
    return { key, meta: { label: `${title} — shifts to cover`, chip }, rows, box: { title, keep, nNew: fresh.length,
      n: rows.reduce((s, x) => s + coverOf.get(x).length, 0) } };
  }).filter((g) => g.rows.length);
  const leftFolded = leftHide.hidden && !searching;
  const toggleLeft = () => setLeftHide(leftHide.hidden ? { hidden: false, keys: [] } : { hidden: true, keys: leftNow });
  const noSched = dayF.length || bkOnly ? [] : viewRT.drivers.filter((x) => x.notScheduled && vanOk(x)
    && nameOk(x)).sort((a, b) => a.name.localeCompare(b.name));
  const certChip = (x) => { const c = vanF && certFor(x); return c ? html` <span class="chip ${c === 'EDV' ? 'green' : 'blue'} tier-mini"
    title=${c === 'EDV' ? 'EDV certified on Amazon — may drive EDV and CDV vans' : 'CDV certified on Amazon'}>${certLabel(c)}</span>` : ''; };
  const groups = [
    ...leftBoxes,
    ...(sortBy === 'name'
      ? [{ key: 'all', meta: goneRows.length ? { label: 'Everyone else', chip: 'gray' } : null, rows: stay.slice().sort((a, b) => a.name.localeCompare(b.name)) }]
      : TIER_ORDER.map((t) => ({ key: t, meta: TIER_META[t], rows: stay.filter((x) => x.cls === t) }))),
    // Route Tracker drivers not on the schedule (2026-10-10): hours checks only, nothing to click
    ...(noSched.length ? [{ key: 'nosched', meta: { label: 'Not on the schedule — on a route in Route Tracker', chip: 'gray' }, rows: noSched }] : []),
  ].filter((g) => g.rows.length);

  const max7Lim = lim.max_7day_hours || 60;
  const hoursCls = (h) => (h > max7Lim ? 'lv-bad' : lim.weekly_hours_cap && h > lim.weekly_hours_cap ? 'lv-warn' : '');
  const max7Cls = (h) => (h > max7Lim ? 'lv-bad' : h >= max7Lim - 6 ? 'lv-warn' : '');
  // "Last 7d" like Amazon: the 7 days ending today, or ending the week's last
  // day for a week that's over (an upcoming week shows its busiest 7 days)
  const lastDay = view.days[view.days.length - 1].date;
  const endISO = today < view.days[0].date ? null : today > lastDay ? lastDay : today;
  // red only for 7 days in a row (HARD_RUN); 6 days — in a row, in the week or in 7 — is allowed
  // but flagged: orange (2026-10-10, was red past the usual max of 5). Build rules unchanged.
  const streakCls = (n) => (n >= HARD_RUN ? 'lv-bad' : n >= (lim.max_consecutive || 5) ? 'lv-warn' : '');
  const daysCls = (n) => (n >= HARD_RUN ? 'lv-bad' : n >= (lim.max_worked_days || 5) ? 'lv-warn' : '');
  const maxD7 = lim.max_days_in_7 || 5;
  const nCols = view.days.length + 5;
  // over the 7-day max: the upcoming days that cause it shake; hover one for what and how to fix
  // and the days that would make 6 worked days in 7 (a safeguard: the rules lock that)
  // ... for every Route Tracker driver too (viewRT: stand-ins + today's open route, 2026-10-10)
  const riskBy = Object.fromEntries(viewRT.drivers.map((x) => [x.name, x]));
  // risks (built above by liveRisks): a 6th day in 7 shakes only past the shake line (56h, Jose
  // 2026-11-27/28) of "if sent out" hours - the legend below says so
  const shakeH7 = lim.shake_7day_hours || 56;
  // a lock filed under a renamed driver's old name shows on their row (#1714, read-only)
  const locksNow = renameLocks(locks, idsOf);
  const showPop = (e, name, iso) => {
    const b = e.currentTarget.getBoundingClientRect();
    setPop({ name, iso, left: Math.max(8, Math.min(b.left, window.innerWidth - 392)), top: b.bottom + 6,
      up: b.bottom + 340 > window.innerHeight ? b.top - 6 : null });
  };
  const goFind = (day, role) => {
    setFinder({ day, role });
    setTimeout(() => { const el = document.getElementById('lv-finder'); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 30);
  };
  const canUndo = ready && rep && rep.can_undo;
  const dayMode = small && mode === 'day';
  const vday = pday && view.days.some((x) => x.day === pday) ? pday : firstDay(view, today);
  // the VET / VTO strip: one open day -> that day's offers; else (null = All days, or several picked
  // days) every offer from today on, only the picked days when there are some
  const stripFor = (day, many) => {
    if (!canOffers()) return '';
    const d = day ? view.days.find((x) => x.day === day && x.open) : null;
    const post = { days: view.days, today, postDate: postAt, onPost: setPostAt, onPostDone: () => setPostAt(null) };
    if (d) return html`<${OffersStrip} date=${d.date} day=${d.day} ...${post} />`;
    if (day) return '';
    const dates = (many || []).map((n) => (view.days.find((x) => x.day === n) || {}).date).filter(Boolean);
    return html`<${OffersStrip} dates=${dates.length ? dates : null} ...${post} />`;
  };
  // the drivers' trades strip under it (read only, Driver App SPEC-v3): one open day -> that day's trades;
  // else the shown week's, only the picked days when there are some
  const tradesFor = (day, many) => {
    if (!canTrades()) return '';
    const wk = { week: sel, weekDates: view.days.map((x) => x.date) };
    const d = day ? view.days.find((x) => x.day === day && x.open) : null;
    if (d) return html`<${TradesStrip} date=${d.date} ...${wk} />`;
    if (day) return '';
    const dates = (many || []).map((n) => (view.days.find((x) => x.day === n) || {}).date).filter(Boolean);
    return html`<${TradesStrip} dates=${dates.length ? dates : null} ...${wk} />`;
  };
  // "Post an offer" in the grid's corner: the one picked day, else today
  const postDay = () => setPostAt(dayF.length === 1 ? (view.days.find((x) => x.day === dayF[0]) || {}).date || today : today);
  const pickMode = (m) => { setMode(m); saveMode(m); };
  const subLine = (x) => html`<div class="lv-sub">Week: ${x.clock_hours ?? x.hours}h${endISO && x.day_hours
    ? html` · <span class=${max7Cls(last7(x.day_hours, endISO))}>Last 7d: ${last7(x.day_hours, endISO)}h</span>` : ''}</div>`;
  // "Doesn't match Amazon" (card #4010): today / tomorrow. No box on the driver rows any more (idea, 2026-12-05) —
  // the count at the top and its list of people with no row stay
  const cxDays = isFuture(sel) ? [] : cortexDays(view, today, cxSt, aliasKey(idsOf));
  // rostered in Amazon (2026-12-08): today / tomorrow, from Amazon's roster as last read (roster_cortex)
  const amzIdx = {};
  for (const [iso, s] of Object.entries(cxSt)) { const f = rosteredIndex(s && s.check && s.check.cortex, aliasKey(idsOf) || undefined); if (f) amzIdx[iso] = f; }
  const amzFor = (name, iso) => (amzIdx[iso] ? amzIdx[iso](drvOf.get(name) || { name }) : undefined);
  const cxCan = canPushCortex();
  // the count's tap: the first warning still shown (the people with no row, in the card)
  const cxJump = () => {
    const el = document.querySelector('[data-cx-warn]');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return html`<div>
    ${eng.status === 'error' ? html`<${Banner} kind="err">The rules engine didn't load: ${eng.error}
      <div><button class="small" onClick=${() => openWeek(sel)}>Try again</button></div><//>` : ''}
    <${CortexCard} days=${cxDays} canPush=${cxCan} sending=${cxSending} onPush=${pushToAmazon} onJump=${cxJump} onRead=${cxReadAgain} onDismiss=${cxDismiss} />
    <${AlertCards} week=${sel} missing=${missingDays(data.summary, actList, confirms, today)}
      rows=${rtMismatches(view, actList, today)} onOpen=${(c) => { setPop(null); setCell(c); }}
      loaded=${'cur' in actDocs && 'prev' in actDocs} />
    <${HoursCheck} view=${view} viewRT=${viewRT} />

    <div class="card" id="lv-gridcard">
      <div class="row" style="justify-content:space-between">
        <div>
          ${weekNav}
          <p class="hint" style="margin-bottom:0"><span class="lv-deskonly">Click any day to change it — call-outs, moves, extra shifts. Click a name to give that
            driver another shift. Hours are scheduled hours (route ${lim.primary_hours || 10}h, backup ${lim.backup_hours || 2}h).</span>
            ${!ready && eng.status !== 'error' ? html` <span class="muted"><${Spinner}/> loading the rules engine…</span>` : ''}</p>
          <p class="muted lv-pub">Published by ${data.meta.publishedBy || '—'} · last change by ${data.meta.by || '—'}</p>
        </div>
        <div class="row">
          ${canUndo ? html`<button class="small" disabled=${busy} onClick=${async () => { const m = await run('undo', {}); if (!m.ok) toast(m.error.message, 'err'); }}>Undo my last change</button>` : ''}
          <button class="small" disabled=${busy} data-spark="add-driver-week" data-spark-label="Add a driver to this week"
            onClick=${() => setExtraPick(true)}>+ Add a driver to this week</button>
          <button class="small lv-deskonly" disabled=${!ready} onClick=${downloadXlsx}>${Icon('download', 15)} Workbook</button>
          <button class="small lv-deskonly" onClick=${() => download(new TextEncoder().encode(driverCsv(view, data.meta.label)).buffer,
            `Week-${data.meta.num}-Driver-Notices.csv`, 'text/csv')}>${Icon('download', 15)} Driver notices</button>
          <a class="btn-small lv-deskonly" href=${ROSTER_BOOKMARK()} title=${ROSTER_HOWTO} draggable="true"
            onClick=${(e) => { e.preventDefault(); setRosterTip((t) => !t); setWeekTip(false); }}>🧾 Roster to Amazon</a>
          <a class="btn-small lv-deskonly" href=${WEEK_BOOKMARK()} title=${WEEK_HOWTO} draggable="true"
            onClick=${(e) => { e.preventDefault(); setWeekTip((t) => !t); setRosterTip(false); }}>📅 Week to Amazon</a>
        </div>
      </div>
      ${rosterTip ? html`<${Banner} kind="info">${ROSTER_HOWTO}<//>` : ''}
      ${weekTip ? html`<${Banner} kind="info">${WEEK_HOWTO}<//>` : ''}

      <div class="row lv-tools">
        ${small ? html`<div class="seg lv-mode" role="group" aria-label="Day or week view">
          <button class=${dayMode ? 'on' : ''} aria-pressed=${dayMode} onClick=${() => pickMode('day')}>Day</button>
          <button class=${dayMode ? '' : 'on'} aria-pressed=${!dayMode} onClick=${() => pickMode('week')}>Week</button>
        </div>` : ''}
        <input type="search" placeholder="Search a driver…" value=${q} onInput=${(e) => setQ(e.target.value)}
          aria-label="Search a driver by name" />
        ${dayMode ? '' : html`<div class="seg" role="group" aria-label="Sort drivers">
          <button class=${sortBy === 'name' ? 'on' : ''} onClick=${() => { setSortBy('name'); saveSort('name'); }}>A–Z</button>
          <button class=${sortBy === 'tier' ? 'on' : ''} onClick=${() => { setSortBy('tier'); saveSort('tier'); }}>By tier</button>
        </div>`}
        ${certOf ? html`<div class="seg" role="group" aria-label="Show only drivers certified for a van type">
          <button class=${vanF ? '' : 'on'} aria-pressed=${!vanF} onClick=${() => setVanF('')} title="Every driver">All vans</button>
          <button class=${vanF === 'CDV' ? 'on' : ''} aria-pressed=${vanF === 'CDV'} onClick=${() => setVanF(vanF === 'CDV' ? '' : 'CDV')}
            title="Only drivers Amazon has certified for a CDV — EDV-certified drivers count too">CDV</button>
          <button class=${vanF === 'EDV' ? 'on' : ''} aria-pressed=${vanF === 'EDV'} onClick=${() => setVanF(vanF === 'EDV' ? '' : 'EDV')}
            title="Only drivers Amazon has certified for an EDV (they may drive a CDV too)">EDV</button>
        </div>` : ''}
        ${nGone ? html`<label class="row lv-showgone" title="Drivers who left the company, or who aren't active on Amazon (suspended, on leave…). Anyone who still has a shift to cover this week always shows, with a tag.">
          <input type="checkbox" checked=${showGone} onChange=${(e) => setShowGone(e.target.checked)} /> Show drivers who left or are inactive${
            nGoneHid && !dayMode ? html` <span class="muted">(${nGoneHid} hidden)</span>` : ''}</label>` : ''}
        ${filtered && !dayMode ? html`<span class="muted">${shown.length} of ${view.drivers.length} drivers</span>` : ''}
      </div>
      ${dayMode ? html`
      <${DayPills} view=${view} day=${vday} today=${today} onPick=${setPday} goneOn=${goneOn}
        dot=${canOffers() ? (date) => html`<${OfferDot} date=${date} />` : null} />
      <${DayList} view=${view} viewRT=${viewRT} day=${vday} searching=${!!q.trim() || !!vanF}
        match=${(n, x) => nameOk(x || { name: n }) && (!x || vanOk(x))}
        Block=${Block} subLine=${subLine} routeFor=${routeFor} amzFor=${amzFor} bkFor=${bkFor} markOf=${markOf} notes=${notes} lates=${lates}
        locks=${locksNow} risks=${risks} ready=${ready} busy=${busy} onCell=${(name, day) => setCell({ name, day })}
        goneOn=${goneOn} showGone=${showGone || searching} today=${today} leftHide=${searching ? null : leftHide} onLeftHide=${searching ? null : setLeftHide} leftAll=${leftNow}
        onCounts=${setCounter} onFind=${goFind} strip=${html`${stripFor(vday)}${tradesFor(vday)}`}
        onPost=${canOffers() ? (date) => setPostAt(date) : null}
        offerLine=${canOffers() ? (date) => html`<${OfferDayLine} date=${date} />` : null} />` : html`
      <div class="row lv-dayf">
        <span class="muted">Working on:</span>
        <div class="seg" role="group" aria-label="Show only drivers working on these days">
          <button class=${dayF.length ? '' : 'on'} onClick=${() => setDayF([])}>All days</button>
          ${view.days.filter((x) => x.open).map((x) => html`<button class=${dayF.includes(x.day) ? 'on' : ''}
            aria-pressed=${dayF.includes(x.day)} title=${`Only drivers ${bkOnly ? 'on backup' : 'with a shift'} on ${x.day} ${shortDate(x.date)}`}
            onClick=${() => toggleDay(x.day)}>${x.day}</button>`)}
        </div>
        <div class="seg" role="group" aria-label="Show only drivers on backup">
          <button class=${bkOnly ? 'on' : ''} aria-pressed=${bkOnly} onClick=${() => setBkOnly((b) => !b)}
            title=${dayF.length ? 'Only drivers on backup every picked day' : 'Only drivers with a backup day this week'}>Backups only</button>
        </div>
        ${dayF.length > 1 ? html`<span class="muted">${bkOnly ? 'on backup' : 'working'} all ${dayF.length} days</span>` : ''}
      </div>
      ${stripFor(dayF.length === 1 ? dayF[0] : null, dayF.length > 1 ? dayF : null)}
      ${tradesFor(dayF.length === 1 ? dayF[0] : null, dayF.length > 1 ? dayF : null)}

      <div class="scroll-x lv-wrap lv-tall"><table class="lv-grid">
        <thead><tr>
          <th class="lv-namecol">${canOffers() ? html`<button class="primary small lv-postbtn" onClick=${postDay}
            title="Post a VET or VTO offer to drivers' phones">Post an offer</button>` : ''}Driver</th>
          ${view.days.map((x0) => { const x = countsWithoutGone(x0, view.drivers, goneOn, today); return html`<th class=${(x.date === today ? 'today ' : x.date < today ? 'past ' : '') + (x.open ? '' : 'closed') + (dayF.includes(x.day) ? ' lv-dayon' : '')}>
            ${x.day} <span class="lv-date">${shortDate(x.date)}</span>
            ${x.open ? html`<button class="lv-fill lv-fillbtn" disabled=${!ready || busy} onClick=${() => setCounter(x.day)}
              title="Routes and backups filled / needed — click to change the counts">
              <span class=${x.routes_filled < x.routes ? 'lv-bad' : ''}>${headCounts(x).drivers}</span>
              <span class=${x.backup_filled < x.backup ? 'lv-warnc' : ''}> · ${headCounts(x).backups}</span></button>`
              : html`<div class="lv-fill">closed</div>`}
            ${canOffers() ? html`<${OfferDayLine} date=${x.date} onPick=${x.open ? () => setDayF([x.day]) : null} />` : ''}</th>`; })}
          <th class="lv-stat" title="On the clock this week (scheduled)">Week</th>
          <th class="lv-stat" title=${`Most hours on the clock in any 7 days in a row, last week included (max ${max7Lim}h). A backup counts 2h; "if sent out" counts each backup day still ahead as a full route.`}>Hours<br/>in 7 days</th>
          <th class="lv-stat" title=${`Days worked this week. Usual max ${maxD7} in any 7 days in a row — last week counts ("in 7d" shows it when last week adds to it); a 6th needs the pop-up.`}>Days</th>
          <th class="lv-stat" title=${`Longest run of days in a row, last week included (max ${lim.max_consecutive || 5})`}>In a row</th>
        </tr></thead>
        <tbody>${!shown.length && !noSched.length ? html`<tr><td colspan=${nCols} class="muted" style="text-align:left">
            ${nobody}</td></tr>` : ''}
          ${groups.map((g) => html`
            ${g.box ? html`<tr class="tier-sep lv-lefthead"><td colspan=${nCols}><span class="chip ${g.meta.chip}">${
                leftFolded ? `${g.box.title} — ${g.box.n} shift${g.box.n === 1 ? '' : 's'} to cover` : g.meta.label}</span>
              ${leftFolded ? (g.box.keep.length ? html`<span class="muted"> · today's and tomorrow's always show</span>` : '') : html`<span class="muted"> · ${g.rows.length}</span>`}
              ${leftFolded && g.box.nNew ? html` <span class="chip lv-leftnew" title="Shifts to cover that came up since you hid this">+${g.box.nNew} new</span>` : ''}
              ${searching ? '' : html`<button class="link small lv-lefttog" aria-expanded=${!leftHide.hidden} data-spark="left-hide" onClick=${toggleLeft}>${leftHide.hidden ? 'Show ▸' : 'Hide ▾'}</button>`}</td></tr>`
            : g.meta ? html`<tr class="tier-sep"><td colspan=${nCols}><span class="chip ${g.meta.chip}">${g.meta.label}</span>
              <span class="muted"> · ${g.rows.length}</span></td></tr>` : ''}
            ${(g.box && leftFolded ? g.box.keep : g.rows).map((x) => {
              const nWorked = (x.worked_dates || []).length;
              const tm = TIER_META[x.cls] || TIER_META.free;
              const now = risks[x.name] && risks[x.name].now;
              return html`<tr class=${x.left || goneOn(x, wkEnd) ? 'lv-leftrow' : ''}>
                <td class="lv-namecol">${x.notScheduled ? html`<b class="lv-name">${x.name}</b> <span class="chip gray" title="In Route Tracker, not on this week's schedule — hours checks only">not on the schedule</span>`
                  : html`<button class="link lv-name" title=${x.left ? `${x.name} left the company` : 'Give ' + x.name + ' a shift'}
                  onClick=${() => (x.left ? setCell({ name: x.name, day: x.left }) : setAdder({ name: x.name }))}>${x.name}</button>`}
                  ${x.left ? html` <span class=${'chip gray' + goneCls} title="Left the company">Left ${x.left}</span>`
                    : goneOn(x, wkEnd) ? html` <span class=${`chip ${isInactive(goneOn(x, wkEnd)) ? 'amber' : 'gray'}${goneCls}`} title=${leftTip(goneOn(x, wkEnd))}>${leftChip(goneOn(x, wkEnd))}</span>` : ''}${certChip(x)}
                  ${sortBy === 'name' ? html` <span class="chip ${tm.chip} tier-mini">${tm.short}</span>` : ''}
                  ${(x.helper_days || []).length ? html` <span class="chip trainer-chip" title="Trains a new hire this week">Trainer</span>` : ''}
                  ${subLine(x)}
                  ${now && now.texts.length ? html`<div class=${'lv-sub ' + (now.level === 'warn' ? 'lv-warn' : 'lv-bad')}><b>Today: ${now.texts.join(' · ')}</b></div>` : ''}</td>
                ${view.days.map((dd) => {
                  const v = (x.cells || {})[dd.day] || '';
                  const c = cellInfo(v);
                  const hot = risks[x.name] && risks[x.name].hot.includes(dd.date);
                  const note = notes[dd.date + '|' + x.name];
                  const late = lates[dd.date + '|' + x.name];
                  const lk = lockOf(locksNow, x.name, dd.date);
                  const route = routeFor(x.name, dd.date);
                  const rtBk = c.kind === 'empty' && route == null ? bkFor(x.name, dd.date) : undefined;
                  const lm = x.left ? markOf(x.name, dd.day) : null;
                  const leftWas = lm && lm.kind === 'left' && lm.was ? lm.was
                    // the roster says they left but the shift is still under them (2026-12-08, JoeDon): an empty
                    // outline too, from today on, unless Route Tracker has them on a route
                    : !x.notScheduled && !lm && route == null && goneOn(x, dd.date) && openLeftShift(v, null, dd, today) ? v : null;
                  const onRoute = route == null ? (rtBk != null ? 'Backup in Route Tracker — the schedule will add it\n' : '')
                    : (route ? `On route ${route} (Route Tracker)\n` : 'On a route (Route Tracker)\n');
                  return html`<td class=${'lv-cell k-' + c.kind + (dd.date === today ? ' today' : '') + (dd.open ? '' : ' closed') + (hot ? ' lv-over' : '')}
                    title=${hot ? undefined : onRoute + (note ? `💬 ${note.text} — ${note.by || ''}\n` : '') + (c.partner ? `${v} — ${c.kind === 'trainer' ? 'training' : 'trainer'}: ${c.partner}` : v || (x.notScheduled ? 'Not on the schedule' : dd.open ? 'Not scheduled — click for options' : 'Closed'))}
                    onMouseEnter=${hot ? (e) => showPop(e, x.name, dd.date) : undefined}
                    onMouseLeave=${hot ? () => setPop(null) : undefined}
                    onClick=${!x.notScheduled && (dd.open || note) ? () => { setPop(null); setCell({ name: x.name, day: dd.day }); } : undefined}><${Block} v=${v} route=${route} bk=${rtBk} left=${leftWas} inactive=${!!leftWas && isInactive(goneOn(x, dd.date))} why=${(x.unav_why || {})[dd.day]}
                      amz=${route == null && rtBk == null && !leftWas ? amzFor(x.name, dd.date) : undefined} />${
                      note ? html`<span class="lv-notedot" aria-label="Has a comment">💬</span>` : ''}${
                      late ? html`<span class="lv-notedot" style="right:auto;left:2px" title=${'Late — ' + late.time} aria-label="Late arrival">⏰</span>` : ''}${
                      lk ? html`<span class="lv-notedot lk-pub" title=${lockTip(lk)} aria-label=${lockTip(lk)}>🔒</span>` : ''}</td>`;
                })}
                <td class=${'lv-stat ' + hoursCls(x.clock_hours ?? x.hours)}>${x.clock_hours ?? x.hours}h</td>
                <td class=${'lv-stat ' + max7Cls(x.max7 ?? 0)}>${x.max7 ?? '—'}${x.max7 != null ? 'h' : ''}${(() => {
                  const w = worst7IfSent(x, view.days, today, lim);
                  return w == null ? '' : html`<div class=${'lv-ifsent ' + max7Cls(w.hours)}
                    title=${`If every backup day still ahead (today's included) becomes a full route: ${w.hours}h in 7 days (${dayMD(w.start)}-${dayMD(w.end)}; max ${max7Lim}h)`}>if sent out: ${w.hours}h</div>`;
                })()}</td>
                <td class=${'lv-stat ' + daysCls(nWorked)}>${nWorked}${(x.max_days7 ?? 0) > nWorked ? html`<div class=${'lv-ifsent' + (x.max_days7 >= HARD_RUN ? ' lv-bad' : x.max_days7 > maxD7 ? ' lv-warn' : '')}
                  title="Most days worked in any 7 days in a row, last week included">${x.max_days7} in 7d</div>` : ''}</td>
                <td class=${'lv-stat ' + streakCls(x.streak)}>${x.streak}</td>
              </tr>`;
            })}`)}</tbody>
      </table></div>`}
      <div class=${'lv-legend' + (dayMode ? ' lv-hide' : '')} id="lv-below">
        ${Object.entries(WAVE_COLORS).map(([w, bg]) => html`<span class="lv-sw" style=${`background:${bg}`}>${w}</span>`)}
        <span class="lv-sw" style=${`background:${WAVE_COLORS['10:25']}`}>10:25 <small>Backup</small></span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.trainer}`}>Trainer</span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.disp}`}>Dispatch</span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.meet}`}>Meeting</span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.off}`} title="Asked for this day off (a request). Older weeks without the reason show Unavailable.">Asked off</span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.pref}`} title="A standing preference: a preferred day off, an off weekend">Prefers off</span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.unavail}`} title="An Unavailable day from Driver preferences (school, second job…) — never scheduled by the build">⛔ Unavailable</span>
        <span class="lv-sw" style=${`background:${SHIFT_COLORS.mark}`}>Called out / No-show</span>
        <span class="lv-sw" style="background:transparent;border:2px solid #9aa3b2" title="A shift of someone who left the company or isn't active on Amazon — it needs someone else">Left / inactive on Amazon</span>
        <span class="lv-sw lv-sw-route">Has a route (Route Tracker)</span>
        <span class="lv-sw lv-amz" style=${`background:${SHIFT_COLORS.other}`} title="Amazon's roster has them that day (read after a Week plan save, at 3 PM, or with Read Amazon again)"><span>Rostered in Amazon</span></span>
      </div>
      ${pop && risks[pop.name] && riskBy[pop.name] ? html`<div class="lv-pop" style=${`left:${pop.left}px;` + (pop.up != null
        ? `top:${pop.up}px;transform:translateY(-100%)` : `top:${pop.top}px`)}><${RiskInfo} d=${riskBy[pop.name]} risk=${risks[pop.name]} iso=${pop.iso} /></div>` : ''}
      <p class="hint lv-deskonly">A shaking day is over ${max7Lim}h in 7 days, or a ${maxD7 + 1}th day in 7 where that driver could go over
        ${shakeH7}h in 7 days — counting the real hours of days already worked and every backup day still ahead as a full route
        ("if sent out") — hover it to see why and how to fix it.
        A ${maxD7 + 1}th day in 7 alone doesn't shake while those hours stay at ${shakeH7}h or under (the Days column still shows it in orange).
        Orange = at or near a limit, red = over it.
        Locked: 12h in a day, ${max7Lim}h in any 7 days, 7 days worked in 7. A ${maxD7 + 1}th day in 7 (last week counts)
        or overtime goes through after a pop-up.</p>
    </div>

    <${Finder} view=${view} finder=${finder} setFinder=${setFinder} ready=${ready} rev=${data.rev} busy=${busy} gone=${goneDay}
      counted=${counted}
      onPick=${finderPick} picked=${pickLive} extra=${notOnWeek(active, view.drivers, sel, excl)} onPickExtra=${finderPickExtra} onUndoPick=${undoPick} onPickGone=${() => setPicked(null)} />

    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2>Change log</h2>
        <button class="small" onClick=${() => setShowLog(!showLog)}>${showLog ? 'Show the last 8' : `Show all ${log.length}`}</button>
      </div>
      ${!log.length ? html`<p class="muted">No changes yet.</p>` : html`<ul class="lv-log">
        ${(showLog ? log : log.slice(0, 8)).map((l) => html`<li class=${'k-' + l.kind}>
          <span class="lv-when">${when(l.at)}</span> <b>${l.by || '—'}</b> — ${l.text}</li>`)}</ul>`}
    </div>

    ${cell && byName[cell.name] ? html`<${CellMenu} d=${byName[cell.name]} day=${cell.day}
      info=${view.days.find((x) => x.day === cell.day)} mark=${markOf(cell.name, cell.day)} busy=${busy} rosterGone=${goneDay(cell.name, cell.day)}
      inactive=${isInactive(goneOn(byName[cell.name], (view.days.find((x) => x.day === cell.day) || {}).date))}
      opt=${opts && opts.data && opts.data.name === cell.name ? (opts.data.days.find((x) => x.day === cell.day) || null) : null}
      fills=${fillsOn(view.days.find((x) => x.day === cell.day))} view=${view} risk=${risks[cell.name]} rt=${riskBy[cell.name]}
      note=${notes[(view.days.find((x) => x.day === cell.day) || {}).date + '|' + cell.name]}
      route=${routeFor(cell.name, (view.days.find((x) => x.day === cell.day) || {}).date)}
      late=${lates[(view.days.find((x) => x.day === cell.day) || {}).date + '|' + cell.name]}
      rec=${att.find((r) => r.date === (view.days.find((x) => x.day === cell.day) || {}).date && nameKey(r.name) === nameKey(cell.name))}
      onSaveLate=${async (t) => {
        try { await saveLiveLate(sel, cell.name, view.days.find((x) => x.day === cell.day).date, t); toast(t ? `Late arrival saved (${t}) — it goes on the dispatch report` : 'Late arrival removed'); }
        catch (e) { toast('Could not save the late arrival: ' + (e.message || e), 'err'); }
      }}
      onSaveNote=${async (t) => {
        try { await saveLiveNote(sel, cell.name, view.days.find((x) => x.day === cell.day).date, t); toast(t.trim() ? 'Comment saved' : 'Comment deleted'); }
        catch (e) { toast('Could not save the comment: ' + (e.message || e), 'err'); }
      }}
      onClose=${() => setCell(null)} act=${cellAct} />` : ''}
    ${marker ? html`<${MarkDialog} req=${marker} busy=${busy} onClose=${() => setMarker(null)}
      onSave=${async (kind, note, excused) => {
        const m = await run('apply_mark', { ...marker, kind, note: excused ? ('excused' + (note ? ' - ' + note : '')) : note });
        if (!m.ok) { toast(m.error.message, 'err'); return; }
        setMarker(null);
        // excused (2026-10-08): the "what happened?" answer carries it — that's what the report and
        // Route Tracker read (an answer beats a mark), so the call-off counts no points
        if (excused) {
          const di = (R.current.data.summary.days || []).find((x) => x.day === marker.day);
          if (di) try { await saveLiveConfirm(R.current.sel, marker.name, di.date, 'callout', true); }
            catch (e) { toast('Marked, but "excused" could not be saved: ' + (e.message || e), 'warn'); }
        }
      }} />` : ''}
    ${pairer && view.days.find((x) => x.day === pairer.day) ? html`<${PairPicker} req=${pairer}
      info=${view.days.find((x) => x.day === pairer.day)} busy=${busy}
      namesOf=${namesOf} gone=${goneDay} onClose=${() => setPairer(null)} onPick=${pairPick} />` : ''}
    ${mover ? html`<${SlotEditor} editor=${mover} busy=${busy}
      cands=${moverCands && moverCands.list ? { ...moverCands, list: moverCands.list.filter((c) => !goneDay(c.name, mover.day)) } : moverCands}
      onPick=${(n) => moveTo(n)} onClose=${() => setMover(null)}
      onRemove=${async () => { const m = await run('apply', { day: mover.day, role: mover.role, from_name: mover.fromName }); if (m.ok) setMover(null); }} />` : ''}
    ${view.days.filter((x) => x.day === counter && x.open).map((dd) => html`<${CountsEditor}
      info=${counted(dd)} busy=${busy}
      fills=${fillsOn(dd)}
      onClose=${() => setCounter(null)}
      onSave=${async (p) => { const m = await run('set_counts', p); if (m.ok) setCounter(null); else toast(m.error.message, 'err'); }} />`)}
    ${lefter && byName[lefter.name] ? html`<${LeftConfirm} d=${byName[lefter.name]} day=${lefter.day} view=${view} busy=${busy}
      onCancel=${() => setLefter(null)}
      onConfirm=${async (day, note) => { const m = await run('set_left', { name: lefter.name, day, note }); if (m.ok) setLefter(null); else toast(m.error.message, 'err'); }} />` : ''}
    ${waver ? html`<${WaveEditor} day=${waver.day} name=${waver.name} req=${req} free=${true}
      onClose=${() => setWaver(null)} onApplied=${() => setWaver(null)} />` : ''}
    ${adder && byName[adder.name] ? html`<${WeekShifts} d=${byName[adder.name]} view=${view} busy=${busy} fillsOn=${fillsOn} counted=${counted}
      opts=${opts && (opts.error || (opts.data && opts.data.name === adder.name)) ? opts : null}
      onClose=${() => setAdder(null)} onPick=${(day, w, road) => addWave(adder.name, day, w, road, adder.byHand)}
      onBackup=${adder.byHand ? (day, bk) => addBackup(adder.name, day, bk) : undefined} />` : ''}
    ${extraPick ? html`<${AddToWeek} list=${notOnWeek(active, view.drivers, sel, excl)} busy=${busy} ready=${ready} loaded=${!!active}
      namesOf=${namesOf} onClose=${() => setExtraPick(false)} onPick=${pickToWeek} />` : ''}
    ${confirm ? html`<${ConfirmOverride} req=${confirm} onCancel=${() => setConfirm(null)}
      onConfirm=${() => { const q = confirm; setConfirm(null); q.run(); }} />` : ''}
    ${limit ? html`<${LimitConfirm} req=${limit} onCancel=${() => setLimit(null)}
      onConfirm=${() => { const q = limit; setLimit(null); q.run(); }} />` : ''}
    <${JumpPill} />
  </div>`;
}

// The grid is as tall as the screen on a computer (Jose 2026-10-11), so this pill gets past it to
// what's below (legend, finder, change log) and back. Hidden below 1000px (styles.css).
const TOPNAV_H = 52;
function JumpPill() {
  const [below, setBelow] = useState(false);   // the first section under the grid is on screen
  useEffect(() => {
    const el = document.getElementById('lv-below');
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setBelow(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const go = () => {
    const el = document.getElementById(below ? 'lv-gridcard' : 'lv-below');
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - (below ? TOPNAV_H : TOPNAV_H + 12);
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  };
  return html`<button class="lv-jump" onClick=${go}>${below ? '↑ Back to the schedule' : '↓ Below the schedule'}</button>`;
}
