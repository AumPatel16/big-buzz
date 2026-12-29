/* A small QR code maker: byte mode, error correction level M, versions 1 to 10. */
(function (root) {
'use strict';
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26], BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const rawModules = v => { let n = (16 * v + 128) * v + 64; if (v >= 2) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; } return n; };
const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = z << 1 ^ (z >> 7) * 0x11D; z ^= (y >> i & 1) * x; } return z; };
function divisor(degree) {
  const r = [...Array(degree - 1).fill(0), 1]; let base = 1;
  for (let k = 0; k < degree; k++) { for (let j = 0; j < degree; j++) { r[j] = mul(r[j], base); if (j + 1 < degree) r[j] ^= r[j + 1]; } base = mul(base, 2); }
  return r;
}
function remainder(data, div) { let r = div.map(() => 0); for (const b of data) { const f = b ^ r.shift(); r.push(0); r = r.map((x, i) => x ^ mul(div[i], f)); } return r; }
const room = v => Math.floor(rawModules(v) / 8) - ECC[v] * BLOCKS[v];
function codewords(data, v) {
  const capacity = room(v), bits = [0, 1, 0, 0];
  for (let i = (v < 10 ? 8 : 16) - 1; i >= 0; i--) bits.push(data.length >> i & 1);
  for (const b of data) for (let i = 7; i >= 0; i--) bits.push(b >> i & 1);
  for (let i = Math.min(4, capacity * 8 - bits.length); i > 0; i--) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const words = []; for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xEC; words.length < capacity; pad ^= 0xEC ^ 0x11) words.push(pad);
  const raw = Math.floor(rawModules(v) / 8), count = BLOCKS[v], ecc = ECC[v], short = count - raw % count, len = Math.floor(raw / count), div = divisor(ecc), blocks = []; let k = 0;
  for (let i = 0; i < count; i++) { const n = len - ecc + (i < short ? 0 : 1), chunk = words.slice(k, k + n); k += n; blocks.push([chunk, remainder(chunk, div)]); }
  const out = [];
  for (let i = 0; i <= len - ecc; i++) blocks.forEach(([d]) => { if (i < d.length) out.push(d[i]); });
  for (let i = 0; i < ecc; i++) blocks.forEach(([, e]) => out.push(e[i]));
  return out;
}
const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => x * y % 2 + x * y % 3 === 0, (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
function penalty(g) {
  const size = g.length; let score = 0, dark = 0;
  for (const rows of [g, g.map((_, x) => g.map(r => r[x]))]) for (const row of rows) {
    const s = row.map(c => c ? '1' : '0').join(''); let run = 1;
    for (let i = 1; i <= size; i++) if (i < size && s[i] === s[i - 1]) run++; else { if (run >= 5) score += run - 2; run = 1; }
    const p = '0000' + s + '0000';
    for (let i = 0; i < p.length - 10; i++) { const w = p.slice(i, i + 11); if (w === '10111010000' || w === '00001011101') score += 40; }
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { if (g[y][x]) dark++; if (y < size - 1 && x < size - 1 && g[y][x] === g[y][x + 1] && g[y][x] === g[y + 1][x] && g[y][x] === g[y + 1][x + 1]) score += 3; }
  return score + 10 * Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size));
}
function matrix(text) {
  const data = Array.from(unescape(encodeURIComponent(text)), c => c.charCodeAt(0));
  let v = 1; while (v <= 10 && 4 + (v < 10 ? 8 : 16) + 8 * data.length > room(v) * 8) v++;
  if (v > 10) throw new Error('text is too long for a QR code');
  const size = v * 4 + 17, grid = Array.from({length: size}, () => Array(size).fill(false)), fixed = grid.map(r => [...r]);
  const put = (x, y, dark) => { grid[y][x] = !!dark; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { put(6, i, i % 2 === 0); put(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const x = cx + dx, y = cy + dy, far = Math.max(Math.abs(dx), Math.abs(dy)); if (x >= 0 && x < size && y >= 0 && y < size) put(x, y, far !== 2 && far !== 4);
  }
  if (v > 1) {
    const count = Math.floor(v / 7) + 2, step = Math.floor((v * 8 + count * 3 + 5) / (count * 4 - 4)) * 2, spots = [6, ...Array.from({length: count - 1}, (_, i) => size - 7 - i * step).reverse()];
    spots.forEach((cx, i) => spots.forEach((cy, j) => {
      if ((i === 0 && (j === 0 || j === count - 1)) || (i === count - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) put(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
  }
  const format = mask => {
    let rem = mask; for (let i = 0; i < 10; i++) rem = rem << 1 ^ (rem >> 9) * 0x537;
    const bits = (mask << 10 | rem) ^ 0x5412, bit = i => bits >> i & 1;
    for (let i = 0; i < 6; i++) put(8, i, bit(i));
    put(8, 7, bit(6)); put(8, 8, bit(7)); put(7, 8, bit(8));
    for (let i = 9; i < 15; i++) put(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) put(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) put(8, size - 15 + i, bit(i));
    put(8, size - 8, 1);
  };
  format(0);
  if (v >= 7) {
    let rem = v; for (let i = 0; i < 12; i++) rem = rem << 1 ^ (rem >> 11) * 0x1F25;
    const bits = v << 12 | rem; for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3); put(a, b, bits >> i & 1); put(b, a, bits >> i & 1); }
  }
  const stream = codewords(data, v).flatMap(w => [7, 6, 5, 4, 3, 2, 1, 0].map(i => w >> i & 1)); let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) { const x = right - j, y = (right + 1 & 2) === 0 ? size - 1 - vert : vert; if (!fixed[y][x] && k < stream.length) grid[y][x] = !!stream[k++]; }
  }
  let best = null;
  MASKS.forEach((mask, m) => { format(m); const g = grid.map((row, y) => row.map((c, x) => c !== (!fixed[y][x] && mask(x, y)))), score = penalty(g); if (!best || score < best.score) best = {score, g}; });
  return best.g;
}
function svg(text, color = '#0c1430') {
  const g = matrix(text), n = g.length + 8, path = g.flatMap((row, y) => row.map((c, x) => c ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path fill="${color}" d="${path}"/></svg>`;
}
root.QR = {svg, image: text => 'data:image/svg+xml,' + encodeURIComponent(svg(text))};
})(typeof window === 'undefined' ? globalThis : window);
