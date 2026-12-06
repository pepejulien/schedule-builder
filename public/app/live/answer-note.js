// The note on a mark this board makes by itself from a call-off / no-show answer or a dispatch
// report (2026-12-06, card #4398): the same plain words as the Hub's main.py answer_note and
// attendance.said — the cloud's attendance.py knows these exact words (SAID_NOTE), keep them word for word.
//   kind: 'callout' | 'noshow' (or 'ncns'); by: who/where it was answered; excused: an excused call-off
export function answerNote(kind, by, excused = false) {
  const what = excused && kind === 'callout' ? 'Excused call-off' : (kind === 'noshow' || kind === 'ncns' ? 'No-show' : 'Called off');
  by = String(by || '').trim();
  if (by === 'Driver app' || by === 'Schedule Builder') return `${what} in the ${by}`;
  if (by === 'Route Tracker') return `${what} in Route Tracker`;
  if (by.startsWith('Dispatch report')) return dispatchNote(kind, by.slice('Dispatch report'.length).replace(/^[\s-]+|[\s-]+$/g, ''));
  return by ? `${what}, marked by ${by}` : `${what}, marked in the Schedule Builder`;
}

// a No-call-no-show / call-off dispatch put on the report; by = who sent it
export function dispatchNote(kind, by) {
  const what = kind === 'noshow' || kind === 'ncns' ? 'No-show' : 'Called off';
  by = String(by || '').trim();
  return `${what} on the dispatch report` + (by ? `, sent by ${by}` : '');
}
