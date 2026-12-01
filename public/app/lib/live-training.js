// A published week's trainer pairs, as its Live board shows them (#3728, 2026-12-01). Once a week is
// published, pairs are changed, added and ended by hand on the Live board; the training history and the
// trainer rotation count these instead of the pairs saved when the week was built (api.js
// loadTrainingRecords). No app imports, so the Hub's cloud copy runs it unchanged.
import { norm } from './names.js';
import { parseISODate, addDays, toISODate } from './weeks.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const short = (n) => { const p = String(n || '').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1]}` : p[0] || ''; };
const waveOf = (v) => (String(v || '').match(/^(\d{1,2}:\d{2} [AP]M)/) || [])[1] || '';

// summary = the week's Live summary (live-model.js summaryFromReport) -> [{trainer, trainee, day, date, wave}].
// A pair counts while the trainer's cell that day is still a trainer shift (a called-out trainer didn't train);
// the engine's pair log names them, or — an older save with no log entry — the trainee's cell names the
// trainer back. Each pair once.
export function livePairs(summary, weekISO) {
  const drivers = (summary && summary.drivers) || [];
  const week = weekISO || (summary && summary.week) || '';
  const cell = (d, day) => String(((d && d.cells) || {})[day] || '');
  const byName = (n) => drivers.filter((d) => norm(d.name) === norm(n));
  const out = [], seen = new Set();
  const add = (trainer, trainee, day, v) => {
    const k = `${norm(trainer)}|${norm(trainee)}|${day}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ trainer, trainee, day, date: week ? toISODate(addDays(parseISODate(week), DAYS.indexOf(day))) : '', wave: waveOf(v) });
  };
  for (const row of (summary && summary.pairlog) || []) {
    const [t, n, day] = row || [];
    const tr = byName(t);
    if (!t || !n || !DAYS.includes(day) || tr.length !== 1) continue;
    const v = cell(tr[0], day);
    if (/TRAIN helper/.test(v)) add(tr[0].name, n, day, v);
  }
  for (const d of drivers) {
    for (const day of DAYS) {
      const v = cell(d, day);
      if (!/TRAIN helper/.test(v) || out.some((p) => p.day === day && norm(p.trainer) === norm(d.name))) continue;
      const m = v.match(/w\/ ([^)]+)\)/);
      const nee = m ? drivers.filter((o) => o !== d && short(o.name) === m[1]
        && cell(o, day).includes(`TRAIN drives w/ ${short(d.name)})`)) : [];
      if (nee.length === 1) add(d.name, nee[0].name, day, v);
    }
  }
  return out;
}
