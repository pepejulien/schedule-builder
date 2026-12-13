"""Thin driver the Pyodide worker calls. Wraps the canonical solver
(build_weekly_schedule.py) and returns a JSON-serializable report so the
browser never has to scrape stdout.

Usage (in Pyodide OR under CPython for parity testing):
    import runner
    report_json = runner.run('/work/config.json')

The output xlsx is written to cfg['out'] (the worker reads its bytes back).

MANUAL EDITS (2026-08): after run() the built Result stays in _STATE, so the
UI can change assignments without a rebuild:
    runner.candidates(json)       -> who can take a given (day, role) slot, and why not
    runner.apply_edit(json)       -> move/fill/remove a slot, re-verify, rewrite xlsx
    runner.add_options(json)      -> which days a named driver could be GIVEN a shift on
    runner.swap_candidates(json)  -> who on a full day's routes could step down to backup
    runner.apply_add(json)        -> give a driver an extra shift (plain / via swap / extra route)
    runner.wave_options(json)     -> which other waves a driver's shift could move to that day
    runner.apply_wave(json)       -> move a shift to another wave (roads swap; backups relabel)
    runner.trade_options(json)    -> which shifts a driver's shift could be traded for
    runner.apply_trade(json)      -> two drivers swap shifts (each side checked)
    runner.pair_options(json)     -> who a driver could be paired with (trainer or trainee) that day
    runner.set_pair(json)         -> pair a trainer and a trainee from whatever they had that day
    runner.undo_last(json)        -> restore the state before the most recent edit
All take/return JSON strings. The rules mirrored here are the same invariants
check_invariants() enforces -- after every edit the verifier reruns, so even a
rule this mirror missed would still surface in the report banner.

OVERRIDES (2026-10): edits are gated by _assess(): compliance rules are
refused outright, a submitted day off needs payload.confirm_unavailable, and
tier-policy breaks are allowed but logged; _verify() reports the errors those
approved overrides cause as chk["overridden"] instead of a FAILED build.

LIVE BOARD (2026-10-06): the engine keeps one state per SLOT -- 'build' (the
wizard) and 'live' (a published week on the Live board) -- so working on this
week never clobbers next week's build. use_slot(name) picks one before a call.
    runner.export_state(json)  -> the whole live Result as a JSON string (Firestore)
    runner.load_state(json)    -> rehydrate a saved week into the current slot
    runner.apply_mark(json)    -> call-out / no-show / day off: frees that day's shift
    runner.clear_mark(json)    -> remove a mark (the shift is NOT put back)
    runner.export_xlsx(json)   -> write the workbook on demand (the live slot
                                  skips the per-edit rewrite)
    runner.sync_actual(json)   -> Route Tracker's routes/backups (today and past days)
                                  onto blank cells, logged "from Route Tracker" (2026-10-08)

HOURS + 6-DAYS (2026-10-06, Jose): two HARD limits everywhere, on the clock
hours (route 10h, backup 2h, meeting 2h, dispatch 12h; last week from its Live
board when published, else 10h per worked day): never over 12h in a day, never
over 60h in ANY 7-day window (last week included). And 7 days in a row is
never allowed. A 6-day (6 in a row or a 6th worked day in the week) and
overtime (road over 40h / over the road-day cap) are allowed BY HAND after a
pop-up -- on the Live board, and since 2026-10-23 in the builder's manual edits
too (the solver itself never schedules one): _assess() puts them in `limits`,
the edit must carry confirm_limits, and the verifier lists them as approved
overrides.

TRADES (2026-10-23): trade_options / apply_trade swap two drivers' shifts (A
takes B's day, B takes A's), each side checked like a new shift.

AUTO TRAINERS (2026-10): cfg["auto_training"] = [{trainee, pool}] is resolved
to concrete training_pairs by rotation before the build (see
_build_with_auto_trainers).
"""
import contextlib
import copy
import datetime
import io
import json
import re

from build_weekly_schedule import (
    load_config, build_schedule, write_xlsx, check_invariants, print_summary,
    ScheduleConfigError, FREE_name, norm, ALL as ALL_DAYS, Result, driver_row, before_hire, on_roster,
    _open_shifts_sheet, _layout, _is_data_name, fmt_wave_time, days7, days7_worst,
)

WEEKEND = {'Sat', 'Sun'}
ONE = datetime.timedelta(days=1)

# The live build this session (res mutates in place as edits are applied).
# 'undo' holds one snapshot of the mutable state per applied edit, newest last.
# 'marks' = {day: {norm_name: {name, kind, was, note}}} -- call-outs etc.
# 'write' = rewrite the xlsx after every edit (the wizard needs it; the Live
# board downloads on demand instead).
def _new_state(write=True, live=False):
    return {'cfg': None, 'res': None, 'edits': [], 'undo': [],
            'ovr_unav': set(), 'ovr_policy': set(), 'ovr_limits': set(), 'ovr_7day': set(),
            'marks': {}, 'rt': {}, 'rt_off': set(), 'write': write, 'live': live}


_SLOTS = {'build': _new_state()}
_STATE = _SLOTS['build']


def use_slot(name):
    """Point every call that follows at one engine state ('build' | 'live')."""
    global _STATE
    if name not in _SLOTS:
        _SLOTS[name] = _new_state(write=(name == 'build'), live=name.startswith('live'))
    _STATE = _SLOTS[name]
    return name


MARK_LABEL = {'callout': 'Called out', 'noshow': 'No-show', 'off': 'Day off', 'left': 'Left the company'}
# 'left' (2026-10-09): set_left marks every open day from the one they stop on. Its cells read
# BLANK in the summary - every JAJB app already reads a blank cell as "not working" - and the
# board draws the shift they had (the mark's `was`) as an empty outline.


def _classify(dr, res):
    n = norm(dr["name"])
    if n in getattr(res, "REDS", set()):
        return "reduced"
    if n in res.MOST:
        return "most"
    if n in res.TARGET:
        return "exact"
    return "free"


def _driver_rows(res):
    rows = []
    for i, dr in enumerate(res.roster):
        n = norm(dr["name"])
        prim = sorted(dr["prim"])
        bk = sorted(dr["bk"])
        helper = sorted(dr["helper"])
        extra = sorted(dr["extra"])
        meet = sorted(dr["meet"])
        hours = (len(prim) + len(helper)) * res.PH + len(bk) * res.BH
        # Per-day assignment text (exact wave / Backup / Dispatch / meeting /
        # TRAIN note), for the driver-notice CSV. Falls back to Unavailable /
        # blank so every day has a value.
        cells = {}
        for d in ALL_DAYS:
            mk = _STATE["marks"].get(d, {}).get(n)
            if d in res.cell and i in res.cell[d]:
                cells[d] = res.cell[d][i]
            elif mk:
                cells[d] = "" if mk["kind"] == "left" else MARK_LABEL.get(mk["kind"], mk["kind"])
            elif d in dr["meet"]:
                cells[d] = dr["meet_txt"].get(d, "Meeting")
            elif d in dr["extra"]:
                cells[d] = "Dispatch"
            elif d in dr["unav"]:
                cells[d] = "Unavailable"
            else:
                cells[d] = ""
        left = [d for d in ALL_DAYS if (_STATE["marks"].get(d, {}).get(n) or {}).get("kind") == "left"]
        rows.append(dict(
            name=dr["name"],
            left=left[0] if left else None,   # the first day they don't work any more (set_left)
            # Amazon Transporter ID: the board matches Route Tracker by it first, like _matcher (Jose 2026-10-08)
            tid=str(dr.get("tid") or "").strip(),
            cls=_classify(dr, res),
            target=res.TARGET.get(n),
            road_days=prim,
            backup_days=bk,
            helper_days=helper,
            dispatch_days=extra,
            meeting_days=meet,
            unavailable=sorted(dr["unav"]),
            # Drivers page (2026-10): why a day is off / the driver's own caps
            unav_why=dict(dr.get("unav_why") or {}),
            max_days=dr.get("max_days"),
            max_row=dr.get("max_row"),
            # soft (2026-10-19): would rather work at most N days / likes overtime
            soft_max_days=dr.get("soft_max_days"),
            likes_ot=bool(dr.get("likes_ot")),
            locked=sorted(dr.get("locked") or (), key=ALL_DAYS.index),   # locked days (2026-11-20)
            # backup days Route Tracker shows he was sent out on a route (sync_actual made them routes)
            sent_days=sorted((d for (k, d), pv in (_STATE.get("rt") or {}).items()
                              if k == n and pv.get("kind") == "sent"), key=ALL_DAYS.index),
            hours=hours,
            cells=cells,
            worked_dates=sorted(x.isoformat() for x in _worked_dates(res, dr)),
            streak=_streak(res, dr),
            max_days7=_days7_row(res, dr),
            day_hours={k.isoformat(): v for k, v in sorted(_day_hours(res, dr).items())},
            # rounded: real hours (11.37 + 9.65 …) would otherwise show as 51.0199999
            clock_hours=_num(sum(v for k, v in _day_hours(res, dr).items()
                                 if k >= res.DATEALL["Sun"])),
            max7=_num(_max7(_day_hours(res, dr), [res.DATEALL[d] for d in ALL_DAYS])[0]),
            # days this week whose hours are ACTUAL (Route Tracker clock-outs), not planned
            act_dates=sorted(k.isoformat() for k in (dr.get("h_act") or {})),
            # meeting / Dispatch dates, last week's included: Route Tracker doesn't track them, so
            # the browser's mergeActual mustn't zero them (2026-12-04)
            duty_dates=sorted({res.DATEALL[d].isoformat() for d in set(dr["meet"]) | set(dr["extra"])
                               if d in res.DATEALL} | {k.isoformat() for k in (dr.get("d_prev") or {})}),
        ))
    rows.sort(key=lambda r: (-r["hours"], r["name"]))
    return rows


def _sched_dates(res, dr):
    """This week's SCHEDULED worked dates (road, backup, training, dispatch, meeting)."""
    s = set()
    for k in ("prim", "bk", "helper", "extra", "meet"):
        s |= {res.DATEALL[d] for d in dr[k] if d in res.DATEALL}
    return s


def _act_dates(dr):
    """Dates Route Tracker says the driver really worked this week (clock-outs)."""
    return {d for d, h in (dr.get("h_act") or {}).items() if h}


def _missed_dates(dr):
    """Days already over that Route Tracker tracked without this driver (0 hours in
    h_act): scheduled, but they didn't work - a call-off nobody marked."""
    return {d for d, h in (dr.get("h_act") or {}).items() if not h}


def _worked_dates(res, dr):
    """This week's worked dates: scheduled ones plus any day with a real clock-out
    (an extra shift nobody put on the schedule still counts toward days in a row),
    minus scheduled days Route Tracker shows they didn't work."""
    return (_sched_dates(res, dr) - _missed_dates(dr)) | _act_dates(dr)


def _max7d(res):
    """Most worked days allowed in any 7 days in a row (Jose 2026-10-07: 5)."""
    return getattr(res, "MAX7D", None) or 5


def _all_worked(res, dr):
    """Last week's tail + this week's worked dates (real clock-outs included)."""
    return set(dr["w_prev"]) | _worked_dates(res, dr)


def _days7_row(res, dr):
    """Most days worked in any 7 days in a row holding a day worked this week."""
    s = _all_worked(res, dr)
    return days7_worst(s, [res.DATEALL[d] for d in ALL_DAYS if res.DATEALL[d] in s])[0]


def _streak(res, dr):
    """Longest run of consecutive worked days, prior-week tail included."""
    s = set(dr["w_prev"]) | _worked_dates(res, dr)
    best = 0
    for x in s:
        if x - ONE in s:
            continue
        n = 1
        while x + n * ONE in s:
            n += 1
        best = max(best, n)
    return best


def _days_info(res, chk):
    pd = chk.get("per_day", {}) if chk else {}
    return [dict(day=d, date=res.DATEALL[d].isoformat(),
                 open=d in res.DAYS,
                 routes=res.routes.get(d, 0), backup=res.backup.get(d, 0),
                 routes_filled=pd.get(d, {}).get("routes", 0),
                 backup_filled=pd.get(d, {}).get("backup", 0),
                 waves=dict(res.waves.get(d, {})))
            for d in ALL_DAYS]


def _report(cfg, res, chk):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        print_summary(res, chk)
    return dict(
        ok=True,
        clean=(not chk["errors"] and not res.infeasible),
        out=cfg["out"],
        week_label=cfg.get("week_label", ""),
        check=chk,
        summary_text=buf.getvalue(),
        infeasible=list(res.infeasible),
        notes=list(res.notes),
        prefs_unmatched=list(getattr(res, "prefs_unmatched", None) or []),
        pairlog=[list(t) for t in res.PAIRLOG],
        fallback_used=[list(t) for t in res.fallback_used],
        drivers=_driver_rows(res),
        edits=list(_STATE["edits"]),
        can_undo=bool(_STATE["undo"]),
        days=_days_info(res, chk),
        limits=dict(max_consecutive=res.MAXC, primary_hours=res.PH,
                    backup_hours=res.BH, max_road_days=res.MAXPRIM,
                    weekly_hours_cap=res.HCAP, max_worked_days=res.MAXTOT,
                    max_day_hours=MAX_DAY_H, max_7day_hours=MAX_7DAY_H,
                    max_days_in_7=_max7d(res),
                    dispatch_hours=DISPATCH_H, live=bool(_STATE.get("live"))),
        marks=[dict(day=d, **m) for d in ALL_DAYS
               for m in _STATE["marks"].get(d, {}).values()],
        locks=_lock_rows(res),
    )


def _lock_rows(res):
    """The week's locked days (schedule_locks, 2026-11-20): each lock as the build
    took it, with working = the driver works that day now (a hand edit may have
    taken it off) and why = what kept the build from placing it."""
    out = []
    for lk in getattr(res, "LOCKS", None) or []:
        _, dr = _find(res, lk["name"])
        on = dr is not None and any(lk["day"] in dr[k] for k in ("prim", "bk", "helper", "extra", "meet"))
        out.append(dict(lk, working=on))
    return out


def _avail_days(res, name):
    _, dr = _find(res, name)
    if dr is None:
        return set()
    return {d for d in res.DAYS if d not in dr["unav"]}


def _build_with_auto_trainers(cfg):
    """Resolve cfg['auto_training'] = [{trainee, pool:[trainer names in
    rotation order]}] into concrete training_pairs, then build.

    Rotation (Jose 2026-10-03): the app hands each pool over already ordered
    least-recently-used first. Each auto trainee takes the first trainer in
    that order who isn't already training someone this week (if anyone else
    is left), and the pick moves to the back of the line. A pick that can't
    share a feasible day with the trainee is swapped for the next trainer and
    the week is rebuilt (bounded). Returns (cfg_used, res, notes)."""
    auto = [a for a in (cfg.get("auto_training") or []) if a.get("trainee")]
    hook = _prev_hook(cfg.get("actual"), cfg.get("prev_duty"))
    if not auto:
        return cfg, build_schedule(cfg, hook), []

    queue = []
    for a in auto:
        for t in a.get("pool") or []:
            if t not in queue:
                queue.append(t)
    fixed = {norm(p["trainer"]) for p in cfg.get("training_pairs", [])}
    tried = [set() for _ in auto]
    pick = [None] * len(auto)

    def _choose(k, used, avail_ok=None):
        pool = [t for t in queue if t in (auto[k].get("pool") or [])
                and norm(t) != norm(auto[k]["trainee"]) and t not in tried[k]]
        if avail_ok is not None:
            pool = [t for t in pool if avail_ok(t)] or pool
        fresh = [t for t in pool if norm(t) not in used]
        return (fresh or pool or [None])[0]

    used = set(fixed)
    for k in range(len(auto)):
        pick[k] = _choose(k, used)
        if pick[k]:
            used.add(norm(pick[k]))
            queue.remove(pick[k]); queue.append(pick[k])

    notes = []
    res = c = None
    for _attempt in range(8):
        c = copy.deepcopy(cfg)
        # a locked training day (schedule_locks, 2026-11-20) keeps its 'day'
        c["training_pairs"] = list(cfg.get("training_pairs", [])) + [
            dict(trainer=pick[k], trainee=a["trainee"], **({"day": a["day"]} if a.get("day") else {}))
            for k, a in enumerate(auto) if pick[k]]
        res = build_schedule(c, hook)
        placed = {norm(t[1]) for t in res.PAIRLOG}
        failed = [k for k, a in enumerate(auto)
                  if pick[k] and norm(a["trainee"]) not in placed]
        if not failed:
            break
        changed = False
        for k in failed:
            tried[k].add(pick[k])
            mine = {auto[k]["day"]} if auto[k].get("day") else _avail_days(res, auto[k]["trainee"])
            if not mine:
                continue           # the trainee has no open day - no trainer helps
            used ={norm(p) for j, p in enumerate(pick) if p and j != k} | fixed
            nxt = _choose(k, used, lambda t: bool(mine & _avail_days(res, t)))
            if nxt and nxt != pick[k]:
                pick[k] = nxt
                changed = True
        if not changed:
            break
    for k, a in enumerate(auto):
        if not pick[k]:
            notes.append(f"TRAINING: no trainer available for {a['trainee']} - "
                         "mark trainers in Step 7.")
        elif norm(a["trainee"]) in {norm(t[1]) for t in res.PAIRLOG}:
            notes.append(f"Auto-picked trainer for {a['trainee']}: {pick[k]} "
                         "(rotation)")
    return c, res, notes


def _prev_hook(actual, prev_duty=None):
    """Hand build_schedule last week's REAL worked days (Route Tracker clock-outs)
    BEFORE it places anyone, so the days-in-a-row and 6-in-7 rules see them while
    building, not only in the check afterwards."""
    if not actual:
        return None

    def hook(roster, dateall, ph):
        r = Result(roster=roster, DATEALL=dateall, PH=ph)
        _set_prev_duty(r, prev_duty)
        _apply_actual(r, actual)
    return hook


def _open_slots(res):
    """Routes + backups the finished grid leaves empty, the whole week."""
    return sum(max(0, res.routes[d] - _routes_filled(res, d)) + max(0, res.backup[d] - _bk_filled(res, d))
               for d in res.DAYS)


def _six_days(res):
    """Drivers with 6 worked days in some 7 days in a row this week: [(name, road days, backup days)]."""
    out = []
    for dr in res.roster:
        s = _all_worked(res, dr)
        if s and days7_worst(s, [res.DATEALL[d] for d in ALL_DAYS if res.DATEALL[d] in s])[0] > 5:
            out.append((dr["name"], len(dr["prim"]) + len(dr["helper"]), len(dr["bk"])))
    return out


def _six_day_rebuild(cfg, res, tnotes, base_cfg=None):
    """Jose 2026-11-23: the normal rules (5 days in 7, tiers, day targets) left routes or backups
    open. Rebuild under six-day rules - every driver treated the same, 6 worked days in 7 allowed,
    but never more than 5 road days in 7, so anyone on 6 days has a backup day (2h) and can be sent
    home. Kept only when it leaves fewer open spots; either way a note says what happened.
    Jose 2026-11-27: when routes are still open, a 5th road day (overtime) is the last resort
    (build_schedule Phase 1b3), under 60h in any 7 days.
    base_cfg = the config BEFORE the auto trainer was resolved: rebuilding from `cfg` (which
    already holds the auto pick as a fixed pair) gave a trainee a second training day."""
    before = _open_slots(res)
    c6 = copy.deepcopy(base_cfg if base_cfg is not None else cfg)
    c6.update(six_day_mode=True, max_days_in_7=6,
              max_total_days=max(int(cfg.get("max_total_days", 5)), 6),
              max_consecutive=max(int(cfg.get("max_consecutive", 5)), 6))
    try:
        c6b, res6, t6 = _build_with_auto_trainers(c6)
    except Exception:  # noqa: BLE001 - the normal build stands
        res.notes = list(res.notes) + ["6-day rebuild: tried because spots were open, but it failed - the normal build is kept."]
        return cfg, res, tnotes
    after = _open_slots(res6)
    if after >= before:
        res.notes = list(res.notes) + [f"6-day rebuild: tried with 6 days in 7 allowed, but it filled no more "
                                       f"({after} open either way) - the normal build is kept."]
        return cfg, res, tnotes
    # after the build the normal limits come back (5 in 7, days in a row, total days), so the Live
    # board still flags every 6th day for dispatch - these drivers' 6 days show as approved
    # (run() puts them with the locked days' approvals), and a 7th day stays blocked
    res6.MAX7D, res6.MAXC, res6.MAXTOT = res.MAX7D, res.MAXC, res.MAXTOT
    res6.MAXPRIM = res.MAXPRIM               # a 5th road day by hand still asks (overtime)
    six = _six_days(res6)
    ot = list(getattr(res6, "OTDRV", None) or [])
    res6.six_ok = {norm(n) for n, _, _ in six} | {norm(n) for n in ot}
    one =sum(1 for _, _, b in six if b == 1)
    res6.notes = list(res6.notes) + [
        f"6-DAY WEEK: the normal rules left {before} route/backup spot(s) open, so the week was rebuilt "
        f"with 6 days in 7 allowed and every driver treated the same (no tiers). Open now: {after}. "
        f"{len(six)} driver(s) work 6 days in 7, each with at least one backup day"
        + (f" ({one} with only one)" if one else "") + ": "
        + ", ".join(f"{n} ({r} route + {b} backup this week)" for n, r, b in six)]
    if ot:
        res6.notes.append(
            f"OVERTIME: routes were still open after every other rule was relaxed, so {len(ot)} driver(s) "
            f"take a 5th route day (50h, under 60h in any 7 days): " + ", ".join(ot))
    return c6b, res6, t6


def _six_day_preview(cfg, res, base_cfg=None):
    """Try the 6-day rebuild on the side, keep the normal build, and return the offer for the
    button: {open_now, open_six, drivers: [{name, road, backup}]} - or None if it fills no more."""
    before = _open_slots(res)
    try:
        _c, res6, _t = _six_day_rebuild(cfg, res, [], base_cfg)
    except Exception:  # noqa: BLE001 - no offer
        return None
    if res6 is res:                       # it filled no more (or failed): nothing to offer
        res.notes = [n for n in res.notes if not n.startswith("6-day rebuild:")]
        return None
    return dict(open_now=before, open_six=_open_slots(res6),
                drivers=[dict(name=n, road=r, backup=b) for n, r, b in _six_days(res6)])


def run(config_path):
    """Return a JSON string. On success: {ok:true, ...report}. On a config
    error: {ok:false, kind:'config', message}. On any other crash:
    {ok:false, kind:'crash', message} (with a traceback)."""
    try:
        cfg = load_config(config_path)
        if cfg.get("exact_copy"):                 # Amazon's sheet as is (see _force_exact)
            cfg = _exact_plan(cfg)
        base_cfg = cfg                            # before the auto trainer is resolved
        cfg, res, tnotes = _build_with_auto_trainers(cfg)
        # Jose 2026-11-23: don't switch on its own - "ask" (default) tries the 6-day version on the
        # side and offers it with a button; "use" (the button / advanced setting) keeps it
        six_mode = cfg.get("six_day_fallback", "ask")
        six_offer = None
        if not cfg.get("exact_copy") and six_mode and _open_slots(res):
            if six_mode == "use":
                cfg, res, tnotes = _six_day_rebuild(cfg, res, tnotes, base_cfg)
            else:
                six_offer = _six_day_preview(cfg, res, base_cfg)
        if cfg.get("exact_copy"):
            _force_exact(res)
            tnotes = []
        res.notes = list(res.notes) + tnotes
        _set_prev_duty(res, cfg.get("prev_duty"))
        if _apply_actual(res, cfg.get("actual")):   # last week's REAL hours (Route Tracker)
            res.notes = list(res.notes) + ["Last week's hours: actual clock-outs from Route Tracker"]
        write_xlsx(res)                       # -> cfg['out']
        # a locked day is the manager's own call: the limits it bends (their max
        # days / in a row, overtime) show as approved, not as a failed build
        locked = {norm(lk["name"]) for lk in (getattr(res, "LOCKS", None) or []) if not lk.get("why")}
        locked |= getattr(res, "six_ok", set())    # the 6-day rebuild's drivers (2026-11-23)
        _STATE.update(cfg=cfg, res=res, edits=[], undo=[],
                      ovr_unav=set(), ovr_policy=set(locked), ovr_limits=set(locked), marks={},
                      rt={}, rt_off=set())
        chk = _verify(res)
        # Shortfalls straight from the finished grid (routes AND backups), so
        # the on-screen warnings match the workbook's totals row.
        res.infeasible = ([ln for ln in res.infeasible if not ln.startswith(("P1 ", "P2 "))]
                          + _recount_short(res, chk))
        # json.dumps turns int dict keys (Counter distributions) into strings
        # and tuples into lists automatically -> browser-safe.
        rep = _report(cfg, res, chk)
        if six_offer:
            rep["six_day_offer"] = six_offer
        if getattr(res, "six_ok", None) is not None:
            rep["six_day_used"] = True
        return json.dumps(rep, default=str)
    except ScheduleConfigError as e:
        return json.dumps(dict(ok=False, kind="config", message=str(e)))
    except Exception:  # noqa: BLE001 - report any solver crash to the UI
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


# ------------------------------------------------------------ edit helpers ----
def _pdays(dr):
    # primary-day count for caps: driver-of-record + training-helper days
    return len(dr["prim"]) + len(dr["helper"])


def _hours(res, dr):
    # same H the verifier uses (road + backup hours)
    return _pdays(dr) * res.PH + len(dr["bk"]) * res.BH


def _road_hours_real(res, dr):
    """This week's road hours for the overtime check: the REAL hours of days already
    worked (Route Tracker), planned 10h for road days still to come. With no clock-outs
    this is exactly _pdays * PH, as before."""
    act = dr.get("h_act") or {}
    road = {res.DATEALL[d] for k in ("prim", "helper") for d in dr[k] if d in res.DATEALL}
    return sum(act.get(d, 0) for d in act) + sum(res.PH for d in road if d not in act)


def _run_len(res, dr, day):
    """Longest consecutive worked run through `day` if the driver also worked
    `day` -- prior-week tail included, same as the solver's runok()."""
    dt = res.DATEALL[day]
    s = set(dr["w_prev"])
    for k in ("prim", "bk", "helper"):
        s |= {res.DATEALL[d] for d in dr[k]}
    s |= {res.DATEALL[d] for d in dr["extra"] if d in res.DATEALL}
    s |= {res.DATEALL[d] for d in dr["meet"] if d in res.DATEALL}
    s |= _act_dates(dr)                      # real clock-outs on unscheduled days
    s -= _missed_dates(dr)                   # scheduled days they didn't work
    s.add(dt)
    n = 0
    c = dt
    while c in s:
        n += 1
        c -= ONE
    f = dt + ONE
    while f in s:
        n += 1
        f += ONE
    return n


def _wknd_used(dr):
    return (sum(1 for x in dr["prim"] + dr["bk"] + dr["helper"] if x in WEEKEND)
            + sum(1 for x in dr["extra"] | dr["meet"] if x in WEEKEND))


def _no_state():
    return json.dumps(dict(
        ok=False, kind="no_state",
        message="The engine has no schedule in memory (the page was reloaded "
                "or the engine restarted). Rebuild first, then make manual edits."))


MAX_DAY_H = 12        # on the clock in one day
MAX_7DAY_H = 60       # on the clock in any 7 days in a row
DISPATCH_H = 12       # a dispatch day (Amazon's Dispatcher shift is 12h)


def _day_hours(res, dr):
    """{date: hours on the clock} for this week AND last week's tail."""
    out = dict(dr.get("h_prev") or {d: res.PH for d in dr["w_prev"]})
    for k, h in (("prim", res.PH), ("helper", res.PH), ("bk", res.BH),
                 ("meet", res.BH), ("extra", DISPATCH_H)):
        for d in dr[k]:
            if d in res.DATEALL:
                dt = res.DATEALL[d]
                out[dt] = out.get(dt, 0) + h
    # days already worked: the real hours from Route Tracker's clock-outs win (_apply_actual)
    for dt, h in (dr.get("h_act") or {}).items():
        out[dt] = h
    return out


# ---- actual hours (2026-10-07): Route Tracker -> Schedule ------------------
# Route Tracker publishes every driver's real on-the-clock hours per day
# (Firestore actual_hours/{Sunday}, from dispatch's out times). For days already
# worked they replace the planned 10h / 2h: this week -> dr["h_act"], last week
# -> dr["h_prev"] (and w_prev). Drivers match by Amazon Transporter Id, else by
# first + last name; a name two people share is skipped (never guessed).
# A day that's over and that Route Tracker tracked (anyone has a clock-out that day)
# counts 0 hours for a matched driver with no clock-out that day (Jose 2026-10-07:
# Clint was scheduled, didn't work, and still showed as over 60h). Drivers Route
# Tracker doesn't know at all keep their schedule - a name mismatch never hides risk.
_SUFFIX = {"jr", "sr", "ii", "iii", "iv"}


def _fl_key(name):
    t = norm(str(name or "")).replace(".", "").replace(",", " ").split()
    if len(t) > 2 and t[-1] in _SUFFIX:
        t = t[:-1]
    if not t:
        return ""
    return t[0] + "|" + t[-1] if len(t) > 1 else t[0]


def _matcher(recs, roster=None):
    """Route Tracker records -> fn(roster driver) -> its record or None: Transporter
    Id first, then first|last key; a key two records share is never guessed.
    Same key but DIFFERENT Transporter Ids (both set) = two different people, never
    matched (2026-10-10): the key only picks among records whose Id is blank or the
    same as the driver's, and only when exactly one is left - "can't tell" only when
    the Ids can't separate them. A Transporter Id two records carry is not used
    (the same as limits.js actualIndex).
    roster (optional, 2026-10-10): a record 2+ roster drivers would pick (two drivers
    share a key, each with their own Id, and the record has none) can't be tied to
    either - it is used for none of them (the mirror of two records vs one driver)."""
    by_tid, dup_tid, by_key = {}, set(), {}
    for a in recs:
        if not isinstance(a, dict):
            continue
        t = str(a.get("tid") or "").strip()
        if t:
            if t in by_tid and by_tid[t] is not a:
                dup_tid.add(t)
            by_tid[t] = a
        for k in {_fl_key(a.get("name"))} | {str(x) for x in (a.get("keys") or []) if x}:
            if not k:
                continue
            lst = by_key.setdefault(k, [])
            if not any(x is a for x in lst):
                lst.append(a)

    def match(dr):
        t = str(dr.get("tid") or "").strip()
        if t and t not in dup_tid and t in by_tid:
            return by_tid[t]
        cands = [a for a in by_key.get(_fl_key(dr["name"]), [])
                 if not (t and str(a.get("tid") or "").strip() and str(a.get("tid") or "").strip() != t)]
        return cands[0] if len(cands) == 1 else None
    if roster is None:
        return match
    picks = {}
    for dr in roster:
        a = match(dr)
        if a is not None:
            picks[id(a)] = picks.get(id(a), 0) + 1

    def match_one(dr):
        a = match(dr)
        return None if a is None or picks.get(id(a), 0) > 1 else a
    return match_one


def _set_prev_duty(res, prev_duty):
    """prev_duty: {name: {ISO: hours}} - LAST week's meeting / Dispatch days, from its own Live
    board. Route Tracker doesn't track those, so _apply_actual must not read "no clock-out" there
    as "didn't work" (2026-12-04: a Monday meeting dropped out and a 7th day in a row got through).
    Sets dr["d_prev"] = {date: hours}; a driver it doesn't name keeps what they had."""
    if not prev_duty:
        return
    start = res.DATEALL["Sun"]
    lo = start - 7 * ONE
    byn = {norm(k): v for k, v in prev_duty.items()}
    for dr in res.roster:
        got = byn.get(norm(dr["name"]))
        if got is None:
            continue
        out = {}
        for iso, h in (got or {}).items():
            try:
                d = datetime.date.fromisoformat(iso)
            except Exception:  # noqa: BLE001
                continue
            if lo <= d < start and _num(h):
                out[d] = _num(h)
        dr["d_prev"] = out


def _apply_actual(res, actual):
    """actual: [{name, keys: ["first|last", ...], tid, days: {ISO: hours}}].
    Returns how many roster drivers got actual hours."""
    if not actual:
        return 0
    match = _matcher(actual, res.roster)      # a record two drivers would pick: neither (2026-10-10)
    start = res.DATEALL["Sun"]
    lo, hi = start - 7 * ONE, start + 7 * ONE
    today = _today()
    tracked = set()
    for a in actual:
        for iso, h in ((a.get("days") or {}) if isinstance(a, dict) else {}).items():
            try:
                d = datetime.date.fromisoformat(iso)
            except Exception:  # noqa: BLE001
                continue
            if lo <= d < hi and d < today and _num(h):
                tracked.add(d)
    n = 0
    for dr in res.roster:
        a = match(dr)
        if a is None:
            continue
        act, prev = {}, {}
        for iso, h in (a.get("days") or {}).items():
            try:
                d, h = datetime.date.fromisoformat(iso), _num(h)
            except Exception:  # noqa: BLE001
                continue
            if start <= d < hi:
                act[d] = h
            elif lo <= d < start:
                prev[d] = h
        open_days = set()                    # on a route, out time not entered yet: they worked
        for iso in (a.get("open") or []):
            try:
                open_days.add(datetime.date.fromisoformat(iso))
            except Exception:  # noqa: BLE001
                pass
        # a meeting or Dispatch day isn't something Route Tracker tracks (2026-10-10): no
        # clock-out there is not "didn't work" - it keeps its scheduled hours (meeting 2h,
        # Dispatch 12h) and stays a worked day
        # - last week's too (d_prev, 2026-12-04)
        dprev = dr.get("d_prev") or {}
        duty = {res.DATEALL[x] for x in set(dr.get("meet") or ()) | set(dr.get("extra") or ())
                if x in res.DATEALL} | set(dprev)
        for d in tracked - open_days - duty:  # tracked days without them: they didn't work
            if start <= d:
                act.setdefault(d, 0)
            else:
                prev.setdefault(d, 0)
        for d, h in dprev.items():            # a duty day with no clock-out: its scheduled hours
            if not prev.get(d):
                prev[d] = h
        dr["h_act"] = act
        if prev:
            hp = dict(dr.get("h_prev") or {x: res.PH for x in dr["w_prev"]})
            hp.update(prev)
            dr["h_prev"] = {k: v for k, v in hp.items() if v}
            dr["w_prev"] = (set(dr["w_prev"]) | {d for d, h in prev.items() if h}) - {d for d, h in prev.items() if not h}
        n += 1
    return n


# ---- exact copy of Amazon's schedule (2026-10-07) -------------------------------
# Jose: "put week 41 in the app, by the Excel sheet". With config exact_copy, the
# uploaded Shifts & Availability sheet is taken AS IS - every route, backup and
# helper day with its time - instead of being re-planned. The usual build runs
# first (so every other field of the week is set up the normal way); then who
# works when is replaced by Amazon's sheet. The rules are still CHECKED (and
# shown), just not used to move anyone.
_AMZ_TIME = re.compile(r'(\d{1,2}):(\d{2})\s*([AP]M)', re.I)


def _amazon_cells(avail_file):
    """{norm(name): {day: (role, 'h:MM AM')}} - role 'road' | 'bk' | 'helper'."""
    ws = _open_shifts_sheet(avail_file)
    namec, _tidc, daycols, r0 = _layout(ws)
    out = {}
    for r in range(r0, ws.max_row + 1):
        nm = ws.cell(r, namec).value
        if not _is_data_name(nm):
            continue
        got = {}
        for d, col in daycols.items():
            v = str(ws.cell(r, col).value or '').strip()
            lv = v.lower()
            if not v or any(t in lv for t in ('unavail', 'meeting', 'dispatch', 'closed')):
                continue
            m = _AMZ_TIME.search(v)
            if not m:
                continue
            mins = (int(m.group(1)) % 12 + (12 if m.group(3).upper() == 'PM' else 0)) * 60 + int(m.group(2))
            role = 'bk' if 'backup' in lv else 'helper' if lv.startswith('helper') else 'road'
            got[d] = (role, fmt_wave_time(mins))
        out[norm(re.sub(r'\s+', ' ', str(nm)))] = got
    return out


def _exact_plan(cfg):
    """Waves / backups / closed days for the config, counted from Amazon's sheet."""
    waves, bk = {d: {} for d in ALL_DAYS}, {d: 0 for d in ALL_DAYS}
    for got in _amazon_cells(cfg['avail_file']).values():
        for d, (role, t) in got.items():
            if role == 'road':
                waves[d][t] = waves[d].get(t, 0) + 1
            elif role == 'bk':
                bk[d] += 1
    days = [d for d in ALL_DAYS if waves[d]]
    cfg['waves'] = {d: waves[d] for d in days}
    cfg['backup_per_day'] = {d: bk[d] for d in days}
    cfg['closed_days'] = [d for d in ALL_DAYS if d not in days]
    cfg['training_pairs'] = []
    cfg['auto_training'] = False
    return cfg


def _force_exact(res):
    """Replace every assignment with exactly what Amazon's sheet says."""
    cells = _amazon_cells(res.cfg['avail_file'])
    idx = {norm(dr['name']): i for i, dr in enumerate(res.roster)}
    for dr in res.roster:
        dr['prim'], dr['bk'], dr['helper'] = [], [], []
    res.cell = {d: {} for d in res.DAYS}
    waves, bk = {d: {} for d in res.DAYS}, {d: 0 for d in res.DAYS}
    for nm, got in cells.items():
        i = idx.get(nm)
        if i is None:
            continue
        dr = res.roster[i]
        for d in ALL_DAYS:
            if d not in got or d not in res.DAYS:
                continue
            role, t = got[d]
            if role == 'road':
                dr['prim'].append(d); res.cell[d][i] = t
                waves[d][t] = waves[d].get(t, 0) + 1
            elif role == 'bk':
                dr['bk'].append(d); res.cell[d][i] = t + ' Backup'; bk[d] += 1
            else:
                dr['helper'].append(d); res.cell[d][i] = t + ' (TRAIN helper w/ ride-along)'
    res.waves = waves
    res.routes = {d: sum(waves[d].values()) for d in res.DAYS}
    res.backup = bk
    res.PAIRLOG, res.infeasible, res.exchanges = [], [], []
    res.notes = ["Copied exactly from Amazon's schedule - nobody was moved; the rules are checked, not applied."]
    return res


def _num(h):
    h = float(h)
    return int(h) if h.is_integer() else round(h, 2)


def _max7(hours, dates=None):
    """Worst 7-day total among the windows that touch `dates` (default: every
    window in `hours`). Returns (total, first_day_of_window)."""
    if not hours:
        return 0, None
    keys = dates if dates is not None else list(hours)
    best, at = 0, None
    for d in keys:
        for k in range(7):
            s0 = d - k * ONE
            tot = sum(hours.get(s0 + j * ONE, 0) for j in range(7))
            if tot > best:
                best, at = tot, s0
    return _num(best), at


def _today():
    """The engine's 'today': what the browser / the cloud passed (load_state,
    sync_actual, an edit payload), else the machine's date (Jose 2026-10-08)."""
    return _STATE.get("today") or datetime.date.today()


def _take_today(p):
    try:
        if p.get("today"):
            _STATE["today"] = datetime.date.fromisoformat(str(p["today"])[:10])
    except Exception:  # noqa: BLE001
        pass


def _hour_limits(res, dr, day, role):
    """Hard on-the-clock limits for adding (day, role): 12h in a day, 60h in
    any 7 days (last week included). Returns block reasons.
    Real hours (h_act, Jose 2026-10-08 - no more "~20h" locks): a day already
    over keeps them, the edit changes the plan, not the clock -> nothing to check;
    today (not final yet: a backup shows 2h at once) counts max(real, planned)."""
    hrs = _day_hours(res, dr)
    dt = res.DATEALL[day]
    act = dr.get("h_act") or {}
    if dt in act and dt < _today():
        return []
    add = {"road": res.PH, "trainer": res.PH, "dispatch": DISPATCH_H}.get(role, res.BH)
    hrs[dt] = max(act[dt], add) if dt in act else hrs.get(dt, 0) + add
    out = []
    if hrs[dt] > MAX_DAY_H:
        out.append(f"would be on the clock {hrs[dt]}h on {day} (max {MAX_DAY_H}h)")
    tot, s0 = _max7(hrs, [dt])
    if tot > MAX_7DAY_H:
        e = s0 + 6 * ONE
        out.append(f"would be on the clock {tot}h in 7 days ({s0:%a %m/%d}-{e:%a %m/%d}; "
                   f"max {MAX_7DAY_H}h)")
    return out


# Why a day is off, for the typed-confirm bucket (Jose 2026-10: Drivers page).
PREF_OFF_WHY = {
    "timeoff": "asked for this day off (Drivers page)",
    "days": "preferred day off - {day}s (Drivers page)",        # "can't work" until 2026-12-13
    "weekend": "off weekend (Drivers page)",
    "altday": "off every other {day} (Drivers page)",
    "left": "after their last day with the company (roster)",   # card #1733
}


def _unav_reason(dr, day, default):
    """The reason text for a day in dr['unav']: a Drivers-page day off says
    which kind, a merged standing day off says so, else `default`.
    An Unavailable day (2026-12-13, why 'unavail' or 'unavail:<reason>') says so loudly, with the reason."""
    why = (dr.get("unav_why") or {}).get(day)
    if why is not None and str(why).startswith("unavail"):
        reason = str(why)[len("unavail:"):].strip() if str(why).startswith("unavail:") else ""
        return f"UNAVAILABLE {day}s" + (f" - {reason}" if reason else " (no reason given)") + " (Drivers page)"
    if why is not None:
        return PREF_OFF_WHY.get(why, PREF_OFF_WHY["timeoff"]).format(day=day)
    if day in (dr.get("std_added") or set()):
        return "standing day off (from preferences)"
    return default


def _plural(n, word):
    return f"{n} {word}" + ("" if n == 1 else "s")


def _assess(res, dr, day, role):
    """Return (status, reasons, notes) for giving `dr` the (day, role) slot.

    Manual edits sort every rule into one of three buckets (Jose 2026-10-03):
      'blocked' - COMPLIANCE / hard rule (consecutive days, overtime, worked-day
                  caps, an untrained new hire driving solo, a same-day clash).
                  Never overridable by hand.
      'unavail' - the driver submitted the day off. Allowed only through a
                  deliberate, typed confirmation in the UI.
      'warn'    - company POLICY (tier pins, Fair caps, backup eligibility,
                  weekend spread). Allowed; logged and flagged.
      'ok'      - nothing breaks.
    A 6-day and overtime go to `limits` instead of 'blocked' -- status
    'confirm', allowed after a pop-up (confirm_limits). The Live board since
    2026-10-06; the builder's manual edits since 2026-10-23 (Jose: "if I have to
    manually do it, then I need to be able to" - a tight roster leaves backups
    open). 7 in a row / 7 days in 7 / 12h a day / 60h in 7 days stay locked.
    Returns (status, reasons, notes, limits)."""
    n = norm(dr["name"])
    blocks, unav, warns, notes, limits = [], [], [], [], []
    # the day already has real hours (Route Tracker) (Jose 2026-10-08: no "~20h"
    # locks, no false 6th day). A day already OVER: its hours and whether it was worked
    # are counted from the clock-outs; an edit there changes the plan, not the clock -
    # so the hour / days-worked limits (12h, 60h/7, in a row, days in 7, days this
    # week, road-hours overtime) don't check it again (the verifier still shows
    # anything real that's over). TODAY (or later): the real hours aren't final, so
    # every check runs - the day counted once, its hours max(real, planned).
    dt = res.DATEALL[day]
    act = dr.get("h_act") or {}
    real = dt in act and dt < _today()
    now = dt in act and not real
    HCAP = res.HCAP
    BKCAP = HCAP if HCAP else 4 * res.PH

    # hard day conflicts
    if day in dr["meet"]:
        blocks.append("has a meeting that day (do-not-touch)")
    elif day in dr["extra"]:
        blocks.append("on dispatch duty that day")
    elif n in _STATE["marks"].get(day, {}):
        mk = _STATE["marks"][day][n]
        if mk["kind"] == "left":
            blocks.append("left the company")
        else:
            unav.append(f"{MARK_LABEL.get(mk['kind'], mk['kind']).lower()} that day")
    elif day in dr["unav"]:
        unav.append(_unav_reason(dr, day, "marked Unavailable that day"))
    if day in dr["prim"] or day in dr["helper"]:
        blocks.append("already on a route that day")
    if day in dr["bk"]:
        blocks.append("already a backup that day")
    td = dr.get("train_done")
    if td is not None and ALL_DAYS.index(day) < td:
        blocks.append(f"new hire - can't work before their training day "
                      f"({ALL_DAYS[td]})")

    # consecutive-days rule (incl. prior-week tail)
    if not blocks and not real:
        rl = _run_len(res, dr, day)
        if rl > res.MAXC:
            if rl == res.MAXC + 1:
                limits.append(f"6-day: would work {rl} days in a row (usual max {res.MAXC})")
            else:
                blocks.append(f"would work {rl} days in a row (max {res.MAXC + 1})")
        elif dr.get("max_row") is not None and rl > dr["max_row"]:
            # the driver's own limit (Drivers page): POLICY - allowed, flagged
            warns.append(f"asked for no more than {_plural(dr['max_row'], 'day')} "
                         f"in a row (Drivers page)")
        # never 6 worked days in any 7 in a row, last week included (Jose 2026-10-07).
        # By hand the 6th day goes through after the pop-up (Jose 2026-10-07: "I want to
        # be allowed to bypass this rule manually"; the builder too since 2026-10-23) and
        # that driver's days then shake on the Live board until it's fixed; 7 days in 7
        # stays locked.
        s7 = _all_worked(res, dr) | {res.DATEALL[day]}
        n7, a7 = days7_worst(s7, [res.DATEALL[day]])
        if n7 > _max7d(res):
            span = f"{a7:%a %m/%d}-{a7 + 6 * ONE:%a %m/%d}"
            if n7 == _max7d(res) + 1:
                limits.append(f"6-day: would work {n7} days in 7 ({span}; usual max {_max7d(res)})")
            else:
                blocks.append(f"would work {n7} days in 7 ({span}; max {_max7d(res) + 1})")
        hl = _hour_limits(res, dr, day, role)
        if _STATE.get("_last_resort"):
            # (Jose 2026-12-12: "someone over 60 is the last resort but ultimately we need to cover the routes
            # so we need to roster them and dispatch will have to bring them early") only a backup put on a
            # route nobody else can take (roster_apply pick last_resort): over 60 h in 7 days is a flagged
            # override; 12 h in a day stays a block
            limits += [x + " - last resort: bring them back early" for x in hl if " in 7 days " in x]
            hl = [x for x in hl if " in 7 days " not in x]
        blocks += hl

    # total worked-days caps
    tot = (_pdays(dr) + len(dr["bk"]) + len(dr["extra"]) + len(dr["meet"])
           + len(_act_dates(dr) - _sched_dates(res, dr)))     # + real unscheduled shifts
    inc = 0 if now and dt in _act_dates(dr) else 1           # today's real shift is in tot already
    if not real and tot + inc > res.MAXTOT:
        if tot + inc == res.MAXTOT + 1:
            limits.append(f"6-day: a 6th worked day this week (usual max {res.MAXTOT})")
        else:
            blocks.append(f"already at {tot} worked days")
    kd = dr.get("max_days")
    if kd is not None and not real and tot + inc > kd:
        # the driver's own limit (Drivers page): POLICY - allowed, flagged
        warns.append(f"asked for {_plural(kd, 'day')} max (Drivers page)")
    ks = dr.get("soft_max_days")
    if ks is not None and not real and tot + inc > ks and not (kd is not None and tot + inc > kd):
        # soft (2026-10-19): only a warning, never a block
        warns.append(f"would rather work no more than {_plural(ks, 'day')} (Drivers page, soft)")
    if FREE_name(dr, res.TARGET, res.MOST) and _pdays(dr) + len(dr["bk"]) + 1 > res.FREETOT:
        warns.append(f"Fair drivers normally max out at {res.FREETOT} total days")

    # weekend cap (only when the config enables it)
    if res.weekend_rule and day in WEEKEND and _wknd_used(dr) + 1 > res.MAXWKND:
        warns.append(f"over the {res.MAXWKND}-weekend-day limit")

    if role in ("road", "trainer"):          # a trainer day counts as a road day
        wk = _road_hours_real(res, dr) + (max(act[dt], res.PH) - act[dt] if now else res.PH)
        if HCAP and not real and wk > HCAP:
            limits.append(f"overtime: road hours go to {_num(wk)}h (over {HCAP}h)")
        elif _pdays(dr) + 1 > res.MAXPRIM:
            limits.append(f"at the {res.MAXPRIM} road-day cap")
        capx = (getattr(res, "CAPX", {}) or {}).get(n, 0)
        if n in res.TARGET and n not in res.REDS:
            pin = min(res.TARGET[n] + capx, res.MAXPRIM)
            if _pdays(dr) + 1 > pin:
                warns.append("benched this week (0 shifts)" if res.TARGET[n] == 0
                             else f"set to {res.TARGET[n]} road day(s) - this adds one more")
    elif role == "backup":
        xbk = getattr(res, "XBK", set()) or set()
        if _pdays(dr) < 2 and n not in xbk:
            warns.append("backups normally go to drivers with 2+ road days")
        if n in res.TARGET and n not in res.REDS and n not in xbk:
            warns.append("exact-days driver - normally no backups")
        if not blocks and _hours(res, dr) + res.BH > BKCAP:
            # 40h of road + a backup = the Jose-approved 42h fifth-day pattern:
            # allowed, but the verifier will flag it, so surface it as a warning.
            warns.append(f"lands at {_hours(res, dr) + res.BH}h - over the "
                         f"{BKCAP}h line (fifth-day backup, allowed but flagged)")

    # soft context, never blocking
    if day in dr.get("seed", set()):
        notes.append("was pre-scheduled this day in the uploaded sheet")
    if day in dr.get("usual", []):
        notes.append("usually works this day")
    if day in dr.get("soft", []):
        notes.append("usually has this day off")

    # one 6-day line is enough: 6 in a row / a 6th day this week are 6 in 7 too
    if any(x.startswith("6-day: would work") and " days in 7 " in x for x in limits):
        limits = [x for x in limits if not x.startswith("6-day:") or " days in 7 " in x]
    status = ("blocked" if blocks else "unavail" if unav
              else "confirm" if limits else "warn" if warns else "ok")
    return status, blocks + unav + limits + warns, notes, (limits if not blocks else [])


def _gate(res, dr, day, role, payload):
    """Server-side enforcement of _assess for an edit about to be applied.
    Returns (error_json_or_None, status, reasons)."""
    _STATE.pop("_pending_limits", None)
    _take_today(payload)
    status, reasons, _, limits = _assess(res, dr, day, role)
    if status == "blocked":
        return json.dumps(dict(ok=False, kind="compliance",
            message=f"Can't give {dr['name']} {day}: " + "; ".join(reasons)
                    + ". That's a compliance rule - it can't be overridden by hand.")
        ), status, reasons
    if status == "unavail" and not payload.get("confirm_unavailable"):
        # an Unavailable day (2026-12-13): the pop-up says it with the reason
        un = next((r for r in reasons or [] if r.startswith("UNAVAILABLE ")), None)
        return json.dumps(dict(ok=False, kind="needs_confirm",
            message=(f"{dr['name']} is {un}" if un else f"{dr['name']} is marked Unavailable on {day}") + ". Confirm the "
                    "override first.")), status, reasons
    if limits and not payload.get("confirm_limits"):
        return json.dumps(dict(ok=False, kind="needs_limits", limits=limits,
            message=f"{dr['name']} on {day}: " + "; ".join(limits)
                    + ". Confirm the pop-up first.")), status, reasons
    if limits:
        _STATE["_pending_limits"] = (norm(dr["name"]), limits)
    return None, status, reasons


def _note_override(dr, day, status, reasons):
    """Remember an approved override so the verifier reports it as an
    acknowledged override instead of a failed rule. Returns a suffix for the
    edit-log line."""
    n = norm(dr["name"])
    pend = _STATE.pop("_pending_limits", None)
    lim = pend[1] if pend and pend[0] == n else []
    if lim:
        _STATE["ovr_limits"].add(n)
        if any("last resort" in x for x in lim):
            _STATE.setdefault("ovr_7day", set()).add(n)
    if status == "unavail":
        _STATE["ovr_unav"].add((n, day))
    if status in ("unavail", "warn") or (status == "confirm" and len(reasons or []) > len(lim)):
        _STATE["ovr_policy"].add(n)       # (confirm: the pop-up also carried policy flags)
    tag = f"  [OK'D: {'; '.join(lim)}]" if lim else ""
    if status == "unavail":
        return f"  [OVERRIDE: {reasons[0]}]" + tag
    if status == "warn":
        return f"  [flagged: {'; '.join(reasons)}]" + tag
    return tag


_OVR_RES = (
    (re.compile(r"^UNAVAIL violated: (.+) (\w{3})$"), "unav"),
    (re.compile(r"^TARGET (.+): want \d+ got \d+ \(over\)$"), "policy"),
    (re.compile(r"^FAIR-SHAPE: (.+) roads\+backups over"), "policy"),
    (re.compile(r"^BACKUP<2PRIMARY: (.+)$"), "policy"),
    (re.compile(r"^BACKUP-ONLY: (.+)$"), "policy"),
    (re.compile(r"^PREF-DAYS: (.+) \d+ worked days"), "policy"),
    (re.compile(r"^PREF-ROW: (.+) run=\d+"), "policy"),
    (re.compile(r"^CONSEC>\d+: (.+) run=(\d+)$"), "limits"),
    (re.compile(r"^DAYS7>\d+: (.+?) (\d+) days in 7"), "limits"),
    (re.compile(r"^OT: (.+) road days over"), "limits"),
    (re.compile(r"^DAYCAP: (.+) over"), "limits"),
    (re.compile(r"^TOTDAYS: (.+) over"), "limits"),
)


_WAVE_SHORT = re.compile(r"^WAVE \w+ .+: (\d+) != (\d+)$")


def _verify(res):
    """check_invariants(), with errors caused by an approved manual override
    moved to chk['overridden'] (shown, but not a FAILED build)."""
    chk = check_invariants(res)
    keep, ovr = [], []
    for e in chk["errors"]:
        # a wave SHORT of its count is an open slot (call-out, removed shift),
        # already reported by _recount_short -- not a broken rule. OVER its count is
        # an extra driver (Jose 2026-10-11: counts only change by hand) -- the day's
        # header shows it, e.g. 35/34
        if _WAVE_SHORT.match(e):
            continue
        hit = False
        for rx, kind in _OVR_RES:
            m = rx.match(e)
            if not m:
                continue
            nm = norm(m.group(1))
            if kind == "unav":
                hit = (nm, m.group(2)) in _STATE["ovr_unav"]
            elif kind == "limits":
                # an OK'd 6-day; 7 in a row is never OK
                hit = nm in _STATE.get("ovr_limits", set()) and not (
                    e.startswith("CONSEC") and int(m.group(2)) > res.MAXC + 1) and not (
                    e.startswith("DAYS7") and int(m.group(2)) > _max7d(res) + 1)
            else:
                hit = nm in _STATE["ovr_policy"]
            break
        (ovr if hit else keep).append(e)
    # the hard on-the-clock limits (last week included)
    for dr in res.roster:
        hrs = _day_hours(res, dr)
        week = [res.DATEALL[d] for d in ALL_DAYS]
        for dt in week:
            if hrs.get(dt, 0) > MAX_DAY_H:
                keep.append(f"HOURS-DAY: {dr['name']} {hrs[dt]}h on {dt:%a %m/%d} (max {MAX_DAY_H}h)")
        tot, s0 = _max7(hrs, week)
        if tot > MAX_7DAY_H:
            e7 = f"HOURS-7DAY: {dr['name']} {tot}h in 7 days from {s0:%a %m/%d} (max {MAX_7DAY_H}h)"
            # a last-resort route (2026-12-12): an acknowledged override - dispatch brings them back early
            (ovr if norm(dr["name"]) in _STATE.get("ovr_7day", set()) else keep).append(e7)
    chk["errors"] = keep
    chk["overridden"] = ovr
    return chk


def candidates(payload_json):
    """payload: {day, role: 'road'|'backup', from_name?}. Returns every roster
    driver with an eligibility status for taking that slot."""
    try:
        p = json.loads(payload_json)
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        _take_today(p)
        day, role = p.get("day"), p.get("role")
        if day not in res.DAYS or role not in ("road", "backup"):
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Bad slot: {day} / {role}"))
        from_n = norm(p["from_name"]) if p.get("from_name") else None
        out = []
        for dr in res.roster:
            if norm(dr["name"]) == from_n:
                continue
            status, reasons, notes, limits = _assess(res, dr, day, role)
            h = _hours(res, dr)
            out.append(dict(
                name=dr["name"], cls=_classify(dr, res),
                hours=h,
                new_hours=h + (res.PH if role == "road" else res.BH),
                road_days=sorted(dr["prim"]), backup_days=sorted(dr["bk"]),
                likes_ot=bool(dr.get("likes_ot")),
                status=status, reasons=reasons, notes=notes, limits=limits))
        rank = {"ok": 0, "warn": 1, "confirm": 2, "unavail": 3, "blocked": 4}
        # likes overtime first within a status (Drivers page, soft, 2026-10-19)
        out.sort(key=lambda c: (rank[c["status"]], not c["likes_ot"], c["hours"], norm(c["name"])))
        return json.dumps(dict(ok=True, day=day, role=role, candidates=out))
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


def _find(res, name):
    n = norm(name)
    for i, dr in enumerate(res.roster):
        if norm(dr["name"]) == n:
            return i, dr
    return None, None


def _fill_label(res, day, role):
    """Wave label for a slot added without a donor: the wave that is shortest
    against its target (roads) / has the fewest backups (backups)."""
    times = list(res.waves[day].keys())
    if not times:
        return "Backup" if role == "backup" else ""
    if role == "backup":
        cnt = {t: 0 for t in times}
        for v in res.cell[day].values():
            m = re.match(r"(\d{1,2}:\d{2} [AP]M)", v)
            if m and "Backup" in v and m.group(1) in cnt:
                cnt[m.group(1)] += 1
        t = min(times, key=lambda t: cnt[t])
        return t + " Backup"
    cnt = {t: 0 for t in times}
    for v in res.cell[day].values():
        m = re.match(r"(\d{1,2}:\d{2} [AP]M)", v)
        if m and "Backup" not in v and "TRAIN helper" not in v and m.group(1) in cnt:
            cnt[m.group(1)] += 1
    short = [t for t in times if cnt[t] < res.waves[day].get(t, 0)]
    return (short[0] if short else times[0])


def _snapshot(res):
    """Everything a manual edit can mutate, deep-copied. Small: lists of day
    names per driver plus the per-day cell/wave maps."""
    return dict(
        assign=[dict(prim=list(dr["prim"]), bk=list(dr["bk"]), helper=list(dr["helper"]),
                     extra=set(dr["extra"]), meet=set(dr["meet"]), unav=set(dr["unav"]),
                     meet_txt=dict(dr["meet_txt"])) for dr in res.roster],
        pairlog=list(res.PAIRLOG),
        cell=copy.deepcopy(res.cell),
        waves=copy.deepcopy(res.waves),
        routes=dict(res.routes),
        backup=dict(res.backup),
        infeasible=list(res.infeasible),
        edits=list(_STATE["edits"]),
        ovr_unav=set(_STATE["ovr_unav"]),
        ovr_policy=set(_STATE["ovr_policy"]),
        ovr_limits=set(_STATE.get("ovr_limits", set())),
        ovr_7day=set(_STATE.get("ovr_7day", set())),
        marks=copy.deepcopy(_STATE["marks"]),
        n=len(res.roster),                       # add_driver: undo takes the new row off again
    )


def _restore(res, snap):
    if len(res.roster) > snap.get("n", len(res.roster)):
        del res.roster[snap["n"]:]
        res.idx = {norm(dr["name"]): i for i, dr in enumerate(res.roster)}
    for dr, a in zip(res.roster, snap["assign"]):
        dr["prim"][:] = a["prim"]
        dr["bk"][:] = a["bk"]
        if "helper" in a:
            dr["helper"][:] = a["helper"]
            dr["extra"], dr["meet"], dr["unav"] = set(a["extra"]), set(a["meet"]), set(a["unav"])
            dr["meet_txt"] = dict(a["meet_txt"])
    if "pairlog" in snap:
        res.PAIRLOG = list(snap["pairlog"])
    res.cell = snap["cell"]
    res.waves = snap["waves"]
    res.routes = snap["routes"]
    res.backup = snap["backup"]
    res.infeasible = snap["infeasible"]
    _STATE["edits"] = snap["edits"]
    _STATE["ovr_unav"] = snap["ovr_unav"]
    _STATE["ovr_policy"] = snap["ovr_policy"]
    _STATE["marks"] = snap.get("marks", {})
    _STATE["ovr_limits"] = snap.get("ovr_limits", set())
    _STATE["ovr_7day"] = snap.get("ovr_7day", set())
    for k, x in (snap.get("rtx") or {}).items():          # sync_actual's add, as it was in that snapshot
        if k in (_STATE.get("rt") or {}):
            if isinstance(x, dict):                       # a route->backup: its count changes there
                _STATE["rt"][k].update(x)
            else:
                _STATE["rt"][k]["extra"] = x


def _routes_filled(res, day):
    return sum(1 for v in res.cell[day].values()
               if "Backup" not in v and "TRAIN helper" not in v)


def _bk_filled(res, day):
    return sum(1 for v in res.cell[day].values() if "Backup" in v)


def _recount_short(res, chk):
    """Rebuild the unfilled-slot lines from the CURRENT grid, so a manual fill
    clears the warning (same formats translateInfeasible() parses)."""
    out = []
    for d in res.DAYS:
        pd = chk["per_day"].get(d, {})
        got_r, want_r = pd.get("routes", 0), res.routes[d]
        if got_r < want_r:
            out.append(f"P1 INFEASIBLE {d}: filled {got_r}/{want_r}")
        got_b, want_b = pd.get("backup", 0), res.backup[d]
        if got_b < want_b:
            out.append(f"P2 SHORT {d}: {got_b}/{want_b}")
    return out


def apply_edit(payload_json):
    """payload: {day, role, from_name?, to_name?}. Move a slot between drivers
    (both named), fill an open slot (no from_name), or unassign (no to_name).
    Structural validation only -- the verifier reruns after the change and any
    rule violation shows up in the report, so nothing can break silently."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, role = p.get("day"), p.get("role")
        if day not in res.DAYS or role not in ("road", "backup"):
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Bad slot: {day} / {role}"))
        key = "prim" if role == "road" else "bk"
        from_name, to_name = p.get("from_name"), p.get("to_name")
        if not from_name and not to_name:
            return json.dumps(dict(ok=False, kind="edit", message="Nothing to do."))

        label = None
        i_from = from_dr = None
        if from_name:
            i_from, from_dr = _find(res, from_name)
            if from_dr is None or day not in from_dr[key]:
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"{from_name} no longer holds a {role} slot on {day} - "
                            "the schedule may have changed. Close and reopen the editor."))
            label = res.cell[day].get(i_from, "")
            if "TRAIN" in label:
                return json.dumps(dict(ok=False, kind="edit",
                    message="That is a training-pair day - training days can only "
                            "be changed by a rebuild."))

        i_to = to_dr = None
        st = why = None
        if to_name:
            i_to, to_dr = _find(res, to_name)
            if to_dr is None:
                return json.dumps(dict(ok=False, kind="edit",
                                       message=f"Driver not found: {to_name}"))
            err, st, why = _gate(res, to_dr, day, role, p)
            if err:
                return err

        # mutate the live result (snapshot first so undo can restore it)
        _STATE["undo"].append(_snapshot(res))
        if from_dr is not None:
            from_dr[key].remove(day)
            res.cell[day].pop(i_from, None)
        if to_dr is not None:
            to_dr[key].append(day)
            res.cell[day][i_to] = label if label else _fill_label(res, day, role)

        what = "route" if role == "road" else "backup"
        if from_name and to_name:
            desc = f"Moved {day} {what}: {from_name} -> {to_name}"
        elif to_name:
            desc = f"Assigned open {day} {what} to {to_name}"
        else:
            desc = f"Removed {from_name}'s {day} {what} (slot left open)"
        if to_dr is not None:
            desc += _note_override(to_dr, day, st, why)
        _STATE["edits"].append(desc)

        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)                        # -> cfg['out'], picked up by the worker
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


def add_options(payload_json):
    """payload: {name}. For each operating day, can this driver be GIVEN a
    route / a backup? Per role: status 'ok'|'warn'|'blocked', plus 'full' for
    a route on a day whose route slots are all taken (allowed via a swap) and
    an 'extra' note for a backup above the day's target."""
    try:
        p = json.loads(payload_json)
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        i, dr = _find(res, p.get("name") or "")
        if dr is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Driver not found: {p.get('name')}"))
        _take_today(p)
        days = []
        for d in res.DAYS:
            cur = ("route" if d in dr["prim"] else "helper" if d in dr["helper"]
                   else "backup" if d in dr["bk"] else "meeting" if d in dr["meet"]
                   else "dispatch" if d in dr["extra"]
                   else "unavailable" if d in dr["unav"] else "")
            road_st, road_why, _, road_lim = _assess(res, dr, d, "road")
            bk_st, bk_why, _, bk_lim = _assess(res, dr, d, "backup")
            duties = {}
            for k in ("trainer", "meeting", "dispatch"):
                st_, why_, _, lim_ = _assess(res, dr, d, k)
                duties[k] = dict(status=st_, reasons=why_, limits=lim_)
            r_filled, r_want = _routes_filled(res, d), res.routes[d]
            b_filled, b_want = _bk_filled(res, d), res.backup[d]
            full = road_st != "blocked" and r_filled >= r_want
            if full and road_st in ("ok", "warn"):
                road_st = "full"     # takeable, but only by swapping someone out
            days.append(dict(
                day=d, current=cur,
                road=dict(status=road_st, reasons=road_why, full=full, limits=road_lim,
                          filled=r_filled, want=r_want),
                duties=duties,
                backup=dict(status=bk_st, reasons=bk_why, limits=bk_lim,
                            filled=b_filled, want=b_want,
                            over_target=(bk_st != "blocked" and b_filled >= b_want)),
            ))
        return json.dumps(dict(ok=True, name=dr["name"], hours=_hours(res, dr),
                               ph=res.PH, bh=res.BH, days=days))
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


def _swap_assess(res, dr, label):
    """Can `dr` step down from their route to a backup that day? Only the
    training-pair day is hard; the rest is tier policy (allowed, flagged)."""
    blocks, warns = [], []
    if "TRAIN" in label:
        blocks.append("training-pair day - can only change with a rebuild")
    n = norm(dr["name"])
    xbk = getattr(res, "XBK", set()) or set()
    if n in res.TARGET and n not in res.REDS:
        warns.append(f"set to {res.TARGET[n]} road day(s) - drops to {_pdays(dr) - 1}")
    if _pdays(dr) - 1 < 2 and n not in xbk:
        warns.append("drops under 2 road days but keeps a backup")
    if n in res.MOST and _pdays(dr) - 1 < 3:
        warns.append("drops a Top/Solid below 3 road days")
    return ("blocked" if blocks else "warn" if warns else "ok"), blocks + warns


def swap_candidates(payload_json):
    """payload: {day, for_name}. Who currently holds a ROUTE on `day` and
    could step down to a backup that same day, freeing their route slot for
    `for_name`? Their day count / streaks don't change, so the checks are the
    backup-side rules only."""
    try:
        p = json.loads(payload_json)
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        day = p.get("day")
        if day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message=f"Bad day: {day}"))
        for_n = norm(p.get("for_name") or "")
        out = []
        for i, dr in enumerate(res.roster):
            if day not in dr["prim"] or norm(dr["name"]) == for_n:
                continue
            status, reasons = _swap_assess(res, dr, res.cell[day].get(i, ""))
            h = _hours(res, dr)
            out.append(dict(
                name=dr["name"], cls=_classify(dr, res), hours=h,
                new_hours=h - res.PH + res.BH,
                road_days=sorted(dr["prim"]), backup_days=sorted(dr["bk"]),
                status=status, reasons=reasons, notes=[]))
        rank = {"ok": 0, "warn": 1, "unavail": 2, "blocked": 3}
        out.sort(key=lambda c: (rank[c["status"]], -c["hours"], norm(c["name"])))
        return json.dumps(dict(ok=True, day=day, candidates=out))
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


def apply_add(payload_json):
    """payload: {name, day, role, swap_name?, extra_route?, wave?}. Give `name`
    an extra shift on `day`. For a route on a full day, either `swap_name` (that
    driver's route becomes a backup, freeing the slot) or `extra_route:true`
    (raise the day's route count by one) must be provided. `wave` (Live board,
    2026-10-06): a route in exactly that wave -- a full wave just gets one more
    route (Amazon may have handed out routes the app doesn't know yet)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, role = p.get("day"), p.get("role")
        if day not in res.DAYS or role not in ("road", "backup"):
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Bad slot: {day} / {role}"))
        i_to, to_dr = _find(res, p.get("name") or "")
        if to_dr is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Driver not found: {p.get('name')}"))
        err, st, why = _gate(res, to_dr, day, role, p)
        if err:
            return err

        swap_name = p.get("swap_name")
        extra_route = bool(p.get("extra_route"))

        wave = p.get("wave")
        if wave and not re.fullmatch(r"\d{1,2}:\d{2} [AP]M", wave):
            return json.dumps(dict(ok=False, kind="edit", message=f"Not a wave time: {wave}"))

        if role == "backup":
            _STATE["undo"].append(_snapshot(res))
            to_dr["bk"].append(day)
            res.cell[day][i_to] = (wave + " Backup") if wave else _fill_label(res, day, "backup")
            desc = f"Added a {day} backup for {to_dr['name']}"
        elif wave:
            _STATE["undo"].append(_snapshot(res))
            desc = _put_route(res, i_to, to_dr, day, wave)
        elif swap_name:
            i_sw, sw_dr = _find(res, swap_name)
            if sw_dr is None or day not in sw_dr["prim"]:
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"{swap_name} no longer holds a route on {day} - "
                            "close and reopen the editor."))
            label = res.cell[day].get(i_sw, "")
            sw_st, sw_why = _swap_assess(res, sw_dr, label)
            if sw_st == "blocked":
                return json.dumps(dict(ok=False, kind="edit",
                    message="That is a training-pair day - training days can only "
                            "be changed by a rebuild."))
            _STATE["undo"].append(_snapshot(res))
            if sw_st == "warn":
                _STATE["ovr_policy"].add(norm(sw_dr["name"]))
            sw_dr["prim"].remove(day)
            sw_dr["bk"].append(day)
            m = re.match(r"(\d{1,2}:\d{2} [AP]M)", label)
            res.cell[day][i_sw] = (m.group(1) + " Backup") if m else "Backup"
            to_dr["prim"].append(day)
            res.cell[day][i_to] = label
            desc = (f"Added a {day} route for {to_dr['name']} - "
                    f"{sw_dr['name']} stepped down to backup that day")
        elif extra_route:
            _STATE["undo"].append(_snapshot(res))
            label = _fill_label(res, day, "road")
            # Live board (Jose 2026-10-11): the day's route count only moves when
            # set by hand -- one more driver shows as e.g. 35/34
            if not p.get("keep_counts"):
                if label in res.waves[day]:
                    res.waves[day][label] += 1
                res.routes[day] += 1
            to_dr["prim"].append(day)
            res.cell[day][i_to] = label
            desc = (f"Added a {day} route for {to_dr['name']} as an EXTRA route "
                    f"({day} is now {_routes_filled(res, day)}/{res.routes[day]} routes)")
        else:
            if _routes_filled(res, day) >= res.routes[day]:
                return json.dumps(dict(ok=False, kind="edit", full=True,
                    message=f"{day}'s {res.routes[day]} route(s) are already filled. "
                            "Move one of that day's route drivers to backup, or add "
                            "it as an extra route."))
            _STATE["undo"].append(_snapshot(res))
            to_dr["prim"].append(day)
            res.cell[day][i_to] = _fill_label(res, day, "road")
            desc = f"Added a {day} route for {to_dr['name']}"

        desc += _note_override(to_dr, day, st, why)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


# ---- trades (Jose 2026-10-23): two drivers swap shifts --------------------------
# A gives B their (day, role) shift and takes B's (day2, role2) one. Two days: A
# works day2 instead of day, B the other way round. The same day: a route and a
# backup change hands (route counts per wave don't move). Each side is checked
# like a new shift, with both shifts already off the grid.
_RANK = {"ok": 0, "warn": 1, "confirm": 2, "unavail": 3, "blocked": 4}


def _held(res, i, dr, day):
    """(role, label) of the plain route / backup dr holds on `day`, else (None, label)."""
    label = res.cell.get(day, {}).get(i, "")
    if "TRAIN" in label:
        return None, label
    if day in dr["prim"]:
        return "road", label
    if day in dr["bk"]:
        return "backup", label
    return None, label


@contextlib.contextmanager
def _off(res, shifts):
    """Take shifts [(dr, day, role)] off for a rule check, then put the lists back
    exactly (_assess reads only the drivers' day lists)."""
    keep = [(dr, list(dr["prim"]), list(dr["bk"]), list(dr["helper"])) for dr, _, _ in shifts]
    try:
        for dr, day, role in shifts:
            lst = dr["prim"] if role == "road" else dr["helper"] if role == "helper" else dr["bk"]
            if day in lst:
                lst.remove(day)
        yield
    finally:
        for dr, prim, bk, helper in keep:
            dr["prim"][:] = prim
            dr["bk"][:] = bk
            dr["helper"][:] = helper


def _trade_side(res, dr, day, role):
    st, why, _, lim = _assess(res, dr, day, role)
    return dict(status=st, reasons=why, limits=lim)


def trade_options(payload_json):
    """payload: {name, day}. Every shift `name` could trade their route / backup on
    `day` for: [{name, cls, day, role, label, status (the worse side), mine, theirs,
    hours, new_hours, my_hours, my_new_hours}]. mine = name taking that shift, theirs =
    the other driver taking name's."""
    try:
        p = json.loads(payload_json)
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        _take_today(p)
        day = p.get("day")
        i, dr = _find(res, p.get("name") or "")
        if dr is None or day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        role, label = _held(res, i, dr, day)
        if role is None:
            return json.dumps(dict(ok=False, kind="edit",
                message=("That is a training-pair day - training days can only be changed by a rebuild."
                         if "TRAIN" in label else f"{dr['name']} has no route or backup on {day}.")))
        hrs = {"road": res.PH, "backup": res.BH}
        mine0 = _hours(res, dr)
        out = []
        for j, ot in enumerate(res.roster):
            if j == i:
                continue
            for d2 in res.DAYS:
                r2, l2 = _held(res, j, ot, d2)
                if r2 is None or (d2 == day and r2 == role):
                    continue
                with _off(res, [(dr, day, role), (ot, d2, r2)]):
                    mine = _trade_side(res, dr, d2, r2)
                    theirs = _trade_side(res, ot, day, role)
                st = max(mine["status"], theirs["status"], key=_RANK.get)
                h = _hours(res, ot)
                out.append(dict(name=ot["name"], cls=_classify(ot, res), day=d2, role=r2,
                                label=l2, status=st, mine=mine, theirs=theirs,
                                hours=h, new_hours=h - hrs[r2] + hrs[role],
                                my_hours=mine0, my_new_hours=mine0 - hrs[role] + hrs[r2]))
        out.sort(key=lambda c: (_RANK[c["status"]], ALL_DAYS.index(c["day"]), norm(c["name"])))
        return json.dumps(dict(ok=True, name=dr["name"], day=day, role=role, label=label,
                               options=out))
    except Exception:  # noqa: BLE001
        return _crash()


def apply_trade(payload_json):
    """payload: {name, day, with_name, with_day, confirm_unavailable?, confirm_limits?}.
    `name` takes with_name's shift on with_day; with_name takes name's shift on day.
    The confirm flags cover both sides (the UI shows each side's pop-up first)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, d2 = p.get("day"), p.get("with_day")
        i, a = _find(res, p.get("name") or "")
        j, b = _find(res, p.get("with_name") or "")
        if a is None or b is None or i == j or day not in res.DAYS or d2 not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        ra, la = _held(res, i, a, day)
        rb, lb = _held(res, j, b, d2)
        if ra is None or rb is None:
            return json.dumps(dict(ok=False, kind="edit",
                message="One of those shifts changed (or is a training-pair day) - close and reopen the trade."))
        if day == d2 and ra == rb:
            return json.dumps(dict(ok=False, kind="edit", message="Both shifts are the same - nothing to trade."))
        snap = _snapshot(res)
        # both shifts off the grid, then each side gated like a new shift
        for dr, k, dd, lst in ((a, i, day, ra), (b, j, d2, rb)):
            (dr["prim"] if lst == "road" else dr["bk"]).remove(dd)
            res.cell[dd].pop(k, None)
        tags = []
        for dr, dd, rr in ((a, d2, rb), (b, day, ra)):
            err, st, why = _gate(res, dr, dd, rr, p)
            if err:
                _restore(res, snap)
                return err
            tags.append(_note_override(dr, dd, st, why))
        a["prim" if rb == "road" else "bk"].append(d2)
        res.cell[d2][i] = lb
        b["prim" if ra == "road" else "bk"].append(day)
        res.cell[day][j] = la
        what = {"road": "route", "backup": "backup"}
        desc = (f"Traded: {a['name']} takes {b['name']}'s {d2} {what[rb]}{tags[0]}, "
                f"{b['name']} takes {a['name']}'s {day} {what[ra]}{tags[1]}")
        _STATE["undo"].append(snap)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


_WAVE_RE = re.compile(r"(\d{1,2}:\d{2} [AP]M)")
_NEW_WAVE_RE = re.compile(r"^(1[0-2]|[1-9]):[0-5]\d [AP]M$")   # a start time a day can gain


def _wave_filled(res, day, wave):
    """Routes driven in `wave` on `day` (trainees drive; ride-alongs don't)."""
    return sum(1 for v in res.cell[day].values()
               if "Backup" not in v and "TRAIN helper" not in v and _cell_wave(v) == wave)


def _put_route(res, i, dr, day, wave):
    """Give dr a route in `wave` (Live board only). A full wave keeps its count
    (Jose 2026-10-11: counts only change by hand) -- the day just shows over,
    e.g. 35/34. Returns the change-log text."""
    extra = _wave_filled(res, day, wave) >= res.waves[day].get(wave, 0)
    res.waves[day].setdefault(wave, 0)       # a new wave shows in the counts, at 0
    dr["prim"].append(day)
    res.cell[day][i] = wave
    return (f"Added a {day} {wave} route for {dr['name']}"
            + (f" - an EXTRA route ({day} is now {_routes_filled(res, day)}/{res.routes[day]} routes)"
               if extra else ""))


def _short(name):
    p = name.split()
    return p[0] + " " + p[-1] if len(p) > 1 else name


DUTY_LABEL = {"dispatch": "dispatch", "meeting": "a meeting", "trainer": "a trainer day"}


def set_duty(payload_json):
    """payload: {name, day, kind: 'dispatch'|'meeting'|'trainer', with_name?
    (trainer: who they ride along with), time? (meeting, default 1:00 PM),
    confirm_*?}. Live board, 2026-10-06: the duties beside routes. Same rules
    as a shift (hours: dispatch 12h, meeting 2h, trainer 10h)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, kind = p.get("day"), p.get("kind")
        i, dr = _find(res, p.get("name") or "")
        if dr is None or day not in res.DAYS or kind not in DUTY_LABEL:
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        j = tr = None
        if kind == "trainer":
            j, tr = _find(res, p.get("with_name") or "")
            if tr is None or j == i or day not in tr["prim"]:
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"Pick someone who drives a route on {day} to ride along with."))
            if "TRAIN" in res.cell[day].get(j, ""):
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"{tr['name']} already has a trainer on {day}."))
        err, st, why = _gate(res, dr, day, kind, p)
        if err:
            return err
        snap = _snapshot(res)
        if kind == "dispatch":
            dr["extra"].add(day)
            dr["unav"].add(day)
            desc = f"Put {dr['name']} on dispatch {day}"
        elif kind == "meeting":
            t = str(p.get("time") or "1:00 PM").strip()[:12]
            dr["meet"].add(day)
            dr["meet_txt"][day] = f"{t} Meeting"
            dr["unav"].add(day)
            desc = f"Put {dr['name']} in a {t} meeting {day}"
        else:
            w = _cell_wave(res.cell[day].get(j, "")) or res.cell[day].get(j, "")
            dr["helper"].append(day)
            res.cell[day][i] = f"{w} (TRAIN helper w/ {_short(tr['name'])})"
            res.cell[day][j] = f"{w} (TRAIN drives w/ {_short(dr['name'])})"
            res.PAIRLOG = list(res.PAIRLOG) + [(dr["name"], tr["name"], day)]
            desc = f"{dr['name']} trains {tr['name']} {day} {w} (rides along)"
        desc += _note_override(dr, day, st, why)
        _STATE["undo"].append(snap)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def clear_duty(payload_json):
    """payload: {name, day}. Take a driver off dispatch / a meeting / a
    training pair that day (the trainee then drives alone)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day = p.get("day")
        i, dr = _find(res, p.get("name") or "")
        if dr is None or day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        snap = _snapshot(res)
        lab = res.cell[day].get(i, "")
        if "TRAIN" in lab:
            pair = next((t for t in res.PAIRLOG if t[2] == day and norm(dr["name"]) in (norm(t[0]), norm(t[1]))), None)
            if not pair:
                return json.dumps(dict(ok=False, kind="edit", message="Couldn't find that training pair."))
            ti, trn = _find(res, pair[0])
            ni, nee = _find(res, pair[1])
            w = _cell_wave(lab) or ""
            if trn is not None:
                if day in trn["helper"]:
                    trn["helper"].remove(day)
                res.cell[day].pop(ti, None)
            if nee is not None and ni in res.cell[day]:
                res.cell[day][ni] = w
            res.PAIRLOG = [t for t in res.PAIRLOG if t is not pair and tuple(t) != tuple(pair)]
            desc = f"Ended the {day} training pair: {pair[1]} drives alone, {pair[0]} is off that day"
        elif day in dr["extra"]:
            dr["extra"].discard(day)
            dr["unav"].discard(day)
            desc = f"Took {dr['name']} off dispatch {day}"
        elif day in dr["meet"]:
            dr["meet"].discard(day)
            dr["meet_txt"].pop(day, None)
            dr["unav"].discard(day)
            desc = f"Took {dr['name']} out of the {day} meeting"
        else:
            return json.dumps(dict(ok=False, kind="edit", message=f"{dr['name']} has no duty on {day}."))
        _STATE["undo"].append(snap)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


# ---- training pairs from either side (Jose 2026-10-29) ---------------------
# Click the trainee and pick the trainer, or the trainer and pick the trainee -
# anyone, scheduled that day or not. Whatever they had that day turns into the
# pair: a trainer's route / backup becomes the ride-along (no delete + re-add),
# a trainee's backup becomes their route, a free trainee gets one. The wave: the
# trainee's route if they drive one; else the one asked for; else the trainer's
# route (the trainee takes it over, the count doesn't move).
def _pair_state(res, i, dr, day):
    """What a driver holds on `day`, for pairing: 'road' | 'backup' | 'ridealong'
    (a trainer with no trainee yet, e.g. copied from Amazon) | 'paired' | ''."""
    lab = res.cell.get(day, {}).get(i, "")
    if "TRAIN helper w/ ride-along" in lab:
        return "ridealong"
    if "TRAIN" in lab:
        return "paired"
    if day in dr["prim"]:
        return "road"
    if day in dr["bk"]:
        return "backup"
    return ""


def _pair_wave(res, ti, ts, ni, ns, day, wave):
    """The pair's wave, or None when one has to be picked."""
    lab = lambda k: res.cell.get(day, {}).get(k, "")   # noqa: E731
    if ns == "road":
        return _cell_wave(lab(ni))
    if wave:
        return wave
    if ts == "road":
        return _cell_wave(lab(ti))
    return _cell_wave(lab(ni)) or _cell_wave(lab(ti))


_OFF_ROLE = {"road": "road", "backup": "backup", "ridealong": "helper"}


def _pair_shifts(trn, ts, nee, ns, day):
    """The shifts that come off before the pair is checked / put on."""
    out = []
    if ts in _OFF_ROLE:
        out.append((trn, day, _OFF_ROLE[ts]))
    if ns == "backup":
        out.append((nee, day, "backup"))
    return out


def _pair_sides(res, trn, nee, ns, day):
    """(trainer side, trainee side) rule checks, with their shifts already off."""
    t = _trade_side(res, trn, day, "trainer")
    n = (dict(status="ok", reasons=[], limits=[]) if ns == "road"
         else _trade_side(res, nee, day, "road"))
    return t, n


def pair_options(payload_json):
    """payload: {name, day, as: 'trainer'|'trainee'}. Everyone `name` could be
    paired with on `day`: me = name's own side (the same for every pick), and per
    driver {name, cls, hours, current, status, reasons, limits, wave, takes}.
    wave None = one has to be picked; takes = the trainee takes the trainer's route."""
    try:
        p = json.loads(payload_json)
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        _take_today(p)
        day, as_ = p.get("day"), p.get("as")
        i, me = _find(res, p.get("name") or "")
        if me is None or day not in res.DAYS or as_ not in ("trainer", "trainee"):
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        ms = _pair_state(res, i, me, day)
        if ms == "paired" or (ms == "ridealong" and as_ == "trainee"):
            return json.dumps(dict(ok=False, kind="edit",
                message=f"{me['name']} is already in a training pair on {day} - end that pair first."))
        out, mine = [], None
        for j, ot in enumerate(res.roster):
            if j == i:
                continue
            os_ = _pair_state(res, j, ot, day)
            (ti, trn, ts), (ni, nee, ns) = (((i, me, ms), (j, ot, os_)) if as_ == "trainer"
                                            else ((j, ot, os_), (i, me, ms)))
            if os_ == "paired" or (os_ == "ridealong" and as_ == "trainer"):
                side = dict(status="blocked", reasons=["already in a training pair that day"], limits=[])
            else:
                with _off(res, _pair_shifts(trn, ts, nee, ns, day)):
                    t, n = _pair_sides(res, trn, nee, ns, day)
                if mine is None:
                    mine = t if as_ == "trainer" else n
                side = n if as_ == "trainer" else t
            w = _pair_wave(res, ti, ts, ni, ns, day, None)
            h = _hours(res, ot)
            out.append(dict(name=ot["name"], cls=_classify(ot, res), hours=h,
                            road_days=sorted(ot["prim"]), backup_days=sorted(ot["bk"]),
                            current=res.cell.get(day, {}).get(j, ""), state=os_,
                            status=side["status"], reasons=side["reasons"], limits=side["limits"],
                            notes=[], wave=w, takes=(ts == "road" and ns != "road")))
        if mine is None:
            # nobody to check against: my side on its own
            with _off(res, _pair_shifts(me, ms, me, "", day) if as_ == "trainer"
                      else ([(me, day, "backup")] if ms == "backup" else [])):
                mine = (_trade_side(res, me, day, "trainer") if as_ == "trainer"
                        else dict(status="ok", reasons=[], limits=[]) if ms == "road"
                        else _trade_side(res, me, day, "road"))
        # the people already working that day first, then the rules, then the name
        out.sort(key=lambda c: (_RANK[c["status"]] if c["status"] in _RANK else 9,
                                c["state"] not in ("road", "backup"), norm(c["name"])))
        return json.dumps(dict(ok=True, name=me["name"], day=day, role=as_, state=ms,
                               current=res.cell.get(day, {}).get(i, ""), me=mine,
                               waves=sorted(res.waves.get(day, {})), candidates=out))
    except Exception:  # noqa: BLE001
        return _crash()


def set_pair(payload_json):
    """payload: {trainer, trainee, day, wave?, ok_unav?: [names], ok_limits?: [names]}.
    Pair them that day from whatever they had (see above). A day off / 6-day /
    overtime is OK'd per driver; a needs_* refusal names who it's about (who)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day = p.get("day")
        ti, trn = _find(res, p.get("trainer") or "")
        ni, nee = _find(res, p.get("trainee") or "")
        if trn is None or nee is None or ti == ni or day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        ts, ns = _pair_state(res, ti, trn, day), _pair_state(res, ni, nee, day)
        for dr, s, ok in ((trn, ts, ("", "road", "backup", "ridealong")), (nee, ns, ("", "road", "backup"))):
            if s not in ok:
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"{dr['name']} is already in a training pair on {day} - end that pair first."))
        w = _pair_wave(res, ti, ts, ni, ns, day, p.get("wave"))
        if not w or not (w in res.waves[day] or _NEW_WAVE_RE.match(w)):
            return json.dumps(dict(ok=False, kind="needs_wave",
                message=f"Pick the wave {nee['name']} drives on {day}."))
        tw = _cell_wave(res.cell[day].get(ti, ""))
        snap = _snapshot(res)
        for dr, dd, role in _pair_shifts(trn, ts, nee, ns, day):
            dr["prim" if role == "road" else "helper" if role == "helper" else "bk"].remove(dd)
            res.cell[dd].pop(ti if dr is trn else ni, None)
        ok_unav = {norm(x) for x in p.get("ok_unav") or []}
        ok_lim = {norm(x) for x in p.get("ok_limits") or []}
        tags = {}
        for dr, role in ((trn, "trainer"), (nee, "road")):
            if dr is nee and ns == "road":
                continue
            n = norm(dr["name"])
            err, st, why = _gate(res, dr, day, role,
                                 {**p, "confirm_unavailable": n in ok_unav, "confirm_limits": n in ok_lim})
            if err:
                _restore(res, snap)
                e = json.loads(err)
                e.update(who=dr["name"], role=role)
                return json.dumps(e)
            tags[n] = _note_override(dr, day, st, why)
        f_tr, f_ne = trn["name"].split()[0], nee["name"].split()[0]
        took = ts == "road" and ns != "road" and tw == w
        extra = ns != "road" and not took and _wave_filled(res, day, w) >= res.waves[day].get(w, 0)
        res.waves[day].setdefault(w, 0)
        trn["helper"].append(day)
        res.cell[day][ti] = f"{w} (TRAIN helper w/ {_short(nee['name'])})"
        if ns != "road":
            nee["prim"].append(day)
        res.cell[day][ni] = f"{w} (TRAIN drives w/ {_short(trn['name'])})"
        res.PAIRLOG = list(res.PAIRLOG) + [(trn["name"], nee["name"], day)]
        how = []
        if took:
            how.append(f"{f_ne} takes {f_tr}'s route")
        elif ts == "road":
            how.append(f"{f_tr}'s {tw or ''} route left open".replace("  ", " "))
        if ts == "backup":
            how.append(f"{f_tr} was a backup")
        if ns == "backup":
            how.append(f"{f_ne}'s backup made a route")
        if extra:
            how.append(f"an EXTRA route ({day} is now {_routes_filled(res, day)}/{res.routes[day]} routes)")
        desc = (f"{trn['name']} trains {nee['name']} {day} {w} (rides along)"
                + (f" - {', '.join(how)}" if how else "")
                + tags.get(norm(trn["name"]), "") + tags.get(norm(nee["name"]), ""))
        _STATE["undo"].append(snap)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def set_role(payload_json):
    """payload: {name, day, to: 'backup'|'road', confirm_*?}. Turn a driver's
    route that day into a backup (same wave; the route slot is left open), or a
    backup into a route (checked like a new route; a full wave gets one more
    route). Live board, 2026-10-06."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, to = p.get("day"), p.get("to")
        i, dr = _find(res, p.get("name") or "")
        if dr is None or day not in res.DAYS or to not in ("backup", "road"):
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        label = res.cell[day].get(i, "")
        if "TRAIN" in label:
            return json.dumps(dict(ok=False, kind="edit",
                message="That is a training-pair day - training days can only be changed by a rebuild."))
        wave = _cell_wave(label)
        snap = _snapshot(res)
        if to == "backup":
            if day not in dr["prim"]:
                return json.dumps(dict(ok=False, kind="edit", message=f"{dr['name']} has no route on {day}."))
            st, why = _swap_assess(res, dr, label)
            dr["prim"].remove(day)
            dr["bk"].append(day)
            res.cell[day][i] = (wave + " Backup") if wave else "Backup"
            if st == "warn":
                _STATE["ovr_policy"].add(norm(dr["name"]))
            desc = (f"Made {dr['name']}'s {day} {wave or ''} route a backup (route slot left open)"
                    .replace("  ", " "))
            if st == "warn":
                desc += f"  [flagged: {'; '.join(why)}]"
        else:
            if day not in dr["bk"]:
                return json.dumps(dict(ok=False, kind="edit", message=f"{dr['name']} has no backup on {day}."))
            dr["bk"].remove(day)                  # checked as if the backup weren't there
            res.cell[day].pop(i, None)
            err, st, why = _gate(res, dr, day, "road", p)
            if err:
                _restore(res, snap)
                return err
            w = wave if wave in res.waves[day] else _fill_label(res, day, "road")
            desc = _put_route(res, i, dr, day, w).replace("Added a", "Made", 1)
            desc = desc.replace(f" route for {dr['name']}", f" route for {dr['name']} (was a backup)", 1)
            desc += _note_override(dr, day, st, why)
        _STATE["undo"].append(snap)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


# ---- Roster to Amazon: match the Live board to Amazon's routes (Jose 2026-11-12) ----
# The roster bookmark (public/roster.js) counts Amazon's associate rows for the day (every
# service). roster_plan says who should hold the day's routes when the Live board has more or
# fewer route drivers than that, and which route drivers work 6 days in 7 over SIX_SAFE_H hours
# (risk of going over 60 hours). Dispatch ticks what to do in the bookmark's checklist;
# roster_apply makes those changes. Training pairs are never touched (they need a rebuild).
# Who keeps / gets a route: the "Who can work extra?" order - no rule breaks, soft limit,
# overtime, 6 days in 7 over SIX_SAFE_H hours (never picked by itself) - then the board tier,
# then less overtime
# (2026-11-12: within overtime, OT_SAVE_H or more hours less overtime beats tier).
_TIER_RANK = {"Top performer": 0, "Solid": 1, "Fair": 2, "Unrated": 3,
              "Underperforming": 4, "Termination review": 5}
_CLS_RANK = {"most": 1, "free": 2, "exact": 3, "reduced": 4}       # no board tier: the build group
_RP_GROUP = ["no rule breaks", "goes past a soft limit", "overtime", "6 days out of 7",
             "can't (compliance)"]
_RP_NOTE = "to match Amazon"


def _rp_tier(cfg, res, dr):
    t = ((cfg or {}).get("driver_tiers") or {}).get(dr["name"])
    if t in _TIER_RANK:
        return t, _TIER_RANK[t]
    return None, _CLS_RANK.get(_classify(dr, res), 3)


# 6 days in 7 is only a real risk when those 7 days could go over this many hours on the clock
# (Jose 2026-11-15: "the maximum amount of hours does not exceed 54"). At or under it the
# driver ranks like anyone else; once a backup day has passed, the real hours bring it down.
SIX_SAFE_H = 56   # Jose 2026-11-23: 56h or less is fine (was 54)


def _proj_hours(res, dr, day, avg):
    """{date: hours on the clock} if dr drives a route on `day`: real hours for days already
    over (Route Tracker, last week too), the driver's own day length `avg` for route days to
    come, 2h for a backup."""
    hrs = _day_hours(res, dr)
    act = dr.get("h_act") or {}
    for k in ("prim", "helper"):
        for d in dr[k]:
            if d in res.DATEALL and d != day and res.DATEALL[d] not in act:
                dt = res.DATEALL[d]
                hrs[dt] = hrs.get(dt, 0) - res.PH + avg
    dt0 = res.DATEALL[day]
    hrs[dt0] = max(act.get(dt0, 0), avg)
    return hrs


def _six_hours(res, dr, day, avg):
    """(most hours on the clock in any 7 days in a row holding `day` if dr drives a route that
    day, first day of that window) - see _proj_hours."""
    hrs = _proj_hours(res, dr, day, avg)
    dt0 = res.DATEALL[day]
    best, start = -1.0, dt0
    for k in range(7):
        a = dt0 - k * ONE
        tot = sum(hrs.get(a + j * ONE, 0) for j in range(7))
        if tot > best:
            best, start = tot, a
    return round(best, 1), start


def _rp_info(res, cfg, dr, day, wave):
    """dr holding a route on `day` (their own route / backup that day set aside), sorted
    like "Who can work extra?": rank 0 ok, 1 soft limit, 2 overtime, 3 6-day, 4 blocked."""
    p0, b0 = list(dr["prim"]), list(dr["bk"])
    try:
        if day in dr["prim"]:
            dr["prim"].remove(day)
        if day in dr["bk"]:
            dr["bk"].remove(day)
        status, reasons, _, limits = _assess(res, dr, day, "road")
        est, avg = _rp_est(res, dr, day)
        h7, a7 = _six_hours(res, dr, day, avg)
    finally:
        dr["prim"][:], dr["bk"][:] = p0, b0
    off = status == "unavail"
    # a 6th day in 7 only puts a driver first in line for backup when those 7 days could go
    # over SIX_SAFE_H on the clock (Jose 2026-11-15: Owen, 6 days in 7 but ~53h, 3 days this
    # week - kept off a route he could drive with no overtime). Under it he ranks like anyone.
    six = [x for x in limits if x.startswith("6-day:")]
    six_ok = bool(six) and h7 <= SIX_SAFE_H
    other = [x for x in limits if not x.startswith("6-day:")] if six_ok else limits
    if status == "blocked":
        rank = 4
    elif six and not six_ok:
        rank = 3
    elif other:
        rank = 2
    elif status == "warn" or (off and len(reasons) > 1 + len(limits)):
        rank = 1
    else:
        rank = 0
    tier, trank = _rp_tier(cfg, res, dr)
    ot = max(0.0, est - (res.HCAP or 40))
    if rank < 2 and ot > 0:
        rank = 2          # long real days: the rules' 10h plan says no overtime, the clock says yes
    return dict(name=dr["name"], wave=wave, rank=rank, tier=tier, trank=trank,
                hours=_hours(res, dr), off=off, est=est, avg=avg, ot=ot,
                h7=h7, six_ok=six_ok,
                limits=[x for x in reasons if (not off or x != reasons[0])
                        and not (six_ok and x.startswith("6-day:"))][:2])


# Overtime is money (Jose 2026-11-12): among drivers who'd all go into overtime, the one with
# less overtime wins only when it saves this many hours or more; closer than that, tier wins
# (a Fair driver never beats a Top performer to save 1 hour, but does to save 5).
OT_SAVE_H = 3


def _rp_avg_day(res, dr):
    """How long this driver's road days really run: the average real clock-out of their last
    10 full days (Route Tracker, this week and last; > 4h, so backups don't count), or the
    planned PH with fewer than 2 such days."""
    today = _today()
    days = dict(dr.get("h_prev") or {})
    days.update({d: h for d, h in (dr.get("h_act") or {}).items() if d < today})
    full = [h for _, h in sorted(days.items()) if h and h > 2 * res.BH][-10:]
    return sum(full) / len(full) if len(full) >= 2 else res.PH


def _rp_est(res, dr, day):
    """(this week's clock hours if dr drives a route on `day`, their usual day length): days
    already over at their real hours, the rest planned with the driver's own day length for a
    route / training day, BH for a backup or meeting, 12h for dispatch."""
    avg = _rp_avg_day(res, dr)
    act, today = dr.get("h_act") or {}, _today()
    plan = {}
    for k, h in (("prim", avg), ("helper", avg), ("bk", res.BH), ("meet", res.BH), ("extra", DISPATCH_H)):
        for d in dr[k]:
            if d in res.DATEALL and d != day:
                plan[res.DATEALL[d]] = plan.get(res.DATEALL[d], 0) + h
    dt0 = res.DATEALL[day]
    plan[dt0] = avg
    tot = 0.0
    for d in ALL_DAYS:
        dt = res.DATEALL[d]
        if dt in act and dt < today:
            tot += act[dt]
        elif dt in act:
            tot += max(act[dt], plan.get(dt, 0))
        else:
            tot += plan.get(dt, 0)
    return round(tot, 2), round(avg, 2)


def _rp_better(a, b):
    """Should `a` get a route before `b`?"""
    if a["rank"] != b["rank"]:
        return a["rank"] < b["rank"]
    if a["rank"] == 2 and abs(a["ot"] - b["ot"]) >= OT_SAVE_H:
        return a["ot"] < b["ot"]
    return (a["trank"], a["ot"], a["est"], norm(a["name"])) < (b["trank"], b["ot"], b["est"], norm(b["name"]))


def _rp_order(xs):
    """Best first: who gets / keeps a route (picked one at a time with _rp_better)."""
    left, out = list(xs), []
    while left:
        best = left[0]
        for c in left[1:]:
            if _rp_better(c, best):
                best = c
        out.append(best)
        left.remove(best)
    return out


def _rp_why(x):
    s = _RP_GROUP[x["rank"]]
    if x["tier"]:
        s += f"; {x['tier']}"
    s += f"; about {_num(round(x['est']))}h this week with this route (days run ~{_num(round(x['avg'], 1))}h)"
    if x["ot"] > 0:
        s += f", ~{_num(round(x['ot'], 1))}h overtime"
    if x["limits"] and x["rank"] != 2:
        s += f" ({x['limits'][0]})"
    if x.get("six_ok"):
        s += f" (6 days in 7, but about {_num(round(x['h7']))}h in those 7 days - under {SIX_SAFE_H}h)"
    elif x["rank"] == 3 and x.get("h7") is not None:
        s += f" (about {_num(round(x['h7']))}h in those 7 days - over {SIX_SAFE_H}h)"
    return s


def _six_risk(res, dr, day):
    """A 7-day window holding `day` with 6+ worked days whose hours on the clock could go over
    SIX_SAFE_H (real hours for days over, the driver's own day length for days to come;
    Jose 2026-11-15, was "no backup day in it") -> {days, span, hours}, else None."""
    s = _all_worked(res, dr)
    dt = res.DATEALL[day]
    if dt not in s:
        return None
    hrs = _proj_hours(res, dr, day, _rp_avg_day(res, dr))
    for k in range(6, -1, -1):
        a = dt - k * ONE
        wk = [a + j * ONE for j in range(7) if a + j * ONE in s]
        if len(wk) <= _max7d(res):
            continue
        h = sum(hrs.get(a + j * ONE, 0) for j in range(7))
        if h <= SIX_SAFE_H:
            continue
        return dict(days=len(wk), span=f"{a:%a %m/%d}-{a + 6 * ONE:%a %m/%d}", hours=_num(round(h)))
    return None


ALT_BACKUPS = 10      # other drivers offered (unticked) when some route drivers must go to backup


def roster_plan(payload_json):
    """payload: {day, rows: Amazon's associate rows that day (every service) | null}.
    Read-only. Returns {live, rows, diff, short, pairs, people: [{name, role: route | backup,
    rank, tier, est, avg, ot, off}] (every plain route driver and backup, as if on a route that
    day), bh, cap, ot_save, changes: [{id, kind, name, wave, why, checked, with?, with_wave?,
    with_why?}]}:
      kind 'backup' - more route drivers than Amazon rows: this route becomes a backup (ticked);
                      then up to ALT_BACKUPS more, next in line, unticked with alt=True, so
                      dispatch can untick one and tick someone else (Jose 2026-11-15);
      kind 'route'  - fewer: this backup gets a route (ticked; a 6th day is listed unticked);
      kind 'six'    - 6 days in 7 over SIX_SAFE_H hours: make it a backup (unticked), and `with`
                      (the best backup left) takes the route."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        _take_today(p)
        day = p.get("day")
        if day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message=f"{day} is closed on the Live board."))
        rows = p.get("rows")
        rows = rows if isinstance(rows, int) and not isinstance(rows, bool) and rows >= 0 else None
        marks = _STATE["marks"].get(day, {})
        route, backs, pairs = [], [], 0
        for i, label in sorted(res.cell[day].items()):
            dr = res.roster[i]
            if norm(dr["name"]) in marks or "TRAIN helper" in label:
                continue
            w = _cell_wave(label)
            if "TRAIN drives" in label:
                pairs += 1
            elif "Backup" in label:
                if day in dr["bk"]:
                    backs.append(_rp_info(res, cfg, dr, day, w))
            elif w and day in dr["prim"]:
                route.append(_rp_info(res, cfg, dr, day, w))
        live = len(route) + pairs
        diff = live - rows if rows is not None else 0
        changes, used = [], set()

        def ch(kind, x, checked, why):
            used.add(x["name"])
            c = dict(id=f"{kind}:{x['name']}", kind=kind, name=x["name"], wave=x["wave"],
                     why=why, checked=checked)
            changes.append(c)
            return c

        short = 0
        if diff > 0:
            for x in _rp_order(route)[::-1][:diff]:
                ch("backup", x, True, _rp_why(x))
        elif diff < 0:
            need = -diff
            pool = _rp_order([b for b in backs if not b["off"] and b["rank"] <= 2])
            for x in pool[:need]:
                ch("route", x, True, _rp_why(x))
            need -= min(need, len(pool))
            for x in _rp_order([b for b in backs if not b["off"] and b["rank"] == 3])[:need]:
                ch("route", x, False, _rp_why(x) + " - only if you tick it")
                need -= 1
            short = need
        spare = [b for b in _rp_order(backs) if not b["off"] and b["rank"] <= 2]
        for x in _rp_order(route):
            if x["name"] in used:
                continue
            _, dr = _find(res, x["name"])
            r = _six_risk(res, dr, day)
            if not r:
                continue
            c = ch("six", x, False, f"{r['days']} days in 7 ({r['span']}) - "
                                    f"about {r['hours']}h in those 7 days (over {SIX_SAFE_H}h)")
            w = next((b for b in spare if b["name"] not in used), None)
            if w:
                used.add(w["name"])
                c.update({"with": w["name"], "with_wave": w["wave"], "with_why": _rp_why(w)})
        if diff > 0:
            # next in line for backup, unticked: untick a pick, tick one of these instead
            for x in [x for x in _rp_order(route)[::-1] if x["name"] not in used][:ALT_BACKUPS]:
                ch("backup", x, False, _rp_why(x))["alt"] = True
        # (2026-12-09) everyone's numbers, for the Week plan's swaps it makes by itself (Morning
        # operations rosterplan.js autoSwaps): the same ranking facts as the checklist's words
        people = [dict(name=x["name"], role=role, rank=x["rank"], tier=x["tier"], est=x["est"],
                       avg=x["avg"], ot=round(x["ot"], 2), off=x["off"])
                  for role, xs in (("route", route), ("backup", backs)) for x in xs]
        return json.dumps(dict(ok=True, day=day, live=live, rows=rows, diff=diff, short=short,
                               pairs=pairs, changes=changes, people=people, bh=res.BH,
                               cap=res.HCAP or 40, ot_save=OT_SAVE_H), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def _ra_to_backup(res, day, name):
    """A route -> a backup, one route less and one backup more that day. Change-log text or raises ValueError."""
    i, dr = _find(res, name)
    if dr is None:
        raise ValueError("not on the Live board week any more")
    label = res.cell[day].get(i, "")
    if "TRAIN" in label:
        raise ValueError("in a training pair - training days change only with a rebuild")
    if day not in dr["prim"]:
        raise ValueError("has no route that day any more")
    st, why = _swap_assess(res, dr, label)
    wave = _cell_wave(label)
    # an EXTRA route (the wave already over its count) leaves the counts alone, and a backup slot
    # someone left open is filled before a new one is made (Jose 2026-11-14: Enoch's extra route
    # made a backup took Sun from 27 routes to 26 and gave it a 6th backup slot)
    over = wave is not None and _wave_filled(res, day, wave) > res.waves[day].get(wave, 0)
    bk_open = res.backup.get(day, 0) - sum(1 for v in res.cell[day].values() if "Backup" in v)
    dr["prim"].remove(day)
    dr["bk"].append(day)
    res.cell[day][i] = (wave + " Backup") if wave else "Backup"
    if not over and wave in res.waves[day] and res.waves[day][wave] > 0:
        res.waves[day][wave] -= 1
        res.routes[day] = sum(res.waves[day].values())
    if bk_open <= 0:
        res.backup[day] = res.backup.get(day, 0) + 1
    if st == "warn":
        _STATE["ovr_policy"].add(norm(dr["name"]))
    desc = (f"Made {dr['name']}'s {day} {wave or ''} route a backup {_RP_NOTE} "
            f"({day}: {res.routes[day]} routes, {res.backup[day]} backups)").replace("  ", " ")
    return desc + (f"  [flagged: {'; '.join(why)}]" if st == "warn" else "")


def _ra_to_route(res, day, name, p):
    """A backup -> a route in its wave (checked like a new route; the checklist tick is the
    overtime / 6-day pop-up's yes), one route more and one backup less. Raises ValueError."""
    i, dr = _find(res, name)
    if dr is None:
        raise ValueError("not on the Live board week any more")
    if day not in dr["bk"]:
        raise ValueError("isn't a backup that day any more")
    label = res.cell[day].get(i, "")
    wave = _cell_wave(label)
    dr["bk"].remove(day)
    res.cell[day].pop(i, None)
    err, st, why = _gate(res, dr, day, "road", dict(p, confirm_limits=True))
    if err:
        dr["bk"].append(day)
        res.cell[day][i] = label
        e = json.loads(err)
        raise ValueError("asked for the day off" if e.get("kind") == "needs_confirm"
                         else e.get("message") or "the rules said no")
    w = wave if wave in res.waves[day] else _fill_label(res, day, "road")
    _put_route(res, i, dr, day, w)
    if _wave_filled(res, day, w) > res.waves[day].get(w, 0):
        res.waves[day][w] = res.waves[day].get(w, 0) + 1
        res.routes[day] = sum(res.waves[day].values())
    res.backup[day] = max(0, res.backup.get(day, 0) - 1)
    return (f"Made {dr['name']}'s {day} backup a {w} route {_RP_NOTE} "
            f"({day}: {res.routes[day]} routes, {res.backup[day]} backups)") + _note_override(dr, day, st, why)


def roster_apply(payload_json):
    """payload: {day, picks: [{kind: backup|route|six, name, with?}]} - the roster_plan
    changes dispatch ticked. One undo step for all of them; each pick's result in
    report['roster_results'] = [{name, kind, ok, why?, with?, with_ok?, with_why?}]."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        _take_today(p)
        day, picks = p.get("day"), p.get("picks")
        if day not in res.DAYS or not isinstance(picks, list) or len(picks) > 100:
            return json.dumps(dict(ok=False, kind="edit", message="Bad request."))
        snap = _snapshot(res)
        out, any_ok = [], False
        for pk in picks:
            kind, name = (pk or {}).get("kind"), str((pk or {}).get("name") or "")
            r = dict(name=name, kind=kind, ok=False)
            try:
                if kind in ("backup", "six"):
                    _STATE["edits"].append(_ra_to_backup(res, day, name))
                elif kind == "route":
                    _STATE["_last_resort"] = bool((pk or {}).get("last_resort"))
                    try:
                        _STATE["edits"].append(_ra_to_route(res, day, name, p))
                    finally:
                        _STATE.pop("_last_resort", None)
                else:
                    raise ValueError("unknown change")
                r["ok"] = any_ok = True
            except ValueError as e:
                r["why"] = str(e)
            other = (pk or {}).get("with")
            if kind == "six" and r["ok"] and other:
                r["with"] = other
                try:
                    _STATE["edits"].append(_ra_to_route(res, day, str(other), p))
                    r["with_ok"] = True
                except ValueError as e:
                    r["with_ok"], r["with_why"] = False, str(e)
            out.append(r)
        if any_ok:
            _STATE["undo"].append(snap)
        else:
            _restore(res, snap)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        rep = _report(cfg, res, chk)
        rep["roster_results"] = out
        return json.dumps(rep, default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def _cell_wave(v):
    m = _WAVE_RE.match(str(v or ""))
    return m.group(1) if m else None


def wave_options(payload_json):
    """payload: {day, name}. Where could this driver's shift on `day` move,
    wave-wise? Roads keep exact per-wave counts, so moving means SWAPPING
    labels with a driver already in the target wave — each option lists them.
    Backup labels don't affect route counts, so backups relabel freely."""
    try:
        p = json.loads(payload_json)
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        day = p.get("day")
        if day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message=f"Bad day: {day}"))
        i, dr = _find(res, p.get("name") or "")
        if dr is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Driver not found: {p.get('name')}"))
        label = res.cell[day].get(i, "")
        pair = "TRAIN" in label           # moves together with its partner (apply_wave move_count)
        role = ("pair" if pair else "backup" if day in dr["bk"]
                else "road" if day in dr["prim"] else None)
        if role is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"{dr['name']} has no route or backup on {day}."))
        partner = None
        if pair:
            j0, ot = _pair_of(res, day, i, dr)
            if j0 is False:
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"Couldn't find {dr['name']}'s training partner on {day}."))
            partner = ot["name"] if ot is not None else None
        cur = _cell_wave(label)
        out = []
        for t in res.waves[day]:
            if t == cur:
                continue
            if role == "backup":
                out.append(dict(wave=t, swap_with=None))
                continue
            if pair:                          # no swaps for a pair, just the move
                out.append(dict(wave=t, swap_with=[], count=res.waves[day][t],
                                filled=_wave_filled(res, day, t)))
                continue
            occ = []
            for j, other in enumerate(res.roster):
                v = res.cell[day].get(j, "")
                if j == i or "Backup" in v or "TRAIN" in v:
                    continue
                if _cell_wave(v) == t:
                    occ.append(dict(name=other["name"], cls=_classify(other, res),
                                    hours=_hours(res, other)))
            occ.sort(key=lambda c: norm(c["name"]))
            out.append(dict(wave=t, swap_with=occ, count=res.waves[day][t],
                            filled=_wave_filled(res, day, t)))
        # for a move with its count (apply_wave move_count): does their count go along?
        cnt = res.waves[day].get(cur, 0) if cur else 0
        drives = role == "road" or (pair and (
            "TRAIN drives" in label or (partner and "TRAIN drives" in res.cell[day].get(_find(res, partner)[0], ""))))
        carry = bool(drives) and cur is not None and cnt >= 1 and cnt >= _wave_filled(res, day, cur)
        return json.dumps(dict(ok=True, day=day, name=dr["name"], role=role, partner=partner,
                               current=cur, waves=out, carry=carry, drives=bool(drives),
                               count=cnt, filled=_wave_filled(res, day, cur) if cur else 0))
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


def apply_wave(payload_json):
    """payload: {day, name, wave, swap_name?, move_count?, note?}. Move the driver's
    shift on `day` into `wave`. Backups just relabel. A route either swaps times
    with `swap_name` (a plain-route holder of the target wave), or -- move_count
    (the Roster bookmark 2026-10-23, the Live board's "Move here" 2026-10-29) --
    moves alone and its route count goes with it: one less at their wave, one
    more at `wave`, the day's total stays (Jose: the day's waves change every day,
    the counts set when the week was built shouldn't be fought). A driver who was
    an extra at their wave (it had more drivers than routes) takes no count along:
    their old wave just stops being over. With move_count `wave` may be a start
    time the day has no wave at yet. `note` goes in the log line."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, wave = p.get("day"), p.get("wave")
        new_wave = (p.get("move_count") and day in res.DAYS and isinstance(wave, str)
                    and wave not in res.waves[day] and _NEW_WAVE_RE.match(wave))
        if day not in res.DAYS or (wave not in res.waves[day] and not new_wave):
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Bad wave: {day} / {wave}"))
        i, dr = _find(res, p.get("name") or "")
        if dr is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Driver not found: {p.get('name')}"))
        label = res.cell[day].get(i, "")
        cur = _cell_wave(label)
        if cur == wave:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"{dr['name']} is already in the {wave} wave."))
        if "TRAIN" in label:
            if not p.get("move_count"):
                return json.dumps(dict(ok=False, kind="edit",
                    message="A training pair moves together - use Move (not a swap)."))
            return _move_pair(res, cfg, day, i, dr, cur, wave, p)

        if day in dr["bk"]:
            _STATE["undo"].append(_snapshot(res))
            res.cell[day][i] = wave + " Backup"
            desc = f"Moved {dr['name']}'s {day} backup to the {wave} wave"
        elif day in dr["prim"] and p.get("move_count"):
            _STATE["undo"].append(_snapshot(res))
            a = res.waves[day].get(cur, 0) if cur else 0
            b = res.waves[day].get(wave, 0)
            # their count goes along unless they were over their wave's count (an extra)
            carry = cur is not None and a >= 1 and a >= _wave_filled(res, day, cur)
            res.cell[day][i] = wave
            if carry:
                res.waves[day][cur] = a - 1
            res.waves[day][wave] = b + 1 if carry else b
            note = str(p.get("note") or "").strip()[:80]
            desc = (f"Moved {dr['name']} {day} {cur or 'route'} -> {wave}" + (f" {note}" if note else "")
                    + (f" (routes {cur} {a}->{a - 1}, {wave} {b}->{b + 1})" if carry
                       else f" (an extra route - {wave} is now {_wave_filled(res, day, wave)}/{b})"))
        elif day in dr["prim"]:
            j, sw = _find(res, p.get("swap_name") or "")
            vj = res.cell[day].get(j, "") if sw is not None else ""
            if sw is None or "Backup" in vj or "TRAIN" in vj or _cell_wave(vj) != wave:
                return json.dumps(dict(ok=False, kind="edit",
                    message=f"Pick who in the {wave} wave trades times - route "
                            "counts per wave must stay exact."))
            _STATE["undo"].append(_snapshot(res))
            res.cell[day][i] = wave
            res.cell[day][j] = cur
            desc = (f"Swapped {day} waves: {dr['name']} -> {wave}, "
                    f"{sw['name']} -> {cur}")
        else:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"{dr['name']} has no route or backup on {day}."))

        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


def _pair_of(res, day, i, dr):
    """The other cell index of dr's training pair on `day`: (j, partner) --
    (None, None) for a trainer riding along with nobody named, (False, None)
    when the pair can't be found."""
    lab = res.cell[day].get(i, "")
    if "ride-along" in lab:
        return None, None
    pair = next((t for t in res.PAIRLOG if t[2] == day
                 and norm(dr["name"]) in (norm(t[0]), norm(t[1]))), None)
    if pair:
        other = pair[1] if norm(pair[0]) == norm(dr["name"]) else pair[0]
        j, ot = _find(res, other)
        if ot is not None and "TRAIN" in res.cell[day].get(j, ""):
            return j, ot
    # no log entry (an older save): the partner named in the cell, pointing back at dr
    m = re.search(r"w/ ([^)]+)\)", lab)
    for j, other in enumerate(res.roster):
        v = res.cell[day].get(j, "")
        if j != i and "TRAIN" in v and m and _short(other["name"]) == m.group(1) \
                and f"w/ {_short(dr['name'])})" in v:
            return j, other
    return False, None


def _move_pair(res, cfg, day, i, dr, cur, wave, p):
    """apply_wave move_count on a training-pair day (Jose 2026-10-29): the
    trainee and trainer move together; the driving one's route count goes along
    like any route (see apply_wave)."""
    j, ot = _pair_of(res, day, i, dr)
    if j is False:
        return json.dumps(dict(ok=False, kind="edit",
            message=f"Couldn't find {dr['name']}'s training partner on {day}."))
    if j is not None and _cell_wave(res.cell[day].get(j, "")) != cur:
        return json.dumps(dict(ok=False, kind="edit",
            message=f"{dr['name']} and {ot['name']} aren't at the same start time on {day}."))
    idx = [i] + ([j] if j is not None else [])
    drv = next((k for k in idx if "TRAIN drives" in res.cell[day].get(k, "")), None)
    _STATE["undo"].append(_snapshot(res))
    a = res.waves[day].get(cur, 0) if cur else 0
    b = res.waves[day].get(wave, 0)
    carry = drv is not None and cur is not None and a >= 1 and a >= _wave_filled(res, day, cur)
    for k in idx:
        v = res.cell[day][k]
        res.cell[day][k] = wave + v[len(cur):] if cur and v.startswith(cur) else v
    if carry:
        res.waves[day][cur] = a - 1
    if drv is not None:
        res.waves[day][wave] = b + 1 if carry else b
    who = f"{dr['name']} + {ot['name']}" if ot is not None else dr["name"]
    note = str(p.get("note") or "").strip()[:80]
    desc = (f"Moved the {day} training pair {who} {cur} -> {wave}" + (f" {note}" if note else "")
            + ("" if drv is None
               else f" (routes {cur} {a}->{a - 1}, {wave} {b}->{b + 1})" if carry
               else f" (an extra route - {wave} is now {_wave_filled(res, day, wave)}/{b})"))
    _STATE["edits"].append(desc)
    chk = _verify(res)
    res.infeasible = _recount_short(res, chk)
    _save_out(res)
    return json.dumps(_report(cfg, res, chk), default=str)


def set_counts(payload_json):
    """payload: {day, waves: {wave: n}, backup: n}. Set how many routes each of
    the day's waves has (and so the day's total) and how many backups -- the
    Live board's day header (Jose 2026-10-09: adding drivers to a full wave
    keeps raising the count, and Amazon's real number had no way back in).
    A wave may go below the drivers already in it (Jose 2026-10-29: no fighting
    the board) -- it just shows over, e.g. 5/4. Waves not named keep their count."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day = p.get("day")
        if day not in res.DAYS:
            return json.dumps(dict(ok=False, kind="edit", message=f"{day} is closed."))

        def _whole(v):
            return isinstance(v, int) and not isinstance(v, bool) and v >= 0

        want = p.get("waves") or {}
        if not isinstance(want, dict):
            return json.dumps(dict(ok=False, kind="edit", message="Bad wave counts."))
        for w, n in want.items():
            if w not in res.waves[day]:
                return json.dumps(dict(ok=False, kind="edit",
                                       message=f"{day} has no {w} wave."))
            if not _whole(n):
                return json.dumps(dict(ok=False, kind="edit",
                                       message=f"{w}: enter a whole number, 0 or more."))
        bk = p.get("backup", res.backup.get(day, 0))
        if not _whole(bk):
            return json.dumps(dict(ok=False, kind="edit", message="Backups: enter a whole number, 0 or more."))

        old_r, old_b = res.routes.get(day, 0), res.backup.get(day, 0)
        new_w = {w: want.get(w, n) for w, n in res.waves[day].items()}
        new_r = sum(new_w.values())
        if new_w == res.waves[day] and bk == old_b:
            return json.dumps(dict(ok=False, kind="edit", message="Nothing changed."))
        _STATE["undo"].append(_snapshot(res))
        changed = [f"{w} {res.waves[day][w]}->{n}" for w, n in new_w.items() if n != res.waves[day][w]]
        res.waves[day].update(new_w)
        res.routes[day] = new_r
        res.backup[day] = bk
        parts = []
        if new_r != old_r or changed:
            parts.append(f"{new_r} routes (was {old_r}" + (f"; {', '.join(changed)}" if changed else "") + ")")
        if bk != old_b:
            parts.append(f"{bk} backups (was {old_b})")
        desc = f"Set {day} to " + " and ".join(parts)
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def undo_last(payload_json):  # noqa: ARG001 - uniform (json in, json out) signature
    """Restore the state saved before the most recent edit, re-verify, and
    rewrite the xlsx."""
    try:
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        if not _STATE["undo"]:
            return json.dumps(dict(ok=False, kind="edit",
                                   message="Nothing to undo."))
        _restore(res, _STATE["undo"].pop())
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        import traceback
        return json.dumps(dict(ok=False, kind="crash",
                               message=traceback.format_exc()))


# ------------------------------------------------------------- live board ----
def _save_out(res):
    """Rewrite the workbook after an edit -- the wizard slot only; the Live
    board asks for it on demand (export_xlsx) so edits stay quick."""
    if _STATE.get("write", True):
        write_xlsx(res)


def _enc(o):
    """Python value -> JSON-safe value that _dec() turns back into the same
    thing (sets, tuples, dates, int-keyed dicts survive the round trip)."""
    if o is None or isinstance(o, (bool, int, float, str)):
        return o
    if isinstance(o, datetime.datetime):
        return {"$dt": o.isoformat()}
    if isinstance(o, datetime.date):
        return {"$d": o.isoformat()}
    if isinstance(o, (set, frozenset)):
        return {"$s": [_enc(x) for x in o]}
    if isinstance(o, tuple):
        return {"$t": [_enc(x) for x in o]}
    if isinstance(o, list):
        return [_enc(x) for x in o]
    if isinstance(o, dict):
        if all(isinstance(k, str) and not k.startswith("$") for k in o):
            return {k: _enc(v) for k, v in o.items()}
        return {"$m": [[_enc(k), _enc(v)] for k, v in o.items()]}
    raise TypeError(f"can't save a {type(o).__name__} in the live schedule")


def _dec(o):
    if isinstance(o, list):
        return [_dec(x) for x in o]
    if isinstance(o, dict):
        if len(o) == 1:
            (k, v), = o.items()
            if k == "$d":
                return datetime.date.fromisoformat(v)
            if k == "$dt":
                return datetime.datetime.fromisoformat(v)
            if k == "$s":
                return {_dec(x) for x in v}
            if k == "$t":
                return tuple(_dec(x) for x in v)
            if k == "$m":
                return {_dec(a): _dec(b) for a, b in v}
        return {k: _dec(v) for k, v in o.items()}
    return o


def _crash():
    import traceback
    return json.dumps(dict(ok=False, kind="crash", message=traceback.format_exc()))


def export_state(payload_json):  # noqa: ARG001
    """The current slot's whole schedule as one JSON string -- what the Live
    board saves to Firestore and load_state() reads back."""
    try:
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        st = dict(v=1, res=_enc(res.__dict__), edits=list(_STATE["edits"]),
                  ovr_unav=[list(x) for x in sorted(_STATE["ovr_unav"])],
                  ovr_policy=sorted(_STATE["ovr_policy"]),
                  ovr_limits=sorted(_STATE.get("ovr_limits", set())),
                  ovr_7day=sorted(_STATE.get("ovr_7day", set())),
                  marks=_STATE["marks"],
                  rt=_enc(_STATE.get("rt") or {}), rt_off=_enc(_STATE.get("rt_off") or set()))
        return json.dumps(dict(ok=True, state=json.dumps(st, separators=(",", ":"))))
    except Exception:  # noqa: BLE001
        return _crash()


def load_state(payload_json):
    """payload: {state, out?, today?: ISO (the board's date), prev_worked?: {name: [ISO dates]},
    prev_hours?: {name: {ISO date: hours}}, prev_duty?: {name: {ISO date: hours}} (see
    _set_prev_duty), actual?: [see _apply_actual]}. Rehydrate a
    saved week into the current slot. prev_worked (last week's REAL worked
    days, from its own Live board) replaces the tail read from the uploaded
    file, so a midweek extra shift last Saturday still counts toward this
    week's days-in-a-row."""
    try:
        p = json.loads(payload_json)
        st = json.loads(p["state"])
        if st.get("v") != 1:
            return json.dumps(dict(ok=False, kind="edit",
                message="This saved week was made by a newer version of the app - reload the page."))
        res = Result(**_dec(st["res"]))
        # a week saved before the Drivers-page preferences (2026-10): defaults
        for dr in res.roster:
            dr.setdefault("unav_why", {})
            dr.setdefault("max_days", None)
            dr.setdefault("max_row", None)
            dr.setdefault("soft_max_days", None)      # soft prefs (2026-10-19)
            dr.setdefault("likes_ot", False)
        for k, v in (("prefs_unmatched", []), ("KEEPT", set()), ("PREFD", {}), ("LIKED", {}),
                     ("OTPREF", set())):
            if not hasattr(res, k):
                setattr(res, k, v)
        res.cfg["out"] = p.get("out") or res.cfg.get("out") or "/work/live.xlsx"
        pw = p.get("prev_worked")
        if pw:
            start = res.DATEALL["Sun"]
            lo = start - 7 * ONE
            byn = {norm(k): {datetime.date.fromisoformat(x) for x in v} for k, v in pw.items()}
            for dr in res.roster:
                got = byn.get(norm(dr["name"]))
                if got is not None:
                    dr["w_prev"] = {x for x in got if lo <= x < start}
        ph = p.get("prev_hours")
        if ph:
            start = res.DATEALL["Sun"]
            lo = start - 7 * ONE
            byn = {norm(k): v for k, v in ph.items()}
            for dr in res.roster:
                got = byn.get(norm(dr["name"]))
                if got is not None:
                    dr["h_prev"] = {datetime.date.fromisoformat(k): _num(h) for k, h in got.items()
                                    if lo <= datetime.date.fromisoformat(k) < start and h}
        _STATE["today"] = None
        _take_today(p)            # before the hours: "a day that's over" uses it (Jose 2026-10-08)
        _set_prev_duty(res, p.get("prev_duty"))   # last week's meetings / Dispatch (2026-12-04)
        _apply_actual(res, p.get("actual"))
        _STATE.update(cfg=res.cfg, res=res, edits=list(st.get("edits", [])), undo=[],
                      ovr_unav={tuple(x) for x in st.get("ovr_unav", [])},
                      ovr_policy=set(st.get("ovr_policy", [])),
                      ovr_limits=set(st.get("ovr_limits", [])),
                      ovr_7day=set(st.get("ovr_7day", [])),
                      marks=st.get("marks") or {},
                      # what sync_actual added / what a human took off since (Jose 2026-10-08)
                      rt=_dec(st["rt"]) if st.get("rt") else {},
                      rt_off=_dec(st["rt_off"]) if st.get("rt_off") else set())
        chk = _verify(res)
        res.infeasible = ([ln for ln in res.infeasible if not ln.startswith(("P1 ", "P2 "))]
                          + _recount_short(res, chk))
        _save_out(res)            # the builder's slot: a reloaded page gets its workbook back (2026-10-23)
        return json.dumps(_report(res.cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def export_xlsx(payload_json):  # noqa: ARG001
    """Write the current slot's workbook to cfg['out'] now."""
    try:
        res = _STATE.get("res")
        if res is None:
            return _no_state()
        with contextlib.redirect_stdout(io.StringIO()):
            write_xlsx(res)
        return json.dumps(dict(ok=True, out=res.cfg["out"]))
    except Exception:  # noqa: BLE001
        return _crash()


def apply_mark(payload_json):
    """payload: {name, day, kind: 'callout'|'noshow'|'off', note?}. Record
    that a driver won't work `day`. Their route/backup that day comes off and
    the slot is left OPEN (the board shows the gap to fill); for the rules the
    day then counts as a day off (overridable with the typed confirm)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day, kind = p.get("day"), p.get("kind")
        if day not in res.DAYS or kind not in MARK_LABEL or kind == "left":
            return json.dumps(dict(ok=False, kind="edit", message=f"Bad mark: {day} / {kind}"))
        i, dr = _find(res, p.get("name") or "")
        if dr is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Driver not found: {p.get('name')}"))
        n = norm(dr["name"])
        if n in _STATE["marks"].get(day, {}):
            return json.dumps(dict(ok=False, kind="edit",
                message=f"{dr['name']} is already marked on {day}."))
        label = res.cell[day].get(i, "")
        if "TRAIN" in label:
            return json.dumps(dict(ok=False, kind="edit",
                message="That is a training-pair day - training days can only "
                        "be changed by a rebuild."))
        _STATE["undo"].append(_snapshot(res))
        was = ""
        if day in dr["prim"]:
            dr["prim"].remove(day)
            was = f"{label} route" if label else "route"
            res.cell[day].pop(i, None)
        elif day in dr["bk"]:
            dr["bk"].remove(day)
            was = label or "Backup"
            res.cell[day].pop(i, None)
        note = str(p.get("note") or "").strip()[:200]
        _STATE["marks"].setdefault(day, {})[n] = dict(
            name=dr["name"], kind=kind, was=was, note=note)
        desc = f"{dr['name']}: {MARK_LABEL[kind].lower()} {day}"
        if was:
            desc += f" (was {was} - slot left open)"
        if note:
            desc += f" - {note}"
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def _put_back(was):
    """A mark's `was` -> apply_add's {role, wave?}, or None (no shift that day). '10:45 AM route' -> a
    route in that wave, '10:45 AM Backup' / 'Backup' -> a backup (same as the Hub's schedule_unmark.py)."""
    was = str(was or "").strip()
    if not was or was in ("Dispatch",) or "Meeting" in was:
        return None
    m = re.match(r"(\d{1,2}:\d{2} [AP]M)", was)
    role = "backup" if "backup" in was.lower() else "road"
    if m:
        return dict(role=role, wave=m.group(1))
    # a route with no wave: one more on the day if it's full (the counts stay as set)
    return dict(role=role, **({"extra_route": True, "keep_counts": True} if role == "road" else {}))


def clear_mark(payload_json):
    """payload: {name, day, restore?}. Remove a call-out / no-show / day-off mark. Without
    `restore` the shift it freed is NOT put back. With `restore` (Jose 2026-12-08: they called
    off, then changed their mind) the shift the mark took (`was`) goes back to them - a full
    wave just shows one over, like any added route; their own shift, so the hour pop-ups don't
    ask again. One undo step for both. If the rules refuse the shift, the mark is still cleared
    and the change log says the shift wasn't put back."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        day = p.get("day")
        n = norm(p.get("name") or "")
        mk = _STATE["marks"].get(day, {}).get(n)
        if not mk:
            return json.dumps(dict(ok=False, kind="edit",
                message=f"No mark for {p.get('name')} on {day}."))
        _STATE["undo"].append(_snapshot(res))
        del _STATE["marks"][day][n]
        if not _STATE["marks"][day]:
            del _STATE["marks"][day]
        _STATE["edits"].append(f"Cleared {mk['name']}'s "
                               f"{MARK_LABEL.get(mk['kind'], mk['kind']).lower()} mark on {day}")
        back = _put_back(mk.get("was")) if p.get("restore") and mk.get("kind") != "left" else None
        if back:
            i, dr = _find(res, mk["name"])
            if dr is not None and not res.cell[day].get(i):
                depth = len(_STATE["undo"])
                a = json.loads(apply_add(json.dumps(dict(name=mk["name"], day=day, **back,
                                                         confirm_limits=True, confirm_unavailable=True))))
                del _STATE["undo"][depth:]            # one undo step: back to before the clear
                if a.get("ok") is False:
                    _STATE["edits"].append(f"{mk['name']}'s {day} {mk['was']} was not put back: "
                                           f"{str(a.get('message'))[:200]}")
                else:
                    return json.dumps(a, default=str)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def set_left(payload_json):
    """payload: {name, day, note?}. The driver left the company (quit / fired, Jose
    2026-10-09): from `day` on, every shift they had comes off and its slot is left OPEN,
    so nothing of it counts (hours, fills, rules). Each open day gets a 'left' mark that
    keeps the shift it took (`was`) - the board draws it as an empty outline so dispatch
    sees what to cover - and blocks giving them anything new. Days before `day` stay as
    they are. A training-pair day can't come off this way (a rebuild changes those)."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        start = p.get("day")
        if start not in ALL_DAYS:
            return json.dumps(dict(ok=False, kind="edit", message=f"Bad day: {start}"))
        i, dr = _find(res, p.get("name") or "")
        if dr is None:
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"Driver not found: {p.get('name')}"))
        n = norm(dr["name"])
        days = [d for d in ALL_DAYS[ALL_DAYS.index(start):] if d in res.DAYS]
        if days and all((_STATE["marks"].get(d, {}).get(n) or {}).get("kind") == "left" for d in days):
            return json.dumps(dict(ok=False, kind="edit",
                message=f"{dr['name']} is already marked as left from {start}."))
        train = [d for d in days if "TRAIN" in res.cell[d].get(i, "")]
        if train:
            return json.dumps(dict(ok=False, kind="edit",
                message=f"{dr['name']} has a training-pair day on {', '.join(train)} - "
                        "training days can only be changed by a rebuild."))
        _STATE["undo"].append(_snapshot(res))
        note = str(p.get("note") or "").strip()[:200]
        took = []
        for d in days:
            label = res.cell[d].get(i, "")
            was = ""
            if d in dr["prim"]:
                dr["prim"].remove(d)
                was = f"{label} route" if label else "Route"
            elif d in dr["bk"]:
                dr["bk"].remove(d)
                was = label or "Backup"
            if d in dr["extra"]:
                dr["extra"].discard(d)
                was = was or "Dispatch"
            if d in dr["meet"]:
                dr["meet"].discard(d)
                was = was or dr["meet_txt"].pop(d, "Meeting")
            res.cell[d].pop(i, None)
            old = _STATE["marks"].get(d, {}).get(n)
            if old and not was:
                was = old.get("was") or ""          # a call-out's freed shift: still theirs to cover
            _STATE["marks"].setdefault(d, {})[n] = dict(name=dr["name"], kind="left", was=was, note=note)
            if was:
                took.append(f"{d} {was}")
        desc = f"{dr['name']} left the company - off the schedule from {start}"
        desc += f" ({', '.join(took)} taken off - slots left open)" if took else " (no shifts left to take off)"
        if note:
            desc += f" - {note}"
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def clear_left(payload_json):
    """payload: {name}. Undo "left the company" (marked by mistake, or they came back): the
    'left' marks go; the shifts they freed are NOT put back - assign them again."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        n = norm(p.get("name") or "")
        hit = [d for d in ALL_DAYS if (_STATE["marks"].get(d, {}).get(n) or {}).get("kind") == "left"]
        if not hit:
            return json.dumps(dict(ok=False, kind="edit",
                message=f"{p.get('name')} isn't marked as left."))
        _STATE["undo"].append(_snapshot(res))
        name = _STATE["marks"][hit[0]][n]["name"]
        for d in hit:
            del _STATE["marks"][d][n]
            if not _STATE["marks"][d]:
                del _STATE["marks"][d]
        _STATE["edits"].append(f"{name} is back on the schedule (no longer marked as left) - "
                               "their old shifts were not put back")
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


def add_driver(payload_json):
    """payload: {name, tid?, hire_date?: ISO}. A driver who isn't on this week's schedule (a new
    hire who wasn't in the uploaded availability file - Jose 2026-10-22: "the live schedule gets
    the active drivers automatically") joins the week as an empty row: no shifts, no submitted
    days off; days before their hire date are Unavailable ("Not hired yet"). Shifts are added as
    for anyone else (and Route Tracker's sync fills the days they already worked). Someone the
    build left out on purpose (the config's exclude list: dispatch / management) is refused -
    unless by_hand: true (the Live board's "Add a driver to this week", 2026-11-30): then they
    join this one week only; the exclude list stays as it is, so future builds still leave them out."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        name = re.sub(r"\s+", " ", str(p.get("name") or "")).strip()
        if not name:
            return json.dumps(dict(ok=False, kind="edit", message="No name given."))
        if on_roster(name, res.roster):
            return json.dumps(dict(ok=False, kind="edit",
                                   message=f"{name} is already on this week's schedule."))
        excluded = on_roster(name, [dict(name=x) for x in (cfg or {}).get("exclude") or []])
        by_hand = p.get("by_hand") is True
        if excluded and not by_hand:
            return json.dumps(dict(ok=False, kind="edit",
                message=f"{name} is left out of this week on purpose (dispatch / management)."))
        _STATE["undo"].append(_snapshot(res))
        dr = driver_row(name, str(p.get("tid") or "").strip())
        dr["w_prev"] = set()
        late = before_hire(res.DATEALL["Sun"], p.get("hire_date"))
        for d in late:
            dr["unav"].add(d)
            dr["unav_why"][d] = "Not hired yet"
        res.roster.append(dr)
        res.idx = {norm(x["name"]): i for i, x in enumerate(res.roster)}
        desc = f"{name} added to the week (on the active roster, not in this week's availability file)"
        if by_hand:   # the Live board's "Add a driver to this week" (card #3573): cfg exclude untouched
            desc = f"{name} added to this week by hand" + (
                " (on the exclude list - stays excluded from future builds)" if excluded else "")
        if late:
            desc += f" - not hired yet on {', '.join(late)}"
        _STATE["edits"].append(desc)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        _save_out(res)
        return json.dumps(_report(cfg, res, chk), default=str)
    except Exception:  # noqa: BLE001
        return _crash()


# ---- Route Tracker -> the schedule itself (Jose 2026-10-08) ----------------------
# sync_actual: for today and days already over, a driver Route Tracker has on a
# route / a backup gets that shift on the schedule IF their cell that day is blank
# (never over a day off, a mark, a duty or another shift - those are reported for a
# human). What it added is remembered in _STATE["rt"] {(norm name, day): {name,
# role, label, extra, date}} (saved with the week) so it can take it back off when
# Route Tracker drops it - only while the cell still holds exactly that. A cell a
# human changed after the sync added it goes to _STATE["rt_off"] {(norm name, day,
# role)}: not added again while Route Tracker still has it (no flip-flop). The sync
# never goes on the undo stack: it is patched into every saved undo snapshot
# instead, so a dispatcher's "Undo my last change" undoes their change, not the sync.
# A plain ROUTE where Route Tracker has a BACKUP (no route from Amazon) becomes a
# backup in the same wave: the day is one route fewer, a day whose backups were all
# filled one backup more. rt keeps kind "swap" + the original cell and the count
# changes (cut, bkx), and it goes back exactly when Route Tracker stops saying
# backup - same "still exactly what sync put there" / rt_off rules (Jose 2026-10-08).
_RT_TIME = re.compile(r'(\d{1,2}):(\d{2})\s*([AP]M)?', re.I)
RT_OFF_WHY = "removed by hand on the schedule — still in Route Tracker"


def _mins(t):
    m = _RT_TIME.search(str(t or ""))
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    if m.group(3):
        h = h % 12 + (12 if m.group(3).upper() == "PM" else 0)
    return h * 60 + mi


def _rt_wave(res, day, role, start):
    """The wave a Route Tracker shift goes in: a route -> the wave equal to its
    start (else the nearest; no start -> the earliest); a backup -> the day's most
    common backup wave, else the earliest. None when the day has no wave times."""
    ws = sorted(res.waves.get(day, {}), key=lambda t: _mins(t) or 0)
    if not ws:
        return None
    if role == "road":
        s = _mins(start)
        return ws[0] if s is None else min(ws, key=lambda t: (abs((_mins(t) or 0) - s), _mins(t) or 0))
    cnt = {t: 0 for t in ws}
    for v in res.cell[day].values():
        if "Backup" in v and _cell_wave(v) in cnt:
            cnt[_cell_wave(v)] += 1
    return max(ws, key=lambda t: (cnt[t], -(_mins(t) or 0)))


def _rt_views(res):
    """The live grid plus every undo snapshot, as the same shape (driver dicts with
    prim/bk/... lists, cell, waves, routes, edits, marks). A snapshot's own "rtx"
    {(n, day): extra?} says whether the route sync put in IT was an extra one
    (the live grid's answer is in _STATE["rt"])."""
    yield dict(assign=res.roster, cell=res.cell, waves=res.waves, routes=res.routes,
               backup=res.backup, edits=_STATE["edits"], marks=_STATE["marks"], rtx=None)
    for s in _STATE["undo"]:
        yield dict(assign=s["assign"], cell=s["cell"], waves=s["waves"], routes=s["routes"],
                   backup=s["backup"], edits=s["edits"], marks=s.get("marks", {}),
                   rtx=s.setdefault("rtx", {}))


def _rt_blank(v, i, n, day):
    a = v["assign"][i]
    return not (any(day in a.get(k, ()) for k in ("prim", "bk", "helper", "extra", "meet", "unav"))
                or n in v["marks"].get(day, {}) or i in v["cell"].get(day, {}))


def _rt_holds(v, i, n, day, pv):
    a = v["assign"][i]
    return (day in a["prim" if pv["role"] == "road" else "bk"] and n not in v["marks"].get(day, {})
            and v["cell"].get(day, {}).get(i) == pv["label"])


def _rt_put(v, i, n, day, pv, desc):
    if v["rtx"] is not None and pv["role"] == "road":     # an undo snapshot: no count raised there either
        v["rtx"][(n, day)] = False
    v["assign"][i]["prim" if pv["role"] == "road" else "bk"].append(day)
    v["cell"].setdefault(day, {})[i] = pv["label"]
    # a full wave keeps its count (Jose 2026-10-11: counts only change by hand)
    v["edits"].append(desc)


def _rt_take(v, i, n, day, pv, desc):
    # older syncs (before 2026-10-11, no "kept") raised the count -- that comes back off
    bumped = pv["extra"] and not pv.get("kept")
    extra = bumped if v["rtx"] is None else v["rtx"].pop((n, day), bumped)
    v["assign"][i]["prim" if pv["role"] == "road" else "bk"].remove(day)
    v["cell"][day].pop(i, None)
    if pv["role"] == "road" and extra:                   # the extra route it made goes too
        w = v["waves"][day]
        if w.get(pv["label"], 0) > 0:
            w[pv["label"]] -= 1
            v["routes"][day] = max(0, v["routes"].get(day, 0) - 1)
            if not w[pv["label"]]:
                del w[pv["label"]]
    v["edits"].append(desc)


def _rt_on_route(v, i, n, day, orig):
    """The view still has the plain route a route->backup starts from."""
    a = v["assign"][i]
    return (day in a["prim"] and day not in a["bk"] and n not in v["marks"].get(day, {})
            and v["cell"].get(day, {}).get(i) == orig)


def _rt_swap(v, i, day, w):
    """Route -> backup in wave w. The wave / day loses the route Amazon didn't give
    (never below what is still driven); a day whose backups were all filled gets one
    more backup (no slot taken from anyone). -> {cut, bkx}: what it changed."""
    cell, wv = v["cell"][day], v["waves"][day]
    fw = sum(1 for x in cell.values() if "Backup" not in x and "TRAIN helper" not in x and _cell_wave(x) == w)
    fd = sum(1 for x in cell.values() if "Backup" not in x and "TRAIN helper" not in x)
    cut = 0 < wv.get(w, 0) and wv.get(w, 0) >= fw and v["routes"].get(day, 0) >= fd
    bkx = sum(1 for x in cell.values() if "Backup" in x) >= v["backup"].get(day, 0)
    a = v["assign"][i]
    a["prim"].remove(day)
    a["bk"].append(day)
    cell[i] = w + " Backup"
    if cut:
        wv[w] -= 1
        v["routes"][day] = v["routes"].get(day, 0) - 1
        if not wv[w]:
            del wv[w]
    if bkx:
        v["backup"][day] = v["backup"].get(day, 0) + 1
    return dict(cut=cut, bkx=bkx)


def _rt_unswap(v, i, n, day, pv, desc):
    """Back to the original route, the counts as they were (this view's own)."""
    x = pv if v["rtx"] is None else v["rtx"].pop((n, day), pv)
    a = v["assign"][i]
    a["bk"].remove(day)
    a["prim"].append(day)
    v["cell"][day][i] = pv["orig"]
    if x["cut"]:
        v["waves"][day][pv["wave"]] = v["waves"][day].get(pv["wave"], 0) + 1
        v["routes"][day] = v["routes"].get(day, 0) + 1
    if x["bkx"]:
        v["backup"][day] = max(0, v["backup"].get(day, 0) - 1)
    v["edits"].append(desc)


# Backup -> route (2026-10-19): Route Tracker shows a scheduled backup ran a route -- he was sent
# out. The day becomes a plain route in wave w, so the counts and hours treat it as one; the
# sync's own record (kind "sent", orig = the backup cell) marks it and takes it back if Route
# Tracker later says he didn't run. Counts only change by hand (Jose 2026-10-11), as set_role does
# it: a full wave just shows one over, the backup slot shows open.
def _rt_on_backup(v, i, n, day, orig):
    """The view still has the backup a backup->route starts from."""
    a = v["assign"][i]
    return (day in a["bk"] and day not in a["prim"] and n not in v["marks"].get(day, {})
            and v["cell"].get(day, {}).get(i) == orig)


def _rt_send(v, i, day, w):
    """Backup -> route in wave w. -> {extra}: the wave was already full (shows over)."""
    cell = v["cell"][day]
    fw = sum(1 for x in cell.values() if "Backup" not in x and "TRAIN helper" not in x and _cell_wave(x) == w)
    a = v["assign"][i]
    a["bk"].remove(day)
    a["prim"].append(day)
    cell[i] = w
    return dict(extra=fw >= v["waves"][day].get(w, 0))


def _rt_unsend(v, i, n, day, pv, desc):
    """Back to the original backup cell -- in an undo snapshot only where the send was applied."""
    if v["rtx"] is not None:
        if (n, day) not in v["rtx"]:
            return
        v["rtx"].pop((n, day))
    a = v["assign"][i]
    a["prim"].remove(day)
    a["bk"].append(day)
    v["cell"][day][i] = pv["orig"]
    v["edits"].append(desc)


def _rt_cell(res, i, dr, day):
    """(kind, cell text) of a driver's day: blank | mark | duty | training | road |
    backup | unavailable."""
    mk = _STATE["marks"].get(day, {}).get(norm(dr["name"]))
    v = res.cell.get(day, {}).get(i, "")
    if mk:
        return "mark", MARK_LABEL.get(mk["kind"], mk["kind"])
    if day in dr["meet"]:
        return "duty", dr["meet_txt"].get(day, "Meeting")
    if day in dr["extra"]:
        return "duty", "Dispatch"
    if "TRAIN" in v or day in dr["helper"]:
        return "training", v
    if day in dr["prim"]:
        return "road", v
    if day in dr["bk"]:
        return "backup", v
    if day in dr["unav"]:
        return "unavailable", "Unavailable"
    return ("blank", "") if i not in res.cell.get(day, {}) else ("road", v)


def _rt_text(pv, day):
    w = _cell_wave(pv["label"]) or ""
    return f"{'route' if pv['role'] == 'road' else 'backup'} {w} on {day}".replace("  ", " ")


def sync_actual(payload_json):
    """payload: {today: 'YYYY-MM-DD', entries: [{name, keys, tid, date: ISO,
    role: 'backup'|'road', start?: 'HH:MM', code?}]} - EVERY driver-day Route
    Tracker has this week through today (one this op added that is missing from
    it is taken back off). Backups also for TOMORROW (2026-10-19, Jose: show backups
    before their hours are logged) - Route Tracker lists them ahead; taken back the
    same way if it drops them. Routes stay today and before. Returns the usual report
    plus changed: bool and data: {applied, removed, skipped, ignored} (a route made a
    backup / put back: kind 'swap', cell = the route). No rule gate: those days
    happened (or dispatch already lined the backup up), and their hours come from h_act."""
    try:
        p = json.loads(payload_json)
        res, cfg = _STATE.get("res"), _STATE.get("cfg")
        if res is None:
            return _no_state()
        if not isinstance(p.get("entries"), list):
            return json.dumps(dict(ok=False, kind="edit", message="sync_actual needs an entries list."))
        _take_today(p)
        today = _today()
        start = res.DATEALL["Sun"]
        byd = {v: k for k, v in res.DATEALL.items()}
        rt = _STATE.setdefault("rt", {})
        rt_off = _STATE.setdefault("rt_off", set())
        was = (dict(rt), set(rt_off))

        # this week's entries through today, one record per driver (TID, else name)
        recs, ignored, by_name = {}, 0, {}
        for e in p["entries"]:
            if not isinstance(e, dict) or e.get("role") not in ("road", "backup"):
                ignored += 1
                continue
            try:
                d = datetime.date.fromisoformat(str(e.get("date"))[:10])
            except Exception:  # noqa: BLE001
                ignored += 1
                continue
            last = today + ONE if e["role"] == "backup" else today    # a backup: tomorrow too (2026-10-19)
            if not start <= d < start + 7 * ONE or d > last:
                ignored += 1
                continue
            tid = str(e.get("tid") or "").strip()
            key = ("t", tid) if tid else ("n", _fl_key(e.get("name")) or norm(str(e.get("name") or "")))
            if not tid and key[1] in by_name:                     # same person, TID on another day
                key = by_name[key[1]]
            r = recs.setdefault(key, dict(name=e.get("name"), tid=tid, keys=set(), days={}))
            r["keys"] |= {str(x) for x in (e.get("keys") or []) if x}
            if tid:
                by_name.setdefault(_fl_key(e.get("name")), key)
            old = r["days"].get(d)
            if old is None or (e["role"] == "road" and old["role"] != "road"):   # a route beats a backup
                r["days"][d] = e
        lst = list(recs.values())
        for r in lst:
            r["keys"] = sorted(r["keys"])
        match = _matcher(lst)                                     # the same match as _apply_actual
        hits = {}
        for i, dr in enumerate(res.roster):
            a = match(dr)
            if a is not None:
                hits.setdefault(id(a), []).append(i)

        applied, removed, skipped = [], [], []

        def skip(name, d, cell, e, kind, reason):
            skipped.append(dict(name=name, date=d.isoformat(), day=byd[d], cell=cell, role=e["role"],
                                reason=reason, kind=kind, code=e.get("code") or ""))

        todo, present, present_r = [], set(), set()
        for r in lst:
            who = hits.get(id(r), [])
            for d, e in sorted(r["days"].items()):
                if not who:
                    skip(r["name"], d, "", e, "unmatched", "not on this week's schedule (name / Transporter ID not found)")
                elif len(who) > 1:
                    skip(r["name"], d, "", e, "ambiguous", "matches more than one driver on the schedule")
                else:
                    n = norm(res.roster[who[0]]["name"])
                    present.add((n, byd[d]))
                    present_r.add((n, byd[d], e["role"]))
                    todo.append((who[0], d, e))

        # 1) what this op added before: a human changed the cell -> forget it (and
        #    don't add it again while Route Tracker has it); Route Tracker dropped it
        #    and the cell still holds it -> take it back off
        for (n, day), pv in sorted(rt.items()):
            i, dr = _find(res, pv["name"])
            views = list(_rt_views(res))
            holds = dr is not None and _rt_holds(views[0], i, n, day, pv)
            swap = pv.get("kind") == "swap"                       # a route sync made a backup
            sent = pv.get("kind") == "sent"                       # a backup sync made a route (2026-10-19)
            # a backup this op added, Route Tracker has a route now: taken back here, added again
            # below as a route (2026-10-19)
            if (((n, day, "backup") in present_r) if swap
                    else ((n, day, "road") in present_r) if sent
                    else ((n, day, "backup") in present_r) if pv["role"] == "backup"
                    else ((n, day) in present)):
                if not holds:
                    del rt[(n, day)]
                    rt_off.add((n, day, pv["role"]))
                continue
            if holds:
                if swap:
                    why = ("Route Tracker has a route now" if (n, day) in present
                           else "no longer a backup in Route Tracker")
                    desc = f"{dr['name']}: {day} back on the {pv['wave']} route — {why}"
                elif sent:
                    why = ("Route Tracker has a backup now" if (n, day) in present
                           else "no route in Route Tracker any more")
                    desc = f"{dr['name']}: {day} back to {pv['orig']} — {why}"
                elif (n, day) in present:                         # our backup, RT has a route now
                    desc = f"{dr['name']}: {_rt_text(pv, day)} removed (Route Tracker has a route now)"
                else:
                    desc = f"{dr['name']}: {_rt_text(pv, day)} removed (no longer in Route Tracker)"
                for v in views:
                    if _rt_holds(v, i, n, day, pv):
                        (_rt_unswap if swap else _rt_unsend if sent else _rt_take)(v, i, n, day, pv, desc)
                removed.append(dict(name=dr["name"], date=pv["date"], day=day, role=pv["role"],
                                    label=pv["label"], **(dict(kind=pv["kind"], cell=pv["orig"])
                                                          if swap or sent else {})))
            del rt[(n, day)]
        rt_off &= present_r                                       # Route Tracker let go of it

        # 2) add what Route Tracker has where the schedule's cell is blank
        for i, d, e in todo:
            dr, day = res.roster[i], byd[d]
            n = norm(dr["name"])
            role = e["role"]
            if day not in res.DAYS:
                skip(dr["name"], d, "", e, "closed", "the schedule has this day closed")
                continue
            kind, cell = _rt_cell(res, i, dr, day)
            if (n, day, role) in rt_off:
                skip(dr["name"], d, cell, e, "removed_by_hand", RT_OFF_WHY)
                continue
            if kind == "blank":
                w = _rt_wave(res, day, role, e.get("start"))
                if w is None:
                    skip(dr["name"], d, cell, e, "closed", "the day has no wave times on the schedule")
                    continue
                if role == "road":
                    extra = _wave_filled(res, day, w) >= res.waves[day].get(w, 0)
                    # kept: the count wasn't raised, so taking it back lowers nothing
                    pv = dict(name=dr["name"], role="road", label=w, extra=extra, kept=True, date=d.isoformat())
                    more = (f" - an EXTRA route ({day} is now {_routes_filled(res, day) + 1}/{res.routes[day]} routes)"
                            if extra else "")
                else:
                    extra = _bk_filled(res, day) >= res.backup.get(day, 0)
                    pv = dict(name=dr["name"], role="backup", label=w + " Backup", extra=extra,
                              date=d.isoformat())
                    more = " - one more backup than planned" if extra else ""
                desc = f"{dr['name']}: {_rt_text(pv, day)} added from Route Tracker{more}"
                for v in _rt_views(res):
                    if _rt_blank(v, i, n, day):
                        _rt_put(v, i, n, day, pv, desc)
                rt[(n, day)] = pv
                applied.append(dict(name=dr["name"], date=d.isoformat(), day=day, role=role,
                                    wave=w, label=pv["label"], extra=extra, code=e.get("code") or ""))
                continue
            why = {"mark": f"{cell.lower()} that day",
                   "duty": "on dispatch that day" if cell == "Dispatch" else "in a meeting that day",
                   "training": "on a training day",
                   "unavailable": "asked for the day off"}.get(kind)
            if kind == "unavailable":
                why = _unav_reason(dr, day, why)
            if kind == "road" and role == "backup" and d > today:
                # tomorrow (2026-10-19): a backup only fills a blank day or agrees with a Backup -
                # a scheduled route is never made a backup ahead, tomorrow's plan can still change
                kind, why = "ahead", ("scheduled on a route tomorrow; Route Tracker has them as a backup"
                                      " (left as is until the day - the plan can still change)")
            elif kind == "road" and role == "backup":
                w = _cell_wave(cell)
                if (w and cell == w and day in dr["prim"] and day not in dr["bk"]
                        and day not in dr["unav"] and w in res.waves.get(day, {})):
                    # 3) a plain route, Route Tracker has a backup: Amazon had fewer routes
                    pv = dict(name=dr["name"], role="backup", kind="swap", label=w + " Backup", wave=w,
                              orig=cell, date=d.isoformat())
                    views = list(_rt_views(res))
                    pv.update(_rt_swap(views[0], i, day, w))
                    desc = (f"{dr['name']}: {day} {w} route made a backup from Route Tracker (no route from Amazon; "
                            f"{day} is {'now' if pv['cut'] else 'still'} {res.routes[day]} routes"
                            f"{'; one more backup than planned' if pv['bkx'] else ''})")
                    views[0]["edits"].append(desc)
                    for v in views[1:]:
                        if _rt_on_route(v, i, n, day, cell):
                            v["rtx"][(n, day)] = _rt_swap(v, i, day, w)
                            v["edits"].append(desc)
                    rt[(n, day)] = pv
                    applied.append(dict(name=dr["name"], date=d.isoformat(), day=day, role=role, wave=w,
                                        label=pv["label"], extra=pv["bkx"], kind="swap", cell=cell,
                                        code=e.get("code") or ""))
                    continue
                kind, why = "conflict", ("scheduled on a route; Route Tracker has them as a backup"
                                         " (not a plain route here - change it by hand)")
            elif kind == "backup" and role == "road":
                # 4) a backup, Route Tracker has a route: he was sent out (2026-10-19) -> a route day,
                #    marked as sent out from backup. The wave: Route Tracker's start, else the backup's own
                bw = _cell_wave(cell)
                w = (_rt_wave(res, day, "road", e.get("start")) if e.get("start") or bw not in res.waves.get(day, {})
                     else bw)
                if w is None:
                    skip(dr["name"], d, cell, e, "closed", "the day has no wave times on the schedule")
                    continue
                pv = dict(name=dr["name"], role="road", kind="sent", label=w, wave=w, orig=cell,
                          date=d.isoformat())
                views = list(_rt_views(res))
                pv.update(_rt_send(views[0], i, day, w))
                desc = (f"{dr['name']}: {day} backup sent out on a {w} route (Route Tracker)"
                        + (f" - an EXTRA route ({day} is now {_routes_filled(res, day)}/{res.routes[day]} routes)"
                           if pv["extra"] else ""))
                views[0]["edits"].append(desc)
                for v in views[1:]:
                    if _rt_on_backup(v, i, n, day, cell):
                        v["rtx"][(n, day)] = _rt_send(v, i, day, w)
                        v["edits"].append(desc)
                rt[(n, day)] = pv
                applied.append(dict(name=dr["name"], date=d.isoformat(), day=day, role=role, wave=w,
                                    label=w, extra=pv["extra"], kind="sent", cell=cell,
                                    code=e.get("code") or ""))
                continue
            elif kind in ("road", "backup"):
                kind, why = "agree", "already on the schedule"
            skip(dr["name"], d, cell, e, kind, why)

        changed = bool(applied or removed) or was != (rt, rt_off)    # bookkeeping counts too (save it)
        chk = _verify(res)
        res.infeasible = _recount_short(res, chk)
        if applied or removed:
            _save_out(res)
        out = _report(cfg, res, chk)
        out.update(changed=changed, data=dict(applied=applied, removed=removed, skipped=skipped,
                                              ignored=ignored))
        return json.dumps(out, default=str)
    except Exception:  # noqa: BLE001
        return _crash()
