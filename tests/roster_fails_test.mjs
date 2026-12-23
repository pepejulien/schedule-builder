// Roster bookmark: the record of failed Live board updates (Jose 2026-12-23), the pure parts.
//   node tests/roster_fails_test.mjs
import { failLines, checkPending, sortPending, LOST, CUT } from '../public/app/roster-fails.js';
let pass = 0; const fails = [];
const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else fails.push(`${n}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); };

const m = { name: 'Ann Lee', from: '10:25 AM', to: '10:45 AM' };
eq('one line', failLines('2026-12-23', [{ ...m, why: 'not saved.' }]),
  [{ text: 'Roster bookmark: Live board NOT updated for Wed Dec 23: Ann Lee 10:25 AM -> 10:45 AM — not saved', kind: 'rosterfail' }]);
eq('one line per reason', failLines('2026-12-23', [{ ...m, why: 'a' }, { name: 'Bo', why: 'b' }, { name: 'Cy', why: 'a' }]).length, 2);
eq('time it was tried', /\(tried Dec 22, 6:20 PM\)/.test(failLines('2026-12-23', [{ ...m, why: 'x' }], new Date(2026, 11, 22, 18, 20).getTime())[0].text), true);
const many = failLines('2026-12-23', Array.from({ length: 60 }, (_, i) => ({ ...m, name: 'Driver Number ' + i, why: 'x' })));
eq('long lists split under the 600 limit', many.length > 1 && many.every((l) => l.text.length <= 600), true);
eq('nobody lost in the split', many.reduce((n, l) => n + (l.text.match(/Driver Number/g) || []).length, 0), 60);
eq('nothing failed', failLines('2026-12-23', []), []);

const p = { id: 'abc123-x', date: '2026-12-23', week: '2026-12-20', at: 1000, moves: [m] };
eq('good pending', checkPending([p]), [{ id: p.id, date: p.date, week: p.week, at: 1000, why: '', moves: [m] }]);
for (const [n, bad] of Object.entries({ id: { id: '<b>' }, date: { date: 'x' }, week: { week: null }, at: { at: 'x' }, empty: { moves: [] }, time: { moves: [{ ...m, to: '10:45 am' }] } }))
  eq('refused: ' + n, checkPending([{ ...p, ...bad }]), []);
eq('not a list', checkPending('x'), []);

const now = 10 * 60000;
eq('never arrived', sortPending([p], {}, now), { done: [], write: [{ ...p, why: LOST }] });
eq('the bookmark knew why', sortPending([{ ...p, why: 'pop-ups' }], {}, now).write[0].why, 'pop-ups');
eq('it worked: forgotten, not written', sortPending([p], { [p.id]: { s: 'ok', at: 1 } }, now), { done: [p.id], write: [] });
eq('already written', sortPending([p], { [p.id]: { s: 'logged', at: 1 } }, now), { done: [p.id], write: [] });
eq('still saving: left alone', sortPending([p], { [p.id]: { s: 'got', at: now - 1000 } }, now), { done: [], write: [] });
eq('window died while saving', sortPending([p], { [p.id]: { s: 'got', at: 0 } }, now).write[0].why, CUT);

console.log(`${pass}/${pass + fails.length} passed`);
if (fails.length) { console.log(fails.join('\n')); process.exit(1); }
console.log('ALL PASS');
