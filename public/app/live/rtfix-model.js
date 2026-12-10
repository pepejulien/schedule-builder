// rtfix-model.js — what Compass's route-fix card says (2026-12-10, idea #ODP9PqRuK3Trm6ueT9LN). The card is drawn
// from the Hub's rt_proposals doc (Fleet Dashboard compass_tools.py propose_route_fix): {date, changes, why, status, …}
// with each change {kind, col, id, code, driver, fields: [{field, was, will}]}. Approve opens Route Tracker, which
// re-reads the day and saves it with its own edits; Reject marks it declined. Pure functions (tests/rtfix_test.mjs).

export const RT_STALE = 'changed since — ask Compass again';
export const rtFixUrl = (id) => `https://jajb-ops.web.app/routes/?rtfix=${encodeURIComponent(String(id || ''))}`;

// the fields in words; the ids (driverIds, driverId) say the same as the names next to them, so they're not shown
const LABEL = { driverNames: 'Driver', driverName: 'Driver', outTime: 'Clock-out', hours: 'Backup hours',
  returning: 'Returning', routeCode: 'Route', plannedDeparture: 'Departure' };
const KIND = { add_route: 'Add route', remove_route: 'Take route off', add_backup: 'Add backup',
  remove_backup: 'Take off backups' };

// Route Tracker's 'HH:MM' (24 h) → '9:20 PM'
const clock = (v) => {
  const m = String(v).match(/^(\d{1,2}):(\d{2})$/);
  return m ? `${(+m[1] % 12) || 12}:${m[2]} ${+m[1] < 12 ? 'AM' : 'PM'}` : String(v);
};

export function rtFixValue(field, v) {
  if (field === 'returning') return v ? 'Yes' : 'No';
  if (v == null || v === '' || (Array.isArray(v) && !v.filter(Boolean).length)) {
    return field === 'outTime' ? 'none (still out)' : '—';
  }
  if (Array.isArray(v)) return v.filter(Boolean).join(' + ');
  if (field === 'outTime' || field === 'plannedDeparture') return clock(v);
  if (field === 'hours' && typeof v === 'number') return `${v} h`;
  return String(v);
}

// one row per change: {what: 'Add route' | '', code, driver, fields: [{label, was, will}]}
export function rtFixRows(p) {
  return ((p && p.changes) || []).filter((c) => c && typeof c === 'object').map((c) => ({
    what: KIND[c.kind] || '',
    code: String(c.code || (c.col === 'backups' && !KIND[c.kind] ? 'Backup' : '')),
    driver: String(c.driver || ''),
    fields: (c.fields || []).filter((f) => f && LABEL[f.field])
      .map((f) => ({ label: LABEL[f.field], was: rtFixValue(f.field, f.was), will: rtFixValue(f.field, f.will) })),
  }));
}

// a decided fix in words ('' while pending / loading)
export function rtFixDecided(p) {
  if (!p || p.status === 'pending') return '';
  if (p.status === 'applied') return `Approved${p.appliedBy ? ' by ' + p.appliedBy : ''}`;
  if (p.status === 'declined') return `Rejected${p.declinedBy ? ' by ' + p.declinedBy : ''}`;
  return p.staleWhy || RT_STALE;
}
