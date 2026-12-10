// Compass's route-fix cards (2026-12-10, idea #ODP9PqRuK3Trm6ueT9LN): public/app/live/rtfix-model.js — one row per
// change with each field 'was → will be' in words, the decided wording, and the Route Tracker link Approve opens.
//   node tests/rtfix_test.mjs
import { rtFixRows, rtFixDecided, rtFixValue, rtFixUrl, RT_STALE } from '../public/app/live/rtfix-model.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) { if (cond) pass++; else { fail++; fails.push(`${name} — ${detail || ''}`); } }
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`); }

// as propose_route_fix writes them (Fleet Dashboard compass_tools.py)
const p = { date: '2026-12-09', why: 'Amazon shows Ana on CX58', status: 'pending', changes: [
  { kind: 'driver', col: 'routes', id: 'r1', code: 'CX58', driver: 'Bo Lee', op: 'patch', fields: [
    { field: 'driverNames', was: ['Bo Lee'], will: ['Ana Ruiz', 'Cy Tran'] }, { field: 'driverIds', was: ['d1'], will: ['d2', 'd3'] }] },
  { kind: 'out_time', col: 'routes', id: 'r2', code: 'CX12', driver: 'Dee Fox', op: 'patch', fields: [
    { field: 'outTime', was: null, will: '21:20' }] },
  { kind: 'backup_hours', col: 'backups', id: 'b1', code: '', driver: 'Eli May', op: 'patch', fields: [
    { field: 'hours', was: 2, will: 3.5 }] },
  { kind: 'returning', col: 'returning', id: 'd9', code: '', driver: 'Fay Gil', op: 'returning', fields: [
    { field: 'returning', was: false, will: true }] },
  { kind: 'add_route', col: 'routes', id: 'manual-2026-12-09-CX99', code: 'CX99', driver: 'Gus Ho', op: 'put', fields: [
    { field: 'routeCode', was: null, will: 'CX99' }, { field: 'driverNames', was: null, will: ['Gus Ho'] },
    { field: 'plannedDeparture', was: null, will: '10:45' }] },
] };
const rows = rtFixRows(p);
eq('one row per change', rows.length, 5);
eq('driver row: names in words, ids hidden', rows[0], { what: '', code: 'CX58', driver: 'Bo Lee',
  fields: [{ label: 'Driver', was: 'Bo Lee', will: 'Ana Ruiz + Cy Tran' }] });
eq('clock-out: none → 9:20 PM', rows[1].fields, [{ label: 'Clock-out', was: 'none (still out)', will: '9:20 PM' }]);
eq('backup hours, a backup row', [rows[2].code, rows[2].fields], ['Backup', [{ label: 'Backup hours', was: '2 h', will: '3.5 h' }]]);
eq('returning No → Yes', rows[3].fields, [{ label: 'Returning', was: 'No', will: 'Yes' }]);
eq('add route says so', [rows[4].what, rows[4].fields.map((f) => `${f.label}: ${f.was} → ${f.will}`)],
  ['Add route', ['Route: — → CX99', 'Driver: — → Gus Ho', 'Departure: — → 10:45 AM']]);
eq('noon and midnight', [rtFixValue('outTime', '12:05'), rtFixValue('outTime', '00:30')], ['12:05 PM', '12:30 AM']);
eq('no changes, no rows', rtFixRows({}), []);
eq('take a backup off: says so once', rtFixRows({ changes: [{ kind: 'remove_backup', col: 'backups', code: '', driver: 'Hal Ito',
  fields: [{ field: 'driverName', was: 'Hal Ito', will: null }, { field: 'driverId', was: 'd7', will: null }] }] })[0],
  { what: 'Take off backups', code: '', driver: 'Hal Ito', fields: [{ label: 'Driver', was: 'Hal Ito', will: '—' }] });

// decided, in words
eq('pending: nothing', rtFixDecided(p), '');
eq('loading: nothing', rtFixDecided(undefined), '');
eq('applied', rtFixDecided({ status: 'applied', appliedBy: 'Jose Julien' }), 'Approved by Jose Julien');
eq('declined', rtFixDecided({ status: 'declined', declinedBy: 'Kim' }), 'Rejected by Kim');
eq('stale with why', rtFixDecided({ status: 'stale', staleWhy: 'CX58: driverNames changed since' }), 'CX58: driverNames changed since');
eq('stale, no why', rtFixDecided({ status: 'stale' }), RT_STALE);

eq('Approve opens Route Tracker', rtFixUrl('ab12'), 'https://jajb-ops.web.app/routes/?rtfix=ab12');

console.log(`rtfix: ${pass} passed, ${fail} failed`);
for (const f of fails) console.log('  FAIL ' + f);
process.exit(fail ? 1 : 0);
