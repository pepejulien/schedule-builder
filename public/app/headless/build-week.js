// build-week.js — the 5 wizard steps with no screen (2026-11-28, Jose: "make the schedule that is being
// built be saved inside the Hub … a Hub agent could build the week with nobody watching").
//
// Runs where window.JAJB is a data layer (the page's own on jajb-ops.web.app, or the Hub's cloud stand-in
// in firebase/schedule-functions) and the engine is reachable through solver-client.js (the page's Web
// Worker, or the cloud's Node engine behind the same messages). Every step calls the SAME functions the
// screens call (lib/week-inputs.js, build-inputs.js, the libs), so the week comes out as the page would
// build it from the same inputs. Never publishes: the result is a draft wizard (the page's own shape —
// the Build page opens it as if it had been built there).
import { freshWizard } from '../lib/wizard-state.js';
import { isSunday, weekNumberOf, weekLabel } from '../lib/weeks.js';
import { DAYS, normalizePortal, portalToSchedule } from '../lib/waves.js';
import { AUTO_TRAINER, valueToGroup, GROUP_OPTIONS } from '../lib/config-assemble.js';
import { fetchBoardFromDashboard } from '../lib/board-fetch.js';
import { storeGet, saveTrainingWeek } from '../api.js';
import { readStanding, readLiveInputs, availabilityFromPrefs, priorFromLive, tierRows, buildFiles,
  trainingRows } from '../lib/week-inputs.js';
import { readiness } from '../readiness.js';
import { build as engineBuild, editRequest } from '../solver-client.js';

const GROUPS = new Set(GROUP_OPTIONS.map((g) => g.value));
const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// a driver named loosely ("Kristi Myers") -> the roster's name ("Kristi Nicole Myers") | ''
export function rosterName(name, roster) {
  const f = fold(name);
  if (!f) return '';
  const exact = roster.find((r) => fold(r) === f);
  if (exact) return exact;
  const t = f.split(' ');
  const hits = roster.filter((r) => { const rt = fold(r).split(' '); return rt[0] === t[0] && rt[rt.length - 1] === t[t.length - 1]; });
  return hits.length === 1 ? hits[0] : '';
}

// demand in the page's shape {Sun: [{portalTime, count}]}; accepts {Sun: {"10:45 AM": 8}} too
export function cleanDemand(d) {
  const out = {}, bad = [];
  for (const day of DAYS) {
    const v = d && d[day];
    if (!v) continue;
    const rows = Array.isArray(v) ? v : Object.entries(v).map(([portalTime, count]) => ({ portalTime, count }));
    const list = [];
    for (const r of rows) {
      const t = normalizePortal(r.portalTime || r.time || '');
      const n = parseInt(r.count, 10);
      if (!t || !portalToSchedule(t)) { bad.push(`${day} ${r.portalTime || r.time}`); continue; }
      if (n > 0) list.push({ portalTime: t, count: String(n) });
    }
    if (list.length) out[day] = list;
  }
  return { demand: out, bad };
}

const total = (dem) => Object.fromEntries(DAYS.map((d) => [d, (dem[d] || []).reduce((s, r) => s + (parseInt(r.count, 10) || 0), 0)]));

// What the week came out as, short — for the agent and the draft's card.
export function summarize(w) {
  const r = (w.build && w.build.report) || {};
  const days = (r.days || []).filter((d) => d.open !== false);
  const byDay = days.map((d) => ({ day: d.day, date: d.date, routes: d.routes, routes_filled: d.routes_filled,
    backups: d.backup, backups_filled: d.backup_filled }));
  const open = byDay.filter((d) => d.routes_filled < d.routes || d.backups_filled < d.backups)
    .map((d) => ({ day: d.day, routes_open: d.routes - d.routes_filled, backups_open: d.backups - d.backups_filled }));
  const sum = (k) => byDay.reduce((s, d) => s + (d[k] || 0), 0);
  return {
    week: w.week, built: w.build && w.build.status === 'done', clean: !!r.clean,
    demand_total: total(w.demand || {}),
    routes: { needed: sum('routes'), filled: sum('routes_filled') },
    backups: { needed: sum('backups'), filled: sum('backups_filled') },
    by_day: byDay, open,
    six_day_offer: r.six_day_offer || null, six_day_used: !!r.six_day_used,
    infeasible: (r.infeasible || []).slice(0, 12), notes: (r.notes || []).slice(0, 25),
    training: (r.pairlog || []).map(([trainer, trainee, day]) => ({ trainer, trainee, day })),
    locks: (r.locks || []).length, edits: (r.edits || []).length,
    summary_text: String(r.summary_text || '').slice(0, 3000),
  };
}

// One week, start to finish. opts:
//   week       Sunday 'YYYY-MM-DD' (or a week number this year/next)
//   demand     route counts by PORTAL wave time per day (required — never guessed; prefill: true = take last
//              week's counts like Step 1 does, said in the result)
//   targets    {driver: 'bench'|'reduced'|'most'|'free'|'exact:2|3|4'} day targets (Step 2)
//   trainees   [name] this week's trainees, trainer on Auto (Step 4; replaces last week's pairs)
//   trainingPairs [{trainer|'auto', trainee}] the same with a trainer named
//   backupsPct 0..0.5 (Step 3, default 15%)
//   sixDay     true = build on 6-day rules (the Build page's "Rebuild with 6-day rules")
//   saveTraining  true (the page does it after every build): the week's training record, schedule_training
// -> {ok, wizard, summary, warnings, steps} | {ok:false, error, step}
export async function buildWeek(opts = {}, onStep = () => {}) {
  const warn = [];
  const step = (n, text) => onStep({ step: n, text });
  let w = freshWizard();
  // Step 1 — the week and its two files
  let startISO = String(opts.week || '').trim();
  if (/^\d{1,2}$/.test(startISO)) {
    // a week number: the next Sunday that has it (this year, then next)
    const want = parseInt(startISO, 10);
    const d = new Date();
    d.setDate(d.getDate() - d.getDay() - 14);
    for (let i = 0; i < 60; i++, d.setDate(d.getDate() + 7)) {
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (weekNumberOf(iso) === want) { startISO = iso; break; }
    }
  }
  if (!isSunday(startISO)) return { ok: false, step: 1, error: `"${opts.week}" isn't a Sunday or a week number.` };
  const num = weekNumberOf(startISO);
  w.week = { num: String(num), startISO, label: weekLabel(num, startISO) };
  step(1, `${w.week.label}: reading next week's availability and the current week`);
  try {
    w.availability = await availabilityFromPrefs(w.week);
  } catch (e) {
    return { ok: false, step: 1, error: "Couldn't get the week's availability from Driver preferences: " + (e.message || e) };
  }
  const given = cleanDemand(opts.demand || {});
  if (given.bad.length) warn.push("Couldn't read these wave times: " + given.bad.join(', '));
  try {
    const p = await priorFromLive(w.week, opts.prefill ? {} : given.demand);
    if (p.missing) { w.priorWeek = { bytes: null, source: 'none' }; warn.push(`The week before (${p.prev}) isn't on the Live board, so the days-in-a-row rule can't see it.`); }
    else {
      w.priorWeek = p.priorWeek;
      if (opts.prefill && p.demand) { w.demand = p.demand; warn.push("Route counts were copied from the current week's schedule — not Amazon's counts for this week."); }
    }
  } catch (e) {
    return { ok: false, step: 1, error: 'Could not read the current week from the Live board: ' + (e.message || e) };
  }
  if (!opts.prefill) w.demand = given.demand;
  if (!Object.keys(w.demand).length) return { ok: false, step: 3, error: 'No route counts: give the count per portal wave time for each day.' };
  const roster = w.availability.rosterNames || [];

  // Step 2 — tiers and day targets
  step(2, 'Reading tiers from the Driver Dashboard');
  let aliases = {};
  try { const a = await storeGet('standing/aliases.json'); if (a && typeof a === 'object') aliases = a; } catch { /* none */ }
  try {
    const db = await fetchBoardFromDashboard();
    const t = tierRows(db, roster, aliases, {}, 'dashboard');
    w.tierByDriver = t.rows;
    w.tierMeta = t.meta;
    if (t.unmatched.length) warn.push('On the Driver Dashboard but not matched to this week\'s roster: '
      + t.unmatched.map((u) => u.boardName).join(', '));
  } catch (e) {
    return { ok: false, step: 2, error: e.message || 'Could not load the Driver Dashboard.' };
  }
  const conflicts = [];
  for (const [n, r] of Object.entries(w.tierByDriver)) {
    if (r.conflict) { conflicts.push(`${n} (${r.tier}, ${r.routes} routes → ${r.groupValue})`); w.tierByDriver[n] = { ...r, conflict: false }; }
  }
  if (conflicts.length) warn.push('Tier and route count disagree — kept the suggested target for: ' + conflicts.join('; '));
  const unknown = [];
  for (const [name, val] of Object.entries(opts.targets || {})) {
    const n = rosterName(name, roster);
    const v = String(val || '').trim();
    if (!n || !GROUPS.has(v)) { unknown.push(`${name} → ${val}`); continue; }
    valueToGroup(v);
    w.tierByDriver[n] = { ...(w.tierByDriver[n] || { tier: 'Unrated', routes: null, rate: null }), groupValue: v,
      groupTouched: true, touched: true, conflict: false };
  }
  if (unknown.length) warn.push("Day targets I couldn't set (name not on this week's roster, or not a target): " + unknown.join(', '));

  // Step 3 — backups
  const pct = opts.backupsPct == null ? 0.15 : Number(opts.backupsPct);
  w.backups = { mode: 'pct', pct: pct >= 0 && pct <= 0.5 ? pct : 0.15, perDay: {} };

  // Step 4 — trainers & settings (this week's pairs only; the saved settings stay as they are)
  step(4, 'Standing settings, trainees, driver preferences, days off and locks');
  w.standing = await readStanding();
  const pairs = [];
  for (const p of opts.trainingPairs || []) {
    const trainee = rosterName(p.trainee, roster);
    const tr = /^auto$/i.test(String(p.trainer || 'auto')) ? AUTO_TRAINER : rosterName(p.trainer, roster);
    if (trainee && tr) pairs.push({ trainer: tr, trainee }); else unknown.push(`training ${p.trainer || 'auto'} → ${p.trainee}`);
  }
  for (const t of opts.trainees || []) {
    const trainee = rosterName(t, roster);
    if (trainee) pairs.push({ trainer: AUTO_TRAINER, trainee }); else unknown.push(`trainee ${t}`);
  }
  if (opts.trainees || opts.trainingPairs) w.standing = { ...w.standing, trainingPairs: pairs };
  else if ((w.standing.trainingPairs || []).length) warn.push('Training pairs carried over from the saved settings: '
    + w.standing.trainingPairs.map((p) => p.trainee).join(', ') + ' — say this week\'s trainees to change them.');
  w = { ...w, ...(await readLiveInputs(w, { force: true })) };
  if (w.driverPrefsFailed) warn.push("Couldn't read driver preferences — built without them.");
  if (w.timeoffFailed) warn.push("Couldn't read the days off asked for this week.");
  if (w.locksFailed) warn.push("Couldn't read this week's locked days.");
  if (opts.sixDay) w.advanced = { ...(w.advanced || {}), six_day_rebuild: true };

  // Before you build (the page's readiness check)
  const rd = readiness(w);
  for (const x of rd.warnings) warn.push(x);

  // Step 5 — build
  step(5, opts.sixDay ? 'Building on 6-day rules' : 'Building the week');
  const bf = await buildFiles(w);
  if (bf.error) return { ok: false, step: 5, error: bf.error.message };
  w.trainerHistory = bf.trainerHistory;
  const msg = await engineBuild(bf.files);
  if (!msg.ok) return { ok: false, step: 5, error: (msg.error && msg.error.message) || 'The build failed.' };
  const ex = await editRequest('export_state', {});
  w.build = { status: 'done', report: msg.report, xlsx: null, error: null, engine: ex.ok ? ex.data.state : null };
  w.step = 4;
  if (opts.saveTraining !== false) {
    try {
      const rows = trainingRows(msg.report, startISO).map(({ solo, ...keep }) => keep);
      const saved = await saveTrainingWeek(startISO, w.week.label, rows);
      if (saved) w.trainerHistory = saved;
    } catch { warn.push("Couldn't save this week's training record — the trainer rotation won't move on until the next build."); }
  }
  return { ok: true, wizard: w, summary: summarize(w), warnings: warn, steps: rd.steps };
}

// A hand edit on a built draft: the Build page's own engine ops (candidates, apply, apply_add, apply_trade,
// apply_wave, set_role, undo …), run against the draft's saved engine state. -> {ok, wizard, data?} | {ok:false, error}
export async function editWeek(w, op, payload = {}) {
  if (!w || !w.build || !w.build.engine) return { ok: false, error: { kind: 'no_state', message: 'This draft has no build yet.' } };
  const ld = await editRequest('load_state', { state: w.build.engine });
  if (!ld.ok) return { ok: false, error: ld.error };
  const m = await editRequest(op, payload);
  if (!m.ok) return { ok: false, error: m.error };
  if (!m.report) return { ok: true, wizard: w, data: m.data };     // a read (candidates, options…)
  const ex = await editRequest('export_state', {});
  const nw = { ...w, build: { ...w.build, report: m.report, engine: ex.ok ? ex.data.state : w.build.engine } };
  return { ok: true, wizard: nw, report: m.report };
}
