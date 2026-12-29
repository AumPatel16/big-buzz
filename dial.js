"use strict";
/* The phone's side of the connection. Keeps trying through sleep, Wi-Fi drops and a reloaded TV page.
 *
 *   const send = dial(code, {onState, onBuzz, onError, onStatus})
 *   send({t: ...})        asks the TV to do something, repeated until the TV confirms it
 *   send.buzz(turn, ms)   a buzz. Fast and never queued. The buzzer itself repeats it until it's answered
 *   send.local(time)      a moment on the TV's clock, on this phone's clock. Null until the clocks are matched */
function dial(code, o) {
  let device = store.get("device");
  const seat = new URLSearchParams(location.search).get("seat"); // for trying several phones in one browser
  if (seat) device = store.get("device" + seat);
  if (!/^[a-f0-9]{24}$/.test(device || "")) { device = Net.random(12); store.set("device" + (seat || ""), device); }
  const tag = device.slice(0, 8), waiting = new Map();
  let v = 0, heard = 0, samples = [], n = 0, status = null, hiAt = 0, strikes = 0;

  const link = Net.open({ code, tv: false, on: got, state: (up) => { if (up) setTimeout(burst); } });
  const says = (ok) => { if (status !== ok) { status = ok; o.onStatus(ok); } };

  // ---- matching clocks. Each hello is stamped when it leaves, when it reaches the TV, when the reply leaves and when it lands.
  const best = () => [...samples].sort((a, b) => a.trip - b.trip).slice(0, Math.max(1, samples.length >> 2));
  const middle = (key) => best().reduce((sum, x) => sum + x[key], 0) / Math.max(1, best().length);
  function hello() {
    hiAt = performance.now();
    link.send({ k: "hi", d: device, v, c: hiAt, trip: samples.length ? Math.round(middle("trip")) : undefined, z: window.DecompressionStream ? undefined : 0 });
  }
  function burst() { for (let i = 0; i < 6; i++) setTimeout(hello, i * 120); }
  function matched(c, t1, t2, now) {
    const trip = now - c - (t2 - t1);
    if (!(trip >= 0 && trip < 3000)) return;
    samples.push({ at: now, trip, offset: (t1 - c + t2 - now) / 2 });
    samples = samples.filter((x) => now - x.at < 90000).slice(-40);
  }

  function got(m, at) {
    heard = performance.now(); strikes = 0; says(true);
    if (m.k === "sy") { for (const [who, c, t1] of m.r) if (who === tag) matched(c, t1, m.t, at); }
    else if (m.k === "st" && m.v > v) {
      // The TV has a newer version of the game than this page. Once per version, so a slow cache can't cause a loop.
      if (m.b !== BUILD && sessionStorage.getItem("bigbuzz.build") !== m.b) { sessionStorage.setItem("bigbuzz.build", m.b); location.reload(); return; }
      v = m.v; o.onState({ ...m.s, me: m.mes[tag] || null });
    } else if (m.k === "beat" && m.v > v) hello();
    else if (m.k === "bz" && m.d === tag) o.onBuzz(m);
    else if (m.k === "re" && m.d === tag && waiting.has(m.n)) { waiting.delete(m.n); if (m.err) o.onError(m.err); }
  }

  setInterval(() => {
    const now = performance.now();
    link.pulse();
    waiting.forEach((w, key) => {
      if (now > w.until) { waiting.delete(key); o.onError("The TV didn't hear that. Try again."); }
      else if (now - w.sent > 700) { w.sent = now; link.send(w.m); }
    });
    if (document.visibilityState !== "visible") return;
    if (now - hiAt > (samples.length < 6 ? 400 : 2000)) hello();
    if (heard && now - heard > 5000) says(false);
    if (now - (heard || 0) > 9000 * (strikes + 1)) { strikes++; link.wake(true); } // the line looks open but nothing arrives
  }, 100);

  const wake = () => {
    if (document.visibilityState !== "visible") return;
    samples = []; // some phones stop their clock while asleep, so match it again
    link.wake(performance.now() - heard > 4000);
    burst();
  };
  document.addEventListener("visibilitychange", wake);
  addEventListener("pageshow", (e) => { if (e.persisted) wake(); });
  addEventListener("online", wake);
  addEventListener("pagehide", () => link.send({ k: "bye", d: device }));

  const send = (m) => {
    n = Math.max(n + 1, Date.now());
    const packet = { k: "do", d: device, n, m }, now = performance.now();
    waiting.set(n, { m: packet, sent: now, until: now + 9000 });
    link.send(packet);
    return true;
  };
  send.buzz = (turn, ms) => link.send({ k: "buzz", d: device, turn, ms });
  send.local = (time) => (samples.length < 3 || time === null ? null : time - middle("offset"));
  send.trip = () => (samples.length ? middle("trip") : null);
  return send;
}
