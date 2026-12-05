// Verbatim port of the JAJB driver board's own scoring logic.
// Source: https://jajb-driver-board.netlify.app/ (metrics / tier / rateFields /
// expInWin / inWin). Ported so the app derives the SAME tier badges Jose sees,
// instead of scraping the rendered table (SKILL.md, 2026-07-11).
//
// Window is always 30 days for schedule day-targets. Tier ladder (the board's
// 2nd tier() definition, which wins): ncns>=2 || high>=2 || strikes>=3 ->
// Termination review; routes<1 -> Unrated; else by rateScore against the
// cutoffs below — re-synced from the board 2026-08-14: -3.5 / -10 / -25 / -50.
// Re-synced from the board 2026-12-05: a CDF / DSB with nc 'pending' (waiting for
// its review) or 'reset' (wiped by the Nov 3 reset) counts 0 (board since
// 2026-11-03), and accidents (asev minor/major; 'pending' counts 0) feed rate.
//
// These cutoffs are the one part of the port that has silently drifted before
// (the board tightened them and the builder kept the old -5/-15/-35/-60), so
// tests/js_selftest.mjs pins each boundary exactly. If the board moves them
// again those tests fail loudly instead of mis-tiering a whole roster.

export const TIER_ORDER = [
  'Termination review', 'Underperforming', 'Fair', 'Solid', 'Top performer', 'Unrated',
];

function makeInWin(asofDate) {
  // rounded: across a DST change the gap is n days +/- 1 hour (2026-10-26, as the board)
  const days = (iso) => Math.round((asofDate - new Date(iso + 'T00:00:00')) / 86400000);
  const inWin = (iso, w) => (w === 0 ? true : days(iso) <= (w - 1));
  inWin.days = days;
  return inWin;
}

// The Driver Board's route window (Jose 2026-11-18): Rate covers the window or the driver's last RW_MIN
// routes, whichever reaches further back; under RW_TIER routes no Solid / Top performer (Unrated).
const RW_MIN = 15, RW_TIER = 10;
function rwWin(dr, w, inWin) {
  if (!(w >= 30) || !inWin.days) return w;
  const ex = (dr.exp || []).map((x) => [inWin.days(x[0]), x[1]]).filter((x) => x[0] >= 0).sort((a, b) => a[0] - b[0]);
  let acc = 0;
  for (const x of ex) { acc += x[1]; if (acc >= RW_MIN) return Math.max(w, x[0] + 1); }
  return ex.length ? 100000 : w;
}

function expInWin(dr, w, inWin) {
  let R = 0, P = 0;
  const ex = dr.exp || [];
  for (let i = 0; i < ex.length; i++) {
    if (inWin(ex[i][0], w)) { R += ex[i][1]; P += ex[i][2]; }
  }
  return [R, P];
}

function rateFields(dr, m, w, inWin) {
  const e = expInWin(dr, w, inWin);
  const KR = 8, KP = 800;
  m.routes = Math.round(e[0] * 10) / 10;
  m.pkgs = Math.round(e[1]);
  let dsb = 0;
  (dr.events || []).forEach((ev) => {
    if (ev.track === 'dsb' && ev.nc !== 'pending' && ev.nc !== 'reset' && inWin(ev.d, w)) dsb += (ev.mag || 1);
  });
  m.dsb = dsb;
  // Delivery completion counts 2x (Driver Board CW_COMP, Jose 2026-11-18): OODT + uncoded RTS packages
  // and the packages a rescue took.
  const CW_COMP = 2;
  let osub = 0;
  (dr.events || []).forEach((ev) => {
    if (ev.track === 'oodt' && inWin(ev.d, w)) { const b = ev.bd || {}; osub += (b['OUT OF DRIVING TIME'] || 0) + (b['NO RTS CODE SELECTED'] || 0); }
  });
  const sp = 1.5 * m.low + 4 * m.high + 1.5 * m.stuck + 2 * (m.accMin || 0) + 4 * (m.accMaj || 0) + m.oodt / 25 + (CW_COMP - 1) * osub / 25 + CW_COMP * (m.rescpk || 0) / 25;
  const vp = 3 * m.cdf + 15 * dsb;
  m.rateScore = -(Math.round((sp / (m.routes + KR) * 100 + vp / (m.pkgs + KP) * 1000) * 10) / 10);
  m.enough = m.routes >= 1;
  return m;
}

function tier(m) {
  if (m.ncns >= 2 || m.high >= 2 || m.strikes >= 3) return 'Termination review';
  if (!m.enough) return 'Unrated';
  const r = m.rateScore;
  if (m.routes < RW_TIER && r >= -10) return 'Unrated';
  if (r >= -3.5) return 'Top performer';
  if (r >= -10) return 'Solid';
  if (r >= -25) return 'Fair';
  if (r >= -50) return 'Underperforming';
  return 'Termination review';
}

function metrics(dr, w, PEN, MPR, inWin) {
  w = rwWin(dr, w, inWin);
  const m = { low: 0, high: 0, ncns: 0, callout: 0, oodt: 0, cdf: 0, cdfbeh: 0, rg: 0, resc: 0, rescpk: 0, stuck: 0, acc: 0, accMaj: 0, accMin: 0 };
  (dr.events || []).forEach((e) => {
    if (!inWin(e.d, w)) return;
    if (e.track === 'safety') m.low++;
    else if (e.track === 'highsev') m.high++;
    else if (e.track === 'ncns') m.ncns++;
    else if (e.track === 'callout') m.callout++;
    else if (e.track === 'oodt') { if (!(e.detail || '').includes('not-at-fault')) m.oodt += e.mag; }
    else if (e.track === 'cdf') { if (e.nc !== 'pending' && e.nc !== 'reset') { m.cdf++; if ((e.detail || '').includes('BEHAVIORAL')) m.cdfbeh++; } }
    else if (e.track === 'rescue_given') m.rg++;
    else if (e.track === 'rescue') { m.resc++; m.rescpk += (e.mag || 0); }
    else if (e.track === 'stuck' && (e.detail || '').includes('at-fault') && !(e.detail || '').includes('not-at-fault')) m.stuck++;
    else if (e.track === 'accident' && e.asev && e.asev !== 'pending') { m.acc++; if (e.asev === 'major') m.accMaj++; else m.accMin++; }
  });
  m.strikes = (dr.strikes || []).filter((d) => inWin(d, w)).length;
  m.backing = dr.backing ? dr.backing[0] : null;
  m.backingSev = (dr.backing && dr.backing[1]) || 0;
  m.conduct = -Math.round((PEN.lowsev * m.low + PEN.highsev * m.high + PEN.ncns * m.ncns
    + PEN.callout * m.callout + PEN.cdf * m.cdf + PEN.strike * m.strikes
    + PEN.stuck * m.stuck + (PEN.dsb || 0) * (m.dsb || 0)
    + (PEN.accident_major || 0) * m.accMaj + (PEN.accident_minor || 0) * m.accMin) * 10) / 10;
  m.merit = m.rg * MPR;
  rateFields(dr, m, w, inWin);
  m.tier = tier(m);
  return m;
}

// Guard against board schema drift — fail loud rather than mis-tier silently.
export function validateDb(db) {
  const problems = [];
  if (!db || typeof db !== 'object') return ['board data is empty or not an object'];
  if (!db.asof) problems.push("missing 'asof' date");
  if (!db.pen) problems.push("missing 'pen' penalty weights");
  if (db.meritPerRescue == null) problems.push("missing 'meritPerRescue'");
  if (!Array.isArray(db.drivers) || db.drivers.length === 0) problems.push("missing/empty 'drivers'");
  else if (!('events' in db.drivers[0])) problems.push("drivers have no 'events' field");
  return problems;
}

// Returns [{name, tier, routes, rate, rateScore, metrics}] for every board driver.
export function computeTiers(db, windowDays = 30) {
  const asof = new Date(db.asof + 'T00:00:00');
  const { pen: PEN, meritPerRescue: MPR } = db;
  const inWin = makeInWin(asof);
  return (db.drivers || []).map((dr) => {
    const m = metrics(dr, windowDays, PEN, MPR, inWin);
    return {
      name: dr.name,
      tier: m.tier,
      routes: m.routes,
      rate: m.enough ? m.rateScore : null,
      rateScore: m.rateScore,
      metrics: m,
    };
  });
}

// SKILL.md sanity check: a full-time driver runs ~13-19 routes in 30 days; a max
// above ~25 means a wrong window slipped in. Returns a warning string or null.
export function sanityWarnings(tiers, asof) {
  const warns = [];
  const maxRoutes = Math.max(0, ...tiers.map((t) => t.routes || 0));
  if (maxRoutes > 25) {
    warns.push(`A driver shows ${maxRoutes} routes in 30 days (expected max ~25). `
      + 'The board window may be wrong — double-check the tiers before building.');
  }
  if (asof) {
    const ageDays = Math.round((Date.now() - new Date(asof + 'T00:00:00')) / 86400000);
    if (ageDays > 9) warns.push(`Board data is ${ageDays} days old (as of ${asof}).`);
  }
  return warns;
}
