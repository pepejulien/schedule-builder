// "Doesn't match Amazon" on the Live board (2026-12-04, card #4010 / #4234). For today and tomorrow (when the shown
// week has them): one watchCortexCheck + one watchAssignerWork per day; the Hub compares the day's road drivers with
// Amazon's roster (cortex-check-model.js). The count sits at the top of the board, with the people Amazon has but the
// board doesn't listed under it; the drivers' rows show no warning box (idea, 2026-12-05). "Push to Amazon" only queues the
// Operations page's "Change in Cortex" job after a tap and a yes — nothing is pushed by itself, and the board's own
// moves, saves and change log are never touched here.
import { html } from '../preact-setup.js';
import { useState, useEffect } from 'preact/hooks';
import { canCortexCheck, watchCortexCheck, watchAssignerWork, cortexMismatches } from '../api.js';
import { routeCodes, dayResult, pushLine, tradePairs, isDismissed } from './cortex-check-model.js';
import { parseISODate } from '../lib/weeks.js';

// {date: {check, codes}} kept current while those dates are shown
export function useCortexWatch(dates) {
  const [st, setSt] = useState({});
  const sig = dates.join(',');
  useEffect(() => {
    setSt({});
    if (!dates.length || !canCortexCheck()) return undefined;
    const put = (date, k, v) => setSt((s) => ({ ...s, [date]: { ...(s[date] || {}), [k]: v } }));
    const uns = [];
    for (const date of dates) {
      uns.push(watchCortexCheck(date, (c) => put(date, 'check', c)));
      let last = '';
      uns.push(watchAssignerWork(date, (w) => {
        if (w === undefined) return;                       // refused: no route codes, the times are still checked
        const codes = routeCodes(w), s = JSON.stringify(codes);
        if (s !== last) { last = s; put(date, 'codes', codes); }
      }));
    }
    return () => uns.forEach((u) => u());
  }, [sig]);
  return st;
}

// -> [{day, date, label, res (null = still loading), pairs}] for the watched days in the shown week
export function cortexDays(view, today, st, key) {
  const out = [];
  for (const d of (view && view.days) || []) {
    const s = st[d.date];
    if (!s) continue;
    let res = null;
    try { res = dayResult(cortexMismatches, view, d.day, s.check, s.codes, key, d.date === today); } catch (e) { console.warn('cortex check', e); }
    if (res && res.checked) res = { ...res, items: res.items.filter((it) => !isDismissed(d.date, it)) };
    out.push({ day: d.day, date: d.date, label: d.date === today ? 'Today' : 'Tomorrow', res,
      pairs: res && res.checked ? tradePairs(res.items, key) : new Map() });
  }
  return out;
}

const md = (iso) => { const d = parseISODate(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
export const warnId = (date, name) => `${date}|${name}`;

// one warning: what differs, the push on record, and the push buttons (canPush: an Assigner / Fleet login)
export function CortexWarn({ d, item, canPush, sending, onPush, onRead, onDismiss }) {
  const partner = d.pairs.get(item);
  const st = item.push.state;
  const btns = canPush && item.move && st !== 'waiting';
  // every warning has a way out: read Amazon again (a push came after the last read), or let it go
  const reread = canPush && onRead && (item.push.afterRead || st === 'done_differs' || st === 'by_hand');
  const fixes = html`<div class="cx-btns">
    ${reread ? html`<button class="small" disabled=${sending} onClick=${(e) => { e.stopPropagation(); onRead(d.date); }}
      title="Ask Jose's PC to read Amazon's roster for this day again (about a minute)">Read Amazon again</button>` : ''}
    ${onDismiss ? html`<button class="small" onClick=${(e) => { e.stopPropagation(); onDismiss(d.date, item); }}
      title="Hide this warning in this browser (it shows again if the difference changes)">Dismiss</button>` : ''}
  </div>`;
  return html`<div class=${'cx-warn cx-' + st} data-cx-warn=${warnId(d.date, item.name)}>
    <div class="cx-says"><b>⚠ ${d.label} — doesn't match Amazon:</b> ${item.says}</div>
    <div class="cx-push">${pushLine(item.push)}</div>
    ${btns ? html`<div class="cx-btns">
      <button class="small" disabled=${sending} onClick=${(e) => { e.stopPropagation(); onPush(d.date, [item.move]); }}
        title=${`Queue ${item.move.on} onto ${item.move.code} in Amazon (the Operations page's Change in Cortex)`}>Push to Amazon</button>
      ${partner && partner.move ? html`<button class="small" disabled=${sending}
        onClick=${(e) => { e.stopPropagation(); onPush(d.date, [item.move, partner.move]); }}
        title=${`${item.name} and ${partner.name} trade routes: one job for both`}>Push both</button>` : ''}
    </div>` : ''}
    ${fixes}
  </div>`;
}

// the count at the top of the board, the days Amazon's roster isn't read for, and the people with no row
export function CortexCard({ days, canPush, sending, onPush, onJump, onRead, onDismiss }) {
  const shown = days.filter((d) => d.res);
  if (!shown.length) return '';
  const n = shown.reduce((a, d) => a + (d.res.checked ? d.res.items.length : 0), 0);
  const unread = shown.filter((d) => !d.res.checked);
  const noRow = shown.flatMap((d) => (d.res.checked ? d.res.items.filter((it) => it.kind === 'not_on_board').map((it) => [d, it]) : []));
  if (!n && !unread.length) return '';
  return html`<div class=${'card cx-card' + (n ? '' : ' cx-quiet')}>
    ${n ? html`<button class="link cx-count" data-spark="cortex-check" data-spark-label="Doesn't match Amazon" onClick=${onJump}
      title="Go to the first one">⚠ ${n} move${n === 1 ? ' doesn\'t' : 's don\'t'} match Amazon</button>` : ''}
    ${unread.map((d) => html`<div class="muted cx-unread">Amazon's roster not read yet for ${d.day} ${md(d.date)}</div>`)}
    ${noRow.length ? html`<div class="cx-norow">${noRow.map(([d, it]) => html`<${CortexWarn} d=${d} item=${it}
      canPush=${canPush} sending=${sending} onPush=${onPush} onRead=${onRead} onDismiss=${onDismiss} />`)}</div>` : ''}
  </div>`;
}
