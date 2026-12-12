// The Build tab's week switcher and earlier attempts (2026-12-11, #2861): app/lib/draft-weeks.js, pure.
// Jose: "move to future weeks if there are other builds and change previous builds of the week if there are
// multiple attempts". What the lists show, the ‹ › weeks, and when leaving the open build needs a warning.
//   node tests/draft_weeks_test.mjs
import { draftWeekRows, weekNeighbors, attemptRows, weekDates, fillLine, unsavedWork, WHY } from '../public/app/lib/draft-weeks.js';
import { packWizard, unpackWizard } from '../public/app/lib/hub-draft.js';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`FAIL ${name} — ${detail || ''}`); } }

const S = (routes, rf, backups, bf) => ({ routes, routes_filled: rf, backups, backups_filled: bf });
const drafts = [
  { week: '2026-12-06', num: 50, label: 'Week-50 (Dec 6 - Dec 12, 2026)', rev: 8, by: 'Jose', source: 'page', at: '2026-12-05T20:00:00Z', summary: S(40, 40, 6, 6) },
  { week: '2026-12-20', num: 52, label: 'Week-52', rev: 1, by: '', source: 'compass', at: '2026-12-11T23:00:00Z', summary: S(42, 39, 6, 5) },
  { week: '2026-12-13', num: 51, label: 'Week-51', rev: 29, by: 'Compass', source: 'compass', at: '2026-12-12T01:30:00Z', summary: {} },
];

ok('dates', weekDates('2026-12-13') === 'Dec 13 – Dec 19' && weekDates('2026-12-27') === 'Dec 27 – Jan 2' && weekDates('') === '');
ok('fill: open counted', fillLine(S(42, 39, 6, 5)) === '39/42 routes · 5/6 backups · 4 open', fillLine(S(42, 39, 6, 5)));
ok('fill: all filled', fillLine(S(40, 40, 6, 6)) === '40/40 routes · 6/6 backups · all filled');
ok('fill: no summary', fillLine({}) === '' && fillLine(null) === '');

const rows = draftWeekRows(drafts, '2026-12-13');
ok('weeks newest first, future included', rows.map((r) => r.week).join() === '2026-12-20,2026-12-13,2026-12-06', rows.map((r) => r.week).join());
ok('row: title, dates, open week marked', rows[1].title === 'Week 51' && rows[1].dates === 'Dec 13 – Dec 19' && rows[1].on && !rows[0].on);
ok('row: Compass shown as Compass', /^Compass · /.test(rows[0].who) && /^Jose · /.test(rows[2].who), rows[0].who);
ok('row: fill', rows[0].fill === '39/42 routes · 5/6 backups · 4 open' && rows[1].fill === '');

ok('arrows: middle week', JSON.stringify(weekNeighbors(drafts, '2026-12-13')) === '{"prev":"2026-12-06","next":"2026-12-20"}');
ok('arrows: newest week has no next', weekNeighbors(drafts, '2026-12-20').next === null && weekNeighbors(drafts, '2026-12-20').prev === '2026-12-13');
ok('arrows: a week with no draft of its own', JSON.stringify(weekNeighbors(drafts, '2026-12-27')) === '{"prev":"2026-12-20","next":null}'
  && JSON.stringify(weekNeighbors(drafts, '2026-11-29')) === '{"prev":null,"next":"2026-12-06"}');
ok('arrows: no drafts', JSON.stringify(weekNeighbors([], '2026-12-13')) === '{"prev":null,"next":null}');

const versions = [
  { id: 'a', rev: 27, by: 'Compass', source: 'compass', at: '2026-12-11T20:00:00Z', note: 'first try', summary: S(42, 38, 6, 6),
    savedBy: 'Compass', savedAt: '2026-12-12T01:30:00Z', why: 'build' },
  { id: 'b', rev: 28, by: 'Jose', source: 'page', at: '2026-12-11T22:00:00Z', note: '', summary: S(42, 42, 6, 6),
    savedBy: 'Jose', savedAt: '2026-12-12T02:00:00Z', why: 'restore' },
  { rev: 1, at: 'x' },                                                       // no id: not listed
];
const atts = attemptRows(versions);
ok('attempts newest first', atts.map((a) => a.id).join() === 'b,a', atts.map((a) => a.id).join());
ok('attempt: who, note, fill, why', /^Compass · /.test(atts[1].who) && atts[1].note === 'first try'
  && atts[1].fill === '38/42 routes · 6/6 backups · 4 open' && atts[1].why === WHY.build && atts[0].why === WHY.restore);
ok('attempt: who replaced it', /^Jose · /.test(atts[0].replacedBy), atts[0].replacedBy);

// leaving the open build: what would be lost
const W = { week: { startISO: '2026-12-13', label: 'Week-51' }, build: { status: 'done' } };
ok('nothing built: nothing to lose', unsavedWork({ ...W, build: { status: 'idle' } }) === '');
ok('saved in the Hub: nothing to lose', unsavedWork({ ...W, hubDraft: { week: '2026-12-13', rev: 29 } }) === '');
ok('never saved in the Hub: warn', /isn't saved in the Hub/.test(unsavedWork(W)));
ok('saved for another week: warn', /isn't saved/.test(unsavedWork({ ...W, hubDraft: { week: '2026-12-06', rev: 3 } })));
ok('a save still going: warn', /still being saved/.test(unsavedWork({ ...W, hubDraft: { week: '2026-12-13', rev: 29 } }, { pending: true })));
ok('a save refused (newer draft): warn', /weren't saved/.test(unsavedWork({ ...W, hubDraft: { week: '2026-12-13', rev: 29 } }, { conflict: { week: '2026-12-13' } })));
ok('no Hub at all: nothing to warn about', unsavedWork(W, { hubOn: false }) === '');
const att = (edited) => ({ ...W, hubDraft: { week: '2026-12-13', rev: 27, currentRev: 29, attempt: { id: 'a', edited } } });
ok('an attempt only looked at: nothing to lose', unsavedWork(att(false)) === '');
ok('an attempt with hand edits: warn', /changes to the earlier attempt/.test(unsavedWork(att(true))));

// an opened attempt's marker never goes into the Hub's wizard doc (the cloud builder's pack/unpack stays pure)
const packed = packWizard({ ...att(true), build: { status: 'done', engine: { s: 1 }, report: { days: [] } } });
ok('attempt marker not packed', !/attempt|currentRev/.test(packed.wizard), packed.wizard);
ok('pack/unpack unchanged', unpackWizard(packed.wizard, packed.engine).build.engine.s === 1);

console.log(`draft weeks: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
