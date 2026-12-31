#!/usr/bin/env python3
"""Plays random games with the first version of the rules (Python) and replays them in game.js.

    python3 tests/parity.py [GAMES]

Every screen of every phone is compared after every single step. Then it judges thousands of
typed answers in both. Uses the JavaScript engine that comes with macOS, so there's nothing to install."""
import json, os, pathlib, random, subprocess, sys, tempfile, zlib
HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from reference.bank import Bank, is_match, normalize
from reference.game import Game
JSC = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc'
CLUES = HERE.parent / 'questions.txt'


class Same:
    """Random numbers that JavaScript can make too."""
    def __init__(self, seed): self.a = seed & 0xffffffff
    def random(self):
        m = 0xffffffff; imul = lambda x, y: (x * y) & m
        self.a = (self.a + 0x6D2B79F5) & m; t = self.a
        t = imul(t ^ t >> 15, t | 1); t ^= (t + imul(t ^ t >> 7, t | 61)) & m
        return ((t ^ t >> 14) & m) / 2 ** 32
    def randrange(self, n): return int(self.random() * n)
    def choice(self, x): x = list(x); return x[self.randrange(len(x))]
    def shuffle(self, x):
        for i in range(len(x) - 1, 0, -1): j = self.randrange(i + 1); x[i], x[j] = x[j], x[i]


class Clock:
    def __init__(self): self.now, self.job = 1000.0, None
    def time(self): return self.now
    def call_later(self, seconds, fn):
        clock = self
        class Job:
            at = clock.now + seconds
            def cancel(me): clock.job = None if clock.job is me else clock.job
            def run(me): clock.job = None; clock.now = me.at; fn()
        self.job = Job(); return self.job
    def advance(self, seconds):
        end = self.now + seconds
        while self.job and self.job.at <= end: self.job.run()
        self.now = end


def screens(g, everyone):
    base = g.view()
    if 'final' in base: base['final']['locked'] = sorted(base['final']['locked'])
    out = [base]
    for pid in everyone:
        v = g.phone_view(pid, base); base['limit'] = v['limit']; me = v['me']
        if me: me = {k: x for k, x in me.items() if k not in ('id', 'categories')}
        out.append(me)
    return zlib.crc32(json.dumps(out, sort_keys=True, separators=(',', ':')).encode())


def play(seed, bank):
    rng, clock, log = random.Random(seed), Clock(), []
    g = Game(bank, clock.call_later, lambda: None, Same(seed), clock=clock.time)
    solo = rng.random() < .3; teams = rng.randint(1, 8 if solo else 4); size = 1 if solo else rng.randint(1, 3)
    ids = ['team%d-phone%d' % (t, p) for t in range(teams) for p in range(size)]; everyone = ids + ['stranger']
    def do(kind, *a):
        if kind == 'phone': r = g.from_phone(*a)
        elif kind == 'tv': r = g.from_tv(*a)
        elif kind == 'conn': r = g.connected(*a)
        elif kind == 'host': r = g.pick_host() and None
        else: r = clock.advance(*a)
        log.append([kind, *a, r if isinstance(r, (str, dict)) else None, screens(g, everyone)])
        return r
    if solo: do('tv', {'t': 'host', 'cmd': 'set', 'key': 'format', 'value': 'solo'})
    for t in range(teams):
        do('phone', ids[t * size], {'t': 'join', 'name': rng.choice(['Team %d' % t, 'Zoë  & Co', 'A very long team name indeed', '\u200bTeam'])})
        for p in range(1, size): do('phone', ids[t * size + p], {'t': 'join', 'team': g.players[ids[t * size]].team})
    if rng.random() < .2: do('tv', {'t': 'host', 'cmd': 'set', 'key': 'final', 'value': False})
    if rng.random() < .5: do('tv', {'t': 'voice', 'on': True})
    do('phone', g.host, {'t': 'host', 'cmd': 'start'}); do('phone', g.host, {'t': 'host', 'cmd': 'set', 'key': 'picks', 'value': rng.sample(bank.names(), 3) + ['Nope']})
    do('phone', g.host, {'t': 'host', 'cmd': 'fill'}); do('phone', g.host, {'t': 'host', 'cmd': 'start'})
    for _ in range(6000):
        if g.phase == 'over' or not g.teams: break
        pid = rng.choice(ids); view = g.phone_view(pid, g.view()); act = (view['me'] or {}).get('act'); roll = rng.random()
        if roll < .02: do('conn', pid, rng.random() < .6)
        elif roll < .026 and len(g.players) > 2: do('phone', pid, {'t': 'leave'})
        elif roll < .04 and pid not in g.players: do('phone', pid, rng.choice([{'t': 'join', 'name': 'Back'}, {'t': 'join', 'team': rng.randint(1, 9)}]))
        elif roll < .05: do('tv', {'t': 'host', 'cmd': rng.choice(['pause', 'skip', 'adjust', 'credit', 'code', 'final' if rng.random() < .1 else 'pause']), 'team': 1, 'delta': 200, 'i': 0})
        elif roll < .06: do('phone', pid, rng.choice([{'t': 'pick', 'c': 'x'}, {'t': 'answer'}, {'t': 'wager', 'amount': None}, {'t': 'hint'}, {'t': 'fanswer', 'i': []}, {'t': 'join'}, {}, {'t': 'rename', 'name': 'New <b>name</b>'}]))
        elif roll < .065: do('host')
        elif roll < .07: do('tv', {'t': 'read', 'seq': g.seq})
        elif act == 'pick' and roll < .5: do('phone', pid, {'t': 'pick', 'c': rng.randrange(6), 'r': rng.randrange(5)})
        elif act == 'buzz' and roll < .3: do('phone', pid, {'t': 'buzz', 'turn': g.turn, 'ms': rng.choice([None, 50, 200, 312, 900, 5000, 'x'])})
        elif act == 'buzz' and roll < .5:      # several at the same moment, so ties happen
            for other in rng.sample(ids, len(ids)):
                if other in g.players: do('phone', other, {'t': 'buzz', 'turn': g.turn, 'ms': rng.choice([312, 312, 312, 350, 700])})
        elif act == 'answer' and roll < .5: do('phone', pid, {'t': 'answer', 'text': rng.choice(['zzz', g.cur['clue']['a'], g.cur['clue']['a'][:-1]])})
        elif act == 'wager' and roll < .5: do('phone', pid, {'t': 'wager', 'amount': rng.choice([5, 1000, 10 ** 9, -4, 'junk', 312.7])})
        elif act == 'fwager' and roll < .5: do('phone', pid, {'t': 'fwager', 'amount': rng.randint(-500, 99999), 'lock': rng.random() < .5})
        elif act == 'fanswer' and roll < .5: do('phone', pid, {'t': 'fanswer', 'text': rng.choice(['zzz', g.final['clue']['a']]), 'lock': rng.random() < .5})
        if g.paused and rng.random() < .3: do('tv', {'t': 'host', 'cmd': 'pause'})
        do('wait', rng.randint(50, 1500) / 1000)
    end = g.phase
    if g.teams and end != 'lobby': do('phone', g.host, {'t': 'host', 'cmd': 'restart'})
    return {'seed': seed, 'ids': everyone, 'log': log}, end


def slip(rng, t):
    t = list(t)
    for _ in range(rng.choice([0, 1, 1, 2, 3])):
        i = rng.randrange(len(t) + 1); k = rng.randrange(4); c = rng.choice('abcdefghijklmnopqrstuvwxyz e\'')
        if k == 0: t.insert(i, c)
        elif t[i:i + 1] and k == 1: del t[i]
        elif t[i:i + 1] and k == 2: t[i] = c
        elif t[i + 1:i + 2]: t[i], t[i + 1] = t[i + 1], t[i]
    return ''.join(t)


def main():
    games = int(sys.argv[1]) if len(sys.argv) > 1 else 200
    parts = min(6, os.cpu_count() or 2); procs = [subprocess.Popen([sys.executable, __file__, 'part', str(i), str(parts), str(games)], stdout=subprocess.PIPE, text=True) for i in range(parts)]
    out = [p.communicate()[0].strip() for p in procs]; print('\n'.join(out))
    sys.exit(any(p.returncode for p in procs))


def part(i, parts, games):
    rng = random.Random(i); text = CLUES.read_text(encoding='utf-8'); ends = {}
    with tempfile.TemporaryDirectory() as d:
        with open(d + '/games', 'w') as f:
            for seed in range(i, games, parts):
                bank = Bank(str(CLUES))
                if seed % 3 == 0: bank.played = {c['key']: n for n, c in enumerate([c for lv in bank.categories.values() for cs in lv.values() for c in cs], 1) if n % 7}
                played = dict(bank.played); game, end = play(seed, bank); game['played'] = played; ends[end] = ends.get(end, 0) + 1
                f.write(json.dumps(game) + '\n')
        bank = Bank(str(CLUES)); clues = [c for lv in bank.categories.values() for cs in lv.values() for c in cs] + bank.finals + [c for x in bank.doubles.values() for c in x]
        with open(d + '/words', 'w') as f:
            for n, c in enumerate(clues):
                if n % parts != i: continue
                for said in [c['a']] + c['accept'] + c['wrong'] + [x for p in c['people'] for w in p.split() for x in (w, slip(rng, w), 'Dr. ' + w)] + ([rng.choice(rng.choice(clues)['a'].split()) for _ in range(4)] if c['people'] else []) + [slip(rng, rng.choice([c['a']] + c['accept'])) for _ in range(12)] + ['what is ' + c['a'], rng.choice(clues)['a']]:
                    f.write(json.dumps([c['key'], said, normalize(said), is_match(said, c)]) + '\n')
        r = subprocess.run([JSC, str(HERE / 'replay.js'), '--', str(HERE.parent), d + '/games', d + '/words'], capture_output=True, text=True)
    print('games ended in %s. JavaScript: %s' % (ends, (r.stdout + r.stderr).strip()))
    sys.exit('differs' in r.stdout or 'same' not in r.stdout)


if __name__ == '__main__':
    part(*map(int, sys.argv[2:])) if sys.argv[1:2] == ['part'] else main()
