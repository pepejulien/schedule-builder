// wizard-state.js — the empty wizard (moved out of store.js 2026-11-28, so the Hub's cloud builder starts a
// week from exactly the page's own blank wizard). Pure: no Preact, no store.
import { nextSunday, toISODate, weekNumberOf, weekLabel } from './weeks.js';

export function freshWizard() {
  const startISO = toISODate(nextSunday());  // next week: it's built before it starts
  return {
    flow: 2,                       // 2 = the 5-step flow (2026-10); drafts without it used 9 steps
    step: 0,                       // 0..4 wizard steps
    week: { num: String(weekNumberOf(startISO)), startISO, label: weekLabel(weekNumberOf(startISO), startISO) },
    availability: null,            // { fileName, bytes(ArrayBuffer), drivers, counts, rosterNames, source?: 'live' }
    tierByDriver: {},              // rosterName -> { tier, routes, rate, groupValue, conflict }
    tierMeta: { asof: null, fetched: false, warnings: [] },
    priorWeek: { bytes: null, source: null }, // the week before (= the current week): source 'blobs'|'upload'|'none'
    demand: {},                    // day -> [{ portalTime, count }]
    demandConfirmedClosed: {},     // day -> bool (explicit closed confirmation)
    backups: { mode: 'pct', pct: 0.15, perDay: {} },
    standing: null,                // loaded from Blobs: { exclude, bench, dispatch, trainers, trainingPairs, hasPrefs }
    trainerHistory: {},            // loaded from Blobs: { weekStartISO: [[trainer, trainee, day]] } - trainer rotation
    advanced: {},                  // config overrides
    driverPrefs: null,             // live: the Drivers-page prefs doc (ensureDriverPrefs; not resumed from a draft)
    weekTimeoff: null,             // live: requested days off for weekTimeoffISO
    weekTimeoffISO: null,
    driverPrefsFailed: false,      // the prefs read failed -> build without them, warn
    timeoffFailed: false,          // the time-off read failed / timed out -> build without it, warn
    nameAliases: {},               // confirmed name matches (standing/aliases.json)
    driverInfo: null,              // live: dispatch/lists.driverInfo — Transporter IDs + old names (ensureDriverPrefs, #1714)
    build: idleBuild(),
  };
}

export const idleBuild = () => ({ status: 'idle', report: null, xlsx: null, error: null, savedName: null });
