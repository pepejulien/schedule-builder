// Driver tiers for the Schedule Builder come from the Driver Dashboard's own standings
// (Firestore boards/drivers, written by the cloud discipline engine) — no password.
// 2026-12-01: the old encrypted Google Sheet feed (and its board password) is gone; every
// Schedule Builder login has the Driver Dashboard, and the engine no longer writes the Sheet.

// ------------------------------------------------- Firebase Driver Dashboard --
// The login can read the Driver Dashboard (apps.drivers) on the JAJB site.
export function canFetchFromDashboard() {
  const J = typeof window !== 'undefined' ? window.JAJB : null;
  return !!(J && typeof J.driverBoardData === 'function' && J.has('drivers'));
}

// The dashboard's own standings (Firestore boards/drivers). Drivers leaving the roster sit in
// db.leaving — they are still on this week's roster, so they're tiered like everyone else.
// Former drivers are dropped.
export async function fetchBoardFromDashboard() {
  let got;
  try {
    got = await window.JAJB.driverBoardData();
  } catch (err) {
    const denied = /permission|insufficient/i.test(String(err && (err.code || err.message)));
    const e = new Error(denied
      ? "Your login can't open the Driver Dashboard — ask Jose to add it."
      : 'Could not reach the Driver Dashboard. Check your connection.');
    e.code = denied ? 'access' : 'network';
    e.cause = err;
    throw e;
  }
  if (!got || !got.db) {
    const e = new Error("The Driver Dashboard hasn't published its numbers yet.");
    e.code = 'format';
    throw e;
  }
  const db = { ...got.db };
  if (Array.isArray(db.leaving) && db.leaving.length) db.drivers = [...(db.drivers || []), ...db.leaving];
  delete db.leaving;
  delete db.former;
  if (!Array.isArray(db.drivers)) {
    const e = new Error('The Driver Dashboard data is not in the expected format.');
    e.code = 'format';
    throw e;
  }
  return db;
}
