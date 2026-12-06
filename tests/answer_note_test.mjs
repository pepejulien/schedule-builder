// The Live board's auto-mark notes (card #4398): the same plain words as the Hub's main.py answer_note /
// attendance.said — attendance.py reads them word for word (SAID_NOTE).   node tests/answer_note_test.mjs
import { answerNote, dispatchNote } from '../public/app/live/answer-note.js';

let pass = 0, fail = 0;
const fails = [];
function eq(name, a, b) { if (a === b) pass++; else { fail++; fails.push(`${name} — ${JSON.stringify(a)} != ${JSON.stringify(b)}`); } }

eq('driver app call-off', answerNote('callout', 'Driver app'), 'Called off in the Driver app');
eq('builder no-show', answerNote('noshow', 'Schedule Builder'), 'No-show in the Schedule Builder');
eq('route tracker', answerNote('callout', 'Route Tracker'), 'Called off in Route Tracker');
eq('excused, by a person', answerNote('callout', 'Jose Julien', true), 'Excused call-off, marked by Jose Julien');
eq('excused only leads a call-off', answerNote('noshow', 'Jose Julien', true), 'No-show, marked by Jose Julien');
eq('nobody named', answerNote('callout', ''), 'Called off, marked in the Schedule Builder');
eq('nobody named, null', answerNote('noshow', null), 'No-show, marked in the Schedule Builder');
eq('dispatch-report answer', answerNote('noshow', 'Dispatch report - Ana Ruiz'), 'No-show on the dispatch report, sent by Ana Ruiz');
eq('dispatch ncns', dispatchNote('ncns', 'Ana Ruiz'), 'No-show on the dispatch report, sent by Ana Ruiz');
eq('dispatch call-off, no sender', dispatchNote('callout', ''), 'Called off on the dispatch report');
eq('dispatch call-off, undefined sender', dispatchNote('callout'), 'Called off on the dispatch report');

console.log(`answer_note: ${pass} passed, ${fail} failed`);
if (fail) { console.log(fails.join('\n')); process.exit(1); }
