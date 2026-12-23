// Roster bookmark end to end in headless Chrome on the mock Amazon page (Jose 2026-12-23): a failed Live board
// update ends up in the week's change log. Needs tests/fixtures/live-seed.json (tests/live_mock/make_seed.py).
//   node tests/roster_fails_e2e.mjs [works|refused|reloaded]        (under a minute; starts and stops its own servers and Chrome)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP = 'http://localhost:8877', AMZ = 'http://localhost:8891', DBG = 9377, WEEK = '2026-10-04';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prof = mkdtempSync(join(tmpdir(), 'roster-e2e-'));
const kids = [
  spawn('python', [join(HERE, 'live_mock/serve.py')], { env: { ...process.env, PORT: '8877' }, stdio: 'ignore' }),
  spawn('python', ['-m', 'http.server', '8891', '--directory', join(HERE, 'roster_mock')], { stdio: 'ignore' }),
  spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' }),
];
const seedOf = (f) => readFileSync(join(HERE, 'roster_mock', f), 'utf8').replaceAll('http://localhost:8791', AMZ);

async function until(what, fn, ms = 50000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await sleep(150); }
  throw new Error(`timed out: ${what} (last: ${JSON.stringify(last)})`);
}
let ws, n = 0; const wait = new Map();
const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++n; wait.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

// a browser of its own (own storage): {go, ev, text, click, log, kept}
async function browser() {
  const { browserContextId } = await cdp('Target.createBrowserContext');
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', browserContextId, width: 1300, height: 900 });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const ev = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const go = async (url) => { await cdp('Page.navigate', { url }, sessionId); await until('load ' + url, () => ev(`location.href.startsWith(${JSON.stringify(url)}) && document.readyState === 'complete'`)); };
  const app = () => go(APP + '/?r=' + Math.random());
  return { ev, go, app,
    // the panel may sit in a shadow root
    text: () => ev(`(() => { const all = (r) => [...r.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? [e.shadowRoot, ...all(e.shadowRoot)] : []); return [document, ...all(document)].map((r) => r.body ? r.body.innerText : r.textContent).join('\\n'); })()`),
    click: (re) => ev(`(() => { const all = (r) => [r, ...[...r.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? all(e.shadowRoot) : [])]; const b = all(document).flatMap((r) => [...r.querySelectorAll('button')]).find((x) => ${re}.test(x.textContent)); if (b) b.click(); return !!b; })()`),
    kept: () => ev(`JSON.parse(localStorage.getItem('jajbRosterPending') || '[]')`),
    log: async () => { await app(); return ev(`JSON.parse(localStorage.getItem('jajbmock:log/${WEEK}') || '[]').map((l) => l.kind + ': ' + l.text)`); },
  };
}
async function run(b, query) {
  await b.go(`${AMZ}/scheduling-legacy.html?frame=1&app=${encodeURIComponent(APP + '/')}${query}`);
  await b.click('/Run the bookmark/');
}
const fails = [];
const ok = (name, cond, got) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails.push(name + ' — ' + JSON.stringify(got)); };

// 1. it works: nothing kept, no failure written
async function works() {
  const b = await browser(); await b.app(); await b.ev(seedOf('seed-moves.js'));
  await run(b, '&set=engine');
  await until('fill button', () => b.click('/^Fill \\d+ row/'));
  await until('updated', async () => /Live board updated:/.test(await b.text()));
  ok('works: nothing kept', (await b.kept()).length === 0, await b.kept());
  const log = await b.log();
  ok('works: moved, and no failure in the log', log.some((l) => /to match Amazon/.test(l)) && !log.some((l) => /^rosterfail/.test(l)), log);
}
// 2. the app refuses it (no rules engine): written right away
async function refused() {
  let last = '';
  const b = await browser(); await b.app(); await b.ev(seedOf('seed-moves.js'));
  await b.ev(`(() => { const k = 'jajbmock:weeks', w = JSON.parse(localStorage.getItem(k)); w['${WEEK}'].engine = ''; localStorage.setItem(k, JSON.stringify(w)); })()`);
  await run(b, '&set=engine');
  await until('fill button', async () => (await b.click('/^Skip/'), b.click('/^Fill \\d+ row/')));
  await until('not updated', async () => { const t = await b.text(); return /Live board NOT updated for Casey Church/.test(t) || (last = t.slice(-1500), false); }, 20000).catch((e) => { throw new Error(e.message + '\n' + last); });
  ok('refused: nothing left to hand over', (await b.kept()).length === 0, await b.kept());
  const log = (await b.log()).filter((l) => /^rosterfail/.test(l));
  ok('refused: one line, driver, times and reason', log.length === 1 && /Casey Church 10:45 AM -> 11:05 AM — .*no rules engine/.test(log[0]), log);
}
// 3. Amazon's page reloads before the Live board window is ready: written by the next click, once
async function reloaded() {
  const b = await browser(); await b.app(); await b.ev(seedOf('seed-moves.js'));
  await run(b, '&set=engine');
  // the slow window: its messages never reach Amazon's page
  await until('fill button', async () => /Fill \d+ row/.test(await b.text()));
  await b.ev(`window.addEventListener('message', (e) => { if (/^jajb-roster-moves/.test((e.data || {}).type)) e.stopImmediatePropagation(); }, true)`);
  await b.click('/^Fill \\d+ row/');
  await until('kept', async () => (await b.kept()).length === 1);
  await run(b, '&set=engine');
  await until('handed over', async () => (await b.kept()).length === 0);
  await run(b, '&set=engine');
  await until('third click has the day', async () => /Fill \d+ row/.test(await b.text()));
  const log = (await b.log()).filter((l) => /^rosterfail/.test(l));
  ok('reloaded: one line with the time and why', log.length === 1 && /Casey Church 10:45 AM -> 11:05 AM/.test(log[0]) && /\(tried /.test(log[0]) && /closed or reloaded/.test(log[0]), log);
}

try {
  const { webSocketDebuggerUrl } = await until('Chrome', () => fetch(`http://127.0.0.1:${DBG}/json/version`).then((r) => r.json()));
  ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (m) => { const d = JSON.parse(m.data), w = d.id && wait.get(d.id); if (!w) return; wait.delete(d.id); d.error ? w.no(new Error(d.error.message)) : w.ok(d.result); };
  await until('servers', async () => (await fetch(APP)).ok && (await fetch(AMZ + '/scheduling-legacy.html')).ok);
  const cases = [works, refused, reloaded].filter((f) => !process.argv[2] || f.name === process.argv[2]);
  const rs = await Promise.allSettled(cases.map((f) => f()));
  rs.forEach((r, i) => { if (r.status === 'rejected') fails.push(cases[i].name + ': ' + r.reason.message); });
} catch (e) { fails.push(e.message); } finally {
  try { await cdp('Browser.close'); } catch { /* gone */ }
  kids.forEach((k) => k.kill());
  await sleep(500);
  try { rmSync(prof, { recursive: true, force: true }); } catch { /* Chrome still letting go */ }
}
console.log(fails.length ? 'FAILED\n' + fails.join('\n') : 'ALL PASS');
process.exit(fails.length ? 1 : 0);
