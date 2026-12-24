# JAJB Weekly Schedule Builder

> **Moving to Firebase (2026-10-03):** the same `public/` folder is also served at
> **https://jajb-ops.web.app/schedule/** — copied in by `JAJB-Hub/firebase/build_site.py`, with the
> shared JAJB sign-in (`apps.schedule` on the login). There `app/api.js` stores settings in
> Firestore `schedule/{standing,aliases,prefs}` and each week's training pairs in
> `schedule_training/{weekStart}` instead of Netlify Blobs. Paths in `public/` are relative so it
> runs at `/` (Netlify) and `/schedule/` (Firebase). Move the data once with **Settings → Download
> all settings** (Netlify) → **Load a settings file** (Firebase). Screenshot parsing is Netlify-only
> for now. Netlify keeps running until it is retired.

> **Saved drafts in the Hub + the cloud builder + 🧭 Compass (2026-11-28, Firebase only):** every build and hand edit is
> also saved to Firestore `schedule_drafts/{weekStart}` (+ `data/wizard`, `data/engine`; `lib/hub-draft.js`,
> `hub-draft-ui.js`), so an unpublished week opens on any device; a bar says when the Hub has a newer draft of the
> week than this browser (**Open it** / **Keep mine**). The wizard's inputs now come from ONE place,
> `lib/week-inputs.js` (Step 1's Live-board files, Step 2's tiers, Step 4's settings + days off + locks, the Build
> step's engine files, the training record) and the blank wizard from `lib/wizard-state.js`, so the Hub's cloud
> builder (`JAJB-Hub/firebase/schedule-functions`: this folder's own code + Pyodide engine in Node, synced at deploy)
> builds a week exactly as this page would — `headless/build-week.js` runs the 5 steps with no screen. Proven on WK49:
> same config, identical week. **Compass**, the Hub's scheduling agent, uses it: its chat is the Hub's shared
> `/agent-chat/` panel (`app/compass.js`), it builds and fixes the week as a draft, and a person publishes. Nothing in
> the cloud can publish. Tests: the existing suites + JAJB-Hub `schedule-functions/tests/emu_jobs.test.mjs`.
> **Weeks and earlier attempts on the Build tab (2026-12-11, #2861, Firebase only):** a full build (the Build button,
> Rebuild with changes / 6-day rules) saves with `build: true` (`saveEngine({build: true})` → `saveToHub`), so the Hub keeps
> the draft it replaces in `schedule_drafts/{week}/versions`; hand edits and normal saves keep none. The Build tab's
> **week card** (`hub-draft-ui.js DraftWeeks`, pure part `lib/draft-weeks.js`): ‹ › to the week before / after with a
> draft, **Weeks with a draft** (every week, future included — `scheduleDrafts()`), and the open week's **Earlier
> attempts** (`scheduleDraftVersions`: who/when, note, routes filled/open, why it was replaced). **Look at it** opens one
> (`scheduleDraftVersion`), marked "Earlier attempt (not the current draft)" (`wizard.hubDraft.attempt`, never packed into
> the Hub doc); hand edits to it only mark it changed until **Save as the current draft**. **Use this one** asks, then
> `restoreScheduleDraftVersion(week, id, {expectRev})` (the current draft is kept as an attempt) and, for an edited one,
> a normal save on top. A rev clash changes nothing and says who saved. Leaving a build with unsaved work asks first
> (`okToLeave`). An agent tab may look but not restore. Nothing here publishes. Test: `node tests/draft_weeks_test.mjs`;
> the mock (`tests/live_mock/jajb-mock.js`) has the four functions and `__mock.putDraftVersion`.
> **Route-fix cards (2026-12-10):** Compass may propose a fix to a Route Tracker day (Hub `rt_proposals/{id}`, written
> by Fleet Dashboard `propose_route_fix`). The card (`app/compass.js` + `live/rtfix-model.js`) lists each change as
> was → will be with Compass's why; **Approve** opens `/routes/?rtfix=<id>` (Route Tracker re-reads the day and saves
> it), **Reject** = `JAJB.decideRtProposal(id, 'declined')`. The card turns done once the doc leaves pending.
> Test: `node tests/rtfix_test.mjs`.

> **Live schedule (2026-10-06, Firebase only):** a finished build is **published** to a shared
> Live board — Firestore `schedule_weeks/{weekStart}` (+ `data/summary`, `data/engine`, `log/*`).
> Everyone with the Schedule Builder works the week there: call-outs / no-shows / days off, moves,
> extra shifts, "who can work extra?", scheduled hours and days-in-a-row per driver. Every change
> is one transaction (the week's `rev` must match, so two people can't overwrite each other) and
> a line in the change log. Past weeks stay browsable and editable; Step 1 can read last week
> straight from the board (midweek changes included). The rules are the builder's own: the
> engine runs a second **slot** (`runner.use_slot('live')`) and saves/reloads its whole state
> (`export_state` / `load_state`). Test locally without Firestore: `python tests/live_mock/serve.py`
> (mock `window.JAJB` in localStorage; `?as=Name` plays a second person) and
> `python tests/live_state_test.py` for the engine.
> **Hours (2026-10-06):** hard everywhere — never over 12h on the clock in a day or 60h in any
> 7 days (last week's real hours from its Live board), never 7 days in a row. On the Live board
> only, a 6-day and overtime go through after a pop-up (`confirm_limits`). Cells use Amazon's
> own scheduling colors; trainers show as Trainer (Amazon's Helper color).

> **Roster bookmark (2026-10-09, Firebase only):** the Live board's **🧾 Roster to Amazon** link is a
> bookmark (drag it to the bookmarks bar) that loads `roster.js` into Amazon's Dispatch → *Edit route
> assignment* page and fills each route's Select DA box with that day's route drivers + trainees
> (`app/roster-send.js`, the app opened as `#roster=YYYY-MM-DD`, hands them over by postMessage to
> logistics.amazon.com only). It never presses Save. Spec: `docs/roster-bookmarklet.md`; test:
> `node tests/roster_send_test.mjs`.

> **VET / VTO offers (2026-10-12, Firebase only; Driver App SPEC-v2 §6):** a card on the Live board after
> "Who can work extra?" posts an extra shift (VET, route or backup, a wave or any) or a day off (VTO) to the
> Driver App: spots, who gets it (everyone, or tiers and/or under N hours this week) and approval (first come,
> first served, or wait N hours then pick, with tiers approved right away). **Open offers** lists this week's
> and later offers (taken / spots), who took each, the backup/route counters to answer Yes / No, and Close.
> Data: Firestore `schedule_offers/{id}` + `takes/{tid}` through `jajb.js` (`watchScheduleOffers`,
> `saveScheduleOffer`, `closeScheduleOffer`, `watchOfferTakes`, `decideCounter`); the card hides itself when
> the hub's `jajb.js` doesn't have them yet. Route counts never change. `app/live/offers.js` (+ the pure
> `offers-model.js`); test: `node tests/offers_test.mjs`; the mock has them too (`JAJB.__mock.takeOffer` plays a driver).
> **Past days (2026-11-27, card #2968):** an offer whose day is over (New York date, `todayNY`) is **expired** — status
> `expired` (the hub's hourly sweep sets it, closedBy `auto (day passed)`, never deleted), or still `open` but dated
> before today (`isExpired`). It shows a grey "expired" chip with its taken count, no Edit / Cancel / counter Yes-No,
> no phone day dot, and is never in the Requests page's open list.

> **Drivers' trades (2026-10-15, Firebase only; Driver App SPEC-v3, plan task 36):** a read-only **Trades** strip
> under the VET / VTO strip lists the shown week's shift giveaways and trades drivers make in the Driver App
> (only the picked day(s) when some are picked): kind (Offered / Giveaway / Trade / Added as Backup), who gives to
> whom, the day(s) and shift(s), status (Open until 6 PM the day before · Agreed · Applied · Refused + reason ·
> Closed · Cancelled) and time; open a row for the timeline, the giver's exchange days and the trade offers made
> to them. No buttons: the hub puts agreed deals on the board by itself. Data: Firestore `driver_trades/{id}` +
> `props/{tid}` through `jajb.js` (`watchDriverTrades`, `watchTradeProps`); hidden when the hub's `jajb.js` doesn't
> have them yet. `app/live/trades.js` (+ the pure `trades-model.js`); test: `node tests/trades_test.mjs`; the mock
> has them too (`JAJB.__mock.putTrade` / `putTradeProp`).

> **Fixing the week by hand before publishing (2026-10-23):** Step 5 (Build) after a build shows
> **Routes and backups by day** (filled / needed per wave, Fill · + Backup · + Extra driver · Counts)
> and **Edit the week**, a Live-board-style grid: click any day for give-it-away, **trade** (two
> drivers swap shifts — `runner.trade_options` / `apply_trade`), change wave, route ↔ backup, take it
> off, or add a route / backup on a free day; click a name for that driver's week; **add a driver who
> isn't on this week** (`add_driver`). Hand edits in the builder may now give a **6-day / overtime after
> the pop-up** (as on the Live board); the solver itself still never does, and 12h a day / 60h in 7
> days / 7 in a row stay locked. The engine's state is saved with the draft after every edit, so a page
> reload keeps the edits (undo history doesn't survive it). Publishing warns about anything still
> open. `app/steps/build-editor.js`; test: `python tests/build_edits_test.py`.

> **Locked days (2026-11-20, Firebase only; card #1360):** on a week not published yet (built or not), click a
> driver's day on the Live board → **🔒 Lock: working this day** (note, optional *Training day* + trainer). Stored The lock can say what they come in for (2026-11-24): **Route** (any time, or a set time = that wave when it has room), **Meeting** at a time (with an optional name, e.g. "9:00 AM Safety Meeting"), or **Dispatch** — a meeting / dispatch lock is a do-not-touch day in the build.
> on their own in Firestore `schedule_locks/{weekStart}/days/{id}` through `jajb.js` (`watchScheduleLocks`,
> `saveScheduleLock`, `deleteScheduleLock` — the contract is in `app/api.js`; hidden while the hub's `jajb.js`
> doesn't have them), so a rebuild keeps them. The build places every lock first (solver `locked_days`; a training
> pair with a `day`) and never moves it; a lock wins over the driver's unavailable day for that date only (saved
> preferences and time off untouched) and over their own max days / in a row (shown as approved). 5-in-a-row and
> 5-in-7 still hold; no free route → kept and flagged "locked, no route". Time off on that date asks first.
> Published weeks show the 🔒 read-only. `app/lib/locks.js`, `app/live/future-week.js`; tests:
> `python tests/locked_days_test.py`, `node tests/locks_test.mjs`.

> **Renamed drivers (2026-11-27, request #1714):** days off, Driver preferences, locks and day-off reviews are filed
> by NAME; when Amazon renames a driver (Cara Lea Amos → Cara Lea Wildman, same Transporter ID) the Hub's roster
> sync keeps the old name in the roster's `aliases`. `app/lib/driver-identity.js` turns any filed name (+ tid when
> the record has one) into the CURRENT name — Transporter ID, then the exact current name, then an old name only
> one driver had — at read time only (nothing stored is rewritten; Remove / a note still go to the record as filed,
> `filedAs`). Used by the build (extra_unavailable, limits, locks), the Live board's future weeks and locks, the
> Requests page (before the "drivers who left" filter) and live availability. It reads `dispatch/lists.driverInfo`
> `{name: {tid, aliases}}` — `aliases` comes from the Hub's dispatch_lists.py; without it only Transporter IDs match.
> A read-only "Filed under an old name: <old> is now <current> — <what> on <date>" line shows on the Requests page,
> the not-built week and the build's review step. Test: `node tests/driver_identity_test.mjs`.

> **Agent tab (2026-11-28, request #1723):** a page opened with **`?agent=hq`** (HQ's PC errands; any non-empty
> `agent=` value counts) is an agent tab: `app/agent-tab.js` stores it at boot in sessionStorage `jajb.agentTab`, so
> it holds through reloads and in-app moves in that tab, a normal new tab doesn't get it, and nothing in the page
> turns it off. There: no Publish / Publish again (the Build step says "Built by an agent. Open the Schedule Builder
> in your own tab to review and publish."), no VET / VTO posting, counter answers or lock buttons, a thin "Agent tab:
> publishing is off here" line on every page, links out of the page and new windows do nothing, Sign out refused.
> The real block is `app/api.js`: it wraps `window.JAJB` itself (default-deny, also for code that goes around
> api.js and for any jajb.js function added later) — only reads, `schedulePut` for standing / aliases / drivers,
> `saveScheduleTraining`, the Driver preferences page's days off (`saveDriverDayOff` / `clearDriverDayOff`) and the
> build's Hub draft (`saveScheduleDraft`, see below) go through; everything else — `deleteScheduleDraft` included —
> rejects with code `agent-tab` and a plain message. **The Hub draft (2026-11-28):** an agent tab saves the week to
> `schedule_drafts` like any tab, so Jose can open it on his phone, with the note "Built in an agent tab; a person
> reviews and publishes." — but only a normal save: `expectRev` 0 (no Hub draft yet) or the rev this tab itself
> last saved or opened (sessionStorage `jajb.agentDrafts`). A forced save (`expectRev` null) or one over a draft the
> tab didn't save or open is refused, and jajb.js still answers `conflict` for a newer one; there's no "Keep mine"
> in an agent tab, and the Hub bar says once "The Hub already has a draft of this week saved by … An agent tab
> can't replace it." (no toast per edit). Jose publishes from his own tab: the
> draft (with the engine state, hand edits included) is in IndexedDB, and **Publish now puts the build back into the
> engine first** (`buildReq('export_state')`), so "The engine lost this build" shows only when that restore fails.
> **Two tabs, one draft:** every draft save has a `rev`; a tab only saves over the copy it last loaded or saved —
> otherwise it writes nothing and takes the newer copy (a toast says so; `engineStale` makes the next engine call
> load it). Other tabs hear about each save at once (BroadcastChannel `sb-draft`, and on coming back to the tab).
> Test: `node tests/agent_tab_test.mjs`.

> **Drivers who left (2026-11-22, card #1426):** one "inactive driver" test, `app/lib/inactive.js` — roster status
> former OR Amazon offboarded (= not on Firestore `dispatch/lists.drivers`) OR `driverInfo[name].endDate` before the
> day. The Live board hides their rows on a week (phone: a day) where they have no work, tags the ones who still
> do **Left** (or **Inactive on Amazon** when the roster has no end date — `docs/live-left-box.md`), keeps them out of
> "Who can work extra?" / "give this shift to someone else", and has a **Show drivers who left or are inactive** toggle. The build leaves them out of an availability export (with a *keep* link). Read fresh each
> time; nothing saved is changed. Test: `node tests/inactive_test.mjs`. A typed search still finds them
> (`app/lib/driver-search.js`, the one search of every driver box — `docs/driver-search.md`).
> **Their time off (card #1511):** on the Requests page (and its nav badge) the same test drops, from today on, their
> days off and their waiting / approved day-off reviews — from the list, the off counts and the alert
> (`requests-model.js withoutGone`); past days and denied reviews stay as history. A day off the hub marked
> `closed: 'driver no longer active'` drops too and the weekly build ignores it, so it stays closed if they come back.
> **A last day mid-week (card #1733):** a roster end date inside the build week (`lastDaysInWeek`, both availability
> paths → `availability.leftAfter`) makes every day after it a HARD day off, why `'left'` (solver `extra_unavailable`;
> beats an asked-off day; a lock there is dropped with a warning). An end date before the Sunday leaves them out of
> the build on both paths. Test: `node tests/left_midweek_test.mjs` (real builds of the Week-40 fixture).

> **Doesn't match Amazon (2026-12-04, Firebase only; card #4010 / #4234):** for today and tomorrow (when the shown week
> has them) the Live board keeps `JAJB.watchCortexCheck(day)` (Amazon's roster `roster_cortex/{day}` + the pushes on
> record) and `JAJB.watchAssignerWork(day)` (route codes: `{driver: code}`; refused for a Schedule-only login — then
> only times are compared). The day's road drivers (a wave, not a backup, not `TRAIN helper` — Compass `_road_cell`)
> go to the Hub's `JAJB.cortexMismatches(board, check, {toPortal: scheduleToPortal, key})` (`key`: first|last after
> `driver-identity.js` old / other names). Top of the board: "N moves don't match Amazon" (tap = first one) and
> "Amazon's roster not read yet for <day>"; each warning sits on the driver's row (people only Amazon has: under the
> count) with the push on record. **Push to Amazon** / **Push both** (a trade, one job) shows only for an Assigner or
> Fleet login, never in an agent tab, not while a push is waiting, and asks first: `JAJB.sendCortexSwap(day, moves)`,
> the Operations page's "Change in Cortex" job. Nothing of the board's own (moves, saves, change log) changes.
> `app/live/cortex-check.js` (+ the pure `cortex-check-model.js`); test: `node tests/cortex_check_test.mjs`.

A web app that lets an HR person build the weekly Amazon DSP driver schedule for
JAJB Logistics (station WWV9) without touching Claude Code: fill in the week's
inputs, click **Build**, download the finished `Week-NN-Schedule.xlsx`.

It wraps the exact same deterministic solver the `driver-schedule-builder` skill
uses — the Python in `driver-schedule-builder skill/scripts/build_weekly_schedule.py`
— and runs it **in the browser** via Pyodide (WebAssembly Python). No Python
server is needed; the whole thing is a static site plus three small Netlify
Functions.

---

## How it works (architecture)

| Piece | What it does |
|---|---|
| **Static front-end** (`public/`) | A 9-step wizard (Preact + htm, no build step). |
| **Pyodide worker** (`public/app/worker/solver.worker.js`) | Loads the canonical solver + `openpyxl` in the browser and runs the build. Warms up in the background the moment you upload availability. |
| **Board fetch** (`public/app/lib/board-fetch.js` + `board-metrics.js`) | Pulls driver tiers straight from the Driver Dashboard's standings (Firestore `boards/drivers`) and re-derives the tiers with the board's own scoring code. (The old encrypted Google Sheet feed and its password were removed 2026-12-01.) |
| **Netlify Functions** (`netlify/functions/`) | `auth` (shared-password login), `store` (Netlify Blobs — app settings only), `parse-screenshot` (optional AI reading of a portal screenshot via the Anthropic API). |
| **Persistence** | **The built schedules stay in your own files — the app keeps no hidden copies.** Netlify Blobs stores only app *settings* (standing config, name aliases, the optional preferences CSV). The in-progress build auto-saves to the browser (IndexedDB) so you can close the tab and resume. |

The solver file is the single source of truth: `scripts/copy-solver.mjs` copies
it into `public/solver/` at deploy time, so the app always ships the identical
logic the skill runs.

---

## One-time setup

You need a free Netlify account and (optionally) an Anthropic API key.

### 1. Put this folder on Netlify

Two options:

- **Git (recommended):** `git init` here, push to GitHub, then in Netlify
  "Add new site → Import from Git". Netlify reads `netlify.toml` automatically.
- **CLI:** install Node + the Netlify CLI on any machine, then `netlify init`
  from this folder.

Build settings come from `netlify.toml` (build command `node scripts/copy-solver.mjs`,
publish directory `public`, functions in `netlify/functions`). Netlify's build
runs `npm install` (for `@netlify/blobs`) and the copy step for you.

### 2. Set environment variables (Netlify → Site settings → Environment variables)

| Variable | Required? | What to set it to |
|---|---|---|
| `APP_PASSWORD` | **Yes** | The password your HR person types to sign in. |
| `AUTH_SECRET` | **Yes** | Any long random string (used to sign the login cookie). Generate one, e.g. `openssl rand -hex 32`. |
| `ANTHROPIC_API_KEY` | Optional | Only needed for the "parse a screenshot" button. Create it at console.anthropic.com (pay-as-you-go; parsing one screenshot a week costs a few cents/month). Without it, HR just types the route counts — everything else still works. |

> The Claude **Max** subscription cannot power a deployed web app — Max covers
> interactive use (claude.ai / Claude Code) only. A regular API key is required
> for the optional screenshot parsing.

### 3. Enable Netlify Blobs

Blobs is on by default for new Netlify sites — no action needed. The `store`
function uses it automatically.

### 4. First run

1. Open the site, sign in with `APP_PASSWORD`.
2. (Optional) Go to **Settings** and upload your `Driver-Preferences.csv`.
3. In **Step 3 (Tiers)** fetch the tiers from the Driver Dashboard.
4. In **Step 4 (Prior week)** upload last week's built schedule from your files.

---

## The HR workflow, week to week

The home screen is a **readiness dashboard** — it shows which steps are ready,
warnings to resolve, and the key numbers, and lets you jump to any step or
**Continue** where you left off (progress auto-saves in the browser).

Five steps (the look matches the JAJB Hub / Scorecard Board):

1. **Week & files** — drop **both** files at once, in any order: this week's
   availability export and last week's `Week-NN-Schedule.xlsx`. The app tells
   them apart (a built schedule has the *By Day* sheet and totals row), fills in
   the week number and start Sunday, and pre-fills route counts from last week.
   A **Swap** link fixes a wrong guess.
2. **Drivers** — click "Fetch tiers from board"; review the tier grid. Changing a
   tier updates the day target unless you picked one by hand.
3. **Routes & backups** — portal wave counts per day (pre-filled) and the backup
   percentage, on one screen.
4. **Trainers & settings** — mark trainers, add training pairs (leave the
   trainer on **Auto** to rotate), exclusions, dispatch duty. Saved week to week;
   loaded automatically even if you skip this step.
5. **Build** — a quick check of everything, then **Build schedule**. Download the
   workbook and the driver-notices CSV; edit shifts in place (compliance rules are
   locked, a driver's day off needs a typed confirmation, policy breaks are
   flagged); **Adjust & rebuild** for bigger changes.

The workbook's **Total Scheduled** row and the *By Day* sheet count who was
actually placed; a day the engine couldn't fully staff shows in red, e.g.
`10+0=10 (need 12+2)`.

---

## Verifying it works

- **Solver core** (already validated): `python tests/gen_fixtures.py` then
  `python "driver-schedule-builder skill/scripts/build_weekly_schedule.py" --config tests/fixtures/Week-40-config.json`
  produces a clean `Week-40-Schedule.xlsx`. This is the exact code Pyodide runs.
- **Module graph:** `python tests/check_modules.py` verifies every front-end
  import resolves.
- **Front-end logic (offline):** with a JS runtime (e.g. Deno),
  `deno run tests/js_selftest.mjs` runs 46 assertions on the board scoring, wave
  offset, names, config assembly, advanced overrides, the driver CSV, and the
  readiness dashboard. `deno run --allow-read --allow-write tests/assemble_integration.mjs`
  then feeds the assembled config to the real solver to prove it's valid end-to-end.
- **Front-end logic (in the browser):** after deploying, open **`/selftest.html`**
  on the live site. It runs the same assertions on the ported board scoring, the wave-time offset,
  name matching, and config assembly, and shows pass/fail. All should pass.
- **End-to-end:** for the first week or two, build in the app *and* the old
  Claude Code way in parallel and compare the two workbooks before switching
  over fully (a "shadow" period).

---

## Maintenance notes

- **The solver is canonical.** Edit `driver-schedule-builder skill/scripts/build_weekly_schedule.py`;
  the deploy copies it into `public/solver/`. Don't hand-edit the copy.
- **Board scoring can drift.** `public/app/lib/board-metrics.js` is a verbatim
  port of the board's scoring. If the board changes how it computes tiers, the
  app will mis-tier — the tier step has a "enter tiers manually" fallback, and
  `/selftest.html` will start failing, which is your signal to re-port.
  `tests/js_selftest.mjs` also runs the Hub's own `drivers/board.html` scoring on
  the same sample drivers (when JAJB-Hub is on this PC) and fails on any tier/rate
  difference. Last re-sync 2026-12-05: pending/reset CDF/DSB count 0; accidents count.
- **Pyodide version** is a single constant (`PYODIDE_VERSION`) at the top of
  `public/app/worker/solver.worker.js`. If the runtime ever fails to load, bump
  it to the current release.
- **The `4 road days / 40 h` caps** (`max_primary_days` / `weekly_hours_cap`)
  are shipped as standing defaults in `config-assemble.js`. Confirm them against
  a real historical config during the shadow period.

---

## Repo layout

```
netlify.toml                 Netlify build/redirect/header config
package.json                 declares @netlify/blobs for the cloud build
scripts/copy-solver.mjs      copies the solver into public/solver at build time
public/
  index.html                 app shell (+ import map for Preact/htm)
  selftest.html              in-browser logic tests
  vendor/                    Preact, htm, SheetJS (vendored, no CDN at runtime)
  pyodide/                   openpyxl + et_xmlfile wheels (vendored)
  solver/
    build_weekly_schedule.py (generated) the canonical solver
    runner.py                thin wrapper the worker calls -> JSON report
  app/
    main.js app.js store.js api.js ui.js solver-client.js build-inputs.js settings.js
    draft.js                 IndexedDB auto-save/resume of the in-progress build
    live/live-board.js       the Live schedule board (published week, midweek edits, change log)
    live/live-model.js       publish/save/load plumbing for the Live board
    live/offers.js           the Live board's VET / VTO offers card (+ offers-model.js, its pure helpers)
    readiness.js             computes the home-screen dashboard
    worker/solver.worker.js  owns Pyodide
    steps/step1..step9 + advanced-panel.js   the wizard
    lib/                     weeks, waves, names, board-fetch, board-metrics,
                             availability-parse, config-assemble, driver-csv
netlify/
  functions/auth.mjs store.mjs parse-screenshot.mjs
  lib/session.mjs            cookie signing (shared, not an endpoint)
tests/
  gen_fixtures.py            builds a synthetic test week
  check_modules.py           static ES-module graph check
  live_state_test.py         Live board engine: save/reload, call-outs, slots, prior-week carryover
  live_mock/                 local server + fake window.JAJB to click through the Live board
  fixtures/                  generated test inputs/outputs
driver-schedule-builder skill/  the original skill (canonical solver lives here)
```
