// draft-weeks.js — the Build tab's week switcher and a week's earlier build attempts (2026-12-11, #2861).
//
// Jose: "I need to see inside the schedule builder in the build tab to be able to move to future weeks if there are
// other builds and to change previous builds of the week if there are multiple attempts." The Hub keeps one CURRENT
// draft per week (schedule_drafts/{week}) and, since 2026-12-11, the draft a full build or a restore replaced as an
// earlier attempt (schedule_drafts/{week}/versions, jajb.js scheduleDraftVersions). Pure: what the lists show.
import { parseISODate, addDays } from './weeks.js';
import { savedLine } from './hub-draft.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const md = (d) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;

// "Dec 13 – Dec 19"
export function weekDates(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
  const s = parseISODate(iso);
  return `${md(s)} – ${md(addDays(s, 6))}`;
}

// "40/42 routes · 2 open" from a draft's summary (lib/hub-draft.js draftSummary); '' when it has none
export function fillLine(s) {
  if (!s || !s.routes) return '';
  const openR = Math.max(0, (s.routes || 0) - (s.routes_filled || 0));
  const openB = Math.max(0, (s.backups || 0) - (s.backups_filled || 0));
  const open = openR + openB;
  return `${s.routes_filled || 0}/${s.routes} routes` + (s.backups ? ` · ${s.backups_filled || 0}/${s.backups} backups` : '')
    + (open ? ` · ${open} open` : ' · all filled');
}

// scheduleDrafts() metas -> the week list, newest week first; on = the week open in the Build view
export function draftWeekRows(drafts, openWeek) {
  return (drafts || []).filter((m) => m && m.week).slice().sort((a, b) => (a.week < b.week ? 1 : -1)).map((m) => ({
    week: m.week, num: m.num || 0, title: m.num ? `Week ${m.num}` : (m.label || m.week), dates: weekDates(m.week),
    who: savedLine(m), fill: fillLine(m.summary), rev: m.rev, on: m.week === openWeek,
  }));
}

// the weeks with a draft just before / after the open one (the open week needn't have a draft itself)
export function weekNeighbors(drafts, openWeek) {
  const weeks = [...new Set((drafts || []).map((m) => m && m.week).filter(Boolean))].sort();
  return { prev: weeks.filter((w) => w < openWeek).pop() || null, next: weeks.find((w) => w > openWeek) || null };
}

// why an attempt was kept: the draft a new build or a restore replaced
export const WHY = { build: 'Replaced by a new build', restore: 'Replaced when an earlier attempt was used' };

// scheduleDraftVersions() metas -> the Attempts list, newest first
export function attemptRows(versions) {
  return (versions || []).filter((v) => v && v.id).slice().sort((a, b) => (String(a.at || '') < String(b.at || '') ? 1 : -1))
    .map((v) => ({ id: v.id, who: savedLine(v), note: v.note || '', fill: fillLine(v.summary), rev: v.rev,
      why: WHY[v.why] || '', replacedBy: v.savedBy ? savedLine({ by: v.savedBy, at: v.savedAt }) : '' }));
}

// What leaving the open build would lose ('' = nothing): Opening another week, an earlier attempt or the current
// draft replaces the build in this browser. hd = wizard.hubDraft; pending = a Hub save still waiting to go.
export function unsavedWork(w, { pending = false, conflict = null, hubOn = true } = {}) {
  const b = w && w.build;
  if (!b || b.status !== 'done') return '';
  const label = (w.week && w.week.label) || 'this week';
  const hd = w.hubDraft && w.week && w.hubDraft.week === w.week.startISO ? w.hubDraft : null;
  if (hd && hd.attempt) return hd.attempt.edited ? `Your changes to the earlier attempt of ${label} are not saved.` : '';
  if (!hubOn) return '';
  if (!hd) return `The build of ${label} in this browser isn't saved in the Hub.`;
  if (conflict) return `Your changes to ${label} weren't saved: someone saved a newer draft in the Hub.`;
  if (pending) return `Your last change to ${label} is still being saved.`;
  return '';
}
