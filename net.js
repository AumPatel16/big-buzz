/* Carries messages between the TV and the phones, in one of two ways:
 *   relay  the page is on a public https address, such as GitHub Pages. Messages pass through public
 *          MQTT relays, two at once so either can fail, encrypted with a key made from the game code.
 *   local  the page comes from play.py on a computer at home. Phones on the same Wi-Fi talk to that
 *          computer and nothing leaves the house.
 * Delivery is best effort. The TV holds the truth and says which version is current, and a phone
 * repeats a tap until the TV confirms it (see dial() in dial.js and host.js).
 * Every message is handed over with the moment it arrived, which is what keeps the buzzers fair. */
(function (root) {
'use strict';
const Net = root.Net = {kind: null, url: ''};
const query = new URLSearchParams(location.search), atHome = ['localhost', '127.0.0.1'].includes(location.hostname);
const BROKERS = atHome && query.get('brokers') ? query.get('brokers').split(',')      // for the tests
  : ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
Net.random = n => hex(crypto.getRandomValues(new Uint8Array(n)));

/* Call fn every ms, even while this tab is in the background, where browsers slow normal timers right down. */
Net.every = (ms, fn) => {
  try {
    const src = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], {type: 'text/javascript'}));
    const w = new Worker(src); w.onmessage = fn; w.onerror = () => { w.terminate(); setInterval(fn, ms); };
  } catch { setInterval(fn, ms); }
};

/* Work out how this page was opened. Sets Net.kind, and Net.url: the address phones should open. */
Net.detect = async () => {
  const here = location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  if (atHome && (query.has('brokers') || query.has('relay'))) Object.assign(Net, {kind: 'relay', url: here});
  else if (location.protocol === 'http:') {
    try { const r = await fetch(here + 'net/info', {cache: 'no-store'}); Object.assign(Net, {kind: 'local'}, await r.json()); } catch {}
  } else if (location.protocol === 'https:' && root.crypto?.subtle) Object.assign(Net, {kind: 'relay', url: here});
  return Net.kind;
};

/* o: {code, tv, on(message, arrived), state(up)}, where arrived is on the performance.now() clock. The TV hears "up" messages and sends "down" ones; everyone else the reverse. */
Net.open = o => Net.kind === 'local' ? local(o) : relay(o);

function local(o) {
  let ws, closed = false, retryAt = 0, openedAt = 0, wait = 250;
  const open = () => {
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); }
    retryAt = 0; if (closed) return;
    openedAt = Date.now(); ws = new WebSocket(location.origin.replace('http', 'ws') + '/net/' + (o.tv ? 'tv' : 'phone') + '/' + o.code);
    ws.onopen = () => { wait = 250; o.state(true); };
    ws.onmessage = e => { const at = performance.now(); o.on(JSON.parse(e.data), at); };
    ws.onclose = () => { o.state(false); retryAt = Date.now() + wait; wait = Math.min(3000, wait * 2); };
  };
  open();
  return {
    send(m) { const ok = ws.readyState === 1; if (ok) ws.send(JSON.stringify(m)); return Promise.resolve(ok); },
    pulse() { if (retryAt ? Date.now() > retryAt : ws.readyState === 0 && Date.now() - openedAt > 5000) open(); },
    wake(stale) { if (stale || ws.readyState > 1) open(); },      // a phone that slept may hold a line that looks open but is dead
    close() { closed = true; ws.onclose = null; ws.close(); },
  };
}

/* ---------- the relays: a very small MQTT 3.1.1 client (send once, nothing stored) ---------- */
const te = new TextEncoder(), td = new TextDecoder();
const join = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const str = s => { const b = te.encode(s); return join([[b.length >> 8, b.length & 255], b]); };

function mqtt(url, topic, on, state) {
  let ws = null, buf = new Uint8Array(0), up = false, closed = false, wait = 1000, retryAt = 0, openedAt = 0, heardAt = 0, pingAt = 0;
  const send = (type, body) => {
    const len = []; let n = body.length;
    do { const x = n % 128; n = n >> 7; len.push(n ? x | 128 : x); } while (n);
    if (ws?.readyState === 1) ws.send(join([[type], len, body]));
  };
  const packet = (type, body) => {
    if (type === 2) return body[1] ? ws.close() : send(0x82, join([[0, 1], str(topic), [0]]));
    if (type === 9) { up = true; wait = 1000; state(); }
    if (type === 3) { const n = body[0] * 256 + body[1]; if (td.decode(body.slice(2, 2 + n)) === topic) on(body.slice(2 + n), performance.now()); }
  };
  const parse = () => {
    for (;;) {
      let n = 0, k = 1, m = 1, b;
      do { if (k >= buf.length) return; b = buf[k++]; n += (b & 127) * m; m *= 128; } while (b & 128);
      if (buf.length < k + n) return;
      const type = buf[0] >> 4, body = buf.slice(k, k + n); buf = buf.slice(k + n);
      packet(type, body);
    }
  };
  const lost = () => { up = false; state(); if (!closed) { retryAt = Date.now() + wait; wait = Math.min(15000, wait * 1.7); } };
  const hang = () => { if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(); } catch {} ws = null; } };
  const open = () => {
    hang(); retryAt = 0; if (closed) return;
    openedAt = heardAt = pingAt = Date.now(); buf = new Uint8Array(0);
    try { ws = new WebSocket(url, 'mqtt'); } catch { return lost(); }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => send(0x10, join([str('MQTT'), [4, 2, 0, 60], str('buzz' + Net.random(8))]));
    ws.onmessage = e => { heardAt = Date.now(); buf = join([buf, new Uint8Array(e.data)]); parse(); };
    ws.onclose = lost;
  };
  open();
  return {
    get up() { return up; },
    publish: bytes => send(0x30, bytes),
    pulse() {
      const now = Date.now();
      if (retryAt) { if (now > retryAt) open(); }
      else if (!up ? now - openedAt > 10000 : now - heardAt > 35000) { hang(); lost(); }      // silent for too long: dial again
      else if (up && now - pingAt > 15000) { pingAt = now; send(0xC0, []); }
    },
    wake(stale) { if (stale || !ws || ws.readyState > 1) { up = false; state(); wait = 1000; open(); } },
    close() { closed = true; hang(); up = false; },
  };
}

/* Both the relay address and the key come from the game code, stretched so that codes are slow to guess. */
async function secrets(code) {
  const raw = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('the big buzz'), iterations: 200000}, raw, 512));
  return {base: 'thebigbuzz/' + hex(bits.slice(0, 16)) + '/', key: await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt'])};
}
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

function relay(o) {
  const seen = new Set(), made = secrets(o.code);
  let links = [], was = null, closed = false, say, tail = Promise.resolve(), inbox = Promise.resolve();
  const state = () => { const up = links.some(l => l.up); if (up !== was) { was = up; o.state(up); } };
  /* message -> [12 bytes of iv][encrypted: 1 byte flag, 6 bytes id, json or deflated json] */
  async function seal(m, small) {
    let body = te.encode(JSON.stringify(m));
    if (small) body = await through(body, new CompressionStream('deflate-raw'));
    const iv = crypto.getRandomValues(new Uint8Array(12)), id = crypto.getRandomValues(new Uint8Array(6));
    return join([iv, new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, (await made).key, join([[small ? 1 : 0], id, body])))]);
  }
  async function got(bytes, at) {
    try {
      const x = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12)}, (await made).key, bytes.slice(12))), id = hex(x.slice(1, 7));
      if (closed || seen.has(id)) return;      // both relays deliver a copy
      seen.add(id); if (seen.size > 500) seen.delete(seen.values().next().value);
      o.on(JSON.parse(td.decode(x[0] ? await through(x.slice(7), new DecompressionStream('deflate-raw')) : x.slice(7))), at);
    } catch (e) { if (!(e instanceof DOMException) && !(e instanceof TypeError)) console.error(e); }      // not ours, or damaged
  }
  made.then(({base}) => {
    if (closed) return;
    say = str(base + (o.tv ? 'down' : 'up'));
    links = BROKERS.map(b => mqtt(b, base + (o.tv ? 'up' : 'down'), (bytes, at) => { inbox = inbox.then(() => got(bytes, at)); }, state));
  });
  return {
    send(m, small = false) {      // one at a time, so messages leave in the order they were written
      return tail = tail.then(() => seal(m, small && !!root.CompressionStream)).then(bytes => {
        const open = links.filter(l => l.up); open.forEach(l => l.publish(join([say, bytes]))); return open.length > 0;
      }).catch(e => { console.error(e); return false; });
    },
    status: () => links.filter(l => l.up).length + ' of ' + links.length,
    pulse() { links.forEach(l => l.pulse()); },
    wake(stale) { links.forEach(l => l.wake(stale)); },
    close() { closed = true; links.forEach(l => l.close()); },
  };
}
})(window);
