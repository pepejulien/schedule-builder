// Compass's Live-change cards (2026-11-30, card #3587): a change Compass PROPOSES to a published week, made only
// when a person taps Apply (compass.js). The proposal doc (Hub schedule_live_proposals/{id}, jajb.js):
//   {week, date, day, kind: swap|to_backup|to_road|add|remove, wave ('10:45 AM'), before, after, warnings, status, …}
//   before / after = {driver, role?: 'road'|'backup', cell?: the grid cell text}:
//     swap      before.driver's route → after.driver          to_backup  before.driver's route → their backup
//     add       after.driver gets a route / backup (after.role) remove     before.driver's shift → open
//     to_road   (2026-12-02, card #3975) before.driver's backup (before.cell '10:45 AM Backup') → a route; wave = the
//               wave it ends on, after.wave only when that's not the backup's own wave
// Everything here is pure: what the card says, and the Live board edit that makes it on the CURRENT board.
import { cellInfo } from './live-model.js';
import { driverIds, sameDriver } from '../lib/driver-identity.js';

const WORKING = new Set(['road', 'bk', 'trainee', 'trainer', 'disp', 'meet']);
const drv = (side) => String((side && (side.driver || side.name)) || '').trim();
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const flKey = (s) => { const t = fold(s).replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean); return t.length ? t[0] + '|' + t[t.length - 1] : ''; };
const hhmm = (w) => (String(w || '').match(/^(\d{1,2}:\d{2})/) || [])[1] || '';
const roleWord = (r) => (r === 'backup' ? 'backup' : 'route');

// 'Wed 12/2'
export function dayLabel(p) {
  const iso = String((p && p.date) || '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return String((p && p.day) || '');
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${+m[2]}/${+m[3]}`;
}

// One plain sentence: 'Wed 12/2 10:45: drop Driver A, give to Driver B'
export function propSentence(p) {
  const a = drv(p.before), b = drv(p.after), w = hhmm(p.wave);
  const head = `${dayLabel(p)}${w ? ' ' + w : ''}: `;
  if (p.kind === 'swap') return head + `drop ${a}, give to ${b}`;
  if (p.kind === 'to_backup') return head + `move ${a || b} to backup`;
  if (p.kind === 'to_road') {
    const to = hhmm((p.after || {}).wave);
    return head + `move ${a || b} up from backup to a road shift${to ? ' at ' + to : ''}`;
  }
  if (p.kind === 'add') return head + `add ${b || a} (${roleWord((p.after || {}).role)})`;
  if (p.kind === 'remove') return head + `take ${a} off (the ${roleWord((p.before || {}).role)} is left open)`;
  return head + 'a change Compass proposed';
}

// Old | New, side by side: {old, new}
export function propSides(p) {
  const a = drv(p.before), b = drv(p.after), w = hhmm(p.wave);
  const shift = (r) => `${w ? w + ' ' : ''}${roleWord(r)}`;
  const say = (side, name, fallback) => (side && side.cell ? `${name} · ${side.cell}` : `${name} · ${fallback}`);
  if (p.kind === 'swap') return { old: say(p.before, a, shift('road')), new: say(p.after, b, shift('road')) };
  if (p.kind === 'to_backup') return { old: say(p.before, a || b, shift('road')), new: say(p.after, a || b, shift('backup')) };
  if (p.kind === 'to_road') {
    const to = hhmm((p.after || {}).wave) || w;
    return { old: say(p.before, a || b, shift('backup')), new: `${a || b} · ${to ? to + ' ' : ''}route` };
  }
  if (p.kind === 'add') return { old: say(p.before, b || a, 'not working'), new: say(p.after, b || a, shift((p.after || {}).role)) };
  if (p.kind === 'remove') return { old: say(p.before, a, shift((p.before || {}).role)), new: 'Open — no one' };
  return { old: '—', new: '—' };
}

// the row of a driver on the engine report: exact name, then (2026-12-02) the one row that is the same roster driver
// under another name — Compass may say "Greyson Turner" (Route Tracker's spelling) for the row "Grace Ann Turner",
// her driverInfo alias (lib/driver-identity.js; ids optional) — then first|last
function rowOf(report, name, ids) {
  const rows = (report && report.drivers) || [];
  const exact = rows.find((x) => fold(x.name) === fold(name));
  if (exact) return exact;
  const same = ids ? rows.filter((x) => sameDriver(ids, name, x.name, '', x.tid)) : [];
  if (same.length === 1) return same[0];
  return (flKey(name) && rows.find((x) => flKey(x.name) === flKey(name))) || null;
}
// does a grid cell still hold what the proposal saw? (its exact text when Compass gave one, else the shift + wave)
function holds(v, side, kinds, wave) {
  if (side && side.cell) return String(v || '') === String(side.cell);
  const c = cellInfo(v);
  return kinds.includes(c.kind) && (!wave || hhmm(v) === wave);
}

// The edit on the CURRENT board (the engine's report after load_state):
// -> {stale: why} | {op, payload, check: {name, role, inRun?} | null} | {ops: [{op, payload}, …], check} (in order)
// check = whose rules to re-check before applying (the engine's add_options for that driver / day / role);
// inRun: the edit itself asks (needs_confirm / needs_limits → a pop-up, then again with the flag).
// ids (optional, 2026-12-02): driverInfo or its driverIds, so a driver's other name finds their row.
export function propPlan(p, report, ids) {
  const day = p.day, w = hhmm(p.wave);
  const STALE = { stale: 'The board changed since this was proposed. Ask Compass again.' };
  if (!day || !report) return STALE;
  const idx = ids ? driverIds(ids) : null;
  const cell = (name) => { const r = rowOf(report, name, idx); return r ? { name: r.name, v: (r.cells || {})[day] || '' } : null; };
  if (p.kind === 'swap') {
    const a = cell(drv(p.before)), b = cell(drv(p.after));
    if (!a || !b || !holds(a.v, p.before, ['road'], w) || WORKING.has(cellInfo(b.v).kind)) return STALE;
    return { op: 'apply', payload: { day, role: 'road', from_name: a.name, to_name: b.name }, check: { name: b.name, role: 'road' } };
  }
  if (p.kind === 'to_backup') {
    const a = cell(drv(p.before) || drv(p.after));
    if (!a || !holds(a.v, p.before, ['road'], w)) return STALE;
    return { op: 'set_role', payload: { name: a.name, day, to: 'backup' }, check: null };
  }
  if (p.kind === 'to_road') {
    // the backup as Compass saw it; set_role to road keeps the backup's wave (a full wave gets one more route), so
    // another wave is first a backup relabel (apply_wave). inRun: add_options calls a backup holder "already a
    // backup that day" and skips the rest, so the engine's own set_role check asks the pop-ups instead
    const to = String((p.after || {}).wave || '').trim();
    const a = cell(drv(p.before) || drv(p.after));
    if (!a || !holds(a.v, p.before, ['bk'], to ? '' : w)) return STALE;
    const road = { op: 'set_role', payload: { name: a.name, day, to: 'road' } };
    const check = { name: a.name, role: 'road', inRun: true };
    if (!to || hhmm(to) === hhmm(a.v)) return { ...road, check };
    return { ops: [{ op: 'apply_wave', payload: { day, name: a.name, wave: to } }, road], check };
  }
  if (p.kind === 'add') {
    const a = cell(drv(p.after) || drv(p.before)), role = (p.after || {}).role === 'backup' ? 'backup' : 'road';
    if (!a || ((p.before || {}).cell != null ? String(a.v) !== String(p.before.cell) : WORKING.has(cellInfo(a.v).kind))) return STALE;
    // a wave: exactly that wave (the board's give-a-day); none: one more route like "Who can work extra?"
    const extra = w ? { wave: p.wave } : role === 'road' ? { extra_route: true, keep_counts: true } : {};
    return { op: 'apply_add', payload: { name: a.name, day, role, ...extra }, check: { name: a.name, role } };
  }
  if (p.kind === 'remove') {
    const a = cell(drv(p.before));
    if (!a || !holds(a.v, p.before, ['road', 'bk'], w)) return STALE;
    const role = cellInfo(a.v).kind === 'bk' ? 'backup' : 'road';
    return { op: 'apply', payload: { day, role, from_name: a.name, to_name: '' }, check: null };
  }
  return { stale: 'Compass sent a change this page doesn\'t know. Ask Compass again.' };
}

// The rules on the current board for the driver taking the shift: add_options' day entry ->
// {blocked: [why]} (a compliance rule: can't be done at all) | {breaks: [why], flags} (a pop-up first) | {breaks: []}
export function propRules(opts, day, role) {
  const d = ((opts && opts.days) || []).find((x) => x.day === day);
  const st = d ? (role === 'backup' ? d.backup : d.road) : null;
  if (!st) return { breaks: [] };
  if (st.status === 'blocked') return { blocked: st.reasons || [] };
  const flags = {};
  if (st.status === 'unavail') flags.confirm_unavailable = true;
  if ((st.limits || []).length) flags.confirm_limits = true;
  return { breaks: Object.keys(flags).length ? (st.reasons || []) : [], flags };
}
