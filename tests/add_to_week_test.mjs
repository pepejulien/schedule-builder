// "Add a driver to this week" (2026-11-30, card #3573): public/app/lib/add-to-week.js notOnWeek — the active
// drivers who aren't rows of a Live week, for the board's picker and "Who can work extra?".
//   node tests/add_to_week_test.mjs
import { notOnWeek } from '../public/app/lib/add-to-week.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

const active = {
  drivers: ['Alex Keller', 'Wiley Excluded', 'Kyle Stanley Hickman', 'Renamed Person', 'Dana Leaving', 'Gone Lastweek',
    'Pat Pending', 'Nora New'],
  info: {
    'Alex Keller': { tid: 'A1' },
    'Wiley Excluded': { tid: 'W1', hireDate: '2025-03-04T00:00:00Z' },
    'Renamed Person': { tid: 'R1' },
    'Dana Leaving': { tid: 'D1', endDate: '2026-12-02' },     // still here on the week's Sunday
    'Gone Lastweek': { tid: 'G1', endDate: '2026-11-20' },    // endDate passed
    'Pat Pending': { tid: 'P1', pendingTerm: true },          // being let go
    'Nora New': { tid: 'N1', hireDate: '2026-12-01', pendingTerm: false },
  },
};
const rows = [
  { name: 'Alex Keller', tid: '' },                // exact name
  { name: 'Kyle Hickman', tid: '' },               // first|last
  { name: 'Old Name', tid: 'r1' },                 // Transporter ID (any case)
  { name: 'Stand In', tid: 'N1', notScheduled: true },   // a Route Tracker stand-in isn't a row
];
const out = notOnWeek(active, rows, '2026-11-29', ['wiley  excluded']);
eq('who is missing', out.map((c) => c.name), ['Dana Leaving', 'Nora New', 'Wiley Excluded']);
eq('excluded tag', out.map((c) => c.excluded), [false, false, true]);
eq('tid + hire date', out.find((c) => c.name === 'Wiley Excluded'), { name: 'Wiley Excluded', tid: 'W1', hire_date: '2025-03-04', excluded: true });
eq('no roster read: nobody', notOnWeek(null, rows, '2026-11-29', []), []);
eq('missing pendingTerm = not being let go', notOnWeek({ drivers: ['Zed'] }, [], '2026-11-29'), [{ name: 'Zed', tid: '', hire_date: '', excluded: false }]);

console.log(`add-to-week: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of fails) console.error('  FAIL ' + f); process.exit(1); }
