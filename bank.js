/* Reads questions.txt, remembers which clues have been played, and judges typed answers. */
(function (root) {
'use strict';
const LEVELS = [1, 2, 3, 4, 5];
class BankError extends Error {}

/* ---------- small helpers ---------- */
/* The usual SHA-1. Not for secrets: it just gives every clue a short name that never changes. */
function sha1(text) {
  const bytes = [], utf8 = unescape(encodeURIComponent(text));
  for (let i = 0; i < utf8.length; i++) bytes.push(utf8.charCodeAt(i));
  const bits = bytes.length * 8; bytes.push(128); while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bits / 2 ** (8 * i)) & 255);
  let h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]; const w = new Array(80), rot = (x, n) => x << n | x >>> 32 - n;
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 80; i++) w[i] = i < 16 ? bytes[at + 4 * i] << 24 | bytes[at + 4 * i + 1] << 16 | bytes[at + 4 * i + 2] << 8 | bytes[at + 4 * i + 3] : rot(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c | ~b & d) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? (b & c | b & d | c & d) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6;
      [a, b, c, d, e] = [rot(a, 5) + f + e + w[i] | 0, a, rot(b, 30), c, d];
    }
    h = [h[0] + a | 0, h[1] + b | 0, h[2] + c | 0, h[3] + d | 0, h[4] + e | 0];
  }
  return h.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/* ---------- the clues ---------- */
/* was is the clue's old wording, if it has been reworded. Its key stays the same, so it still counts as played. */
function clue(cat, level, parts, line, was) {
  if (parts.length !== 3 && parts.length !== 4) throw new BankError(`line ${line}: expected clue | answer | wrong answers, or - for none`);
  const list = x => x.split(';').map(w => w.trim()).filter(Boolean), q = parts[0], people = [];
  const plain = x => { if (x[0] !== '@') return x; people.push(x.slice(1)); return x.slice(1); };      // @ marks a person's name
  const a = plain(parts[1]), wrong = list(parts[2]).filter(w => w !== '-'), accept = parts[3] === undefined ? [] : list(parts[3]).map(plain);
  if (!q || !a) throw new BankError(`line ${line}: the clue or answer is empty`);
  if (wrong.some(w => (normalize(w) || w) === (normalize(a) || a))) throw new BankError(`line ${line}: the answer is also listed as a wrong answer`);
  return {cat, level, q, a, wrong, accept, people, key: sha1(cat + '|' + (was || q)).slice(0, 12)};
}
function parse(text) {
  const categories = new Map(), doubles = new Map(), finals = []; let current = null, was = '';
  text.split(/\r\n|\n|\r/).forEach((raw, i) => {
    const line = raw.trim(), no = i + 1;
    if (line.startsWith('// was: ')) { was = line.slice(8).trim(); return; }
    if (!line || line.startsWith('//')) return;
    if (line.startsWith('#')) { current = line.slice(1).trim(); return; }
    const parts = line.split(' | ').map(p => p.trim()), old = was; was = '';
    if (parts[0] === 'F') { finals.push(clue(parts[1], 0, parts.slice(2), no, old)); return; }
    if (!/^[1-5D]$/.test(parts[0])) throw new BankError(`line ${no}: must start with a level from 1 to 5, or D`);
    if (current === null) throw new BankError(`line ${no}: this clue has no category above it`);
    if (parts[0] === 'D') { if (!doubles.has(current)) doubles.set(current, []); doubles.get(current).push(clue(current, 6, parts.slice(1), no, old)); return; }
    if (!categories.has(current)) categories.set(current, {1: [], 2: [], 3: [], 4: [], 5: []});
    categories.get(current)[parts[0]].push(clue(current, +parts[0], parts.slice(1), no, old));
  });
  categories.forEach((levels, name) => {
    const missing = LEVELS.filter(l => !levels[l].length);
    if (missing.length) throw new BankError(`category "${name}" has no clue at level ${missing.join(', ')}`);
  });
  if (categories.size < 5) throw new BankError(`at least 5 categories are needed, found ${categories.size}`);
  if (!finals.length) throw new BankError('at least one Final Round clue (a line starting with F) is needed');
  return {categories, doubles, finals};
}
const answerKey = c => normalize(c.a) || c.a.toLowerCase();
/* True when one clue's wording names the other one's answer, so a board shouldn't hold both. */
const hints = (a, b) => names(a).some(n => padded(b).includes(` ${n} `)) || names(b).some(n => padded(a).includes(` ${n} `));
const names = c => [c.a, ...c.accept].map(normalize).filter(n => n.length > 2 && !/^\d+$/.test(n)), padded = c => ` ${normalize(c.q)} `;

class Bank {
  /* played: {clue key: order it was played in}. save(played) is called after every new one. */
  constructor(text, played = {}, save = () => {}) {
    Object.assign(this, parse(text)); this.played = played; this.save = save;
    this.last = Math.max(0, ...Object.values(played));
    // Every answer in the bank. Typing one of these exactly is never a misspelling of another.
    this.known = new Set(this.all().flatMap(c => [c.a, ...c.wrong].map(normalize)).filter(Boolean));
    // And, as "@curie", every first and last name, so another person's name isn't a misspelling either.
    this.all().forEach(c => { if (c.people.length) [...c.people, ...c.wrong].forEach(p => core(p).forEach(w => this.known.add('@' + w))); });
    this.all().forEach(c => [c.a, ...c.accept].forEach(x => this.known.add('#' + normalize(x))));      // and, as "#prince harry", every way to say an answer
  }
  all() { return [...[...this.categories.values()].flatMap(l => LEVELS.flatMap(n => l[n])), ...this.finals, ...[...this.doubles.values()].flat()]; }
  names() { return [...this.categories.keys()]; }
  /* How many levels of this category still have a clue nobody has seen. */
  fresh(name) { return LEVELS.filter(l => this.categories.get(name)[l].some(c => !(c.key in this.played))).length; }
  /* A random unseen clue. Once they've all been seen, a random one from the half seen longest ago.
   * board holds the clues already picked, so one game never asks for the same thing twice and,
   * where it can, no clue gives another one's answer away. */
  draw(clues, rng, board = []) {
    const taken = new Set(board.map(answerKey)), choice = l => { const clear = l.filter(c => !board.some(b => hints(b, c))); return rng.choice(clear.length ? clear : l); };
    let pool = clues.filter(c => !taken.has(answerKey(c))); if (!pool.length) pool = clues;
    const unseen = pool.filter(c => !(c.key in this.played));
    if (unseen.length) return choice(unseen);
    pool = [...pool].sort((a, b) => this.played[a.key] - this.played[b.key]);
    return choice(pool.slice(0, (pool.length + 1) >> 1));
  }
  /* Double Down gets its own, harder clue. Categories without any use their hardest level. */
  drawDouble(name, rng, board) { return this.draw(this.doubles.get(name) || this.categories.get(name)[5], rng, board); }
  chooseCategories(count, picks, rng) {
    const chosen = picks.filter(p => this.categories.has(p)).slice(0, count), rest = this.names().filter(n => !chosen.includes(n));
    rng.shuffle(rest); rest.sort((a, b) => this.fresh(b) - this.fresh(a));
    chosen.push(...rest.slice(0, count - chosen.length)); rng.shuffle(chosen);
    return chosen;
  }
  markPlayed(c) { this.played[c.key] = ++this.last; this.save(this.played); }
}

/* ---------- judging typed answers ---------- */
const ONES = new Map('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i]));
'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').forEach((w, i) => ONES.set(w, 10 * (i + 2))); ONES.set('fourty', 40);
const ORDINALS = new Map('first second third fourth fifth sixth seventh eighth ninth'.split(' ').map((w, i) => [w, i + 1]));

/* Math: "−1", "-1" and "negative one" are the same answer, and none of them is 1. "2π" is "2 pi", not 2. */
function signs(text) {
  return text.replace(/[\u2212\u2013]/g, '-').replace(/π/g, ' pi ').replace(/^\s*((?:what|who)(?:'s| is)\s+)?(negative|minus)\s+/i, 'minus ')
    .replace(/(^|=|^(?:what|who)(?:'s| is) )\s*-\s*(?=\d|(?:sine?|cos(?:ine)?|tan|sec) ?x?\b|(?:x|e|i|pi)\b)/i, '$1 minus ');
}
function normalize(text) {
  text = signs(String(text)).normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/'/g, '')
    .replace(/\b(ab|a|b|o) ?([-+])\s*$/, (_, type, sign) => type + (sign === '-' ? ' minus' : ' plus'))      // blood types
    .replace(/(\d),(?=\d)/g, '$1').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(what|who|where)( is| are| was| were|s)\b ?/, '')
    .replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1');      // "25th" is a number, so "24th" isn't a typo for it
  return numerals(text.split(/\s+/).filter(w => w && !['the', 'a', 'an'].includes(w))).join(' ');
}
/* Turns spelled-out numbers into digits: "fifty two" to 52, "nineteen twelve" to 1912, "twenty-fifth" to 25. */
function numerals(words) {
  const out = []; let total = null;
  words.forEach((w, i) => {
    if (ONES.has(w)) {
      const v = ONES.get(w);
      if (total === null) total = v;
      else if (total >= 100 || (v < 10 && total >= 20 && total % 10 === 0)) total += v;
      else if (v >= 10) total = total * 100 + v;
      else { out.push(String(total)); total = v; }
    } else if (ORDINALS.has(w) && total !== null && total >= 20 && total < 100 && total % 10 === 0) total += ORDINALS.get(w);
    else if (w === 'hundred' || w === 'thousand') total = (total || 1) * (w === 'hundred' ? 100 : 1000);
    else if (!(w === 'and' && total !== null && i + 1 < words.length && ONES.has(words[i + 1]))) {
      if (total !== null) { out.push(String(total)); total = null; }
      out.push(w);
    }
  });
  return total === null ? out : [...out, String(total)];
}
/* Typing slips between two words. Swapping two neighbouring letters counts as one slip. */
function distance(a, b) {
  let before = null, previous = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, before[j - 2] + 1);
      row.push(best);
    }
    before = previous; previous = row;
  }
  return previous[b.length];
}
/* Spells things roughly the way they sound, so "fobia" is as good as "phobia". */
const sound = t => t.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/c/g, 'k').replace(/z/g, 's').replace(/y/g, 'i').replace(/(.)\1/g, '$1');
const tight = t => t.replace(/ /g, '');
const apart = (a, b) => { a = tight(a); b = tight(b); return Math.min(distance(a, b), distance(sound(a), sound(b))); };
/* How many slips turn one into the other, or null if that's more than a typo.
 * One slip is fine in a short word, two from six letters up, and three in a long answer. */
function slips(guess, target) {
  const a = tight(guess), b = tight(target), size = b.length;
  if (size < 4 || Math.abs(a.length - size) > 3) return null;
  let allowed = size < 6 ? 1 : size < 12 ? 2 : 3;
  const sa = sound(a), sb = sound(b);
  if (allowed > 1 && sa.slice(0, 1) !== sb.slice(0, 1)) allowed--;      // people rarely get the first letter wrong: "Panama" isn't a slip for "Canada"
  let n = distance(a, b);
  if (n <= allowed) return n;
  n = distance(sa, sb);
  return n <= (sb.length < 5 ? 0 : sb.length < 9 ? 1 : 2) ? n : null;
}
/* Real things only a slip or two away from another real thing. Typing one of these is a different answer, not a typo. */
const LOOKALIKES = new Set(`austria australia iran iraq niger nigeria slovakia slovenia gambia zambia mali malta malawi chad panama canada guinea guyana
  ghana latvia lithuania libya liberia ireland iceland sweden switzerland paraguay uruguay dominica jamaica oman jordan
  accra ankara asmara astana andorra angola bern berlin bucharest budapest dublin lublin lima lisbon london vienna venice
  monet manet marx mars cerebrum cerebellum neutron proton photon meiosis mitosis osmosis uranus uranium
  synonym antonym acronym homonym inflation deflation stagflation boar bear beer goat boat latin`.split(/\s+/));

/* ---------- people: the first name, the last name or the full name all count ---------- */
const TITLES = new Set('king queen prince princess lady lord sir saint st santa mother doctor dr mr mrs ms miss professor captain colonel general president chief emperor mansa marquis god goddess sri shri shree sree'.split(' '));
const AFTER = new Set('jr sr junior senior great i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi'.split(' '));
const SMALL = new Set('of da de del della di van von der den al el la le bin ibn y do dos'.split(' '));
const ROMAN = new Map('i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi'.split(' ').map((r, i) => [r, String(i + 1)]));
const untitled = words => { let i = 0; while (i < words.length - 1 && TITLES.has(words[i])) i++; return words.slice(i); };
/* The words that make up the name itself: "Dr. Martin Luther King Jr." gives martin, luther, king. */
function core(name) {
  let words = untitled(normalize(name).split(' ')); while (words.length > 1 && AFTER.has(words[words.length - 1])) words = words.slice(0, -1);
  return words.filter(w => w.length > 1 && !SMALL.has(w));
}
/* Every shorter form that counts: "Leonardo da Vinci" gives leonardo, da vinci and vinci. */
function shortNames(name) {
  const own = core(name), out = new Set(); if (!own.length) return [];
  let words = untitled(normalize(name).split(' ')).filter(w => w.length > 1); while (words.length > 1 && AFTER.has(words[words.length - 1])) words = words.slice(0, -1);
  out.add(own[0]).add(own[own.length - 1]); if (own.length > 2) out.add(own[0] + ' ' + own[own.length - 1]);
  for (let i = 1; i < words.length; i++) {
    if (!SMALL.has(words[i - 1])) out.add(words.slice(0, i).join(' '));
    out.add(words.slice(i).join(' '));
  }
  return [...out].filter(p => !p.split(' ').every(w => SMALL.has(w)));
}
const number = w => /^\d+$/.test(w), voiced = w => sound(tight(w).replace(/ph|v/g, 'f').replace(/([bdgjkrt])h/g, '$1').replace(/h([nm])/g, '$1').replace(/e(s?)$/, '$1')), letters = w => [...tight(w)].sort().join(''), numbered = words => words.length > 1 && (ROMAN.get(words[words.length - 1]) || (number(words[words.length - 1]) ? words[words.length - 1] : null));
/* One name spelled two ways: Steven and Stephen, Wells and Welles, Antoine and Antonie, Catherine and Katharine. */
const sameName = (x, p) => p.length > 3 && x.length > 2 && (voiced(x) === voiced(p) || (letters(x) === letters(p) && distance(tight(x), tight(p)) === 1) || (tight(p).length > 6 && apart(x, p) < 2));
/* True or false when a guess is clearly this person or clearly somebody else, or null to leave it to the usual rules. */
function isPerson(g, c, wrong, known) {
  const given = new Set(normalize(c.q).split(' ')), full = c.people.map(normalize), said = known.has('#' + g) || known.has(g) ? g.split(' ') : untitled(g.split(' ')), x = said.join(' '), no = numbered(said);      // "President Lincoln" is fine, but "Prince Harry" is somebody in particular
  if (no) { const theirs = full.map(f => numbered(f.split(' '))).filter(Boolean); if (!theirs.includes(no)) return theirs.length ? false : null; }      // Henry VII isn't Henry VIII
  const parts = [...new Set(c.people.flatMap(shortNames))].filter(p => !wrong.includes(p) && !p.split(' ').every(w => given.has(w)) && !(p.includes(' ') && known.has(p) && !full.includes(p)));
  if (parts.some(p => tight(g) === tight(p) || tight(x) === tight(p) || sameName(x, p))) return true;
  if (x !== g && !wrong.includes(x) && c.accept.some(t => tight(normalize(t)) === tight(x))) return true;      // "Lord Shankar" is as good as "Shankar"
  if (known.has('@' + x) && !full.includes(x)) return false;
  if (LOOKALIKES.has(x) || known.has(x) || /\d/.test(x)) return null;
  const others = [...wrong, ...wrong.flatMap(core)].filter(w => !parts.includes(w));
  return parts.some(p => { const n = p.split(' ').length === said.length ? slips(x, p) : null; return n !== null && others.every(w => apart(x, w) > n); }) ? true : null;
}

function isMatch(guess, c, known = new Set()) {
  const g = normalize(guess); if (!g) return false;
  const raw = [c.a, ...c.accept], targets = raw.map(normalize), wrong = c.wrong.map(normalize), low = x => String(x).trim().toLowerCase();
  if (targets.some((t, i) => t ? tight(g) === tight(t) : low(guess) === low(raw[i]))) return true;
  if (!wrong.includes(g) && targets.some(t => t.length > 3 && (g === t + 's' || t === g + 's' || g === t + 'es' || t === g + 'es'))) return true;      // "snakes" for "snake"
  if (c.people && c.people.length && !wrong.includes(g)) { const person = isPerson(g, c, wrong, known); if (person !== null) return person; }
  if (wrong.includes(g) || LOOKALIKES.has(g) || known.has(g)) return false;
  const digit = w => /^\d+$/.test(w), numbers = g.split(' ').filter(digit), words = g.split(' ').filter(w => !digit(w));
  const units = targets.filter(t => /^\d+ [a-z]/.test(t)).map(t => t.split(' ').slice(1).join(' '));
  for (const t of targets) {
    if (digit(t)) {
      // "52 cards" is fine for 52, but not "8 seconds" for 8 minutes. A different number never is.
      if (numbers.length === 1 && numbers[0] === t && !words.includes('minus') && !/\d (pi|x|e|i|over)\b/.test(g) && words.length <= 2 && words.every(w => /^[a-z]+$/.test(w)) && (!words.length || !units.length || units.some(u => slips(words.join(' '), u) !== null))) return true;
      continue;
    }
    if (t.length === 1 && g === 'letter ' + t) return true;
    if (!t || numbers.join(' ') !== t.split(' ').filter(digit).join(' ')) continue;
    const a = words.join(' '), b = t.split(' ').filter(w => !digit(w)).join(' '), n = slips(a, b);
    if (n !== null && wrong.every(w => apart(a, w) > n)) return true;
  }
  // "Sahara Desert" is fine for Sahara when the clue already said "desert": words taken from the clue don't count against anyone.
  const stem = w => w.length > 3 ? w.replace(/s$/, '') : w, given = new Set([...normalize(c.q).split(' ').map(stem), 'of', 'in']);
  return targets.some(t => {
    if (t.length < 2 || digit(t)) return false;
    const own = new Set(t.split(' ')), rest = g.split(' ').filter(w => own.has(w) || !given.has(stem(w))).join(' ');
    if (!rest || rest === g) return false;
    if (tight(rest) === tight(t)) return true;
    if (wrong.includes(rest) || LOOKALIKES.has(rest) || known.has(rest) || /\d/.test(rest + t)) return false;
    const n = slips(rest, t); return n !== null && wrong.every(w => apart(rest, w) > n);
  });
}
root.Clues = {Bank, BankError, parse, normalize, isMatch, answerKey, hints, sha1, LEVELS};
})(typeof window === 'undefined' ? globalThis : window);
