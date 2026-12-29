/* Runs the game inside the TV page: the clock, the seats, saving, and answering the phones.
 * This page is the only place the game lives. It is saved in this browser after every change, so
 * reloading the page or closing it by accident loses nothing. */
(function (root) {
'use strict';
const {Bank} = root.Clues, {Game} = root.Rules;
const AWAY = 7000;                       // ms without a word from a phone before its team counts as gone
const KEEP_GAME = 6 * 36e5, KEEP_LOBBY = 36e5;      // how long a saved game, or a saved lobby, is picked up again
const tag = device => device.slice(0, 8);            // enough to tell phones apart, and useless for pretending to be one

/* What has been played, across every game in this browser: {clue key: order}. */
function loadPlayed() { const p = store.get('played'); return p && typeof p === 'object' ? p : {}; }
/* A list of clue keys (just the first 6 characters of each) in the order they were played, from an older version or another computer. */
function mergePlayed(bank, packed) {
  const byStart = new Map(bank.all().map(c => [c.key.slice(0, 6), c.key])); let n = 0;
  for (const start of packed.match(/.{6}/g) || []) { const key = byStart.get(start); if (key && !(key in bank.played)) { bank.played[key] = ++bank.last; n++; } }
  if (n) store.set('played', bank.played);
  return n;
}

class Room {
  constructor(code, saved, bank, screen) {
    this.code = code; this.screen = screen; this.bank = bank;
    this.game = new Game(bank, {state: saved ? saved.state : null});
    this.v = saved ? saved.v : 0; this.acks = saved ? saved.acks : {};
    this.seen = new Map();      // device -> {at, trip}
    this.sentAt = this.beatAt = this.hostAt = 0; this.last = Date.now(); this.wanted = this.due = false; this.up = null; this.syncs = [];
    if (saved) {
      this.game.shift((Date.now() - saved.at) / 1000);
      this.game.s.players.forEach(p => { this.seen.set(p.id, {at: Date.now(), trip: 0}); });      // everyone gets a moment to come back
      this.game.s.voice = false; this.game.pause();
    }
    this.link = Net.open({code, tv: true, on: (m, at) => this.got(m, at), state: up => { this.up = up; screen.onLink(up); if (up) this.wanted = true; }});
  }
  /* Something moved. Several changes in one go are saved and sent as one. */
  changed() {
    this.v = Math.max(this.v + 1, Date.now());
    if (!this.due) { this.due = true; queueMicrotask(() => { this.due = false; if (!this.stopped) this.flush(); }); }
  }
  flush() {
    this.save();
    this.screen.onState(this.game.view());
    this.publish();
  }
  save() { store.set('room', {code: this.code, state: this.game.s, v: this.v, acks: this.acks, at: Date.now()}); }
  publish() {
    const mes = {}; this.seen.forEach((_, d) => { const me = this.game.me(d); if (me) mes[tag(d)] = me; });
    this.wanted = false; this.sentAt = Date.now();
    this.link.send({k: 'st', v: this.v, b: BUILD, s: this.game.view(), mes}, [...this.seen.values()].every(x => x.z !== 0));
  }
  act(m) { this.game.fromTv(m); this.changed(); }

  /* Called many times a second: run the clock, notice who has gone, and keep the phones in step. */
  step() {
    const now = Date.now(), nap = now - this.last, g = this.game; this.last = now;
    if (nap > 4000) {      // this computer was asleep, so nobody could play
      this.seen.forEach(x => x.at += nap); g.shift(nap / 1000); this.link.wake(true); g.pause(); return this.changed();
    }
    this.link.pulse();
    if (this.syncs.length) { this.link.send({k: 'sy', t: Date.now(), r: this.syncs}); this.syncs = []; }
    let moved = g.step();
    for (const p of g.s.players) { const x = this.seen.get(p.id), on = !!x && now - x.at < AWAY; if (on !== p.online) { g.connected(p.id, on); moved = true; } }
    if (now - this.hostAt > 1000) {
      this.hostAt = now; if (g.pickHost()) moved = true;
      this.seen.forEach((x, d) => { if (now - x.at > 36e5) this.seen.delete(d); });
      g.lag = Math.max(0, ...g.s.players.filter(p => p.online).map(p => Math.min(1.2, (this.seen.get(p.id).trip || 0) / 1000)));
    }
    if (moved) this.changed();
    else if (this.wanted && now - this.sentAt > 250) this.publish();
    if (now - this.beatAt > 2000) { this.beatAt = now; this.link.send({k: 'beat', v: this.v}); }
  }

  /* ---------- messages from phones ---------- */
  got(m, at) {
    if (!m || typeof m.d !== 'string' || !/^[a-f0-9]{24}$/.test(m.d)) return;
    const g = this.game, now = Date.now();
    if (m.k === 'bye') { this.seen.delete(m.d); return; }
    if (!this.seen.has(m.d) && this.seen.size >= 64) return;
    const x = this.seen.get(m.d) || {}; x.at = now; this.seen.set(m.d, x);
    const p = g.player(m.d); if (p && !p.online) { g.connected(m.d, true); this.changed(); }
    if (m.k === 'hi') {
      if (Number.isFinite(m.trip)) x.trip = m.trip;
      if (m.z === 0) x.z = 0;
      if (m.v !== this.v) this.wanted = true;
      if (Number.isFinite(m.c)) this.syncs.push([tag(m.d), m.c, now - (performance.now() - at)]);      // answered within a few ms, all at once
      return;
    }
    if (m.k === 'buzz') {
      const said = g.fromPhone(m.d, {t: 'buzz', turn: m.turn, ms: m.ms});
      if (said) { this.link.send({k: 'bz', d: tag(m.d), turn: m.turn, ms: m.ms, ...said}); this.changed(); }
      return;
    }
    if (m.k !== 'do' || !Number.isSafeInteger(m.n) || !m.m || typeof m.m !== 'object') return;
    const done = this.acks[m.d] || [], old = done.find(a => a.n === m.n);
    if (old) return this.link.send({k: 're', d: tag(m.d), ...old});      // a repeat: confirm it again, never do it twice
    if (done.length >= 12 && m.n < done[0].n) return;
    const re = {n: m.n}; let err = null;
    try { err = g.fromPhone(m.d, m.m); } catch (e) { console.error(e); err = 'Something went wrong on the TV.'; }
    if (typeof err === 'string') re.err = err;
    this.acks[m.d] = [...done, re].sort((a, b) => a.n - b.n).slice(-12);
    const devices = Object.keys(this.acks); if (devices.length > 40) delete this.acks[devices.find(d => !g.player(d)) || devices[0]];
    this.link.send({k: 're', d: tag(m.d), ...re});
    this.changed();
  }
  stop() { this.stopped = true; this.link.close(); }
}

/* Only one window runs the game. A newly opened one takes it over, and the other says so. */
function claim(onLost) {
  if (!navigator.locks) return Promise.resolve();
  return new Promise(resolve => { let mine = false; navigator.locks.request('bigbuzz.room', {steal: true}, () => new Promise(() => { mine = true; resolve(); })).catch(() => { if (mine) onLost(); }); });
}

root.Host = {
  room: null,
  /* screen: {onState, onLink, onTaken} */
  async open(text, screen, packed = '') {
    await claim(() => { if (Host.room) { Host.room.stop(); Host.room = null; } screen.onTaken(); });
    const bank = new Bank(text, loadPlayed(), played => store.set('played', played)), saved = store.get('room'), age = saved && Date.now() - saved.at;
    mergePlayed(bank, packed);
    const playing = saved && saved.state && saved.state.phase !== 'lobby', keep = saved && saved.state && age < (playing ? KEEP_GAME : KEEP_LOBBY) && tidyCode(saved.code);
    const code = keep ? saved.code : Array.from({length: 8}, () => LETTERS[Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 * LETTERS.length)]).join('');
    return this.room = new Room(code, keep ? saved : null, bank, screen);      // the screen calls changed() once it is ready
  },
};
Net.every(20, () => { if (Host.room) try { Host.room.step(); } catch (e) { console.error(e); } });
})(window);
