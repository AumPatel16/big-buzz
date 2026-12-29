#!/usr/bin/env python3
"""Plays with a real TV page and real phone pages in a private Chrome, tapping the real buttons.

    python3 tests/table.py [local] [relay] [rough] [real] [live=https://...]

local: through play.py. relay: through two stand-in relays. rough: the same, but slow and losing messages.
real: through the public relays. live: the published page. Each runs by itself; with no names, the first three run side by side."""
import json, os, pathlib, random, re, socket, subprocess, sys, tempfile, time, urllib.request
HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from chrome import Chrome

# Plays like a person: looks, waits a moment, taps. window.skill is how often it knows the answer.
AUTO = r'''
window.log = {buzzes: 0, react: [], answered: 0, toasts: []}; window.skill = %s;
new MutationObserver(() => { if (!$("toast").hidden) log.toasts.push($("toast").textContent); }).observe($("toast"), {attributes: true, childList: true});
window.auto = setInterval(() => {
  const s = state; if (window.idle || !s || !s.me || s.paused) return;
  const act = s.me.act, key = s.seq + '|' + act + '|' + s.turn; if (act !== 'buzz' && window.did === key) return;
  const click = (b) => { if (b && !b.disabled) { window.did = key; b.click(); return true; } };
  const type = (q) => { const box = $('typed'); if (!box) return; box.value = Math.random() < skill ? (ANSWERS[q] || 'zzz') : 'zzz'; window.did = key; box.form.requestSubmit(); log.answered++; };
  if (act === 'pick') { const all = [...document.querySelectorAll('.picker button:not(:disabled)')]; click(all[Math.floor(Math.random() * all.length)]); }
  else if (act === 'buzz' && buzzerLive() && buzzer.tap === null && !buzzer.plan) {
    const wait = 160 + Math.random() * 450; buzzer.plan = wait; const b = buzzer;
    setTimeout(() => { if (b !== buzzer || !b.button.isConnected || !buzzerLive()) return; log.buzzes++; b.button.dispatchEvent(new PointerEvent('pointerdown', {cancelable: true, bubbles: true})); }, wait);
  }
  else if (act === 'answer') type(s.clue.q);
  else if (act === 'wager' || act === 'fwager') click(document.querySelector('.btn.big.dark'));
  else if (act === 'fanswer') type(s.final.q);
}, 40);
'''
FAST = 'Object.assign(Rules.SECONDS, {intro: .8, reveal: .5, missed: .5, wrong: 1.1, fstep: .4, fdone: .3}); Rules.Game.prototype.readingTime = () => .4;'
LOOK = 'JSON.stringify([%s].map(s => [s.phase, s.seq, s.teams, s.control, s.clue && [s.clue.q, s.clue.buzz, s.clue.out, s.clue.right], s.final && s.final.results, s.board])[0])'


def port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p

def until(t, js, secs=20, why=''):
    end = time.time() + secs; last = None
    while time.time() < end:
        try:
            if t.eval(js): return time.time() - (end - secs)
        except RuntimeError as e: last = e
        time.sleep(.05)
    raise AssertionError('waited %ds for %s %s' % (secs, why or js, last or ''))

def post(url): return json.loads(urllib.request.urlopen(urllib.request.Request(url, data=b''), timeout=5).read())


class Table:
    def __init__(self, kind, live=None):
        self.kind, self.procs, self.relays, self.phones, self.query = kind, [], [], [], ''
        if live: self.home = live
        else:
            p = port(); self.home = 'http://localhost:%d/' % p; self.run('play.py', env={'PORT': str(p)})
            if kind in ('relay', 'rough'):
                for _ in range(2):
                    p = port(); self.relays.append('http://127.0.0.1:%d' % p); self.run('tests/relay.py', str(p), *(('.08', '160') if kind == 'rough' else ('0', '40')))
                self.query = '?brokers=' + ','.join(r.replace('http', 'ws') for r in self.relays)
            if kind == 'real': self.query = '?relay=1'
            for u in [self.home] + self.relays:
                for _ in range(100):
                    try: urllib.request.urlopen(u, timeout=2).read(); break
                    except OSError: time.sleep(.05)
        text = (HERE.parent / 'questions.txt').read_text(encoding='utf-8'); self.answers = {}
        for l in text.splitlines():
            x = [y.strip() for y in l.split(' | ')]
            if re.match(r'[1-5D] \| ', l): self.answers[x[1]] = x[2]
            if l.startswith('F | '): self.answers[x[2]] = x[3]
        self.c = self.tv = Chrome(1600, 900); self.open_tv()
    def run(self, *a, env=None): self.procs.append(subprocess.Popen([sys.executable, *a], env={**os.environ, **(env or {})}, cwd=HERE.parent, stdout=subprocess.DEVNULL))
    def open_tv(self):
        self.tv.goto(self.home + self.query, .3); until(self.tv, 'room && room.up && !!state', 25, 'the TV to connect'); self.tv.eval(FAST)
        self.address = self.tv.eval('Net.url + "play.html" + location.search + "#" + room.code')
    def phone(self, name=None, team=None, skill=.6):
        t = self.c.phone(); t.name = name or team; self.phones.append(t); self.dial(t, skill)
        if name:
            until(t, '!!$("name")'); t.eval('$("name").value = %s; $("name").form.requestSubmit()' % json.dumps(name))
        else:
            find = '[...document.querySelectorAll(".team")].find(b => b.textContent.includes(%s))' % json.dumps('Join ' + team)
            until(t, '!!' + find); t.eval(find + '.click()')
        until(t, 'state && state.me && mine()', 10, t.name + ' to get in'); return t
    def dial(self, t, skill=.6):
        t.goto(self.address, .2); until(t, '!!state', 25, 'a phone to connect'); t.eval('window.ANSWERS = ' + json.dumps(self.answers) + ';' + AUTO % skill)
    def same(self, secs=10):
        """Every phone must show exactly the game the TV has."""
        for p in self.phones:
            end = time.time() + secs
            while True:
                want, got = self.tv.eval(LOOK % 'room.game.view()'), p.eval(LOOK % 'state')
                if want == got: break
                if time.time() > end: raise AssertionError('%s shows something else than the TV:\n%s\n%s' % (p.name, want[:500], got[:500]))
                time.sleep(.05)
    def errors(self):
        noise = ('WebSocket connection to', 'favicon', 'net::ERR', 'Failed to load resource')
        return ['%s: %s' % (n, e[:400]) for n, t in [('tv', self.tv)] + [(p.name, p) for p in self.phones] for e in t.errors if not any(x in e for x in noise)]
    def close(self):
        self.c.close()
        for p in self.procs: p.terminate()


def play(kind, live=None):
    t0 = time.time(); t = Table(kind, live); say = lambda *a: print('  %-6s %5.1fs ' % (kind, time.time() - t0), *a, flush=True)
    shots = os.environ.get('SHOTS')
    try:
        a = t.phone('Quizzly Bears', skill=.8); say('TV is up as', t.tv.eval('site() + " " + room.code'), 'and the first phone is in')
        if shots: t.tv.shot(shots + '/%s-lobby.png' % kind)
        t.phone('Team Two'); t.phone('Trivia Newton John', skill=.4)
        for n in ('Quizzly Bears', 'Team Two', 'Trivia Newton John'): t.phone(team=n)
        assert t.tv.eval('state.teams.map(x => x.phones).join()') == '2,2,2'
        t.same(); say('3 teams with 2 phones each')
        host = t.phones[0]
        def tap(p, text):
            js = '[...document.querySelectorAll("button")].find(b => b.offsetParent && !b.disabled && b.textContent.startsWith(%s))' % json.dumps(text)
            until(p, '!!' + js, 10, 'the button ' + text); p.eval(js + '.click()')
        tap(host, 'Pick categories'); until(t.tv, '$("stage").classList.contains("choosing")')
        names = t.tv.eval('room.bank.names()'); want = ['Science Lab', 'Outer Space', names[5]]
        for n in want: tap(host, n); until(host, 'state.picks.includes(%s)' % json.dumps(n))
        tap(host, 'Fill the rest'); until(host, 'state.picks.length === 5'); tap(host, 'Start game')
        until(t.tv, '!!state.board', 12); board = t.tv.eval('state.board.map(c => c.name)'); assert all(n in board for n in want), board
        t.same(); say('board:', ', '.join(board))
        used = '(state.board ? state.board.flatMap(c => c.cells).filter(v => !v).length : 25)'
        until(t.tv, used + ' >= 7', 90, 'seven clues'); say('seven clues played')
        # The TV page is closed by accident and opened again.
        t.tv.eval('room.act({t: "host", cmd: "pause"})'); until(t.tv, 'state.paused'); before = t.tv.eval('JSON.stringify([state.teams.map(x => [x.name, x.score]), room.code, %s])' % used)
        t.open_tv(); after = t.tv.eval('JSON.stringify([state.teams.map(x => [x.name, x.score]), room.code, %s])' % used); assert before == after, (before, after)
        assert t.tv.eval('state.paused'); t.same(20); tap(host, 'Host'); tap(host, 'Resume'); until(t.tv, '!state.paused'); say('TV page reloaded: same game, same scores, same code')
        # A phone reloads, and another person's phone dies and a new one takes the seat.
        t.dial(t.phones[1]); assert t.phones[1].eval('mine().name') == 'Team Two'
        if t.relays:
            post(t.relays[0] + '/down'); post(t.relays[1] + '/kick'); time.sleep(.2); post(t.relays[1] + '/up'); until(t.tv, 'room.up', 20); say('one relay down, the other hiccuped')
        n = t.tv.eval(used); until(t.tv, used + ' >= %d' % (n + 6), 90, 'six more clues'); t.same(20); say('six more clues')
        if t.relays: post(t.relays[0] + '/up')
        t.tv.eval('room.act({t: "host", cmd: "code"})'); until(t.tv, '!$("code").hidden && state.paused'); until(host, 'state.code', 10)
        if shots: t.tv.shot(shots + '/%s-code.png' % kind)
        t.tv.eval('room.act({t: "host", cmd: "code"})'); until(t.tv, '!state.paused')
        tap(host, 'Host'); tap(host, 'Go to the final round now'); tap(host, 'Tap again to skip'); until(t.tv, 'state.phase === "over"', 60, 'the end')
        t.same(); say('final round and result:', t.tv.eval('state.teams.map(x => x.name + " " + x.score).join(", ")'))
        if shots: t.tv.shot(shots + '/%s-over.png' % kind); host.shot(shots + '/%s-phone.png' % kind)
        tap(host, 'Play again'); until(host, 'state.phase === "lobby" && state.choosing'); t.same()
        trips = [p.eval('Math.round(send.trip())') for p in t.phones]; toasts = [x for p in t.phones for x in p.eval('window.log ? log.toasts : []')]
        # How far apart are the phones' ideas of the TV's clock? All these pages share one real clock, so any difference is error.
        off = [p.eval('send.local(1e12) + performance.timeOrigin - 1e12') for p in t.phones]
        buzzes = sum(p.eval('window.log.buzzes') for p in t.phones); assert buzzes >= 10, buzzes; say(buzzes, 'buzzes,', sum(p.eval('window.log.answered') for p in t.phones), 'typed answers')
        say('round trips %s ms, clocks off by %s ms' % (trips, [round(x, 1) for x in off])); assert max(map(abs, off)) < (60 if kind == 'rough' else 40), off
        assert not t.errors(), t.errors(); assert not toasts, toasts
        say('all good')
    except BaseException:
        if t.errors(): print('  errors:', t.errors()[:6])
        try: t.tv.shot(tempfile.gettempdir() + '/buzz-%s-tv.png' % kind); print('  TV:', t.tv.eval('JSON.stringify(state)')[:900])
        except Exception: pass
        raise
    finally: t.close()


if __name__ == '__main__':
    kinds = sys.argv[1:] or ['local', 'relay', 'rough']
    if len(kinds) == 1: play(*(('live', kinds[0][5:]) if kinds[0].startswith('live=') else kinds))
    else: sys.exit(any([p.wait() for p in [subprocess.Popen([sys.executable, __file__, k]) for k in kinds]]))
