// hub-draft.js — a built week saved in the Hub (Firestore schedule_drafts/{weekStart}), 2026-11-28.
//
// Jose: "make the schedule that is being built be saved inside the Hub". Before, an unpublished build lived only
// in the browser that made it (IndexedDB). Now every build and hand edit is also saved to the Hub, so the week opens
// on any device — and the Compass agent (the Hub's cloud builder, JAJB-Hub firebase/schedule-functions) saves its
// drafts the same way. Pure: the page and the cloud pack and unpack with these same functions.
//   draft = {meta {week, label, num, rev, by, at, source, summary, note}, wizard: <json>, engine: <json>}

// what the page reads fresh every time (ensureDriverPrefs) and the engine (its own doc) stay out of the wizard doc
const LIVE_ONLY = ['driverPrefs', 'weekTimeoff', 'weekTimeoffISO', 'driverPrefsFailed', 'timeoffFailed', 'driverInfo',
  'weekLocks', 'weekLocksISO', 'locksFailed', 'hubDraft'];

const toB64 = (buf) => {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (b) => {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
};
const isBytes = (v) => v instanceof ArrayBuffer || ArrayBuffer.isView(v);

// the wizard -> {wizard: json, engine: json}. Bytes (the two files) ride along as {__b64}.
export function packWizard(w) {
  const out = {};
  for (const [k, v] of Object.entries(w || {})) if (!LIVE_ONLY.includes(k)) out[k] = v;
  const build = { ...(out.build || {}) };
  const engine = build.engine == null ? null : build.engine;
  delete build.engine;
  delete build.xlsx;                     // re-made by the engine (export_xlsx) when someone downloads
  out.build = build;
  const json = JSON.stringify(out, (k, v) => (isBytes(v) ? { __b64: toB64(v) } : v));
  return { wizard: json, engine: JSON.stringify(engine) };
}

export function unpackWizard(wizardJson, engineJson) {
  const w = JSON.parse(wizardJson, (k, v) => (v && typeof v === 'object' && typeof v.__b64 === 'string' && Object.keys(v).length === 1
    ? fromB64(v.__b64) : v));
  const engine = engineJson ? JSON.parse(engineJson) : null;
  w.build = { ...(w.build || {}), engine, xlsx: null };
  return w;
}

const total = (dem) => Object.fromEntries(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  .map((d) => [d, ((dem || {})[d] || []).reduce((s, r) => s + (parseInt(r.count, 10) || 0), 0)]));

// What the week came out as, short: the draft's card, and what Compass reads back.
export function draftSummary(w) {
  const r = (w.build && w.build.report) || {};
  const byDay = (r.days || []).filter((d) => d.open !== false).map((d) => ({ day: d.day, date: d.date, routes: d.routes,
    routes_filled: d.routes_filled, backups: d.backup, backups_filled: d.backup_filled }));
  const sum = (k) => byDay.reduce((s, d) => s + (d[k] || 0), 0);
  return {
    built: !!(w.build && w.build.status === 'done'), clean: !!r.clean,
    routes: sum('routes'), routes_filled: sum('routes_filled'), backups: sum('backups'), backups_filled: sum('backups_filled'),
    open: byDay.filter((d) => d.routes_filled < d.routes || d.backups_filled < d.backups)
      .map((d) => ({ day: d.day, routes_open: d.routes - d.routes_filled, backups_open: d.backups - d.backups_filled })),
    six_day_used: !!r.six_day_used, six_day_offer: r.six_day_offer ? { open_now: r.six_day_offer.open_now, open_six: r.six_day_offer.open_six } : null,
    edits: (r.edits || []).length, demand: total(w.demand),
  };
}

// "Compass · 1:12 AM 11/28" — who saved it and when, for the bar
export function savedLine(meta) {
  if (!meta) return '';
  const who = meta.source === 'compass' ? 'Compass' : (meta.by || 'someone');
  let when = '';
  try {
    const d = new Date(meta.at);
    when = d.toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', month: 'numeric', day: 'numeric' });
  } catch { /* no time */ }
  return when ? `${who} · ${when}` : who;
}
