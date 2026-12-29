/* The rules. Knows nothing about screens or networks: host.js feeds it messages and sends out views.
 * Everything about a game is in this.s, plain data that can be saved and loaded again. */
(function (root) {
'use strict';
const {isMatch, LEVELS} = root.Clues;
const VALUES = [200, 400, 600, 800, 1000], COLUMNS = 5;
const SEATS = {teams: [0, 2, 4, 5], solo: [0, 1, 2, 3, 4, 5, 6, 7]};      // stripe colors, top to bottom
const PHONES = {teams: 3, solo: 1};
const IN_CLUE = ['dd', 'read', 'open', 'answer', 'wrong', 'reveal'];
const SECONDS = {intro: 6.8, pick: 20, dd: 30, open: 10, reopen: 8, wrong: 2.4, reveal: 5, missed: 6, answer: 30, ddAnswer: 40, fwager: 45, fanswer: 50, fstep: 4.2, fdone: 4.5};

/* Buzzing. Phones all light up at one agreed moment and time themselves from it, so a slow connection
 * can't cost anyone the clue. The game then compares reaction times, not arrivals. */
const LEAD = 0.7;             // warning phones get before buzzers open, so the news reaches everyone in time. Longer on slow connections
const SURPRISE = 0.8;         // plus up to this much at random, so nobody can learn the rhythm
const COLLECT = 0.3;          // after the first buzz lands, how long to wait for a quicker one still in transit. Longer on slow connections
const FALSE_START = 100;      // ms. Nobody reacts faster than this, so it was a lucky guess, not a buzz
const EARLY = 1000, EARLY_MORE = 500, EARLY_MAX = 3000;      // ms locked after opening: first early tap, each extra, most
const GUARD = 1.5;            // after a buzz nothing can be sent for this long, so a thumb still coming down can't answer

const chars = (t, n) => Array.from(t).slice(0, n).join('');
const cleanName = (text, limit = 18) => chars(String(text || '').replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(), limit).trim();
const asInt = (v, d = 0) => typeof v === 'boolean' ? +v : typeof v === 'number' ? (Number.isFinite(v) ? Math.trunc(v) : d) : typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? parseInt(v, 10) : d;
const newStats = () => ({right: 0, wrong: 0, buzz: [], best: 0});

class Luck {
  constructor(random = Math.random) { this.random = random; }
  below(n) { return Math.floor(this.random() * n); }
  choice(list) { return list[this.below(list.length)]; }
  shuffle(list) { for (let i = list.length - 1; i > 0; i--) { const j = this.below(i + 1); [list[i], list[j]] = [list[j], list[i]]; } }
}

class Game {
  constructor(bank, {rng = new Luck(), clock = () => Date.now() / 1000, state = null} = {}) {
    Object.assign(this, {bank, rng, clock}); this.lag = 0;      // lag: the slowest phone's round trip in seconds, kept up to date by host.js
    if (state) { this.s = state; return; }
    this.s = {players: [], teams: [], host: null, settings: {format: 'teams', final: true, picks: [], choosing: false}, nextTeam: 1, voice: false,
      timer: null, left: null, paused: false, pausedAt: 0, seq: 0, phase: 'lobby',
      turn: Math.trunc(clock())};      // numbers each buzzer opening. It never restarts, so a phone from the last game can't mistake a new opening for an old one
    this.clearMatch();
  }
  clearMatch() { Object.assign(this.s, {columns: [], control: null, opens: null, locks: {}, race: [], code: false, codePaused: false, cur: null, final: null, openPick: false, awards: [], appeals: []}); }

  /* ---------- timers ---------- */
  /* Later, call the method named fn. One timer at a time; step() runs it once it's due. */
  after(seconds, fn, arg = null) {
    const s = this.s; s.left = null;
    s.timer = {fn, arg, total: seconds, at: null};
    if (s.paused) s.left = seconds;      // someone left during a pause, say. The clock starts when the game resumes
    else s.timer.at = this.clock() + seconds;
  }
  step() { const t = this.s.timer; if (!t || t.at === null || this.clock() < t.at) return false; this.fire(); return true; }
  fire() { const t = this.s.timer; this.stopTimer(); if (t) this[t.fn](t.arg); }
  stopTimer() { this.s.timer = null; this.s.left = null; }
  /* The computer slept or the page was closed for this many seconds, so nothing that was running has moved on. */
  shift(gap) {
    const s = this.s, move = (o, k) => { if (o && o[k]) o[k] += gap; };
    move(s.timer, 'at'); move(s, 'opens'); move(s, 'pausedAt'); move(s.cur, 'ready'); s.players.forEach(p => move(p, 'off'));
  }
  pause() {
    const s = this.s;
    if (s.paused || s.phase === 'lobby' || s.phase === 'over') return;
    s.paused = true; s.pausedAt = this.clock();
    if (s.timer) { s.left = Math.max(0, s.timer.at - this.clock()); s.timer.at = null; }
    if (s.opens && s.phase !== 'open') { s.opens = null; s.left = -1; }      // -1 marks "was about to open"
  }
  /* Puts the join code back on the TV. The game waits while it covers the screen. */
  showCode(on) {
    const s = this.s;
    if (on === s.code || s.phase === 'lobby' || s.phase === 'over') return;
    if (on) { s.code = true; s.codePaused = !s.paused; this.pause(); }
    else { s.code = false; if (s.codePaused) this.resume(); }
  }
  resume() {
    const s = this.s; s.code = false;
    if (!s.paused) return;
    s.paused = false;
    if (s.cur) s.cur.ready += this.clock() - s.pausedAt;
    if (s.left === -1) this.arm(0);
    else if (s.timer) { s.timer.at = this.clock() + s.left; s.left = null; }
  }
  go(phase) { this.s.phase = phase; this.s.seq++; }

  /* ---------- who's who ---------- */
  team(tid) { return this.s.teams.find(t => t.id === tid); }
  player(pid) { return this.s.players.find(p => p.id === pid); }
  phones(tid, online = false) { return this.s.players.filter(p => p.team === tid && (p.online || !online)); }
  /* The phone that acts for a team: the preferred one, or the first that's still connected. */
  lead(tid, preferred = null) { const on = this.phones(tid, true); return on.some(p => p.id === preferred) || !on.length ? preferred : on[0].id; }
  ranked() { return [...this.s.teams].sort((a, b) => b.score - a.score); }
  pickHost() {
    const s = this.s, host = this.player(s.host);
    if (host && (host.online || this.clock() - host.off < 20)) return false;
    const next = s.players.find(p => p.online);
    if (!next || next.id === s.host) return false;
    s.host = next.id; return true;
  }

  /* ---------- joining and leaving ---------- */
  /* Returns an error to show, or null if they're in. */
  join(pid, name, tid = null) {
    const s = this.s, limit = PHONES[s.settings.format]; let replaced = null;
    if (tid !== null) {
      if (!this.team(tid)) return 'That team just left. Pick another one.';
      const others = this.phones(tid).filter(p => p.id !== pid);
      if (others.length >= limit) {
        const gone = others.filter(p => !p.online);
        if (!gone.length) return 'That team is full.';
        replaced = gone.reduce((a, b) => b.off < a.off ? b : a).id;      // same person on another phone or browser, most likely. They take the empty seat
      }
    } else {
      name = cleanName(name);
      if (!name) return 'Type a name first.';
      const mine = this.player(pid);
      if (mine && this.phones(mine.team).length === 1) { this.team(mine.team).name = this.uniqueName(name, mine.team); return null; }
      const free = SEATS[s.settings.format].filter(c => !s.teams.some(t => t.color === c));
      if (!free.length) return 'All the spots are taken. Join a team that has room.';
      tid = s.nextTeam++;
      s.teams.push({id: tid, name: this.uniqueName(name), color: free[0], score: 0, stats: newStats()});
    }
    const old = this.player(pid);
    if (old) { const from = old.team; old.team = tid; if (from !== tid) this.dropIfEmpty(from); }
    else s.players.push({id: pid, team: tid, online: true, off: null});
    if (replaced) { if (s.host === replaced) s.host = pid; this.leave(replaced); }
    this.pickHost();
    return null;
  }
  uniqueName(name, own = null) {
    const used = new Set(this.s.teams.filter(t => t.id !== own).map(t => t.name.toLowerCase())); let result = name, n = 2;
    while (used.has(result.toLowerCase())) result = chars(name, 15).trim() + ' ' + n++;
    return result;
  }
  leave(pid) {
    const s = this.s, p = this.player(pid); if (!p) return;
    s.players = s.players.filter(x => x !== p);
    this.dropIfEmpty(p.team);
    if (s.host === pid) { s.host = null; this.pickHost(); }
  }
  dropIfEmpty(tid) {
    const s = this.s;
    if (!this.team(tid) || this.phones(tid).length) return;
    s.teams = s.teams.filter(t => t.id !== tid);
    if (!s.teams.length) return this.toLobby();
    if (s.phase === 'lobby') return;
    if (s.control === tid) s.control = this.ranked().pop().id;
    if (s.final) { s.final.order = s.final.order.filter(t => t !== tid || s.phase === 'freveal'); this.checkFinalReady(); }
    else if (s.cur && s.cur.buzz === tid && ['answer', 'dd', 'read', 'wrong'].includes(s.phase)) this.reveal(null);
  }
  connected(pid, online) {
    const p = this.player(pid); if (!p) return;
    p.online = online; p.off = online ? null : this.clock();
    if (this.s.final) this.checkFinalReady();
  }
  setFormat(value) {
    const s = this.s;
    if (!Object.hasOwn(SEATS, value) || s.phase !== 'lobby' || value === s.settings.format) return;
    if (s.teams.length > SEATS[value].length || s.teams.some(t => this.phones(t.id).length > PHONES[value])) return;
    s.settings.format = value;
    const free = SEATS[value].filter(c => !s.teams.some(t => t.color === c));
    s.teams.forEach(t => { if (!SEATS[value].includes(t.color)) t.color = free.shift(); });
  }

  /* ---------- match flow ---------- */
  start() {
    const s = this.s, {bank, rng} = this;
    if (s.phase !== 'lobby' || !s.teams.length) return;
    s.settings.choosing = false;
    const names = bank.chooseCategories(COLUMNS, s.settings.picks, rng);
    const spotC = rng.below(names.length), spotR = rng.choice([1, 2, 3, 3, 4, 4]), board = [];      // where Double Down hides
    names.forEach((name, c) => s.columns.push({name, cells: LEVELS.map((level, r) => {
      const dd = c === spotC && r === spotR, clue = dd ? bank.drawDouble(name, rng, board) : bank.draw(bank.categories.get(name)[level], rng, board);
      board.push(clue);
      return {...clue, value: VALUES[r], used: false, dd};
    })}));
    s.settings.picks = [];      // the next game gets a fresh choice
    s.control = rng.choice(s.teams).id;
    this.go('intro'); this.after(SECONDS.intro, 'toBoard');
  }
  toBoard() {
    const s = this.s; s.cur = null;
    if (s.columns.every(col => col.cells.every(c => c.used))) return s.settings.final ? this.startFinal() : this.finish();
    s.openPick = false;
    this.go('board'); this.after(SECONDS.pick, 'anyonePicks');
  }
  anyonePicks() { this.s.openPick = true; }
  mayPick(tid) { const s = this.s; return s.openPick || tid === s.control || !this.phones(s.control, true).length; }
  pick(tid, pid, c, r) {
    const s = this.s;
    if (s.phase !== 'board' || s.paused || !(c >= 0 && c < s.columns.length && r >= 0 && r < 5)) return;
    if (tid !== null && !this.mayPick(tid)) return;
    const clue = s.columns[c].cells[r];
    if (clue.used) return;
    clue.used = true;
    if (tid !== null) s.control = tid;
    this.bank.markPlayed(clue);
    s.appeals = [];
    s.cur = {c, r, clue, cat: s.columns[c].name, value: clue.value, dd: clue.dd, struck: [], out: [], buzz: null, phone: null, said: null, right: null, gain: 0, ready: 0};
    s.locks = {}; s.race = [];
    if (clue.dd) { s.cur.buzz = s.control; s.cur.phone = this.lead(s.control, pid); this.go('dd'); this.after(SECONDS.dd, 'wager'); }
    else this.read();
  }
  ddMax() { return Math.max(this.team(this.s.cur.buzz).score, VALUES[4]); }
  wager(amount) { const {cur} = this.s; cur.value = Math.max(100, Math.min(this.ddMax(), amount === null || amount === undefined ? cur.clue.value : asInt(amount))); this.read(); }
  readingTime(text) { const words = text.split(/\s+/).filter(Boolean).length; return this.s.voice ? 6 + words * 0.6 : Math.min(8.5, 1 + words * 0.27); }
  read() { this.s.turn++; this.go('read'); this.after(this.readingTime(this.s.cur.clue.q), 'doneReading'); }      // a new turn, so a late tap can't count toward the next opening
  doneReading() { const {cur} = this.s; cur.dd ? this.ask(cur.buzz, cur.phone) : this.arm(0); }

  /* ---------- the buzzer ---------- */
  /* Agree on the moment buzzers open and tell every phone ahead of time. */
  lead_() { return Math.max(LEAD, Math.min(1.3, 0.4 + this.lag)); }
  arm(wait) {
    const s = this.s;
    if (s.paused) { this.stopTimer(); s.left = -1; return; }
    this.after(wait + this.lead_() + this.rng.random() * SURPRISE, 'openBuzzers');
    s.opens = s.timer.at;
  }
  /* The TV finished reading aloud, so don't wait for the fallback timer. */
  voiceFinished(seq) {
    const s = this.s;
    if (seq !== s.seq || !['read', 'fread'].includes(s.phase) || s.opens || s.left === -1) return;
    if (s.paused) s.left = 0; else this.fire();
  }
  openBuzzers() {
    const s = this.s, first = !s.cur.out.length, now = this.clock();
    s.opens = Math.min(s.opens || now, now);      // earlier than planned if the host skipped
    s.cur.buzz = s.cur.phone = s.cur.said = null; s.race = [];
    this.go('open'); this.after(first ? SECONDS.open : SECONDS.reopen, 'reveal');
  }
  /* Teams with a live buzzer, including while they wait for it to open. */
  mayBuzz(tid) { const s = this.s; return !!s.cur && !s.cur.dd && !s.cur.out.includes(tid) && (s.phase === 'read' || s.phase === 'open' || (s.phase === 'wrong' && s.opens !== null)); }
  /* ms is how long after its own button lit up the phone was tapped. null means too early.
   * Tells the phone what happened, so no tap ever disappears silently. No reply means "not yet":
   * the phone keeps offering the tap until it gets one or the moment has passed. */
  buzz(pid, turn, ms = null) {
    const s = this.s, tid = this.player(pid).team;
    if (s.paused || !this.mayBuzz(tid) || turn !== s.turn) return null;
    if (s.race.some(x => x[0] === tid)) return {ok: true};
    if (ms === null || asInt(ms, -1) < FALSE_START) {      // tapping before the buzzers open costs time once they do, and mashing costs more
      s.locks[tid] = tid in s.locks ? Math.min(EARLY_MAX, s.locks[tid] + EARLY_MORE) : EARLY;
      return {ok: false, lock: s.locks[tid]};
    }
    if (s.phase !== 'open') return null;
    const waited = (this.clock() - s.opens) * 1000; ms = asInt(ms);
    if (ms < (s.locks[tid] || 0) - 40) return {ok: false, lock: s.locks[tid]};
    ms = Math.trunc(Math.max(waited - 1000, Math.min(ms, waited + 60)));      // a phone's word is trusted, within what's physically possible
    s.race.push([tid, pid, Math.max(ms, FALSE_START)]);
    if (s.race.length === 1) this.after(Math.max(COLLECT, Math.min(0.8, 0.15 + this.lag)), 'settle');
    return {ok: true};
  }
  /* Quickest reaction wins. In a dead heat, the team that's behind gets it. */
  settle() {
    const s = this.s;
    s.race = s.race.filter(x => this.team(x[0])).sort((a, b) => a[2] - b[2] || this.team(a[0]).score - this.team(b[0]).score);
    if (!s.race.length) return this.after(SECONDS.reopen, 'reveal');
    const [tid, pid, ms] = s.race[0];
    this.team(tid).stats.buzz.push(ms / 1000);
    this.ask(tid, pid);
  }
  ask(tid, pid) {
    const s = this.s; s.cur.buzz = tid; s.cur.phone = pid; s.opens = null;
    this.go('answer'); s.cur.ready = this.clock() + GUARD;
    this.after(GUARD + (s.cur.dd ? SECONDS.ddAnswer : SECONDS.answer), 'judge');
  }
  leftToGuard() { const s = this.s; return s.phase !== 'answer' ? 0 : Math.max(0, s.cur.ready - (s.paused ? s.pausedAt : this.clock())); }
  answer(pid, message) {
    const s = this.s, {cur} = s;
    if (s.phase !== 'answer' || s.paused || this.leftToGuard() > 0.05) return;
    if (this.player(pid).team !== cur.buzz || pid !== this.lead(cur.buzz, cur.phone)) return;
    const text = cleanName(message.text, 60);
    if (text) this.judge(text);
  }
  judge(text) {
    const s = this.s, {cur} = s, team = this.team(cur.buzz), right = text !== null && isMatch(text, cur.clue, this.bank.known);
    cur.said = text; cur.gain = right ? cur.value : -cur.value; team.score += cur.gain;
    if (right) { team.stats.right++; team.stats.best = Math.max(team.stats.best, cur.gain); s.control = team.id; return this.reveal(team.id); }
    team.stats.wrong++; cur.out.push(team.id);
    if (text !== null) {      // overruling the judge undoes the loss and pays the win, so it's worth twice the clue
      s.appeals.push({team: team.id, name: team.name, text, value: cur.value * 2}); cur.struck.push(text);
    }
    this.go('wrong');
    const waiting = s.teams.some(t => !cur.out.includes(t.id) && this.phones(t.id, true).length);
    if (cur.dd || !waiting) this.after(SECONDS.wrong, 'reveal');
    else { s.turn++; s.locks = {}; s.race = []; this.arm(SECONDS.wrong - LEAD); }
  }
  reveal(winner) { const s = this.s; s.cur.right = winner; s.opens = null; this.go('reveal'); this.after(winner ? SECONDS.reveal : SECONDS.missed, 'toBoard'); }

  /* ---------- final round ---------- */
  startFinal() {
    const s = this.s; if (s.final) return;
    s.cur = s.opens = null;
    const clue = this.bank.draw(this.bank.finals, this.rng, s.columns.flatMap(col => col.cells));
    this.bank.markPlayed(clue);
    s.final = {clue, wagers: {}, locked: [], drafts: {}, answers: {}, answered: [], order: [], step: -1, results: []};
    this.go('fwager'); this.after(SECONDS.fwager, 'finalRead');
  }
  finalMax(tid) { return Math.max(this.team(tid).score, 1000); }      // nobody sits out the last round
  finalWager(tid, amount, lock) {
    const s = this.s, f = s.final;
    if (s.phase !== 'fwager' || s.paused || f.locked.includes(tid)) return;
    f.wagers[tid] = Math.max(0, Math.min(this.finalMax(tid), asInt(amount)));
    if (lock) { f.locked.push(tid); this.checkFinalReady(); }
  }
  finalAnswer(tid, message, lock) {
    const s = this.s, f = s.final;
    if (s.phase !== 'fanswer' || s.paused || f.answered.includes(tid)) return;
    const text = cleanName(message.text, 60); if (!text) return;
    f.drafts[tid] = text;
    if (lock) { f.answers[tid] = text; f.answered.push(tid); this.checkFinalReady(); }
  }
  /* Move on as soon as every team with a live phone has locked in. */
  checkFinalReady() {
    const s = this.s, done = {fwager: s.final.locked, fanswer: s.final.answered}[s.phase], live = s.teams.filter(t => this.phones(t.id, true).length);
    if (!done || s.paused || !live.length || live.some(t => !done.includes(t.id))) return;
    s.phase === 'fwager' ? this.finalRead() : this.finalReveal();
  }
  finalRead() { this.go('fread'); this.after(this.readingTime(this.s.final.clue.q), 'finalOpen'); }
  finalOpen() { this.go('fanswer'); this.after(SECONDS.fanswer, 'finalReveal'); }
  finalReveal() {
    const f = this.s.final;
    for (const [tid, draft] of Object.entries(f.drafts)) if (!(tid in f.answers)) { f.answers[tid] = draft; f.answered.push(+tid); }
    f.order = this.ranked().reverse().map(t => t.id);
    this.finalStep();
  }
  finalStep() {
    const s = this.s, f = s.final;
    do f.step++; while (f.step < f.order.length && !this.team(f.order[f.step]));
    if (f.step >= f.order.length) return this.finish();
    const team = this.team(f.order[f.step]), said = f.answers[team.id] ?? null, wager = f.wagers[team.id] || 0;
    const right = said !== null && isMatch(said, f.clue, this.bank.known), gain = right ? wager : wager ? -wager : 0;
    team.score += gain; team.stats[right ? 'right' : 'wrong']++;
    if (right) team.stats.best = Math.max(team.stats.best, gain);
    else if (said !== null) { s.appeals = s.appeals.filter(a => a.final); s.appeals.push({team: team.id, name: team.name, text: said, value: wager * 2, gain: wager, final: true}); }
    f.results.push({team: team.id, name: team.name, said, gain, right, score: team.score});
    this.go('freveal');
    this.after(SECONDS.fstep + (f.step === f.order.length - 1 ? SECONDS.fdone : 0), 'finalStep');
  }
  finish() { this.stopTimer(); this.s.awards = this.makeAwards(); this.go('over'); }
  /* Up to three, each to whoever earned it outright. */
  makeAwards() {
    const out = [], average = t => t.stats.buzz.reduce((a, b) => a + b, 0) / t.stats.buzz.length, tries = t => t.stats.right + t.stats.wrong;
    const add = (title, score, detail, need = () => true, low = false) => {
      const able = this.s.teams.filter(need).sort((a, b) => low ? score(a) - score(b) : score(b) - score(a));
      if (able.length >= 2 && score(able[0]) !== score(able[1])) out.push({title, team: able[0].id, detail: detail(able[0])});
    };
    add('Fastest thumb', average, t => average(t).toFixed(2) + ' seconds on average', t => t.stats.buzz.length >= 3, true);
    add('Most right answers', t => t.stats.right, t => t.stats.right + ' correct');
    add('Biggest single win', t => t.stats.best, t => '+$' + t.stats.best.toLocaleString('en-US'));
    add('Sharpest', t => t.stats.right / tries(t), t => Math.floor(100 * t.stats.right / tries(t) + .5) + '% correct', t => tries(t) >= 4);
    return out.slice(0, 3);
  }
  toLobby() {
    const s = this.s; this.stopTimer(); s.paused = false; this.clearMatch(); s.settings.choosing = false;
    s.teams.forEach(t => { t.score = 0; t.stats = newStats(); });
    this.go('lobby');
  }

  /* ---------- host controls ---------- */
  skip() {
    const s = this.s; if (s.paused) this.resume();
    if (s.phase === 'answer') this.reveal(null);      // no penalty
    else if (s.phase !== 'board') this.fire();
  }
  hostCommand(m) {
    const s = this.s, set = s.settings, playing = s.phase !== 'lobby' && s.phase !== 'over', team = this.team(asInt(m.team));
    switch (m.cmd) {
      case 'start':      // nobody can start by accident: without all the categories, this opens the list instead
        if (set.picks.length < COLUMNS) set.choosing = s.phase === 'lobby' && s.teams.length > 0; else this.start();
        break;
      case 'pause': s.paused ? this.resume() : this.pause(); break;
      case 'skip': this.skip(); break;
      case 'code': this.showCode(!s.code); break;
      case 'final': if (s.columns.length && !s.final && playing) { this.resume(); this.startFinal(); } break;
      case 'lobby': this.toLobby(); break;
      case 'restart': if (s.phase !== 'lobby') { this.toLobby(); set.choosing = true; } break;
      case 'fill': if (s.phase === 'lobby') set.picks.push(...this.bank.chooseCategories(COLUMNS, set.picks, this.rng).filter(n => !set.picks.includes(n))); break;
      case 'adjust': if (team) team.score += Math.max(-2000, Math.min(2000, asInt(m.delta))); break;
      case 'credit': this.credit(asInt(m.i, -1)); break;
      case 'remove': this.phones(asInt(m.team)).forEach(p => this.leave(p.id)); break;
      case 'set':
        if (s.phase !== 'lobby') break;
        if (m.key === 'format') this.setFormat(m.value);
        else if (m.key === 'final' || m.key === 'choosing') set[m.key] = !!m.value;
        else if (m.key === 'picks' && Array.isArray(m.value)) set.picks = [...new Set(m.value.map(String))].filter(v => this.bank.categories.has(v)).slice(0, COLUMNS);
    }
  }
  /* Overrule the judge on a typed answer: undo the loss and add the win. */
  credit(i) {
    const s = this.s; if (!(i >= 0 && i < s.appeals.length)) return;
    const [appeal] = s.appeals.splice(i, 1), team = this.team(appeal.team); if (!team) return;
    team.score += appeal.value; team.stats.wrong--; team.stats.right++;
    for (const r of s.final ? s.final.results : []) if (r.team === team.id) Object.assign(r, {right: true, score: team.score, gain: appeal.gain ?? r.gain});
  }

  /* ---------- messages ---------- */
  /* Returns an error to show on that phone, what happened to its buzz (an object), or null. */
  fromPhone(pid, m) {
    const s = this.s, tid = m.team === undefined || m.team === null ? null : asInt(m.team, -1);
    if (m.t === 'join') return this.join(pid, m.name, tid);
    const p = this.player(pid); if (!p) return null;
    // Sent for a moment that has passed, over a connection that was slow or came back late.
    if (m.seq !== undefined && m.seq !== s.seq && ['pick', 'answer', 'wager', 'fwager', 'fanswer'].includes(m.t)) return null;
    switch (m.t) {
      case 'leave': this.leave(pid); break;
      case 'rename': { const name = cleanName(m.name); if (name) this.team(p.team).name = this.uniqueName(name, p.team); break; }
      case 'host': if (pid === s.host) this.hostCommand(m); break;
      case 'pick': this.pick(p.team, pid, asInt(m.c, -1), asInt(m.r, -1)); break;
      case 'buzz': return this.buzz(pid, asInt(m.turn, -1), m.ms ?? null);
      case 'answer': this.answer(pid, m); break;
      case 'wager': if (s.phase === 'dd' && !s.paused && p.team === s.cur.buzz && pid === this.lead(s.cur.buzz, s.cur.phone)) this.wager(m.amount); break;
      case 'fwager': this.finalWager(p.team, m.amount, !!m.lock); break;
      case 'fanswer': this.finalAnswer(p.team, m, !!m.lock); break;
    }
    return null;
  }
  fromTv(m) {
    if (m.t === 'voice') this.s.voice = !!m.on;
    else if (m.t === 'read') this.voiceFinished(m.seq);
    else if (m.t === 'host') this.hostCommand(m);
    else if (m.t === 'pick') this.pick(null, null, asInt(m.c, -1), asInt(m.r, -1));
  }

  /* ---------- what each screen is allowed to see ---------- */
  /* Safe for everyone: never contains an answer before it's revealed. */
  view() {
    const s = this.s, {cur, final: f} = s, now = this.clock(), left = s.paused ? s.left : s.timer ? s.timer.at - now : null;
    const out = {
      phase: s.phase, seq: s.seq, paused: s.paused, code: s.code, left: left === null ? null : Math.round(Math.max(0, left) * 1000), total: s.timer ? Math.round(s.timer.total * 1000) : null,
      format: s.settings.format, seats: SEATS[s.settings.format], limit: PHONES[s.settings.format], control: s.control, columns: COLUMNS,
      opens: s.opens && !s.paused ? Math.round(s.opens * 1000) : null,      // the moment buzzers open, on this computer's clock. Phones convert it to their own
      turn: s.turn, locks: {...s.locks}, racing: s.phase === 'open' && s.race.length > 0,
      race: s.phase === 'answer' ? s.race.map(([team, , ms]) => ({team, ms})) : [],
      openPick: s.phase === 'board' && s.control !== null && this.mayPick(null),
      teams: s.teams.map(t => ({id: t.id, name: t.name, color: t.color, score: t.score, phones: this.phones(t.id).length, online: this.phones(t.id, true).length})),
    };
    if (s.phase === 'lobby') Object.assign(out, {picks: [...s.settings.picks], choosing: s.settings.choosing, wall: s.settings.choosing ? this.bank.names() : null});
    if (['intro', 'board', ...IN_CLUE].includes(s.phase)) out.board = s.columns.map(col => ({name: col.name, cells: col.cells.map(c => c.used ? 0 : c.value)}));
    if (cur) out.clue = {
      c: cur.c, r: cur.r, cat: cur.cat, value: cur.value, dd: cur.dd, q: s.phase === 'dd' ? null : cur.clue.q, buzz: cur.buzz, out: [...cur.out],
      struck: [...cur.struck], said: ['wrong', 'reveal'].includes(s.phase) ? cur.said : null, gain: cur.gain, right: cur.right,
      guard: Math.round(this.leftToGuard() * 1000), again: s.phase === 'wrong' && s.opens !== null, a: s.phase === 'reveal' ? cur.clue.a : null,
    };
    if (f) {
      const settled = f.results.length >= f.order.length || f.results.some(r => r.right);
      out.final = {
        cat: f.clue.cat, q: s.phase === 'fwager' ? null : f.clue.q, locked: s.phase === 'fwager' ? [...f.locked] : [...f.answered],
        results: f.results.map(r => ({...r})), last: f.step >= f.order.length - 1, a: f.results.length && settled ? f.clue.a : null,
      };
    }
    if (s.phase === 'over') out.awards = s.awards;
    return out;
  }
  /* The part only one phone needs: who it is and what it can do right now. */
  me(pid) {
    const s = this.s, p = this.player(pid); if (!p) return null;
    const tid = p.team, me = {team: tid, host: pid === s.host}; let act = null;
    if (s.phase === 'board') act = this.mayPick(tid) ? 'pick' : null;
    else if (this.mayBuzz(tid)) act = 'buzz';
    else if ((s.phase === 'dd' || s.phase === 'answer') && tid === s.cur.buzz) {
      act = pid !== this.lead(tid, s.cur.phone) ? 'help' : s.phase === 'dd' ? 'wager' : 'answer';
      if (s.phase === 'dd') me.max = this.ddMax();
    } else if (s.phase === 'fwager') { act = 'fwager'; Object.assign(me, {max: this.finalMax(tid), wager: s.final.wagers[tid] ?? null, locked: s.final.locked.includes(tid)}); }
    else if (s.phase === 'fanswer') { act = 'fanswer'; me.locked = s.final.answered.includes(tid); }
    me.act = act;
    if (me.host) { me.final = s.settings.final; me.appeals = s.appeals.map(a => ({...a})); }
    return me;
  }
}
root.Rules = {Game, Luck, cleanName, SECONDS, COLUMNS};
})(typeof window === 'undefined' ? globalThis : window);
