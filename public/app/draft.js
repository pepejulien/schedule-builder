// Auto-save the in-progress wizard to IndexedDB so HR can close the tab and
// resume exactly where they left off (uploaded files included — IndexedDB
// stores ArrayBuffers natively, unlike localStorage).
//
// Two tabs, one draft (2026-11-28): every save carries a rev, and a tab only saves over the copy it
// last loaded or saved itself. When another tab saved since (an agent's build in its own tab, a tab
// left open), saveDraft writes nothing and hands back the newer copy for this tab to take; the other
// tabs hear about each save right away (BroadcastChannel) and take it too.

const DB_NAME = 'sb-draft';
const STORE = 'draft';
const KEY = 'wizard';

let seen = null;                       // the rev of the copy this tab holds (null = none)
const revOf = (rec) => (rec ? rec.rev || rec.savedAt || 0 : null);   // drafts saved before revs: their time
const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sb-draft') : null;

function openDb() {
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// -> {newer: record} when another tab saved since this tab's copy (nothing written), else null
export async function saveDraft(wizard) {
  try {
    const db = await openDb();
    const newer = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const os = tx.objectStore(STORE);
      let out = null;
      const r = os.get(KEY);
      r.onsuccess = () => {
        if (revOf(r.result) !== seen) { out = r.result || null; return; }
        const savedAt = Date.now();
        const rev = `${savedAt}-${Math.random().toString(36).slice(2, 8)}`;
        os.put({ wizard, savedAt, rev }, KEY);
        seen = rev;
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    if (newer) { seen = revOf(newer); return { newer }; }
    if (chan) chan.postMessage({ rev: seen });
  } catch { /* draft is best-effort */ }
  return null;
}

export async function loadDraft() {
  try {
    const db = await openDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(KEY);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    seen = revOf(val);
    return val || null;
  } catch { return null; }
}

// The saved copy when another tab saved it since this tab's copy -> {newer: record | null (cleared)}, else null.
export async function checkDraft() {
  try {
    const db = await openDb();
    const val = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(KEY);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    if (revOf(val) === seen) return null;
    seen = revOf(val);
    return { newer: val || null };
  } catch { return null; }
}

// cb() whenever another tab saved or cleared the draft
export function onDraftSaved(cb) {
  if (chan) chan.onmessage = () => cb();
}

export async function clearDraft() {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(KEY);
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    db.close();
    seen = null;
    if (chan) chan.postMessage({ rev: null });
  } catch { /* ignore */ }
}
