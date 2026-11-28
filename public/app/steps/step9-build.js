import { html } from '../preact-setup.js';
import { useState, useEffect } from 'preact/hooks';
import { useStore, setWizard, setState, getState, toast } from '../store.js';
import { StepNav, Embedded, goStep } from '../app.js';
import { Step8Review } from './step8-review.js';
import { ensureStanding, ensureDriverPrefs } from './step7-standing.js';
import { Banner, Spinner, download } from '../ui.js';
import { assembleFromWizard } from '../build-inputs.js';
import { build, editRequest, isReady } from '../solver-client.js';
import { storeGet, loadTrainingHistory, saveTrainingWeek, canLive, liveWeek, liveWeeks, deleteLiveWeek, actualHoursOnce } from '../api.js';
import { saveWeek, actualList, prevISO, prevWorkedFrom } from '../live/live-model.js';
import { agentTab, AGENT_NOTE } from '../agent-tab.js';
import { driverCsv } from '../lib/driver-csv.js';
import { parseISODate as pd } from '../lib/weeks.js';
import { candGroup, groupClass, isOff } from '../lib/cand-groups.js';
import { waveBg } from '../live/counts-editor.js';
import { GROUP_OPTIONS } from '../lib/config-assemble.js';
import { AdvancedPanel } from './advanced-panel.js';
import { buildReq, saveEngine, restoreEngine, runAsking, coverage, openSummary, CoverageCard, WeekGrid, DayMenu, PickDriver,
  TradeModal, AddDriverCard, CountsEditor } from './build-editor.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function translateInfeasible(line) {
  let m = line.match(/P1 INFEASIBLE (\w+): filled (\d+)\/(\d+)/);
  if (m) return `${m[1]}: only ${m[2]} of ${m[3]} routes could be filled — not enough available drivers.`;
  m = line.match(/P2 SHORT (\w+): (\d+)\/(\d+)/);
  if (m) return `${m[1]}: only ${m[2]} of ${m[3]} backups could be assigned.`;
  return line;
}

// Verifier lines for rules a manual override knowingly broke -> plain words.
export function translateOverride(line) {
  let m = line.match(/^UNAVAIL violated: (.+) (\w{3})$/);
  if (m) return `${m[1]} works ${m[2]} — they marked that day Unavailable.`;
  m = line.match(/^TARGET (.+): want (\d+) got (\d+)/);
  if (m) return `${m[1]} has ${m[3]} road days (set to ${m[2]}).`;
  m = line.match(/^FAIR-SHAPE: (.+) roads\+backups over (\d+)/);
  if (m) return `${m[1]} is over the Fair ${m[2]}-day limit.`;
  m = line.match(/^BACKUP<2PRIMARY: (.+)$/);
  if (m) return `${m[1]} has a backup with fewer than 2 road days.`;
  m = line.match(/^BACKUP-ONLY: (.+)$/);
  if (m) return `${m[1]} has backup days but no road days.`;
  // the Live board's approved 6-days / overtime (2026-10-06)
  m = line.match(/^TOTDAYS: (.+) over (\d+) worked days/);
  if (m) return `${m[1]} works a 6-day (over the usual ${m[2]} days) — approved.`;
  m = line.match(/^CONSEC>(\d+): (.+) run=(\d+)/);
  if (m) return `${m[2]} works ${m[3]} days in a row — approved.`;
  m = line.match(/^DAYS7>(\d+): (.+?) (\d+) days in 7 from (\w{3} [\d/]+)/);
  if (m) return `${m[2]} works ${m[3]} days in 7 (from ${m[4]}, last week counts) — approved.`;
  m = line.match(/^OT: (.+) road days over (\d+)h/);
  if (m) return `${m[1]} goes over ${m[2]}h of road (overtime) — approved.`;
  m = line.match(/^DAYCAP: (.+) over (\d+) primary days/);
  if (m) return `${m[1]} has more than ${m[2]} road days — approved.`;
  return line;
}


// The rules engine's problem lines ("OT: name road days over 40h", "DAYCAP: …") grouped into
// plain-English headings, the hard limits first (Jose 2026-10-07: the raw list "seems like
// machine language" and is too long to read). -> [{title, hard, people: [{name, detail}]}]
const RULE_KINDS = [
  { re: /^HOURS-7DAY: (.+?) ([\d.]+)h in 7 days from (\w{3} [\d/]+)/, title: 'Over 60 hours in 7 days', hard: true,
    who: (m) => ({ name: m[1], detail: `${m[2]}h in the 7 days from ${m[3]}` }) },
  { re: /^HOURS-DAY: (.+?) ([\d.]+)h on (\w{3} [\d/]+)/, title: 'Over 12 hours in one day', hard: true,
    who: (m) => ({ name: m[1], detail: `${m[2]}h on ${m[3]}` }) },
  { re: /^DAYS7>(\d+): (.+?) (\d+) days in 7 from (\w{3} [\d/]+)/, title: '6 or more days worked in 7 days', hard: true,
    who: (m) => ({ name: m[2], detail: `${m[3]} days in the 7 days from ${m[4]}` }) },
  { re: /^CONSEC>(\d+): (.+) run=(\d+)/, title: 'Too many days in a row', hard: true,
    who: (m) => ({ name: m[2], detail: `${m[3]} days in a row` }) },
  { re: /^UNAVAIL violated: (.+) (\w{3})$/, title: 'Working a day they marked Unavailable', hard: true,
    who: (m) => ({ name: m[1], detail: m[2] }) },
  { re: /^OT: (.+) road days over (\d+)h/, title: 'Overtime — over 40 hours of routes',
    who: (m) => ({ name: m[1] }) },
  { re: /^TOTDAYS: (.+) over (\d+) worked days/, title: 'Working 6 days this week',
    who: (m) => ({ name: m[1] }) },
  { re: /^DAYCAP: (.+) over (\d+) primary days/, title: 'More than 4 route days',
    who: (m) => ({ name: m[1] }) },
  { re: /^FAIR-SHAPE: (.+) roads\+backups over (\d+)/, title: 'Fair drivers over 4 days (routes + backups)',
    who: (m) => ({ name: m[1] }) },
  { re: /^TARGET (.+): want (\d+) got (\d+)/, title: 'Different number of route days than set',
    who: (m) => ({ name: m[1], detail: `set to ${m[2]}, has ${m[3]}` }) },
  { re: /^BACKUP-ONLY: (.+)$/, title: 'Backup days but no route days',
    who: (m) => ({ name: m[1] }) },
  { re: /^BACKUP<2PRIMARY: (.+)$/, title: 'A backup day with fewer than 2 route days',
    who: (m) => ({ name: m[1] }) },
];
export function groupRuleLines(lines) {
  const groups = new Map(), other = [];
  for (const l of lines || []) {
    const k = RULE_KINDS.find((x) => x.re.test(l));
    if (!k) { other.push({ name: l }); continue; }
    if (!groups.has(k)) groups.set(k, { title: k.title, hard: !!k.hard, people: [] });
    groups.get(k).people.push(k.who(l.match(k.re)));
  }
  const out = RULE_KINDS.filter((k) => groups.has(k)).map((k) => groups.get(k));
  if (other.length) out.push({ title: 'Other', hard: false, people: other });
  return out;
}
// One short box: the hard limits open in red, everything else one line per kind.
export function RuleProblems({ lines }) {
  const groups = groupRuleLines(lines);
  if (!groups.length) return '';
  const hard = groups.filter((g) => g.hard), soft = groups.filter((g) => !g.hard);
  const n = groups.reduce((a, g) => a + g.people.length, 0);
  const who = (p) => html`<span class="rp-who">${p.name}${p.detail ? html` <span class="muted">(${p.detail})</span>` : ''}</span>`;
  return html`<div class=${'banner ' + (hard.length ? 'err' : 'warn') + ' rule-problems'}>
    <b>${n} rule ${n === 1 ? 'problem' : 'problems'} this week</b>
    ${hard.map((g) => html`<div class="rp-hard"><b>${g.title}:</b> ${g.people.map(who)}</div>`)}
    ${soft.length ? html`<details class="rp-soft" open=${!hard.length}>
      <summary>${soft.length} smaller ${soft.length === 1 ? 'kind' : 'kinds'} — overtime, days, fairness (${soft.reduce((a, g) => a + g.people.length, 0)})</summary>
      ${soft.map((g) => html`<div class="rp-row"><b>${g.title}</b> · ${g.people.length}: ${g.people.map(who)}</div>`)}
    </details>` : ''}
  </div>`;
}

const ROLE_WORDS = { road: 'a route', backup: 'a backup', trainer: 'a trainer day', meeting: 'a meeting', dispatch: 'dispatch' };

// Before scheduling someone on a day they submitted off: one click (Jose 2026-10-29 —
// the checkbox + typed first name was too much friction). Compliance rules never get
// here — those can't be overridden at all.
export function ConfirmOverride({ req, onCancel, onConfirm }) {
  const first = req.name.trim().split(/\s+/)[0];
  const what = ROLE_WORDS[req.role] || 'a backup';
  const why = req.reasons[0] || 'marked Unavailable that day';
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onCancel(); }}>
    <div class="edit-modal card override-modal">
      <h3>⚠ ${req.name} is OFF on ${req.day}</h3>
      <p><b>${why[0].toUpperCase() + why.slice(1)}.</b> You're about to give them ${what} anyway.</p>
      ${req.reasons.length > 1 ? html`<p class="muted">Also: ${req.reasons.slice(1).join('; ')}</p>` : ''}
      <p class="hint">It will be logged as an override on this schedule.</p>
      <div class="row" style="margin-top:14px">
        <button onClick=${onCancel}>Cancel</button>
        <button class="danger" onClick=${onConfirm}>Schedule ${first} on ${req.day} anyway</button>
      </div>
    </div>
  </div>`;
}

// The Live board's pop-up (Jose 2026-10-06): a 6-day (a 6th worked day in any 7,
// last week counting -- Jose 2026-10-07) and overtime are allowed there, but only
// after this. 12h in a day, 60h in any 7 days and 7 days in 7 never get here.
export function LimitConfirm({ req, onCancel, onConfirm }) {
  const first = req.name.trim().split(/\s+/)[0];
  const six = req.limits.some((l) => /^6-day/.test(l));
  const what = ROLE_WORDS[req.role] || 'a backup';
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onCancel(); }}>
    <div class="edit-modal card override-modal limit-modal">
      <h3>⚠ ${six ? `${req.name} will be scheduled for a 6-day` : `${req.name} goes over the usual limits`}</h3>
      <p>Giving ${first} ${what} on <b>${req.day}</b> means:</p>
      <ul>${req.limits.map((l) => html`<li><b>${l.replace(/^(6-day|overtime): /, '')}</b></li>`)}</ul>
      ${six ? html`<p class="hint">If ${first}'s hours could go over 56h in 7 days (real hours so far, and any backup day
        ahead counted as a full route), ${first}'s days will <b>shake on the Live board</b> until it's fixed — the card shows how:
        a day off, a day made a backup, or every route day kept under a set number of hours (with clock-out times).
        The Vehicle Assigner still flags the 6th day.</p>` : ''}
      <p class="hint">Still locked, no matter what: more than 12h on the clock in a day, more than 60h in any
        7 days, and 7 days worked in 7. This will be logged as approved.</p>
      <div class="row" style="margin-top:14px">
        <button onClick=${onCancel}>Cancel</button>
        <button class="danger" onClick=${onConfirm}>${six ? `Yes — schedule ${first} for a 6-day` : `Yes — schedule ${first}`}</button>
      </div>
    </div>
  </div>`;
}

// Overtime only (no 6-day in it): the Live board says yes by itself (Jose 2026-10-29).
export const overtimeOnly = (limits) => !!(limits && limits.length) && !limits.some((l) => /^6-day/.test(l));

// Run an edit after whatever pop-ups it needs: the day-off confirm (unavReasons),
// then the 6-day/overtime pop-up (limits). run(flags). autoOvertime (the Live board):
// overtime alone needs no pop-up — it's OK'd and logged like a yes.
export function runConfirmed({ name, day, role, unavReasons, limits }, setUnav, setLimit, run, { autoOvertime = false } = {}) {
  const step2 = (flags) => ((limits && limits.length)
    ? (autoOvertime && overtimeOnly(limits)
      ? run({ ...flags, confirm_limits: true })
      : setLimit({ name, day, role, limits, run: () => run({ ...flags, confirm_limits: true }) }))
    : run(flags));
  if (unavReasons) setUnav({ name, day, role, reasons: unavReasons, run: () => step2({ confirm_unavailable: true }) });
  else step2({});
}

// Who trains whom this week, shown above the downloads so it's checked
// before the workbook goes out. Source: the engine's pairlog
// [trainer, trainee, day]; "Auto-picked …" notes mark rotation picks;
// "TRAINING: …" lines are new hires the engine couldn't place.
const DAY_IDX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
// a list of days as text, in week order (the engine lists them alphabetically)
const wkJoin = (days) => (days || []).slice().sort((a, b) => DAY_IDX[a] - DAY_IDX[b]).join(' ');

// One row per training pair: {trainer, trainee, day, date (ISO), wave,
// picked: 'auto'|'chosen'|'manual' (a locked day's own trainer), solo: [days]}. Shown on the card AND saved as the
// week's training record (Firestore schedule_training/{weekStart}).
export function trainingRows(r, startISO) {
  const auto = {};
  for (const n of (r.notes || [])) {
    const m = n.match(/^Auto-picked trainer for (.+): (.+) \(rotation\)$/);
    if (m) auto[m[1]] = m[2];
  }
  const row = Object.fromEntries((r.drivers || []).map((d) => [d.name, d]));
  const isoOf = (day) => {
    if (!startISO || DAY_IDX[day] == null) return '';
    const [y, mo, d] = startISO.split('-').map(Number);
    const dt = new Date(y, mo - 1, d + DAY_IDX[day]);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };
  // a locked training day with the trainer the manager picked (2026-11-20)
  const manual = new Set((r.locks || []).filter((l) => l.training && l.trainer).map((l) => `${l.name}|${l.day}|${l.trainer}`));
  return (r.pairlog || []).map(([trainer, trainee, day]) => {
    const cell = (row[trainee]?.cells || {})[day] || '';
    return {
      trainer, trainee, day, date: isoOf(day),
      wave: (cell.match(/^\d{1,2}:\d{2} [AP]M/) || [''])[0],
      picked: manual.has(`${trainee}|${day}|${trainer}`) ? 'manual' : auto[trainee] === trainer ? 'auto' : 'chosen',
      solo: (row[trainee]?.road_days || []).filter((x) => x !== day).sort((a, b) => DAY_IDX[a] - DAY_IDX[b]),
    };
  });
}

function TrainingCard({ r, startISO }) {
  const rows = trainingRows(r, startISO);
  const failed = [...(r.infeasible || []), ...(r.notes || [])].filter((l) => /^TRAINING:/.test(l))
    .map((l) => l.replace(/^TRAINING:\s*/, ''));
  const short = (iso) => {
    if (!iso) return '';
    const [y, mo, d] = iso.split('-').map(Number);
    return new Date(y, mo - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };
  if (!rows.length && !failed.length) {
    return html`<p class="muted" style="margin:6px 0 12px">No new hires training this week.</p>`;
  }
  return html`<div class="trainbox">
    <h3>Training this week</h3>
    <div class="scroll-x"><table>
      <thead><tr><th>Trainee (drives)</th><th>Trainer (rides along)</th><th>Day</th><th>Wave</th><th>Trainee's solo days</th></tr></thead>
      <tbody>${rows.map((t) => html`<tr>
          <td><b>${t.trainee}</b></td>
          <td>${t.trainer} ${t.picked === 'auto'
            ? html`<span class="chip blue" title="Picked by the trainer rotation">auto</span>`
            : t.picked === 'manual' ? html`<span class="chip gray" title="Picked on the locked day">🔒 picked</span>` : ''}</td>
          <td>${t.day} ${short(t.date)}</td>
          <td>${t.wave || '—'}</td>
          <td class="muted">${t.solo.join(' ') || '—'}</td></tr>`)}</tbody>
    </table></div>
    ${failed.map((f) => html`<${Banner} kind="err">Not placed: ${f}<//>`)}
  </div>`;
}

async function bytesToText(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  return new TextDecoder('utf-8').decode(new Uint8Array(v));
}

// Group the per-driver rows by day-target tier, highest tier at the top.
// Chip colors match the tiers. (Module-level so the slot editor shares it.)
export const TIER_META = {
  most: { label: 'Top / Solid', chip: 'green', short: 'top/solid' },
  free: { label: 'Fair', chip: 'lav', short: 'fair' },
  reduced: { label: 'Underperforming / Termination', chip: 'gray', short: 'reduced' },
  exact: { label: 'Exact / pinned', chip: 'blue', short: 'exact' },
};
export const TIER_ORDER = ['most', 'free', 'reduced', 'exact'];

// Compact-list view for moving/filling one (day, role) slot. Purely
// presentational — the candidate fetch and the apply live in Step9Build so
// this modal and the in-table move mode share the same data.
export function SlotEditor({ editor, cands, busy, onPick, onClose, onTableView, onRemove }) {
  const { day, role, fromName } = editor;
  const what = role === 'road' ? 'route' : 'backup';
  const st = cands || { loading: true, error: null, list: null };

  const GROUPS = [
    ['ok', 'Safe — no rule would break'],
    ['warn', 'Allowed, but will be flagged'],
    ['confirm', 'Overtime — allowed after a pop-up'],
    ['confirm6', '6 days out of 7 — allowed after a pop-up'],
    ['blocked', 'Locked — compliance rule'],
  ];
  const byStatus = {};
  for (const c of (st.list || [])) (byStatus[candGroup(c)] = byStatus[candGroup(c)] || []).push(c);

  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card">
      <h3>${fromName
        ? `Move the ${day} ${what} — currently ${fromName}`
        : `Assign the open ${day} ${what}`}</h3>
      <p class="hint">Pick who takes it. Green is safe. Yellow goes past a soft limit (day targets, Fair caps)
        — allowed, but logged. Orange is overtime and red is 6 days out of 7 — both allowed after a pop-up.
        “Unavailable” by a name: they asked for the day off — you'll have to confirm. Grey is locked (over 12h a day, over 60h in 7 days, 7 days in a row, a clash).</p>

      ${st.error ? html`<${Banner} kind="err">
        ${st.error.message}
        ${st.error.kind === 'no_state' ? html`<div class="hint">Manual edits work on the build from this
          session. Hit “Rebuild with changes” once, then edit.</div>` : ''}
      <//>` : ''}
      ${st.loading ? html`<p><${Spinner}/> Checking every driver against the rules…</p>` : ''}

      ${GROUPS.map(([status, label]) => {
        const list = byStatus[status];
        if (!list || !list.length) return '';
        return html`<div class="cand-group">
          <h4 class=${'cand-h ' + groupClass(status)}>${label} (${list.length})</h4>
          ${list.map((c) => {
            const meta = TIER_META[c.cls] || TIER_META.free;
            const nDays = c.road_days.length + c.backup_days.length;
            const days = [
              c.road_days.length ? 'Road: ' + wkJoin(c.road_days) : '',
              c.backup_days.length ? 'Bk: ' + wkJoin(c.backup_days) : '',
            ].filter(Boolean).join(' · ') || 'no days yet';
            const clickable = status !== 'blocked';
            return html`<div class=${'cand ' + groupClass(status)}>
              <button class="cand-pick" disabled=${busy || !clickable}
                onClick=${() => clickable && onPick(c.name)}>${status === 'blocked' ? '🔒 ' : ''}${c.name}</button>
              ${isOff(c) ? html`<span class="chip off-chip" title=${(c.reasons || [])[0] || ''}>Unavailable</span>` : ''}
              <span class="chip ${meta.chip}">${meta.short}</span>
              <span class="cand-hours"><b>${nDays} day${nDays === 1 ? '' : 's'}</b> · ${c.hours}h → ${c.new_hours}h</span>
              <span class="muted">${days}</span>
              ${(c.reasons || []).length ? html`<div class="cand-why">${c.reasons.join('; ')}</div>` : ''}
              ${(c.notes || []).length ? html`<div class="cand-note">${c.notes.join('; ')}</div>` : ''}
            </div>`;
          })}
        </div>`;
      })}

      <div class="row" style="margin-top:12px">
        ${onTableView ? html`<button disabled=${busy} onClick=${onTableView}>Pick from the table instead</button>` : ''}
        ${fromName && (role === 'backup' || onRemove) ? html`<button disabled=${busy}
          onClick=${() => (onRemove ? onRemove() : onPick(null))}>Remove — leave this ${what} slot unfilled</button>` : ''}
        <button disabled=${busy} onClick=${onClose}>Cancel</button>
        ${busy ? html`<span><${Spinner}/> Applying…</span>` : ''}
      </div>
    </div>
  </div>`;
}

// Modal for giving one driver an EXTRA shift. Shows every operating day with
// what they're doing now and whether a route / backup can be added. A route
// on a full day opens the swap step: pick who steps down to backup (freeing
// their slot), or add it as a genuine extra route.
export function AddEditor({ name, onClose, onApplied, req = editRequest }) {
  const [opts, setOpts] = useState({ loading: true, error: null, data: null });
  const [swap, setSwap] = useState(null);   // {day, want, confirmed, loading, error, list} | null
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null); // ConfirmOverride request | null
  const [limit, setLimit] = useState(null);     // LimitConfirm request | null

  useEffect(() => {
    let alive = true;
    setOpts({ loading: true, error: null, data: null });
    setSwap(null);
    req('add_options', { name }).then((m) => {
      if (!alive) return;
      setOpts(m.ok ? { loading: false, error: null, data: m.data }
        : { loading: false, error: m.error, data: null });
    });
    return () => { alive = false; };
  }, [name]);

  // flags: the pop-ups already confirmed for this day ({confirm_unavailable,
  // confirm_limits}), carried into the swap's apply
  async function openSwap(day, want, flags = {}) {
    setSwap({ day, want, flags, loading: true, error: null, list: null });
    const m = await req('swap_candidates', { day, for_name: name });
    setSwap((s) => (s && s.day === day)
      ? (m.ok ? { day, want, flags, loading: false, error: null, list: m.data.candidates }
        : { day, want, flags, loading: false, error: m.error, list: null })
      : s);
  }

  // A day the driver asked off, or a 6-day / overtime (Live board): the
  // pop-ups first, then add (or open the swap step if the routes are full).
  function overrideDay(dd, role) {
    const cell = role === 'road' ? dd.road : dd.backup;
    runConfirmed({ name, day: dd.day, role, unavReasons: cell.status === 'unavail' ? cell.reasons : null,
      limits: cell.limits }, setConfirm, setLimit,
    (flags) => (role === 'road' && dd.road.full
      ? openSwap(dd.day, dd.road.want, flags)
      : apply({ day: dd.day, role, ...flags })));
  }
  const sixLabel = (cell) => ((cell.limits || []).some((l) => /^6-day/.test(l)) ? '6-day — confirm…' : 'Overtime — confirm…');
  const lockWhy = (cell) => html`<span class="cand-inline-why" title=${cell.reasons.join('; ')}>🔒 ${cell.reasons[0] || ''}</span>`;

  async function apply(payload) {
    setBusy(true);
    const m = await req('apply_add', { name, ...payload });
    setBusy(false);
    if (!m.ok) { setOpts((o) => ({ ...o, error: m.error })); return; }
    onApplied(m);
  }

  const CUR = { route: 'Route', backup: 'Backup', helper: 'Training',
    meeting: 'Meeting', dispatch: 'Dispatch', unavailable: 'Unavailable' };
  const data = opts.data;

  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card">
      <h3>Add an extra shift — ${name}${data ? html` <span class="muted">(${data.hours}h now)</span>` : ''}</h3>
      <p class="hint">Pick a day. A route adds ${data ? data.ph : 10}h, a backup adds ${data ? data.bh : 2}h.
        Yellow is allowed but flagged. Orange is a 6-day or overtime — allowed after a pop-up. Red is a day
        they asked off — you'll have to confirm. 🔒 is locked (12h a day, 60h in 7 days, 7 days in a row).</p>

      ${opts.error ? html`<${Banner} kind="err">
        ${opts.error.message}
        ${opts.error.kind === 'no_state' ? html`<div class="hint">Manual edits work on the build from this
          session. Hit “Rebuild with changes” once, then edit.</div>` : ''}
      <//>` : ''}
      ${opts.loading ? html`<p><${Spinner}/> Checking every day against the rules…</p>` : ''}

      ${data && !swap ? html`<div class="scroll-x"><table class="addgrid">
        <thead><tr><th>Day</th><th>Now</th><th>Route (+${data.ph}h)</th><th>Backup (+${data.bh}h)</th></tr></thead>
        <tbody>${data.days.map((dd) => {
          const roadCell = dd.road.status === 'blocked'
            ? lockWhy(dd.road)
            : dd.road.status === 'unavail'
            ? html`<button class="slot-btn unavail" disabled=${busy} title=${dd.road.reasons.join('; ')}
                onClick=${() => overrideDay(dd, 'road')}>Day off — override…</button>`
            : dd.road.status === 'confirm'
            ? html`<button class="slot-btn confirm" disabled=${busy} title=${dd.road.reasons.join('; ')}
                onClick=${() => overrideDay(dd, 'road')}>${sixLabel(dd.road)}</button>`
            : dd.road.status === 'full'
            ? html`<button class="slot-btn full" disabled=${busy}
                title=${`All ${dd.road.want} route(s) on ${dd.day} are filled — someone must step down to backup`}
                onClick=${() => openSwap(dd.day, dd.road.want)}>Full — swap someone…</button>`
            : html`<button class=${'slot-btn ' + dd.road.status} disabled=${busy}
                title=${dd.road.reasons.join('; ')}
                onClick=${() => apply({ day: dd.day, role: 'road' })}>
                + Route${dd.road.status === 'warn' ? ' (flagged)' : ''}</button>`;
          const bkCell = dd.backup.status === 'blocked'
            ? lockWhy(dd.backup)
            : dd.backup.status === 'unavail'
            ? html`<button class="slot-btn unavail" disabled=${busy} title=${dd.backup.reasons.join('; ')}
                onClick=${() => overrideDay(dd, 'backup')}>Day off — override…</button>`
            : dd.backup.status === 'confirm'
            ? html`<button class="slot-btn confirm" disabled=${busy} title=${dd.backup.reasons.join('; ')}
                onClick=${() => overrideDay(dd, 'backup')}>${sixLabel(dd.backup)}</button>`
            : html`<button class=${'slot-btn ' + (dd.backup.over_target ? 'warn' : dd.backup.status)} disabled=${busy}
                title=${dd.backup.reasons.join('; ')}
                onClick=${() => apply({ day: dd.day, role: 'backup' })}>
                + Backup${dd.backup.status === 'warn' ? ' (flagged)'
                  : dd.backup.over_target ? ' (above target)' : ''}</button>`;
          return html`<tr>
            <td><b>${dd.day}</b></td>
            <td class="muted">${CUR[dd.current] || '—'}</td>
            <td>${roadCell}</td>
            <td>${bkCell}</td></tr>`;
        })}</tbody>
      </table></div>` : ''}

      ${swap ? html`<div class="swap-panel">
        <h4>${swap.day}’s ${swap.want} route${swap.want === 1 ? '' : 's'} are all filled</h4>
        <p class="hint">Pick who steps down to <b>backup</b> that day — ${name} takes their route slot.
          Their day count doesn’t change, only 10h of road becomes a 2h backup.</p>
        ${swap.error ? html`<${Banner} kind="err">${swap.error.message}<//>` : ''}
        ${swap.loading ? html`<p><${Spinner}/> Checking that day’s route drivers…</p>` : ''}
        ${(swap.list || []).map((c) => {
          const meta = TIER_META[c.cls] || TIER_META.free;
          const clickable = c.status !== 'blocked';
          return html`<div class=${'cand ' + c.status}>
            <button class="cand-pick" disabled=${busy || !clickable}
              onClick=${() => clickable && apply({ day: swap.day, role: 'road', swap_name: c.name,
                ...swap.flags })}>${c.name}</button>
            <span class="chip ${meta.chip}">${meta.short}</span>
            <span class="cand-hours">${c.hours}h → ${c.new_hours}h</span>
            <span class="muted">Road: ${wkJoin(c.road_days)}${c.backup_days.length ? ' · Bk: ' + wkJoin(c.backup_days) : ''}</span>
            ${(c.reasons || []).length ? html`<div class="cand-why">${c.reasons.join('; ')}</div>` : ''}
          </div>`;
        })}
        <div class="row" style="margin-top:10px">
          <button disabled=${busy} onClick=${() => apply({ day: swap.day, role: 'road', extra_route: true,
            ...swap.flags })}>
            Add as an EXTRA route instead (${swap.day} becomes ${swap.want + 1} routes)</button>
          <button disabled=${busy} onClick=${() => setSwap(null)}>← Back to days</button>
        </div>
      </div>` : ''}

      <div class="row" style="margin-top:12px">
        <button disabled=${busy} onClick=${onClose}>Cancel</button>
        ${busy ? html`<span><${Spinner}/> Applying…</span>` : ''}
      </div>
    </div>
    ${confirm ? html`<${ConfirmOverride} req=${confirm} onCancel=${() => setConfirm(null)}
      onConfirm=${() => { const q = confirm; setConfirm(null); q.run(); }} />` : ''}
    ${limit ? html`<${LimitConfirm} req=${limit} onCancel=${() => setLimit(null)}
      onConfirm=${() => { const q = limit; setLimit(null); q.run(); }} />` : ''}
  </div>`;
}

// Sticky strip shown above the per-driver table while a move is in progress
// in table view: says what's being moved and offers the escape hatches.
// Modal for moving one driver's shift on one day into a DIFFERENT WAVE.
// In the builder route counts per wave are exact, so a route change is a time
// swap with a driver already in the target wave; backups just relabel.
// free (the Live board, Jose 2026-10-29): a route can also just move, its
// route count going with it (apply_wave move_count) — the day's waves change
// every day and the counts from when the week was built shouldn't be fought.
export function WaveEditor({ day, name, onClose, onApplied, req = editRequest, free = false }) {
  const [st, setSt] = useState({ loading: true, error: null, data: null });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setSt({ loading: true, error: null, data: null });
    req('wave_options', { day, name }).then((m) => {
      if (!alive) return;
      setSt(m.ok ? { loading: false, error: null, data: m.data }
        : { loading: false, error: m.error, data: null });
    });
    return () => { alive = false; };
  }, [day, name]);

  async function apply(wave, swapName) {
    setBusy(true);
    const m = await req('apply_wave', swapName === undefined
      ? { day, name, wave, move_count: true }
      : { day, name, wave, swap_name: swapName });
    setBusy(false);
    if (!m.ok) { setSt((s) => ({ ...s, error: m.error })); return; }
    onApplied(m);
  }

  const d = st.data;
  const pair = d && d.role === 'pair';
  const road = d && (d.role === 'road' || pair), move = (road && free) || pair;
  return html`<div class="edit-overlay" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="edit-modal card">
      <h3>Change ${name}’s wave on ${day}</h3>
      ${d ? html`<p class="hint">Now in the <b>${d.current}</b> wave (${pair ? 'training' : road ? 'route' : 'backup'}).${' '}
        ${pair ? html`${d.partner ? html`Moves together with <b>${d.partner}</b>. ` : ''}` : ''}
        ${!road ? 'Backups can move to any wave.'
          : !move ? 'Route counts per wave are exact, so pick who trades times with them.'
          : d.drives === false ? 'They ride along, so no route count changes.'
          : d.carry ? html`Their route count goes with them — the day’s total stays the same.`
          : html`The ${d.current} wave had more drivers than routes (${d.filled} for ${d.count}), so they move as an extra route.`}</p>` : ''}

      ${st.error ? html`<${Banner} kind="err">
        ${st.error.message}
        ${st.error.kind === 'no_state' ? html`<div class="hint">Manual edits work on the build from this
          session. Hit “Rebuild with changes” once, then edit.</div>` : ''}
      <//>` : ''}
      ${st.loading ? html`<p><${Spinner}/> Reading that day’s waves…</p>` : ''}

      ${d ? d.waves.map((w) => html`<div class="cand-group">
        <h4 class="cand-h ok">${w.wave} wave${move ? html` <span class="muted">· ${w.filled} of ${w.count} routes filled</span>` : ''}</h4>
        ${w.swap_with === null
          ? html`<button class="slot-btn wave" disabled=${busy} style=${`background:${waveBg(w.wave)}`}
              onClick=${() => apply(w.wave, null)}>Move backup to ${w.wave}</button>`
          : html`
          ${move ? html`<button class="slot-btn wave" disabled=${busy} style=${`background:${waveBg(w.wave)}`}
              onClick=${() => apply(w.wave)}>Move to ${w.wave}</button>
            <span class="muted" style="margin-left:8px">${d.drives === false ? '' : d.carry
              ? `${d.current} ${d.count}→${d.count - 1} routes, ${w.wave} ${w.count}→${w.count + 1}`
              : `${w.wave} becomes ${w.filled + 1} of ${w.count}`}</span>` : ''}
          ${w.swap_with.length === 0
            ? (move ? '' : html`<p class="muted" style="margin:4px 0">Nobody is on a plain route in this wave that day.</p>`)
            : html`${move ? html`<div class="muted" style="margin:6px 0 2px">Or trade times with (counts stay):</div>` : ''}
              ${w.swap_with.map((c) => {
              const meta = TIER_META[c.cls] || TIER_META.free;
              return html`<div class="cand ok">
                <button class="cand-pick" disabled=${busy}
                  onClick=${() => apply(w.wave, c.name)}>⇄ ${c.name}</button>
                <span class="chip ${meta.chip}">${meta.short}</span>
                <span class="cand-hours">${c.hours}h</span>
                <span class="muted">takes the ${d.current} spot</span>
              </div>`;
            })}`}`}
      </div>`) : ''}

      <div class="row" style="margin-top:12px">
        <button disabled=${busy} onClick=${onClose}>Cancel</button>
        ${busy ? html`<span><${Spinner}/> Applying…</span>` : ''}
      </div>
    </div>
  </div>`;
}

function MoveBar({ editor, cands, busy, onPick, onClose, onListView, onWave }) {
  const what = editor.role === 'road' ? 'route' : 'backup';
  return html`<div class="movebar">
    <div class="movebar-msg">
      <b>${editor.fromName
        ? `Moving ${editor.fromName}'s ${editor.day} ${what}`
        : `Assigning the open ${editor.day} ${what}`}</b>
      ${cands && cands.loading ? html` <span class="muted"><${Spinner}/> checking every driver against the rules…</span>`
        : cands && cands.error ? ''
        : html` <span class="muted">— press <b>+ Take it</b> in the ${editor.day} column: green is safe, yellow is
          flagged, orange is a 6-day / overtime (a pop-up), red asked for the day off (you'll confirm), 🔒 is locked.</span>`}
      ${busy ? html` <span class="muted"><${Spinner}/> applying…</span>` : ''}
    </div>
    <div class="movebar-btns">
      <button class="small" disabled=${busy} onClick=${onListView}>Compact list</button>
      ${editor.fromName ? html`<button class="small" disabled=${busy}
        onClick=${onWave}>Change wave…</button>` : ''}
      ${editor.fromName && editor.role === 'backup' ? html`<button class="small" disabled=${busy}
        onClick=${() => onPick(null)}>Remove — leave unfilled</button>` : ''}
      <button class="small" disabled=${busy} onClick=${onClose}>Cancel</button>
    </div>
    ${cands && cands.error ? html`<div class="movebar-err"><${Banner} kind="err">
      ${cands.error.message}
      ${cands.error.kind === 'no_state' ? html`<div class="hint">Manual edits work on the build from this
        session. Hit “Rebuild with changes” once, then edit.</div>` : ''}
    <//></div>` : ''}
  </div>`;
}

// Publish the finished build to the Live board (Firebase): the week the team
// works on day to day. Publishing a week that's already there replaces it,
// midweek changes included — so that asks first.
function PublishCard({ wizard, r }) {
  const [st, setSt] = useState({ busy: false, err: '' });
  const pub = wizard.build.published;               // {rev, edits, label} once published
  const changed = pub && (pub.edits !== (r.edits || []).length || pub.label !== wizard.week.label);
  // an agent tab (agent-tab.js): no Publish here, and no link to a clean tab — Jose publishes from his own
  if (agentTab()) return html`<div class="pubbox agent"><p class="hint">${AGENT_NOTE}</p></div>`;
  if (!canLive()) {
    return html`<p class="hint">Save the workbook wherever you keep your schedules — you'll upload it as "last week" next time.
      (The Live board, where the week is worked day by day, is on jajb-ops.web.app/schedule/.)</p>`;
  }
  async function publish() {
    // not everything covered yet (2026-10-23): say what, and ask
    const open = openSummary(r);
    if (open.length && !window.confirm(`Not everything is covered yet:\n\n   • ${open.join('\n   • ')}\n\nPublish anyway?`)) return;
    setSt({ busy: true, err: '' });
    try {
      // a fresh tab / reload: the build (hand edits included) goes back into the engine first — buildReq
      // waits for a restore already running, or starts one from the draft (2026-11-28)
      const ready = await buildReq('export_state', {});
      if (!ready.ok) throw Object.assign(new Error(ready.error.message), { kind: ready.error.kind });
      const weekISO = wizard.week.startISO;
      const cur = await liveWeek(weekISO);
      // the same week number already published under another Sunday (2026-10-07): one week, one
      // copy — publishing replaces it. Week numbers restart each year, so only look ~20 weeks around.
      const num = parseInt(wizard.week.num, 10) || 0;
      const near = (iso) => Math.abs(pd(iso) - pd(weekISO)) < 140 * 864e5;
      const dupes = num ? (await liveWeeks(80)).filter((w) => w.week !== weekISO && w.num === num && near(w.week)) : [];
      if (cur || dupes.length) {
        const old = [cur && cur.meta, ...dupes].filter(Boolean);
        const msg = `Week ${num || wizard.week.label} is already on the Live board:\n\n`
          + old.map((m) => `   • ${m.label || m.week}  (last change by ${m.by || 'someone'})`).join('\n')
          + `\n\nPublishing will REPLACE ${old.length === 1 ? 'it' : 'them'} with this one — ${wizard.week.label}.`
          + `\nChanges made there during the week are lost${dupes.length ? '' : ' (they stay in the change log)'}.\n\nReplace ${old.length === 1 ? 'it' : 'them'}?`;
        if (!window.confirm(msg)) { setSt({ busy: false, err: '' }); return; }
      }
      const n = (r.edits || []).length;
      const replaced = dupes.map((m) => m.label || m.week).join(', ');
      const text = cur || dupes.length ? `Republished ${wizard.week.label} from a new build — replaces ${replaced || 'the earlier version'}`
        : `Published ${wizard.week.label}` + (n ? ` (with ${n} manual edit${n === 1 ? '' : 's'} from the builder)` : '');
      const { rev } = await saveWeek({ slot: 'build', weekISO, meta: { label: wizard.week.label, num: wizard.week.num },
        report: r, expectRev: cur ? cur.meta.rev : 0, log: [{ text, kind: 'publish' }], publish: true });
      for (const d of dupes) await deleteLiveWeek(d.week);
      setWizard((w) => ({ build: { ...w.build, published: { rev, edits: n, label: wizard.week.label } } }));
      setSt({ busy: false, err: '' });
      toast('Published to the Live board');
    } catch (e) {
      const msg = e.code === 'conflict' ? e.message + ' Try Publish again.'
        : e.kind === 'no_state' || /no schedule in memory/.test(e.message || '')
          ? 'The engine lost this build (the page was reloaded). Press "Rebuild with changes" below, then publish.'
          : (e.message || String(e));
      setSt({ busy: false, err: msg });
    }
  }
  return html`<div class=${'pubbox' + (pub && !changed ? ' done' : '')}>
    <div>
      <b>${pub && !changed ? 'On the Live board' : 'Publish to the Live board'}</b>
      <div class="hint" style="margin:2px 0 0">${pub && !changed
        ? 'Everyone with the Schedule Builder can now work this week day by day. Changes are logged.'
        : changed ? 'You changed the schedule since publishing — publish again to update the Live board.'
        : 'Puts this week on the shared Live board: call-outs, extra shifts and hours during the week, with history. Next week\'s build reads it as "last week".'}</div>
      ${st.err ? html`<${Banner} kind="err">${st.err}<//>` : ''}
    </div>
    <div class="row">
      ${pub && !changed ? html`<button class="primary" onClick=${() => setState({ route: 'live' })}>Open the Live board</button>`
        : html`<button class="accent" disabled=${st.busy} onClick=${publish}>${st.busy ? html`<${Spinner}/> Publishing…` : changed ? 'Publish again' : 'Publish'}</button>`}
    </div>
  </div>`;
}

// Compact "adjust & rebuild" controls so HR doesn't re-walk all 9 steps.
function QuickAdjust({ wizard, onRebuild }) {
  const roster = wizard.availability?.rosterNames || [];
  const setRow = (name, groupValue) => setWizard((w) => ({
    tierByDriver: { ...w.tierByDriver, [name]: { ...w.tierByDriver[name], groupValue, groupTouched: true } },
  }));
  const setBk = (pct) => setWizard((w) => ({ backups: { ...w.backups, mode: 'pct', pct } }));
  return html`
    <div class="card" style="border-left:4px solid var(--navy)">
      <h3>Adjust & rebuild</h3>
      <p class="hint">Change a driver's days, the backup percentage, or an advanced setting, then rebuild — no need to
        start over. Rebuilding discards any manual edits made above. For availability or route changes, use
        <a href="#" onClick=${(e) => { e.preventDefault(); goStep(0); }}>Week & files</a> /
        <a href="#" onClick=${(e) => { e.preventDefault(); goStep(2); }}>Routes & backups</a>.</p>

      <div class="row" style="margin-bottom:8px">
        <span>Backups:</span>
        ${wizard.backups?.mode === 'perday'
          ? html`<span class="muted">exact count per day — change them on
              <a href="#" onClick=${(e) => { e.preventDefault(); goStep(2); }}>Routes & backups</a></span>`
          : html`<select value=${String(wizard.backups?.pct ?? 0.15)} onChange=${(e) => setBk(Number(e.target.value))}>
          <option value="0.1">10%</option><option value="0.15">15%</option><option value="0.2">20%</option>
        </select>`}
      </div>

      <div class="scroll-x"><table>
        <thead><tr><th>Driver</th><th>Day target</th></tr></thead>
        <tbody>${roster.map((name) => {
          const gv = wizard.tierByDriver?.[name]?.groupValue || 'exact:3';
          return html`<tr><td>${name}</td>
            <td><select value=${gv} onChange=${(e) => setRow(name, e.target.value)}>
              ${GROUP_OPTIONS.map((o) => html`<option value=${o.value}>${o.label}</option>`)}
            </select></td></tr>`;
        })}</tbody>
      </table></div>

      <${AdvancedPanel} roster=${roster} />
      <button class="accent" style="margin-top:10px" onClick=${onRebuild}>Rebuild with changes</button>
    </div>`;
}

// report.prefs_unmatched lines look like 'extra_unavailable: "Name" (not on this week's roster)';
// one entry per name: 'Name (not on this week's roster)'.
function prefsSkipped(r) {
  const seen = new Map();
  for (const line of (r && r.prefs_unmatched) || []) {
    const m = String(line).match(/"([^"]+)"\s*(\(.*\))?/);
    const name = m ? m[1] : String(line);
    if (!seen.has(name)) seen.set(name, m && m[2] ? `${name} ${m[2]}` : name);
  }
  return [...seen.values()];
}

export function Step9Build() {
  const wizard = useStore((s) => s.wizard);
  const b = wizard.build;
  const [progress, setProgress] = useState(null);
  const [editor, setEditor] = useState(null);       // {day, role, fromName, view:'table'|'list'} | null — "give it to someone else"
  const [adder, setAdder] = useState(null);         // {name} | null — the add-a-shift modal
  const [waver, setWaver] = useState(null);         // {day, name} | null — the change-wave modal
  const [cell, setCell] = useState(null);           // {name, day} | null — one day's choices (2026-10-23)
  const [finder, setFinder] = useState(null);       // {day, role, mode} | null — fill / extra on a day
  const [trader, setTrader] = useState(null);       // {name, day} | null — trade two drivers' shifts
  const [counter, setCounter] = useState(null);     // a day | null — that day's route / backup counts
  const [cands, setCands] = useState(null);         // {loading, error, list} for the current editor
  const [applying, setApplying] = useState(false);
  const [confirm, setConfirm] = useState(null);     // ConfirmOverride request | null
  const [limit, setLimit] = useState(null);         // LimitConfirm request | null (6-day / overtime)

  // Saved exclusions / trainers / dispatch apply even if that step was skipped.
  useEffect(() => { ensureStanding(); }, []);
  // Driver preferences + this week's requested days off: fresh on every visit
  // (they change on the Drivers page / Live board), again when the week changes.
  const prefsWeek = wizard.week.startISO;
  useEffect(() => { ensureDriverPrefs(); }, [prefsWeek]);
  // a reloaded page: put the build (hand edits included) back into the engine right away
  useEffect(() => { if (b.status === 'done' && b.engine && !isReady()) restoreEngine(); }, []);

  // One candidate fetch per selected slot, shared by the table highlight and
  // the compact list (switching views doesn't refetch).
  const eDay = editor && editor.day, eRole = editor && editor.role, eFrom = editor && editor.fromName;
  useEffect(() => {
    if (!editor) { setCands(null); return undefined; }
    let alive = true;
    setCands({ loading: true, error: null, list: null });
    buildReq('candidates', { day: eDay, role: eRole, from_name: eFrom }).then((msg) => {
      if (!alive) return;
      if (!msg.ok) setCands({ loading: false, error: msg.error, list: null });
      else setCands({ loading: false, error: null, list: msg.data.candidates });
    });
    return () => { alive = false; };
  }, [eDay, eRole, eFrom]);

  // Every successful mutation hands back a fresh report + Excel; swap them in,
  // and keep a copy of the engine with the draft so a page reload doesn't lose the edits.
  function commitReport(msg, note) {
    setWizard((w) => ({ build: { ...w.build, report: msg.report, xlsx: msg.xlsx || w.build.xlsx } }));
    const log = (msg.report && msg.report.edits) || [];
    toast(note || (log.length ? log[log.length - 1].replace(/\s+\[.*$/, '') : 'Edit applied'));
    saveEngine();
  }

  // Hand the selected slot to `toName` (null = leave it unfilled), through the
  // day-off confirm and the 6-day / overtime pop-up when they're needed.
  function pickSlot(toName) {
    if (!editor || applying) return;
    const c = toName && cands && cands.list ? cands.list.find((x) => x.name === toName) : null;
    if (c && c.status === 'blocked') return;
    if (!c) { applySlot(toName, {}); return; }
    runConfirmed({ name: toName, day: editor.day, role: editor.role,
      unavReasons: c.status === 'unavail' ? c.reasons : null, limits: c.limits },
    setConfirm, setLimit, (flags) => applySlot(toName, flags));
  }

  async function applySlot(toName, flags) {
    if (!editor || applying) return;
    setApplying(true);
    const msg = await buildReq('apply',
      { day: editor.day, role: editor.role, from_name: editor.fromName, to_name: toName, ...flags });
    setApplying(false);
    if (!msg.ok) { setCands((c) => ({ ...(c || {}), loading: false, error: msg.error })); return; }
    setEditor(null);
    commitReport(msg);
  }

  // The engine snapshots the state before every edit, so undo restores adds,
  // swaps, and extra routes too — not just simple moves.
  async function undoLast() {
    if (applying) return;
    setApplying(true);
    const msg = await buildReq('undo', {});
    setApplying(false);
    if (!msg.ok) { toast(msg.error.message, 'err'); return; }
    commitReport(msg, 'Undid the last edit');
  }

  // One day's choices (the grid's cell menu) -> the engine.
  async function run(op, payload) {
    setApplying(true);
    const m = await buildReq(op, payload);
    setApplying(false);
    if (m.ok) commitReport(m); else toast(m.error.message, 'err');
    return m;
  }
  function cellAct(what, p) {
    setCell(null);
    if (what === 'move') setEditor({ ...p, view: 'table' });
    else if (what === 'trade') setTrader(p);
    else if (what === 'wave') setWaver(p);
    else if (what === 'remove') run('apply', { day: p.day, role: p.role, from_name: p.fromName });
    else if (what === 'unduty') run('clear_duty', p);
    else if (what === 'role') {
      runAsking('set_role', p, { name: p.name, day: p.day, role: p.to }, setConfirm, setLimit, (m) => commitReport(m));
    } else if (what === 'add') {
      const { st, ...payload } = p;
      runConfirmed({ name: p.name, day: p.day, role: p.role, unavReasons: st && st.status === 'unavail' ? st.reasons : null,
        limits: st && st.limits }, setConfirm, setLimit, (flags) => run('apply_add', { ...payload, ...flags }));
    }
  }

  const weekNum = parseInt(wizard.week.num, 10);
  const weekLabel = wizard.week.label || 'Schedule';

  async function runBuild() {
    setWizard({ build: { status: 'building', report: null, xlsx: null, error: null } });
    setProgress({ stage: 'start', detail: 'Preparing…' });
    await ensureStanding();
    // never blocks: a failed read builds without them (driverPrefsFailed -> warning)
    try { await ensureDriverPrefs({ force: true }); } catch { /* build without them */ }
    const wizard = getState().wizard;           // fresh, incl. standing + driver prefs just loaded
    // Fresh trainer-rotation log, so Auto training pairs pick the right person
    // even when Trainers & settings was skipped this session.
    let trainerHistory = wizard.trainerHistory || {};
    try {
      const h = await loadTrainingHistory();
      if (h && typeof h === 'object') trainerHistory = h;
    } catch { /* use the cached copy */ }
    const { config } = assembleFromWizard({ ...wizard, trainerHistory });
    // no route counts made it into the week (2026-10-09): say so plainly instead of the engine's error
    if (!Object.keys(config.waves || {}).length) {
      setProgress(null);
      setWizard({ build: { status: 'error', report: null, xlsx: null,
        error: { kind: 'noroutes', message: 'No routes made it into this week.' } } });
      return;
    }
    // last week's REAL hours (Route Tracker clock-outs) for the 12h / 60h checks across the weeks
    if (wizard.week?.startISO) {
      try {
        const act = await actualHoursOnce(prevISO(wizard.week.startISO));
        const list = actualList(act);
        if (list.length) config.actual = list;
      } catch { /* no actual hours: last week counts as planned */ }
      // last week's worked days from its Live board (midweek changes included), so the
      // days-in-a-row and 6-in-7 rules see Thu-Sat even without the prior-week upload
      try {
        const p = await liveWeek(prevISO(wizard.week.startISO));
        if (p) config.prev_worked = prevWorkedFrom(JSON.parse(p.summary));
      } catch { /* not published: the uploaded prior week (if any) is used */ }
    }

    let prefsText = null;
    if (config.prefs_csv) {
      try { prefsText = await bytesToText(await storeGet('standing/prefs.csv')); } catch { prefsText = null; }
    }
    const files = {
      availBytes: wizard.availability.bytes,
      prevBytes: wizard.priorWeek.bytes || null,
      prefsText,
      configJson: JSON.stringify(config),
    };
    const msg = await build(files, (p) => setProgress(p));
    if (!msg.ok) {
      setWizard({ build: { status: 'error', error: msg.error, report: null, xlsx: null } });
      return;
    }
    setState({ engineStale: false });            // the engine holds this new build now
    setWizard({ build: { status: 'done', report: msg.report, xlsx: msg.xlsx, error: null }, trainerHistory });
    saveEngine();                                // hand edits survive a reload from here on
    // the week's training record: drives the rotation, and (on Firebase) is
    // the shared record other JAJB apps can read later
    try {
      const rows = trainingRows(msg.report, wizard.week.startISO)
        .map(({ solo, ...keep }) => keep);
      const saved = await saveTrainingWeek(wizard.week.startISO, wizard.week.label, rows);
      if (saved) setWizard({ trainerHistory: saved });
    } catch { toast("Couldn't save this week's training record — the rotation won't advance until the next build.", 'warn'); }
  }

  // Not built yet: the old separate Review step sits right here, above the
  // Build button, so checking and building is one screen.
  if (b.status === 'idle') {
    const { nameProblems, config } = assembleFromWizard(wizard);
    const canBuild = nameProblems.length === 0 && Object.keys(config.waves).length > 0;
    return html`<div>
      <div class="card buildcard">
        <div>
          <h2>Build ${weekLabel}</h2>
          <p class="hint">Runs the schedule engine right here in your browser — takes a few seconds.
            ${!canBuild ? html`<b> Fix the items flagged below first.</b>` : ''}</p>
        </div>
        <button class="accent big-btn" disabled=${!canBuild} onClick=${runBuild}>Build schedule</button>
      </div>
      <${Embedded.Provider} value=${true}><${Step8Review} /><//>
      <div class="card navcard"><${StepNav} hideNext=${true} /></div>
    </div>`;
  }

  if (b.status === 'building') {
    return html`<div class="card">
      <h2>Building…</h2>
      <p><${Spinner}/> ${progress ? progress.detail || progress.stage : 'Working…'}</p>
      <p class="hint">The first build in a session takes a little longer while the engine loads (5–15s).</p>
    </div>`;
  }

  if (b.status === 'error') {
    const e = b.error || {};
    return html`<div class="card">
      <h2>The build could not complete</h2>
      ${e.kind === 'noroutes' || (e.kind === 'config' && /'waves' must be a non-empty/.test(e.message || ''))
        ? html`<${Banner} kind="err">No route counts reached the build. Check <b>Routes & backups</b> (step 3) has counts,
            and that <b>"Copy Amazon's schedule exactly"</b> is off under Advanced settings unless the availability file
            already has Amazon's shifts in it.<//>
          <button class="small" style="margin-bottom:10px" onClick=${() => { setWizard({ build: { status: 'idle', report: null, xlsx: null, error: null } }); goStep(2); }}>Open Routes & backups</button>`
        : e.kind === 'config'
        ? html`<${Banner} kind="err">There's a problem with the inputs:<pre class="log">${e.message}</pre><//>`
        : e.kind === 'runtime'
        ? html`<${Banner} kind="err">${e.message}<//>`
        : html`<${Banner} kind="err">The engine hit an unexpected error.<pre class="log">${e.message}</pre><//>`}
      <div class="row">
        <button onClick=${() => setWizard({ build: { status: 'idle', report: null, xlsx: null, error: null } })}>← Back to the check</button>
        <button class="primary" onClick=${runBuild}>Try again</button>
      </div>
    </div>`;
  }

  // done
  const r = b.report;
  const chk = r.check || {};
  const overridden = chk.overridden || [];
  const status = r.clean ? (overridden.length ? `CLEAN — ${overridden.length} manual override${overridden.length === 1 ? '' : 's'}` : 'CLEAN')
    : (chk.errors && chk.errors.length ? 'FAILED' : 'WARNINGS');
  const statusKind = r.clean ? (overridden.length ? 'warn' : 'ok') : (chk.errors && chk.errors.length ? 'err' : 'warn');
  const cov = coverage(r);
  const covDay = (day) => cov.days.find((x) => x.day === day);
  const cellRow = cell && (r.drivers || []).find((d) => d.name === cell.name);
  const edits = r.edits || [];
  const moving = editor && editor.view === 'table' ? editor : null;

  return html`<div>
    <div class="card">
      <h2>${weekLabel}</h2>
      <${Banner} kind=${statusKind}>
        <b>${status}</b> — max consecutive run ${chk.max_consec} (cap 5),
        ${(chk.errors || []).length} error(s), ${(r.infeasible || []).length} unfilled slot warning(s).
      <//>

      <${TrainingCard} r=${r} startISO=${wizard.week.startISO} />

      <div class="row" style="margin:10px 0">
        <button class="accent" onClick=${() => download(b.xlsx.slice(0), `Week-${weekNum}-Schedule.xlsx`, XLSX_MIME)}>
          Download Week-${weekNum}-Schedule.xlsx</button>
        <button onClick=${() => download(
          new TextEncoder().encode(driverCsv(r, weekLabel)).buffer,
          `Week-${weekNum}-Driver-Notices.csv`, 'text/csv')}>
          Download driver notices (CSV)</button>
      </div>
      <${PublishCard} wizard=${wizard} r=${r} />

      ${r.six_day_offer ? html`<${Banner} kind="warn">
        <b>${r.six_day_offer.open_now} route/backup spot${r.six_day_offer.open_now === 1 ? ' is' : 's are'} still open.</b>
        A 6-day rebuild would leave <b>${r.six_day_offer.open_six}</b> open. It lets
        ${r.six_day_offer.drivers.length} driver${r.six_day_offer.drivers.length === 1 ? '' : 's'} work 6 days in 7,
        each with at least one backup day, and treats every driver the same (no tiers).
        <div class="hint">${r.six_day_offer.drivers.map((d) => `${d.name} (${d.road} route + ${d.backup} backup)`).join(', ')}</div>
        <button class="accent" style="margin-top:8px" onClick=${() => {
          setWizard((w) => ({ advanced: { ...(w.advanced || {}), six_day_rebuild: true } })); runBuild(); }}>
          Rebuild with 6-day rules</button><//>` : ''}
      ${r.six_day_used || wizard.advanced?.six_day_rebuild ? html`<${Banner} kind="info">
        ${r.six_day_used ? 'Built with 6-day rules.' : '6-day rules were on, but they filled no more spots.'}
        <button class="link" onClick=${() => {
          setWizard((w) => ({ advanced: { ...(w.advanced || {}), six_day_rebuild: false } })); runBuild(); }}>
          Go back to normal rules</button><//>` : ''}
      ${(r.notes || []).length ? html`<${Banner} kind="info">
        <b>Notes:</b>
        <ul>${r.notes.map((l) => html`<li>${l}</li>`)}</ul><//>` : ''}
      <${RuleProblems} lines=${chk.errors || []} />
      ${overridden.length ? html`<${Banner} kind="warn">
        <b>Rules you bent by hand (approved):</b>
        <ul>${overridden.map((l) => html`<li>${translateOverride(l)}</li>`)}</ul>
        <span class="hint">Undo the edit below to take one back.</span><//>` : ''}
    </div>

    <${CoverageCard} r=${r} busy=${applying} onFind=${setFinder} onCounts=${setCounter} />

    <div class="card">
      <h3>Edit the week</h3>
      <p class="hint">Click any day to change it — give it to someone else, trade it, change the wave, make it a backup or a
        route, or take it off. Click an empty or Unavailable day to add a route or a backup. Click a name for all of that
        driver's days. A 6-day or overtime is allowed after a pop-up; more than 12h in a day, 60h in 7 days and 7 days in
        a row stay locked.</p>
      <div class="be-bar">
        <span><b>${edits.length}</b> manual edit${edits.length === 1 ? '' : 's'}</span>
        ${r.can_undo ? html`<button class="small" disabled=${applying} onClick=${undoLast}
          title=${edits.length ? 'Undo: ' + edits[edits.length - 1] : 'Undo the last edit'}>↶ Undo last edit</button>`
          : edits.length ? html`<span class="muted">(undo history clears when the page reloads — the edits stay)</span>` : ''}
        ${cov.openR || cov.openB ? html`<span class="lv-open">${openSummary(r).join(' · ')}</span>`
          : html`<span class="cov-tag ok">✓ every route and backup filled</span>`}
        ${applying ? html`<span class="muted"><${Spinner}/> applying…</span>` : ''}
      </div>
      ${moving ? html`<${MoveBar} editor=${editor} cands=${cands} busy=${applying}
        onPick=${pickSlot} onClose=${() => setEditor(null)}
        onListView=${() => setEditor({ ...editor, view: 'list' })}
        onWave=${() => { setWaver({ day: editor.day, name: editor.fromName }); setEditor(null); }} />` : ''}
      <${WeekGrid} r=${r} cov=${cov} busy=${applying} moving=${moving} cands=${cands}
        onCell=${(name, day) => setCell({ name, day })} onName=${(name) => setAdder({ name })}
        onTake=${pickSlot} onCounts=${setCounter} />
      <div style="margin-top:12px"><${AddDriverCard} r=${r} busy=${applying}
        onDone=${(m, n) => { commitReport(m, `${n} added to the week — now give them shifts`); setAdder({ name: n }); }} /></div>
    </div>

    <div class="card">
      <h3>Checks</h3>
      <p class="muted">
        Pre-made schedule kept: ${chk.seed_pct == null ? 'n/a' : chk.seed_pct + '%'} ·
        Usual-day adherence: ${chk.usual_pct == null ? 'n/a' : chk.usual_pct + '%'} ·
        Fair-driver hours: ${chk.pool ? `${chk.pool.min}–${chk.pool.max} (avg ${chk.pool.avg})` : 'n/a'}
      </p>
      ${(chk.fifth_day || []).length ? html`<p class="muted">42h fifth-day backups: ${chk.fifth_day.map((x) => x[0]).join(', ')}</p>` : ''}
      ${prefsSkipped(r).length ? html`<p class="muted">Driver preferences not used: ${prefsSkipped(r).join(', ')}</p>` : ''}
      <details style="margin-top:10px"><summary>Full verification log</summary>
        <pre class="log">${r.summary_text}</pre></details>
    </div>

    ${edits.length ? html`<div class="card" style="border-left:4px solid var(--ok, #2c7a44)">
      <h3>Manual edits (${edits.length})</h3>
      <ul>${edits.map((e) => html`<li class=${/\[(OVERRIDE|OK'D)/.test(e) ? 'edit-override' : ''}>${e}</li>`)}</ul>
      <p class="hint">Already reflected in the checks above and in the Excel download.
        Rebuilding re-runs the engine and discards these edits.</p>
      ${r.can_undo ? html`<button disabled=${applying} onClick=${undoLast}>Undo last edit</button>` : ''}
    </div>` : ''}

    ${editor && editor.view === 'list' ? html`<${SlotEditor} editor=${editor} cands=${cands} busy=${applying}
      onPick=${pickSlot} onClose=${() => setEditor(null)}
      onTableView=${() => setEditor({ ...editor, view: 'table' })} />` : ''}

    ${cell && cellRow && covDay(cell.day) ? html`<${DayMenu} d=${cellRow} info=${covDay(cell.day)} r=${r} busy=${applying}
      onClose=${() => setCell(null)} act=${cellAct} />` : ''}

    ${finder ? html`<${PickDriver} find=${finder} info=${covDay(finder.day)} onClose=${() => setFinder(null)}
      onDone=${(m) => { setFinder(null); commitReport(m); }} />` : ''}

    ${trader ? html`<${TradeModal} name=${trader.name} day=${trader.day} onClose=${() => setTrader(null)}
      onDone=${(m) => { setTrader(null); commitReport(m); }} />` : ''}

    ${counter && covDay(counter) ? html`<${CountsEditor} info=${covDay(counter)} fills=${covDay(counter).fills} busy=${applying}
      onClose=${() => setCounter(null)}
      onSave=${async (p) => { const m = await run('set_counts', p); if (m.ok) setCounter(null); }} />` : ''}

    ${waver ? html`<${WaveEditor} day=${waver.day} name=${waver.name} req=${buildReq} onClose=${() => setWaver(null)}
      onApplied=${(m) => { setWaver(null); commitReport(m); }} />` : ''}

    ${adder ? html`<${AddEditor} name=${adder.name} req=${buildReq} onClose=${() => setAdder(null)}
      onApplied=${(m) => { setAdder(null); commitReport(m); }} />` : ''}

    ${confirm ? html`<${ConfirmOverride} req=${confirm} onCancel=${() => setConfirm(null)}
      onConfirm=${() => { const x = confirm; setConfirm(null); x.run(); }} />` : ''}
    ${limit ? html`<${LimitConfirm} req=${limit} onCancel=${() => setLimit(null)}
      onConfirm=${() => { const x = limit; setLimit(null); x.run(); }} />` : ''}

    <${QuickAdjust} wizard=${wizard} onRebuild=${runBuild} />

    <div class="card">
      <div class="row">
        <button onClick=${() => setState({ route: 'home' })}>Done — back to overview</button>
      </div>
    </div>
  </div>`;
}
