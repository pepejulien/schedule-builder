#!/usr/bin/env python3
"""Call-off taken back (Jose 2026-12-08: "sometimes they change their mind"): clear_mark with
restore puts the shift the mark took back - the same wave route / backup, one undo step.
Without restore the old behavior stays (the slot stays open).

Run:  python tests/gen_fixtures.py   (once)  then  python tests/mark_restore_test.py
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'public', 'solver'))
import runner  # noqa: E402

FIX = os.path.join(HERE, 'fixtures')
fails = []


def ok(cond, msg):
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond:
        fails.append(msg)


def J(fn, payload=None):
    return json.loads(fn(json.dumps(payload or {})))


tmp = tempfile.mkdtemp()
cfg = json.load(open(os.path.join(FIX, 'Week-40-config.json'), encoding='utf-8'))
for k in ('prev_week_file', 'prefs_csv', 'avail_file'):
    cfg[k] = os.path.join(FIX, os.path.basename(cfg[k]))
cfg['out'] = os.path.join(tmp, 'build.xlsx')
cpath = os.path.join(tmp, 'config.json')
json.dump(cfg, open(cpath, 'w', encoding='utf-8'))
runner.use_slot('build')
built = json.loads(runner.run(cpath))
ok(built['ok'], 'build ran')

row = lambda r, name: next(x for x in r['drivers'] if x['name'] == name)
day_of = lambda r, d: next(x for x in r['days'] if x['day'] == d)
plain = lambda c: bool(c) and 'TRAIN' not in c and c not in ('Unavailable', 'Dispatch') and 'Meeting' not in c

# a route driver on Wed, a backup on Thu
road = next(x for x in built['drivers'] if plain(x['cells'].get('Wed')) and 'Backup' not in x['cells']['Wed'])
bk = next(x for x in built['drivers'] if plain(x['cells'].get('Thu')) and 'Backup' in x['cells']['Thu'])
R, B = road['name'], bk['name']
wave = road['cells']['Wed']
filled = day_of(built, 'Wed')['routes_filled']

# 1. call-out, then they change their mind -> the same route comes back
r = J(runner.apply_mark, {'name': R, 'day': 'Wed', 'kind': 'callout', 'note': 'sick'})
ok(r.get('ok') and row(r, R)['cells'].get('Wed', '') in ('', 'Called out'), 'call-out takes the route off')
ok(day_of(r, 'Wed')['routes_filled'] == filled - 1, 'slot open')
r = J(runner.clear_mark, {'name': R, 'day': 'Wed', 'restore': True})
ok(r.get('ok'), 'clear_mark restore ok')
ok(row(r, R)['cells'].get('Wed') == wave, f'route back in the same wave ({wave})')
ok(day_of(r, 'Wed')['routes_filled'] == filled, 'route count back')
ok(not any(m['name'] == R and m['day'] == 'Wed' for m in r['marks']), 'mark gone')
ok(any('Cleared' in e and R in e for e in r['edits']), 'log says cleared')
# one undo step goes back to the call-out
u = J(runner.undo_last)
ok(any(m['name'] == R and m['day'] == 'Wed' and m['kind'] == 'callout' for m in u['marks']), 'one undo -> the call-out again')
ok(row(u, R)['cells'].get('Wed', '') in ('', 'Called out'), 'undo -> route off again')
r = J(runner.clear_mark, {'name': R, 'day': 'Wed', 'restore': True})
ok(row(r, R)['cells'].get('Wed') == wave, 'restore again after undo')

# 2. a backup no-show taken back -> backup again
bw = bk['cells']['Thu']
r = J(runner.apply_mark, {'name': B, 'day': 'Thu', 'kind': 'noshow'})
r = J(runner.clear_mark, {'name': B, 'day': 'Thu', 'restore': True})
ok(r.get('ok') and row(r, B)['cells'].get('Thu') == bw, f'backup back ({bw})')

# 3. the slot was given to someone else meanwhile: still put back (the wave just shows one over)
r = J(runner.apply_mark, {'name': R, 'day': 'Wed', 'kind': 'callout'})
other = next(x for x in r['drivers'] if not x['cells'].get('Wed') and x['name'] not in (R, B))
g = J(runner.apply_add, {'name': other['name'], 'day': 'Wed', 'role': 'road', 'wave': wave.split(' (')[0],
                         'confirm_limits': True, 'confirm_unavailable': True})
r = J(runner.clear_mark, {'name': R, 'day': 'Wed', 'restore': True})
ok(r.get('ok') and row(r, R)['cells'].get('Wed') == wave, 'put back even when the slot was covered')

# 4. no restore: old behavior, the shift stays off
r = J(runner.apply_mark, {'name': B, 'day': 'Thu', 'kind': 'callout'})
r = J(runner.clear_mark, {'name': B, 'day': 'Thu'})
ok(r.get('ok') and not row(r, B)['cells'].get('Thu'), 'plain clear leaves the slot open')

# 5. pure: was -> what goes back
ok(runner._put_back('10:45 AM route') == {'role': 'road', 'wave': '10:45 AM'}, '_put_back route')
ok(runner._put_back('10:25 AM Backup') == {'role': 'backup', 'wave': '10:25 AM'}, '_put_back backup')
ok(runner._put_back('route') == {'role': 'road', 'extra_route': True, 'keep_counts': True}, '_put_back route no wave')
ok(runner._put_back('') is None and runner._put_back('Dispatch') is None, '_put_back nothing')

print('\nFAILED: %d' % len(fails) if fails else '\nall passed')
sys.exit(1 if fails else 0)
