#!/usr/bin/env python3
"""Last week's meeting / Dispatch day stays a worked day when Route Tracker's hours come in
(2026-12-04: a driver's Monday EDV meeting dropped out of the tail, so Sunday looked like his
6th day in a row when it was his 7th).

Run:  python tests/prev_duty_test.py
"""
import datetime
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'public', 'solver'))
import runner  # noqa: E402

fails = []


def ok(cond, msg):
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond:
        fails.append(msg)


D = datetime.date.fromisoformat
SUN = D('2026-12-06')
DATEALL = {d: SUN + datetime.timedelta(days=i) for i, d in enumerate(runner.ALL_DAYS)}
runner._STATE['today'] = D('2026-12-04')


def roster():
    # last week from its Live board: meeting Mon 11-30 (2h) + routes Tue-Sat
    tail = {D('2026-11-30'): 2, D('2026-12-01'): 10, D('2026-12-02'): 10, D('2026-12-03'): 10,
            D('2026-12-04'): 10, D('2026-12-05'): 10}
    return [dict(name='Anthony Alan Beal', tid='', prim={'Sun', 'Tue', 'Wed', 'Thu'}, bk=set(), helper=set(),
                 extra=set(), meet=set(), meet_txt={}, unav=set(), w_prev=set(tail), h_prev=dict(tail)),
            # someone else clocked out Mon 11-30, so Route Tracker tracked that day
            dict(name='Other Person', tid='', prim=set(), bk=set(), helper=set(), extra=set(), meet=set(),
                 meet_txt={}, unav=set(), w_prev=set(), h_prev={})]


# Route Tracker knows Anthony (routes Tue-Thu) but has no clock-out for him on the meeting day
actual = [{'name': 'Anthony Alan Beal', 'keys': ['anthony|beal'],
           'days': {'2026-12-01': 8.95, '2026-12-02': 9.82, '2026-12-03': 8.97}},
          {'name': 'Other Person', 'keys': ['other|person'], 'days': {'2026-11-30': 10}}]

print('without last week\'s duty days: the meeting is lost (the old behaviour)')
r = runner.Result(roster=roster(), DATEALL=DATEALL, PH=10)
runner._apply_actual(r, actual)
a = r.roster[0]
ok(D('2026-11-30') not in a['w_prev'], 'meeting day dropped (this is the bug the fix closes)')

print('with prev_duty: the meeting stays a worked day, 2h')
r = runner.Result(roster=roster(), DATEALL=DATEALL, PH=10)
runner._set_prev_duty(r, {'Anthony Alan Beal': {'2026-11-30': 2}})
runner._apply_actual(r, actual)
a = r.roster[0]
ok(D('2026-11-30') in a['w_prev'], 'Mon 11-30 meeting still worked')
ok(a['h_prev'].get(D('2026-11-30')) == 2, 'with its 2 hours')
ok(a['h_prev'].get(D('2026-12-01')) == 8.95, 'real clock-outs still win on route days')
s = set(a['w_prev']) | {DATEALL[d] for d in a['prim']}
run, best, x = 0, 0, D('2026-11-29')
while x <= D('2026-12-12'):
    run = run + 1 if x in s else 0
    best = max(best, run)
    x += datetime.timedelta(days=1)
ok(best == 7, f'Mon 11-30 -> Sun 12-06 is seen as 7 days in a row (got {best})')

print('a duty day with a real clock-out keeps the clock-out')
r = runner.Result(roster=roster(), DATEALL=DATEALL, PH=10)
runner._set_prev_duty(r, {'Anthony Alan Beal': {'2026-11-30': 2}})
act2 = [dict(actual[0], days=dict(actual[0]['days'], **{'2026-11-30': 3.5})), actual[1]]
runner._apply_actual(r, act2)
ok(r.roster[0]['h_prev'].get(D('2026-11-30')) == 3.5, '3.5h clock-out kept')

print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all passed'}")
sys.exit(1 if fails else 0)
