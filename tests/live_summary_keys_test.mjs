// A Live summary built from a report keeps each driver's max_days7 (days worked in the busiest 7 days),
// so the Days column's "N in 7d" line can show.
//   node tests/live_summary_keys_test.mjs
import { summaryFromReport } from '../public/app/live/live-model.js';

let pass = 0, fail = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) pass++;
  else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
}

const report = { days: [], drivers: [{ name: 'A B', max7: 48, max_days7: 6, junk: 1 }, { name: 'C D' }] };
const s = summaryFromReport(report, { week: '2026-11-29', label: 'x', num: 49 });
eq('max_days7 kept', s.drivers[0].max_days7, 6);
eq('max_days7 missing -> null', s.drivers[1].max_days7, null);
eq('other keys still dropped', 'junk' in s.drivers[0], false);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
