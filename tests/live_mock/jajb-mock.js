// A stand-in for the JAJB sign-in bundle (window.JAJB) so the Firebase-only
// parts of the app — the Live board above all — can be clicked through on
// this PC without Firestore. Data lives in localStorage; other tabs on the
// same origin see changes (the 'storage' event), like Firestore listeners.
// Same rev / conflict rule as jajb.js saveScheduleWeek. ?as=Name picks who
// you are, so two tabs can play two dispatchers. TEST ONLY — never deployed.
//
// ?lat=300 (2026-10-08) adds Firestore-like latency: a read = one round trip, a
// save (transaction: read + commit) = two, a new listener's first snapshot = one
// (none when another listener already holds that doc, like Firestore's shared
// views), a change pushed to listeners = half a round trip. window.JAJB.__mock has
// test hooks: remoteSave (another dispatcher's save), beforeNextSave, failNext, calls.
(function () {
  const params = new URLSearchParams(location.search);
  const name = params.get('as') || 'Jose (test)';
  const LAT = Math.max(0, parseInt(params.get('lat'), 10) || 0);
  const K = 'jajbmock:';
  const get = (k) => { try { return JSON.parse(localStorage.getItem(K + k)); } catch { return null; } };
  const put = (k, v) => localStorage.setItem(K + k, JSON.stringify(v));
  const now = () => new Date().toISOString();
  const calls = {};
  const count = (k) => { calls[k] = (calls[k] || 0) + 1; };
  // listeners: {path, read, cb, last, live}. A change re-reads each one and calls it only when its
  // data changed (Firestore fires a listener only for a real change).
  const listeners = new Set();
  const deliver = (L) => {
    if (!L.live) return;
    let v, s;
    try { v = L.read(); s = JSON.stringify(v); } catch (e) { console.error(e); return; }
    if (L.got && s === L.last) return;
    L.got = true; L.last = s;
    try { L.cb(v); } catch (e) { console.error(e); }
  };
  const fire = () => listeners.forEach((L) => setTimeout(() => deliver(L), LAT / 2));
  window.addEventListener('storage', (e) => { if (e.key && e.key.startsWith(K)) fire(); });
  function listen(path, read, cb) {
    count('listen');
    const shared = [...listeners].some((x) => x.path === path && x.got);
    const L = { path, read, cb, live: true, got: false, last: null };
    listeners.add(L);
    setTimeout(() => deliver(L), shared ? 0 : LAT);
    return () => { L.live = false; listeners.delete(L); };
  }
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  // an offer's audience as jajb.js offerAudience keeps it: tiers + maxWeekHours, + maxAfterHours / maxDays when set
  const aud = (a) => {
    a = a || {};
    const n = (v) => (v == null || v === '' ? null : Math.max(0, Math.min(168, Number(v) || 0)));
    const out = { tiers: (Array.isArray(a.tiers) ? a.tiers : []).map(String).filter(Boolean).slice(0, 10), maxWeekHours: n(a.maxWeekHours) };
    if (n(a.maxAfterHours) != null) out.maxAfterHours = n(a.maxAfterHours);
    if (a.maxDays != null && a.maxDays !== '') out.maxDays = Math.max(0, Math.min(6, Math.floor(Number(a.maxDays) || 0)));
    return out;
  };
  let beforeNextSave = null, failNext = null;
  // the Hub's saved drafts: jajb.js's conflict error, and keeping a replaced draft as an earlier attempt
  const draftConflict = (cur) => {
    const by = cur ? cur.meta.by : '';
    const e = new Error(cur ? (by || 'Someone') + ' saved a newer draft of this week.' : "This week's draft was deleted.");
    e.code = 'conflict'; e.by = by;
    return e;
  };
  const keepAttempt = (week, cur, why) => {
    const list = get('draftversions/' + week) || [];
    const id = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    list.push({ meta: { ...cur.meta, id, savedBy: name, savedAt: now(), why }, wizard: cur.wizard, engine: cur.engine });
    put('draftversions/' + week, list);
  };

  function weeks() { return get('weeks') || {}; }
  function writeWeek(week, w, by) {
    const all = weeks();
    const old = all[week] ? all[week].meta : null;
    const rev = old ? old.rev : 0;
    const next = rev + 1;
    const fresh = !old || w.publish;
    if (w.engine.length >= 900000 || w.summary.length >= 900000) throw new Error('too big for Firestore');
    all[week] = {
      meta: { week, label: w.label, num: parseInt(w.num, 10) || 0, rev: next, stats: w.stats || {},
        by, at: now(), publishedBy: fresh ? by : old.publishedBy, publishedAt: fresh ? now() : old.publishedAt },
      summary: w.summary, engine: w.engine,
    };
    put('weeks', all);
    const log = get('log/' + week) || [];
    for (const l of (w.log || [])) log.push({ text: l.text, kind: l.kind, by, at: now(), rev: next });
    put('log/' + week, log);
    fire();
    return next;
  }
  // timeoff_review_apply, simplified (TEST ONLY): an approved review onto the schedule, applyResult on the review
  let failApply = null;
  function applyReview(id) {
    const all = get('reviews') || {}, r = all[id];
    if (!r || r.status !== 'approved') return;
    let res;
    if (failApply) { res = { ok: false, how: 'live', text: failApply }; failApply = null; }
    else {
      const w = weeks()[r.week];
      if (!w) {
        const t = get('timeoff/' + r.week) || {};
        if (!t[r.day + '|' + r.name]) t[r.day + '|' + r.name] = { name: r.name, day: r.day, by: 'Driver app', at: now(),
          note: ('Day-off review approved by ' + r.decidedBy + (r.note ? ' - ' + r.note : '')).slice(0, 300) };
        put('timeoff/' + r.week, t);
        res = { ok: true, how: 'timeoff', text: 'Saved as a day off (not published yet).' };
      } else {
        const sm = JSON.parse(w.summary), d = (sm.days || []).find((x) => x.date === r.day);
        const drv = (sm.drivers || []).find((x) => x.name.toLowerCase() === String(r.name).toLowerCase());
        if (!d || !drv) res = { ok: false, how: 'live', text: "The driver isn't on that week's Live schedule." };
        else if (['', 'Unavailable', 'Day off', 'Called out', 'No-show'].includes(drv.cells[d.day] || '')) res = { ok: true, how: 'already', text: 'Already off.' };
        else {
          drv.cells[d.day] = 'Day off';
          const all2 = weeks(); all2[r.week].summary = JSON.stringify(sm); all2[r.week].meta.rev += 1; put('weeks', all2);
          res = { ok: true, how: 'live', text: 'Marked Day off on the Live schedule.' };
        }
      }
    }
    Object.assign(r, { appliedAt: Date.now(), applyResult: res });
    put('reviews', all); fire();
  }

  // a doc path as the generic watch() reads it
  function readPath(path) {
    const p = path.split('/');
    if (p[0] === 'actual_hours') return get('actual/' + p[1]);
    if (p[0] === 'schedule_weeks') {
      const w = weeks()[p[1]];
      if (!w) return null;
      if (p.length === 2) return w.meta;
      if (p[2] === 'data' && p[3] === 'summary') return { json: w.summary, rev: w.meta.rev };
      if (p[2] === 'data' && p[3] === 'engine') return { json: w.engine, rev: w.meta.rev };
    }
    return get(path);
  }

  // ?demo=1 (2026-10-08): a made-up week (this week, no engine - the grid still shows) and Route
  // Tracker docs with `routes` / `open`, to see the "has a route" stripes without publishing a week.
  const iso = (d) => d.toISOString().slice(0, 10);
  const sunday = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - d.getDay()); return d; })();
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dateOf = (base, i) => { const d = new Date(base); d.setDate(d.getDate() + i); return iso(d); };
  if (params.get('demo') === '1' && !weeks()[iso(sunday)]) {
    const wk = iso(sunday), cells = (a) => Object.fromEntries(DAYS.map((d, i) => [d, a[i] || '']));
    const drivers = [
      ['Ana Road', ['10:25 AM', '10:25 AM', '', '10:45 AM', '10:25 AM', '11:05 AM', '']],
      ['Ben Backup', ['', '10:25 AM Backup', '10:25 AM Backup', '', '10:45 AM Backup', '10:45 AM', '']],
      ['Cara Trainer', ['', '10:45 AM TRAIN helper (w/ Dan Trainee)', '10:45 AM', 'Unavailable', '10:45 AM TRAIN helper (w/ Dan Trainee)', '', '']],
      ['Dan Trainee', ['', '10:45 AM TRAIN drives (w/ Cara Trainer)', '', '', '10:45 AM TRAIN drives (w/ Cara Trainer)', '10:45 AM', '']],
      ['Eve Extra', ['', '', 'Unavailable', '', '', '11:25 AM', '11:25 AM']],
      ['Finn Callout', ['10:45 AM', 'Called out', '10:45 AM', '11:05 AM', '', '', '']],
      // the "Route Tracker and the schedule don't match" card + backup overlay (2026-10-08)
      ['Kathy Deaton', ['', 'Unavailable', '', '', '', '', '']],
      ['Gus Fewer', ['', '10:45 AM', '', '', '', '', '']],
      ['Hal Dispatch', ['', 'Dispatch', '', '', '', '', '']],
      ['Ivy Blank', ['', '', '', '', '', '', '']],
    ].map(([n, c]) => ({ name: n, cls: 'free', hours: 30, cells: cells(c), worked_dates: [] }));
    const summary = { limits: { max_7day_hours: 60 }, marks: [], infeasible: [], errors: [], overridden: [],
      days: DAYS.map((d, i) => ({ day: d, date: dateOf(sunday, i), open: true, routes: 4, routes_filled: 4, backup: 1, backup_filled: 1 })),
      drivers };
    const all = weeks();
    all[wk] = { meta: { week: wk, label: 'Demo week', num: 41, rev: 1, stats: {}, by: 'demo', at: now(), publishedBy: 'demo', publishedAt: now() },
      summary: JSON.stringify(summary), engine: '' };
    put('weeks', all);
    // Route Tracker: route days up to today (codes known or not), an open day today, a route nobody scheduled
    const d = (i) => dateOf(sunday, i), t = new Date().getDay();
    const doc = { drivers: {
      a: { name: 'Ana Road', keys: ['ana|road'], days: { [d(0)]: 10, [d(1)]: 9.5 }, routes: { [d(0)]: 'CX12', [d(1)]: 'CX14', [d(3)]: '' }, open: t >= 4 ? [d(4)] : [] },
      b: { name: 'Ben Backup', keys: ['ben|backup'], days: { [d(1)]: 2, [d(2)]: 9 }, routes: { [d(2)]: 'CX20' }, bk: { [d(1)]: 2 }, start: { [d(2)]: '10:25' } },
      c: { name: 'Cara Trainer', keys: ['cara|trainer'], days: { [d(1)]: 10 }, routes: { [d(1)]: 'CX31' } },
      e: { name: 'Eve Extra', keys: ['eve|extra'], days: { [d(1)]: 10, [d(2)]: 9 }, routes: { [d(1)]: 'CX44', [d(2)]: '' } },
      // backups (bk) + route clock-in (start), and each mismatch case on Monday (2026-10-08)
      dt: { name: 'Dan Trainee', keys: ['dan|trainee'], days: { [d(1)]: 2 }, bk: { [d(1)]: 2 } },
      k: { name: 'Kathy Deaton', keys: ['kathy|deaton'], days: { [d(1)]: 2 }, bk: { [d(1)]: 2 } },
      g: { name: 'Gus Fewer', keys: ['gus|fewer'], days: { [d(1)]: 2 }, bk: { [d(1)]: 2 } },
      h: { name: 'Hal Dispatch', keys: ['hal|dispatch'], days: { [d(1)]: 10 }, routes: { [d(1)]: 'CX60' }, start: { [d(1)]: '10:45' } },
      i: { name: 'Ivy Blank', keys: ['ivy|blank'], days: { [d(1)]: 2 }, bk: { [d(1)]: 2 } },
      n: { name: 'Nora Notlisted', keys: ['nora|notlisted'], days: { [d(1)]: 10 }, routes: { [d(1)]: 'CX70' }, start: { [d(1)]: '11:05' } },
      f: { name: 'Finn Callout', keys: ['finn|callout'], days: { [d(0)]: 10, [d(1)]: 10 }, routes: { [d(0)]: '', [d(1)]: 'CX50', [d(5)]: 'CX99' } },
    } };
    put('actual/' + wk, doc);
  }

  window.JAJB = {
    ready: Promise.resolve(),
    user: () => ({ email: 'test@example.com' }),
    me: () => ({ name, active: true, apps: { schedule: true, compass: params.get('nocompass') !== '1' } }),
    waitMe: () => Promise.resolve(),
    has: (a) => !(a === 'drivers' && params.get('nodrivers') === '1'),
    signOut: async () => {},
    scheduleGet: async (n) => get('schedule/' + n),
    schedulePut: async (n, f) => put('schedule/' + n, { ...f, by: name, at: now() }),
    scheduleTraining: async () => Object.entries(get('training') || {}).map(([week, v]) => ({ week, ...v })),
    saveScheduleTraining: async (week, label, pairs) => {
      const t = get('training') || {}; t[week] = { label, pairs }; put('training', t);
    },

    // the Driver Dashboard's data (boards/drivers); ?nodrivers=1 = a login without that app.
    // The last two drivers are moved to `leaving`, like the cloud does for roster leavers.
    driverBoardData: async () => {
      if (params.get('nodrivers') === '1') throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      const r = await fetch('/__board.json');
      if (!r.ok) return null;
      const db = await r.json();
      db.leaving = db.drivers.splice(-2);
      return { db, updated: now(), asof: db.asof };
    },
    scheduleWeeks: async (n) => {
      count('scheduleWeeks');
      await delay(LAT);
      return Object.values(weeks()).map((w) => w.meta)
        .sort((a, b) => (a.week < b.week ? 1 : -1)).slice(0, n || 60);
    },
    scheduleWeekData: async (week) => {
      count('scheduleWeekData');
      await delay(LAT || 80);
      const w = weeks()[week];
      return w ? { meta: w.meta, summary: w.summary, engine: w.engine } : null;
    },
    watchScheduleWeek: (week, cb) => listen('schedule_weeks/' + week, () => { const w = weeks()[week]; return w ? w.meta : null; }, cb),
    watchScheduleLog: (week, cb) => listen('log/' + week, () => ((get('log/' + week)) || []).slice().reverse(), cb),
    addScheduleLog: async (week, lines) => {
      count('addScheduleLog');
      await delay(LAT || 50);
      const w = weeks()[week];
      if (!w) throw new Error('That week isn\'t published.');
      const log = get('log/' + week) || [];
      for (const l of lines) log.push({ text: l.text, kind: l.kind, by: name, at: now(), rev: w.meta.rev });
      put('log/' + week, log); fire();
    },
    saveScheduleWeek: async (week, w) => {
      count('saveScheduleWeek');
      await delay(LAT ? LAT * 2 : 150);
      if (beforeNextSave) { const f = beforeNextSave; beforeNextSave = null; await f(); }
      if (failNext) { const k = failNext; failNext = null; throw new Error(k === 'offline' ? 'Failed to get document because the client is offline.' : String(k)); }
      if (params.get('offline') === '1') throw new Error('Failed to get document because the client is offline.');
      const old = weeks()[week] ? weeks()[week].meta : null;
      const rev = old ? old.rev : 0;
      if (w.expectRev != null && rev !== w.expectRev) {
        const e = new Error((old && old.by ? old.by : 'Someone') + ' changed this week a moment ago.');
        e.code = 'conflict'; e.by = old && old.by;
        throw e;
      }
      return writeWeek(week, w, name);
    },
    // 🧭 Compass's chat (2026-11-28): a fake hub_agent for the shared agent chat — a stream with one answer and an
    // open-draft card; ask echoes; everything else answers empty. localStorage 'jajbmock:compass' keeps the turns.
    isOwner: () => params.get('owner') === '1',
    agentCall: async (agent, op, data) => {
      await delay(LAT || 120);
      const NL = String.fromCharCode(10);
      const st = get('compass') || { turns: [{ role: 'assistant', text: 'Week 49 is built and waiting on the **Build page** — open it, review, and press Publish.' + NL + '- Routes: 268 of 272' + NL + '- Thu: 4 short', at: now(), verdict: 'needs_ok', cards: ['c1'], quick_replies: ['Fix Thursday by hand', 'Rebuild on 6-day rules'] }],
        cards: [{ id: 'c1', action: 'open-draft', label: 'Open Week 49 on the Build page', status: 'open', payload: { week: '2026-11-29' }, why: 'Review and publish', kind: 'action' }] };
      const th = { id: 't1', title: 'Week 49', updated: now(), turns: st.turns, cards: st.cards };
      if (op === 'stream') return { threads: [th], older: 0 };
      if (op === 'thread') return th;
      if (op === 'threads') return { threads: [{ id: 't1', title: 'Week 49', updated: now(), unread: false }] };
      if (op === 'cards') return { cards: st.cards };
      if (op === 'card') { const c = st.cards.find((x) => x.id === data.id); if (c) c.status = data.status; put('compass', st); return { ok: true }; }
      if (op === 'ask') {
        st.turns.push({ role: 'user', text: data.text, at: now() }, { role: 'assistant', text: 'Got it: ' + data.text, at: now(), verdict: 'done' });
        put('compass', st); return { thread: 't1', reply: 'Got it', verdict: 'done', cards: [] };
      }
      if (op === 'tour_get') return { tour: null };
      if (op === 'push_status') return { on: false };
      if (op === 'batch') return {};
      return {};
    },
    uploadApp: async (agent, blob, name) => `uploads/test/app/${agent}/${name}`,
    appFileUrl: async () => '',
    appPushState: async () => ({ state: 'off' }),
    appPushOn: async () => {}, appPushOff: async () => {},
    addIdea: async () => {},
    // saved drafts (schedule_drafts, 2026-11-28): localStorage 'jajbmock:drafts' {week: {meta, wizard, engine}}.
    // __mock.putDraft(week, {...}) plays the Compass agent saving one.
    // Earlier attempts (2026-12-11, #2861): localStorage 'jajbmock:draftversions/{week}' [{meta (+ id, savedBy, savedAt,
    // why), wizard, engine}] — a save with build: true and a restore keep the draft they replace, like jajb.js.
    scheduleDrafts: async (n) => { const all = Object.values(get('drafts') || {}).map((d) => d.meta).sort((a, b) => (a.week < b.week ? 1 : -1));
      return n ? all.slice(0, n) : all; },
    watchScheduleDraft: (week, cb) => listen('drafts/' + week, () => { const d = (get('drafts') || {})[week]; return d ? d.meta : null; }, cb),
    scheduleDraftData: async (week) => { await delay(LAT || 40); return (get('drafts') || {})[week] || null; },
    saveScheduleDraft: async (week, d) => {
      count('saveScheduleDraft');
      if (d.build) count('saveScheduleDraft:build');
      await delay(LAT || 60);
      const all = get('drafts') || {};
      const rev = all[week] ? all[week].meta.rev : 0;
      if (d.expectRev != null && rev !== d.expectRev) throw draftConflict(all[week]);
      if (d.build && all[week]) keepAttempt(week, all[week], 'build');
      all[week] = { meta: { week, label: d.label || '', num: parseInt(d.num, 10) || 0, rev: rev + 1, by: name, at: now(),
        source: 'page', summary: d.summary || {}, note: d.note || '' }, wizard: d.wizard, engine: d.engine };
      put('drafts', all); fire();
      return rev + 1;
    },
    scheduleDraftVersions: async (week, n) => { await delay(LAT || 40);
      return (get('draftversions/' + week) || []).map((v) => v.meta).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, n || 50); },
    scheduleDraftVersion: async (week, id) => { await delay(LAT || 40);
      const v = (get('draftversions/' + week) || []).find((x) => x.meta.id === id);
      return v ? { meta: v.meta, wizard: v.wizard, engine: v.engine } : null; },
    restoreScheduleDraftVersion: async (week, id, o) => {
      count('restoreScheduleDraftVersion');
      o = o || {};
      await delay(LAT || 60);
      const all = get('drafts') || {}, cur = all[week];
      if (!cur || (o.expectRev != null && cur.meta.rev !== o.expectRev)) throw draftConflict(cur);
      const v = (get('draftversions/' + week) || []).find((x) => x.meta.id === id);
      if (!v) throw new Error("That earlier attempt isn't there any more.");
      keepAttempt(week, cur, 'restore');
      const a = v.meta, next = cur.meta.rev + 1;
      all[week] = { meta: { week, label: a.label || '', num: a.num || 0, rev: next, by: name, at: now(), source: 'page',
        summary: a.summary || {}, note: o.note != null ? o.note : a.note || '' }, wizard: v.wizard, engine: v.engine };
      put('drafts', all); fire();
      return next;
    },
    deleteScheduleDraft: async (week) => { const all = get('drafts') || {}; delete all[week]; put('drafts', all);
      localStorage.removeItem(K + 'draftversions/' + week); fire(); },
    // Route Tracker's clock-outs: actual_hours/{week} from localStorage 'jajbmock:actual/{week}';
    // schedule_weeks/{week}[/data/summary|engine] like Firestore ({json, rev} for the data docs)
    watch: (path, cb) => listen(path, () => readPath(path), cb),
    watchScheduleNotes: (week, cb) => listen('notes/' + week, () => get('notes/' + week) || {}, cb),
    saveScheduleNote: async (week, nm, day, text) => {
      await delay(LAT);
      const all = get('notes/' + week) || {}, k = day + '|' + nm, t = String(text || '').trim();
      if (t) all[k] = { name: nm, day, text: t, by: name, at: now() }; else delete all[k];
      put('notes/' + week, all); fire();
    },
    watchScheduleConfirms: (week, cb) => listen('confirm/' + week, () => get('confirm/' + week) || {}, cb),
    saveScheduleConfirm: async (week, nm, day, answer, excused) => {
      await delay(LAT);
      const all = get('confirm/' + week) || {}, k = day + '|' + nm;
      if (answer) all[k] = { name: nm, day, answer, by: name, at: now(), ...(answer === 'callout' && excused ? { excused: true } : {}) }; else delete all[k];
      put('confirm/' + week, all); fire();
    },
    // requested days off for weeks not built yet (2026-10-09): schedule_timeoff/{week}/days
    watchScheduleTimeoff: (week, cb) => listen('timeoff/' + week, () => get('timeoff/' + week) || {}, cb),
    saveScheduleTimeoff: async (week, nm, day, note) => {
      await delay(LAT);
      const all = get('timeoff/' + week) || {};
      all[day + '|' + nm] = { name: nm, day, note: String(note || '').trim().slice(0, 300), by: name, at: now() };
      put('timeoff/' + week, all); fire();
    },
    deleteScheduleTimeoff: async (week, nm, day) => {
      await delay(LAT);
      const all = get('timeoff/' + week) || {};
      delete all[day + '|' + nm];
      put('timeoff/' + week, all); fire();
    },
    // locked days (2026-11-20): schedule_locks/{week}/days in 'locks/{week}' — the fields api.js documents. Refused
    // once the week is published, as the hub's rules should.
    watchScheduleLocks: (week, cb) => listen('locks/' + week, () => get('locks/' + week) || {}, cb),
    saveScheduleLock: async (week, l) => {
      await delay(LAT);
      if (weeks()[week]) throw new Error('Missing or insufficient permissions.');
      const all = get('locks/' + week) || {};
      const k = String(l.date) + '|' + String(l.driverKey);
      all[k] = { driverKey: String(l.driverKey).slice(0, 120), date: String(l.date).slice(0, 10),
        note: String(l.note || '').trim().slice(0, 300), training: !!l.training, trainer: l.training ? String(l.trainer || '').slice(0, 120) : '',
        shift: ['meeting', 'dispatch'].includes(l.shift) ? l.shift : 'route', time: String(l.time || ''), label: String(l.label || '').slice(0, 60),
        by: name, at: now() };
      put('locks/' + week, all); fire();
    },
    deleteScheduleLock: async (week, driverKey, date) => {
      await delay(LAT);
      if (weeks()[week]) throw new Error('Missing or insufficient permissions.');
      const all = get('locks/' + week) || {};
      delete all[date + '|' + driverKey];
      put('locks/' + week, all); fire();
    },
    // day-off reviews (Driver App SPEC-v4, 2026-10-19): timeoff_reviews/{TID_day} in 'reviews' (times as ms, like
    // jajb.js). __mock.putReview seeds one (the Driver App's server makes them for real); an answer here plays the
    // hub's timeoff_review_apply too: an approved day goes in schedule_timeoff (week not published) or as a
    // "Day off" cell on the published week (+ applyResult); __mock.failApplyNext(text) makes the next one fail.
    watchTimeoffReviews: (fromISO, toISO, cb) => listen('reviews', () => Object.values(get('reviews') || {})
      .filter((r) => (!fromISO || r.day >= fromISO) && (!toISO || r.day <= toISO))
      .sort((a, b) => String(a.day).localeCompare(String(b.day)) || a.at - b.at), cb),
    decideTimeoffReview: async (id, decision, why) => {
      await delay(LAT);
      if (decision !== 'approved' && decision !== 'denied') throw new Error('decision must be approved or denied');
      const all = get('reviews') || {}, r = all[id];
      if (!r || r.status !== 'pending') throw new Error('Missing or insufficient permissions.');
      Object.assign(r, { status: decision, decidedBy: name, decidedAt: Date.now(),
        why: decision === 'denied' ? String(why || '').replace(/\s+/g, ' ').trim().slice(0, 200) : '' });
      put('reviews', all); fire();
      if (decision === 'approved') setTimeout(() => applyReview(id), 400);
    },
    // blocked days ("blackout", 2026-10-19): schedule_blocked_days/{day} in 'blocked' — same fields as jajb.js
    watchBlockedDays: (fromISO, toISO, cb) => listen('blocked', () => Object.fromEntries(Object.entries(get('blocked') || {})
      .filter(([d]) => (!fromISO || d >= fromISO) && (!toISO || d <= toISO))), cb),
    blockDay: async (day, reason) => {
      await delay(LAT);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) throw new Error('day must be YYYY-MM-DD');
      const t = new Date(day + 'T12:00:00'); t.setDate(t.getDate() - t.getDay());
      const all = get('blocked') || {};
      all[day] = { day, week: iso(t), reason: String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 120), by: name, at: Date.now() };
      put('blocked', all); fire();
    },
    unblockDay: async (day) => {
      await delay(LAT);
      const all = get('blocked') || {};
      delete all[day];
      put('blocked', all); fire();
    },
    // VET / VTO offers (Driver App SPEC-v2 §6, 2026-10-12): schedule_offers/{id} in 'offers', takes in
    // 'offertakes/{id}' — same fields and checks as jajb.js (timestamps as ms). Drivers' takes come from
    // __mock.takeOffer below (the Driver App's server makes them for real).
    watchScheduleOffers: (week, cb) => listen('offers', () => {
      const from = new Date(); from.setDate(from.getDate() - 14);
      return Object.values(get('offers') || {})
        .filter((o) => (week ? o.week === String(week) : o.date >= iso(from)))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.at - b.at);
    }, cb),
    watchOfferTakes: (id, cb) => listen('offertakes/' + id, () => Object.values(get('offertakes/' + id) || {})
      .sort((a, b) => a.at - b.at), cb),
    // (jajb.js offerAudience) tiers + maxWeekHours, + maxAfterHours / maxDays only when set
    saveScheduleOffer: async (f) => {
      await delay(LAT);
      f = f || {};
      if (f.kind !== 'vet' && f.kind !== 'vto') throw new Error('kind must be vet or vto');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.date || ''))) throw new Error('date must be YYYY-MM-DD');
      const slots = Number(f.slots);
      if (!Number.isInteger(slots) || slots < 1 || slots > 50) throw new Error('spots must be 1 to 50');
      const t = new Date(f.date + 'T12:00:00'), sun = new Date(t); sun.setDate(t.getDate() - t.getDay());
      const tiers = (x) => (Array.isArray(x) ? x : []).map(String).filter(Boolean).slice(0, 10);
      const hrs = (h, d) => (h == null || h === '' ? d : Math.max(0, Math.min(168, Number(h) || 0)));
      const a = f.audience || {}, mode = f.mode === 'window' ? 'window' : 'fcfs', at = Date.now();
      const id = 'of' + at.toString(36) + Math.random().toString(36).slice(2, 6);
      const o = { id, v: 1, kind: f.kind, week: iso(sun), date: f.date, day: DAYS[t.getDay()], wave: String(f.wave || ''),
        slots, status: 'open', taken: 0, audience: aud(a),
        mode, note: String(f.note || '').trim().slice(0, 300), by: name, at, decideAt: 0, closedAt: 0 };
      if (f.kind === 'vet') o.role = f.role === 'backup' ? 'backup' : 'road';
      if (mode === 'window') {
        const p = f.priority || {};
        o.windowHours = hrs(f.windowHours, 24);
        o.decideAt = at + o.windowHours * 3600000;
        o.priority = { tiers: tiers(p.tiers), maxWeekHours: hrs(p.maxWeekHours, 40) };
      }
      const all = get('offers') || {}; all[id] = o; put('offers', all); fire();
      return id;
    },
    closeScheduleOffer: async (id) => {
      await delay(LAT);
      const all = get('offers') || {};
      if (!all[id]) throw new Error('No such offer.');
      Object.assign(all[id], { status: 'closed', closedBy: name, closedAt: Date.now() });
      put('offers', all); fire();
    },
    // edit / delete / recipient preview (2026-10-20); audience as jajb.js offerAudience (VET filters 2026-10-23) — same checks as jajb.js + firestore.rules
    editScheduleOffer: async (id, f) => {
      await delay(LAT);
      f = f || {};
      const all = get('offers') || {}, o = all[id];
      const fail = (code, m) => Object.assign(new Error(m), { code });
      if (!o) throw fail('offer/gone', 'That offer is gone.');
      if (o.status === 'closed') throw fail('offer/closed', 'That offer was cancelled.');
      const slots = Number(f.slots);
      if (!Number.isInteger(slots) || slots < 1 || slots > 50) throw new Error('spots must be 1 to 50');
      if (slots < (o.taken || 0)) throw fail('offer/below-taken', `Spots can't be below the ${o.taken} already taken.`);
      const tiers = (x) => (Array.isArray(x) ? x : []).map(String).filter(Boolean).slice(0, 10);
      const a = f.audience || {};
      Object.assign(o, { slots, audience: aud(a),
        note: String(f.note || '').trim().slice(0, 300), status: slots > (o.taken || 0) ? 'open' : 'filled', editedBy: name, editedAt: Date.now() });
      put('offers', all); fire();
    },
    deleteScheduleOffer: async (id) => {
      await delay(LAT);
      const all = get('offers') || {}, o = all[id];
      if (!o || o.status !== 'closed' || (o.taken || 0) > 0) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      delete all[id]; put('offers', all); fire();
    },
    // ?preview=err makes it fail; otherwise made-up counts from the audience
    offerPreview: async (f) => {
      await delay(LAT + 300);
      if (/[?&]preview=err/.test(location.search)) throw new Error('internal');
      const a = (f && f.audience) || {};
      const eligible = Math.max(0, 22 - 4 * (a.tiers || []).length - (a.maxWeekHours != null ? 5 : 0) - (f.kind === 'vto' ? 6 : 0)
        - (a.maxAfterHours != null ? 6 : 0) - (a.maxDays != null ? 3 : 0));
      const drivers = Array.from({ length: eligible }, (_, i) => ({ tid: 'T' + i, name: `Test Driver ${String(i + 1).padStart(2, '0')}`,
        days: i % 4, hours: (i % 4) * 10, app: i < 4, push: i < 1 }));
      return { eligible, withApp: Math.min(eligible, 4), withPush: Math.min(eligible, 1), reasons: {}, drivers };
    },
    decideCounter: async (id, tid, yes) => {
      await delay(LAT);
      const tk = get('offertakes/' + id) || {};
      if (!tk[tid] || tk[tid].status !== 'pending') throw new Error('That request was already answered.');
      Object.assign(tk[tid], { status: yes ? 'approved' : 'declined', decidedBy: name });
      put('offertakes/' + id, tk); fire();
      return { ok: true };
    },
    // Drivers' trades (Driver App SPEC-v3, 2026-10-15): driver_trades/{id} in 'trades', props in
    // 'tradeprops/{id}' (times as ms, like jajb.js). Read only; __mock.putTrade / putTradeProp play the
    // Driver App's server and the hub.
    watchDriverTrades: (week, cb) => listen('trades', () => {
      const from = new Date(); from.setDate(from.getDate() - 14);
      return Object.values(get('trades') || {})
        .filter((t) => (week ? t.week === String(week) || (t.deal && t.deal.week === String(week)) : t.date >= iso(from)))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.at - b.at);
    }, cb),
    watchTradeProps: (id, cb) => listen('tradeprops/' + id, () => Object.values(get('tradeprops/' + id) || {})
      .sort((a, b) => a.at - b.at), cb),
    // Amazon's roster of a day (roster_cortex/{day}, 2026-12-08): localStorage 'jajbmock:cortex/{day}' = [{driver, time,
    // route, tid}] (one Standard Parcel service); nothing set = the day isn't read. No pushes on record. The comparison
    // answers "nothing differs" (the Hub's real one is in jajb.js).
    watchCortexCheck: (day, cb) => listen('cortex/' + day, () => {
      const rows = get('cortex/' + day);
      return { cortex: rows ? { services: [{ name: 'Standard Parcel', kind: 'sp', rows }] } : null, swaps: [], byhand: [] };
    }, cb),
    watchAssignerWork: (day, cb) => listen('assigner/' + day, () => get('assigner/' + day), cb),
    cortexMismatches: (board, check) => ({ checked: !!(check && check.cortex), readAt: 0, changedAt: 0, items: [] }),
    deleteScheduleWeek: async (week) => {
      const all = weeks(); delete all[week]; put('weeks', all);
      localStorage.removeItem(K + 'log/' + week);
      fire();
    },

    // test hooks (not in jajb.js)
    __mock: {
      LAT, calls,
      // another dispatcher's save of the week: w = {summary, engine, label, num, stats, log}
      remoteSave: (week, w, by = 'Maria (test)') => writeWeek(week, w, by),
      // runs inside our next save, before its rev check (e.g. a remoteSave = a real conflict)
      beforeNextSave: (f) => { beforeNextSave = f; },
      // our next save throws: 'offline' or any message
      failNext: (k) => { failNext = k || 'offline'; },
      set: (k, v) => { put(k, v); fire(); },
      // a driver takes an offer (what the Driver App's drv_offer does, simplified): t = {tid, name, status
      // ('approved' | 'waiting' | 'pending' | 'applied' | 'refused' | 'declined'), counter, role, why}.
      // A non-counter approved / applied take uses a slot; the offer is filled when they're all used.
      takeOffer: (id, t) => {
        const all = get('offers') || {}, o = all[id];
        if (!o) throw new Error('No such offer.');
        const tk = get('offertakes/' + id) || {};
        const tt = { tid: t.tid, name: t.name || t.tid, at: Date.now(), role: t.role || o.role || '',
          counter: !!t.counter, status: t.status || 'approved', ...(t.why ? { why: t.why } : {}) };
        tk[t.tid] = tt;
        put('offertakes/' + id, tk);
        if (!tt.counter && (tt.status === 'approved' || tt.status === 'applied')) {
          o.taken = (o.taken || 0) + 1;
          if (o.taken >= o.slots && o.status === 'open') o.status = 'filled';
          put('offers', all);
        }
        fire();
      },
      // a trade as the Driver App's server / the hub writes it: t = {id, giver: {tid, name}, week, date, day,
      // role, wave, swapDays, status, deal?, at, deadline, agreedAt?, appliedAt?, refusedAt?, why?, ...}
      // (missing at = now); a later call with the same id merges into it
      putTrade: (t) => {
        const all = get('trades') || {};
        all[t.id] = { v: 1, swapDays: [], status: 'open', at: Date.now(), ...(all[t.id] || {}), ...t };
        put('trades', all); fire();
      },
      // a trade offer to the giver: p = {tid, name, date, role, wave, status, at?}
      putTradeProp: (id, p) => {
        const all = get('tradeprops/' + id) || {};
        all[p.tid] = { at: Date.now(), status: 'pending', ...p };
        put('tradeprops/' + id, all); fire();
      },
      // a day-off review as the Driver App's server writes it: r = {tid, name, day, note, refused, status, at?, ...}
      putReview: (r) => {
        const all = get('reviews') || {}, id = r.id || `${r.tid}_${r.day}`;
        const t = new Date(r.day + 'T12:00:00'), sun = new Date(t); sun.setDate(t.getDate() - t.getDay());
        all[id] = { v: 1, week: iso(sun), note: '', refused: 'full', status: 'pending', at: Date.now(), ...r, id };
        put('reviews', all); fire();
        return id;
      },
      failApplyNext: (text) => { failApply = text || 'The Live schedule said no.'; },
      get,
      putDraft: (week, d) => { const all = get('drafts') || {}; all[week] = d; put('drafts', all); fire(); },
      // an earlier attempt as jajb.js keeps it: v = {meta {id, rev, by, at, source, summary, note, savedBy, savedAt, why}, wizard, engine}
      putDraftVersion: (week, v) => { const list = get('draftversions/' + week) || []; list.push(v); put('draftversions/' + week, list); fire(); },
      reset: () => { Object.keys(localStorage).filter((k) => k.startsWith(K)).forEach((k) => localStorage.removeItem(k)); },
    },
  };
}());
