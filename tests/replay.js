/* The JavaScript half of parity.py: replays recorded games and compares every screen after every step. */
const [ROOT, GAMES, WORDS] = arguments;
load(ROOT + '/bank.js'); load(ROOT + '/game.js');
const {Bank, normalize, isMatch} = Clues, {Game, Luck} = Rules, TEXT = readFile(ROOT + '/questions.txt');
const ascii = s => JSON.stringify(s).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => ascii(k) + ':' + canon(v[k])).join(',') + '}' : typeof v === 'string' ? ascii(v) : String(JSON.stringify(v));
const TABLE = Array.from({length: 256}, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = s => { let c = -1; for (let i = 0; i < s.length; i++) c = TABLE[(c ^ s.charCodeAt(i)) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const same = seed => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 2 ** 32; }; };
const lines = f => readFile(f).split('\n').filter(Boolean).map(x => JSON.parse(x));
let steps = 0, words = 0;
for (const {seed, ids, log, played} of lines(GAMES)) {
  let now = 1000; const opts = {rng: new Luck(same(seed)), clock: () => now}, bank = new Bank(TEXT, played); let g = new Game(bank, opts);
  for (const [k, op] of log.entries()) {
    const sum = op.pop(), want = op.pop(), [kind, a, b] = op; let r = null;
    try {
      if (kind === 'phone') r = g.fromPhone(a, b); else if (kind === 'tv') g.fromTv(a); else if (kind === 'conn') g.connected(a, b); else if (kind === 'host') g.pickHost();
      else { const end = now + a; while (g.s.timer && g.s.timer.at !== null && g.s.timer.at <= end) { now = g.s.timer.at; g.step(); } now = end; }
    } catch (e) { print(`seed ${seed} step ${k} differs, crashed on ${JSON.stringify(op)}: ${e} ${e.stack}`); break; }
    if (k % 50 === 0) g = new Game(bank, {...opts, state: JSON.parse(JSON.stringify(g.s))});      // saved and loaded again, as if the TV page had been closed
    const v = g.view(); if (v.final) v.final.locked.sort((x, y) => x - y);
    const all = canon([v, ...ids.map(id => g.me(id))]);
    if (canon(r) !== canon(want) || crc(all) !== sum) { print(`seed ${seed} step ${k} differs after ${JSON.stringify(op)}: said ${canon(r)}, expected ${canon(want)}\n${all}`); break; }
    steps++;
  }
}
const bank = new Bank(TEXT), clue = new Map(bank.all().map(c => [c.key, c]));
for (const [key, said, norm, ok] of lines(WORDS)) {
  words++;
  if (normalize(said) !== norm || isMatch(said, clue.get(key), bank.known) !== ok) print(`judging differs: "${said}" for "${clue.get(key).a}", expected ${ok}, "${norm}"`);
}
print(`same for ${steps} steps and ${words} answers`);
