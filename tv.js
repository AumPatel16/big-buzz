"use strict";
const screen_ = $("screen"), flood = $("flood"), lights = $("lights"), podiums = $("podiums");
let room = null, state = null, key = "", timer = null, lastTick = 0, lastCell = null;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const pickOne = (list) => list[Math.floor(Math.random() * list.length)];
const teamOf = (id) => state.teams.find((t) => t.id === id);
const colorOf = (id) => { const t = teamOf(id); return t ? t.color : null; };

// ---------- host voice ----------
const Voice = (() => {
  let on = localStorage.getItem("voice") !== "off", current = null;
  const synth = window.speechSynthesis;
  const wanted = [/premium/i, /enhanced/i, /siri/i, /^samantha/i, /^ava/i, /^daniel/i, /^karen/i, /google us english/i];
  function choose() {
    const voices = synth ? synth.getVoices().filter((v) => /^en/i.test(v.lang)) : [];
    for (const pattern of wanted) {
      const found = voices.find((v) => pattern.test(v.name) && (v.localService || /google/i.test(v.name)));
      if (found) return found;
    }
    return voices[0];
  }
  const ready = () => on && Sound.on && Sound.ready && !!choose();
  // Math symbols, in words. A clue that asks for a symbol's name must not say it.
  const POWERS = { "²": " squared", "³": " cubed", "⁵": " to the fifth", "⁸": " to the eighth", "ⁿ": " to the power of n" };
  const spoken = (text) => text.replace(/The [∫∂] sign/, "The sign on the screen").replace(", Σ,", "")
    .replace(/f⁻¹/g, "f to the minus 1").replace(/[²³⁵⁸ⁿ]/g, (p) => POWERS[p]).replace(/\bsin(?= ?(x\b|squared|\())/g, "sine").replace(/\bcos(?= ?(x\b|squared|\())/g, "cosine").replace(/\btan x/g, "tangent x")
    .replace(/(^| )−(?=[\dx])/g, "$1minus ").replace(/−/g, " minus ").replace(/×/g, " times ").replace(/÷/g, " divided by ").replace(/√/g, "the square root of ").replace(/∫/g, "the integral of ")
    .replace(/\b(\d|e|x)\/([\dxn])\b/g, "$1 over $2").replace(/′/g, " prime").replace(/([a-z])π/g, "$1 pi").replace(/π/g, "pi").replace(/θ/g, " theta").replace(/σ/g, "sigma").replace(/λ/g, "lambda").replace(/\^x/g, " to the x");
  function say(text, done) {
    if (!ready()) return;
    synth.cancel();
    current = new SpeechSynthesisUtterance(spoken(text).replace(/[“”"]/g, ""));
    current.voice = choose();
    current.lang = current.voice.lang;
    current.rate = 1.02;
    if (done) current.onend = done;
    synth.speak(current);
  }
  const report = () => send({ t: "voice", on: ready() });
  if (synth) synth.addEventListener("voiceschanged", report);
  return {
    say, report, ready,
    stop: () => synth && synth.cancel(),
    get on() { return on; },
    set on(value) { on = value; localStorage.setItem("voice", on ? "on" : "off"); if (!on && synth) synth.cancel(); report(); },
  };
})();

// ---------- screens ----------
function lobby(s) {
  const n = s.seats.length, h = 400 / n, cx = 520, cy = 900, ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 1600 900");
  svg.setAttribute("aria-hidden", "true");
  const seats = [];
  s.seats.forEach((color, i) => {
    const r = 840 - h * (i + .5);
    const d = `M${cx - r} ${cy + 500}V${cy}A${r} ${r} 0 0 1 ${cx} ${cy - r}H3200`;
    for (const kind of ["ghost", "lit"]) {
      const path = document.createElementNS(ns, "path");
      for (const [k, v] of Object.entries({ d, pathLength: 1, "stroke-width": h - 5, class: kind, "data-color": color, "data-seat": color })) path.setAttribute(k, v);
      svg.append(path);
    }
    seats.push(el("div", { class: "seat", "data-seat": color, style: { top: (60 + h * i) / 16 + "rem", height: h / 16 + "rem", "--h": h / 16 + "rem" } }));
  });
  return el("section", { class: "lobby" }, svg, seats,
    el("div", { class: "qr" }, el("img", { alt: "QR code to join the game" })),
    el("div", { class: "wall" }), el("div", { class: "welcome" }, el("h1", null, "The Big", el("br"), "Buzz"), el("p", { id: "howto" }), el("p", { id: "ready" })));
}
function updateLobby(s) {
  screen_.querySelector(".qr img").src = joinCode();
  for (const color of s.seats) {
    const team = s.teams.find((t) => t.color === color);
    const lit = screen_.querySelector(`.lit[data-seat="${color}"]`), seat = screen_.querySelector(`.seat[data-seat="${color}"]`);
    if (team && !lit.classList.contains("in")) Sound.play("join", s.seats.indexOf(color));
    lit.classList.toggle("in", !!team);
    seat.classList.toggle("in", !!team);
    seat.classList.toggle("away", !!team && !team.online);
    if (team) {
      const note = !team.online ? "phone asleep" : team.phones > 1 ? team.phones + " phones" : "";
      seat.replaceChildren(el("b", null, team.name), el("span", null, note));
    }
  }
  const wall = screen_.querySelector(".wall");
  $("stage").classList.toggle("choosing", s.choosing);
  if (s.choosing) wall.replaceChildren(el("header", null, el("h1", null, `Pick ${s.columns} categories`), el("p", null, s.picks.length < s.columns ? `Call them out! ${s.picks.length} of ${s.columns} picked` : "All set! The host can press Start.")),
    el("div", null, s.wall.map((name) => el("span", { class: s.picks.includes(name) ? "on" : "" }, name))));
  else wall.replaceChildren();
  $("howto").textContent = "Scan with your phone's camera to join";
  const ready = $("ready"), count = s.teams.length;
  const seatsNote = s.format === "solo" ? "Up to 8 players, everyone for themselves." : "Up to 4 teams. Share a phone or bring a few.";
  ready.replaceChildren(count ? `${count} in. ` : seatsNote + " ", el("br"), Net.kind === "local" ? "On this Wi-Fi, open " : "Or open ", el("em", null, site()), " and enter ", el("em", null, spaced(room.code)),
    ...(count ? [el("br"), "The first phone is the host. When everyone's in, you'll pick categories."] : []));
}

function board(s, intro) {
  const cells = s.board.map((col, i) => el("div", { class: "cat", style: { "--i": i } }, col.name));
  for (let r = 0; r < 5; r++) s.board.forEach((col, c) => {
    const value = col.cells[r];
    cells.push(value
      ? el("button", { class: "cell", style: { "--d": Math.random() }, tabindex: -1, "data-cell": c + "-" + r, onclick: () => send({ t: "pick", c, r }) }, money(value))
      : el("div", { class: "cell used" }));
  });
  return el("section", { class: "board" + (intro ? " intro" : ""), style: { "--n": s.board.length } }, cells);
}

const textSize = (text) => (text.length < 45 ? 6 : text.length < 75 ? 5.2 : text.length < 100 ? 4.6 : 4.2) + "rem";
function clue(s, fresh) {
  const c = s.clue, section = el("section", { class: "clue" + (s.phase === "reveal" ? " done" : ""), style: { "--size": textSize(c.q) } });
  const buzzer = c.buzz && ["answer", "wrong"].includes(s.phase) || (s.phase === "read" && c.dd) || (s.phase === "reveal" && c.right) ? teamOf(c.buzz || c.right) : null;
  section.append(
    el("header", null, el("span", null, c.cat), el("span", { class: "show" }, (c.dd ? "Bet: " : "") + money(c.value))),
    el("div", { class: "question" }, el("div", null, c.q)));
  const footer = el("footer");
  if (s.phase === "reveal") {
    footer.append(c.right ? el("small", null, `${buzzer ? buzzer.name : "Someone"} got it`) : el("small", null, "The answer is"), el("div", { class: "answer" }, c.a));
  } else if (s.phase === "wrong") {
    footer.append(el("div", { class: "show" }, c.said === null ? "Out of time" : `Not \u201c${c.said}\u201d`));
  } else if (s.phase === "answer" && buzzer) {
    footer.append(el("div", { class: "show" }, buzzer.name), el("small", { class: "race" }, raceLine(s)));
  } else if (c.struck.length) {
    footer.append(el("div", { class: "struck" }, c.struck.map((w) => el("span", null, w))));
  }
  section.append(footer);
  if (fresh && lastCell && !reduced) {
    section.classList.add("open-up");
    for (const [k, v] of Object.entries(lastCell)) section.style.setProperty(k, v);
  }
  return section;
}

// Shows how close it was, so nobody has to wonder who was first.
function raceLine(s) {
  if (s.clue.dd) return `Playing for ${money(s.clue.value)}`;
  if (!s.race.length) return "";
  const secs = (ms) => (ms / 1000).toFixed(2) + "s", [first, second] = s.race;
  if (!second) return `Buzzed in ${secs(first.ms)}`;
  const gap = second.ms - first.ms, name = (teamOf(second.team) || {}).name;
  return gap ? `Buzzed in ${secs(first.ms)}, just ${(gap / 1000).toFixed(gap < 10 ? 3 : 2)}s ahead of ${name}` : `Dead heat with ${name}! It goes to the team with fewer points`;
}

function bet(s) {
  const team = teamOf(s.clue.buzz);
  return el("section", { class: "bet" }, el("p", null, `${s.clue.cat}, ${money(s.clue.value)}`), el("h1", null, "Double Down"),
    el("p", null, `${team ? team.name : "The team"} found it. These are the toughest clues in the game, and nobody else can buzz. How much will they bet?`));
}

function finalScreen(s) {
  const f = s.final;
  if (s.phase === "fwager") {
    return el("section", { class: "bet" }, el("p", null, "Final round. The category is"), el("h1", null, f.cat),
      el("p", null, "Everyone plays. Bet on your phone now, before you see the clue."));
  }
  const section = el("section", { class: "clue", style: { "--size": textSize(f.q) } });
  section.append(el("header", null, el("span", null, f.cat), el("span", { class: "show" }, "Final")),
    el("div", { class: "question" }, el("div", null, f.q)), el("footer"));
  return section;
}

function results(s) {
  const f = s.final, n = Math.max(s.teams.length, f.results.length);
  const rows = f.results.map((r, i) => el("div", { class: "row" + (i === f.results.length - 1 ? " new" : ""), "data-color": colorOf(r.team) },
    el("b", null, r.name), el("span", null, r.said === null ? "No answer" : r.said),
    el("span", { class: "show late" }, signed(r.gain)), el("span", { class: "show later" }, money(r.score))));
  return el("section", { class: "results" }, el("p", null, f.q),
    f.a ? el("div", { class: "answer" }, f.a) : el("div", { class: "hold" }, "Who got it?"),
    el("div", { class: "rows" + (n > 4 ? " many" : ""), style: { "--n": n } }, rows));
}

function over(s) {
  const ranked = [...s.teams].sort((a, b) => b.score - a.score), top = ranked.filter((t) => t.score === ranked[0].score);
  const names = top.map((t) => t.name).join(" & ");
  const title = top.length > 1 ? "It's a tie: " + names : names + (s.teams.length > 1 ? " wins!" : "");
  const section = el("section", { class: "over", "data-color": ranked[0].color },
    el("div", { class: "crown", style: { "--size": (title.length < 14 ? 11 : title.length < 22 ? 8 : 5.6) + "rem" } }, el("h1", null, title), el("p", null, money(ranked[0].score))),
    el("div", { class: "columns" },
      el("ol", { class: ranked.length > 4 ? "many" : "" }, ranked.map((t) => el("li", { "data-color": t.color }, el("i"), el("b", null, t.name), money(t.score)))),
      el("ul", { class: "awards" }, s.awards.map((a) => el("li", { "data-color": colorOf(a.team) }, el("i"), el("div", null, el("b", null, a.title), el("span", null, `${(teamOf(a.team) || {}).name}, ${a.detail}`)))))));
  setTimeout(() => section.classList.add("filled"), 900); // never leave the winner unreadable
  return section;
}

// ---------- podiums ----------
const shownScores = new Map();
function renderPodiums(s) {
  const hide = s.phase === "lobby" || s.phase === "over";
  podiums.hidden = hide;
  if (hide) { podiums.replaceChildren(); shownScores.clear(); return; }
  podiums.className = s.teams.length > 5 ? "podiums-8" : "";
  const c = s.clue, f = s.final;
  for (const old of [...podiums.children]) if (!s.teams.some((t) => t.id === +old.dataset.id)) old.remove();
  for (const t of s.teams) {
    let node = podiums.querySelector(`[data-id="${t.id}"]`);
    if (!node) podiums.append(node = el("div", { class: "podium", "data-id": t.id }, el("b"), el("span", { class: "score" })));
    node.dataset.color = t.color;
    node.querySelector("b").textContent = t.name;
    const active = c && ["dd", "answer", "wrong"].includes(s.phase) && c.buzz === t.id;
    const picking = s.phase === "board" && s.control === t.id;
    node.classList.toggle("up", !!active || picking);
    node.classList.toggle("out", !!c && c.out.includes(t.id) && ["open", "answer"].includes(s.phase) && !active);
    let tag = picking ? (s.openPick ? "Anyone can pick" : "Your pick") : !t.online ? "Phone asleep" : null;
    if (f && ["fwager", "fanswer"].includes(s.phase)) tag = f.locked.includes(t.id) ? "Locked in" : tag;
    let badge = node.querySelector("em");
    if (tag && !badge) node.append(badge = el("em"));
    if (badge) tag ? badge.textContent = tag : badge.remove();
    const before = shownScores.get(t.id);
    if (before === undefined) node.querySelector(".score").textContent = money(t.score);
    else if (before !== t.score) countTo(node, before, t.score, s.phase === "freveal" ? 2300 : 0);
    shownScores.set(t.id, t.score);
  }
}
function countTo(node, from, to, delay) {
  const score = node.querySelector(".score"), run = node.run = {};
  setTimeout(() => {
    if (node.run !== run) return;
    const delta = el("span", { class: "delta" }, signed(to - from)), begin = performance.now();
    node.append(delta);
    setTimeout(() => delta.remove(), 2000);
    const step = (now) => {
      if (node.run !== run) return;
      const p = Math.min(1, (now - begin) / 700);
      score.textContent = money(Math.round((from + (to - from) * p) / (p < 1 ? 10 : 1)) * (p < 1 ? 10 : 1));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    setTimeout(() => { if (node.run === run) score.textContent = money(to); }, 900); // in case the tab is in the background
  }, delay);
}

// ---------- flood of team color ----------
function setFlood(teamId) {
  const team = teamId && teamOf(teamId);
  document.body.classList.toggle("flooded", !!team);
  flood.classList.toggle("on", !!team);
  if (!team) return;
  flood.dataset.color = team.color;
  const podium = podiums.querySelector(`[data-id="${teamId}"]`), box = flood.getBoundingClientRect();
  if (podium && !podiums.hidden) {
    const p = podium.getBoundingClientRect();
    flood.style.setProperty("--x", p.left + p.width / 2 - box.left + "px");
    flood.style.setProperty("--y", p.top - box.top + "px");
  }
}

// ---------- timer lights ----------
lights.append(...Array.from({ length: 15 }, () => el("i")));
setInterval(() => {
  const on = timer && state && ["open", "answer", "dd", "fwager", "fanswer"].includes(state.phase);
  lights.hidden = !on;
  if (!on) return;
  const left = state.paused ? timer.left : Math.max(0, timer.end - performance.now()), lit = Math.ceil(left / timer.total * 8);
  [...lights.children].forEach((node, i) => node.classList.toggle("lit", Math.abs(i - 7) < lit));
  const second = Math.ceil(left / 1000);
  if (second !== lastTick && second > 0 && second <= 3 && !state.paused) Sound.play("tick");
  lastTick = second;
}, 80);

// ---------- confetti ----------
let party = 0;
function confetti(colors) {
  const canvas = $("confetti"), ctx = canvas.getContext("2d"), mine = ++party;
  if (reduced) return;
  canvas.hidden = false;
  const w = canvas.width = canvas.clientWidth, h = canvas.height = canvas.clientHeight, u = w / 100;
  const bits = Array.from({ length: 170 }, () => ({ x: Math.random() * w, y: -Math.random() * h * 1.4, v: (12 + Math.random() * 14) * u, r: Math.random() * 7,
    s: (1 + Math.random() * 1.2) * u, c: pickOne(colors), w: 1 + Math.random() * 3 }));
  const begin = performance.now();
  let last = begin;
  (function frame(now) {
    if (mine !== party) return;
    const dt = Math.min(.05, (now - last) / 1000 || 0), age = (now - begin) / 1000 || 0;
    last = now || last;
    ctx.clearRect(0, 0, w, h);
    for (const b of bits) {
      b.y += b.v * dt; b.x += Math.sin(age * b.w + b.r) * u * .25;
      if (b.y > h && age < 9) b.y = -b.s * 2;
      ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r + age * b.w); ctx.scale(1, Math.cos(age * b.w * 2));
      ctx.fillStyle = b.c; ctx.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); ctx.restore();
    }
    if (age < 14) requestAnimationFrame(frame); else canvas.hidden = true;
  })(begin);
}
function endParty() { party++; $("confetti").hidden = true; }

// ---------- putting it together ----------
function render(s) {
  const previous = state, moved = !previous || previous.seq !== s.seq;
  state = s;
  if (!s.racing) timer = s.left === null ? null : { end: performance.now() + s.left, left: s.left, total: s.total || 1 };
  $("stage").dataset.phase = s.phase;
  if (s.phase !== "lobby") $("stage").classList.remove("choosing");
  renderPodiums(s);
  const nextKey = [s.phase, s.seq, s.phase === "lobby" ? s.seats.length : "", s.final ? JSON.stringify(s.final.results) : "",
    s.phase === "over" ? JSON.stringify(s.teams) : ""].join("|");
  if (nextKey !== key) {
    const sameBoard = s.phase === "board" && previous && previous.phase === "intro" && screen_.querySelector(".board");
    key = nextKey;
    if (!sameBoard) {
      const fresh = moved && previous && previous.phase === "board";
      if (fresh && s.clue) rememberCell(s.clue);
      screen_.replaceChildren(
        s.phase === "lobby" ? lobby(s) : s.phase === "intro" || s.phase === "board" ? board(s, s.phase === "intro") : s.phase === "dd" ? bet(s)
        : s.phase === "over" ? over(s) : s.phase === "freveal" ? results(s) : s.final ? finalScreen(s) : clue(s, fresh));
    }
  }
  if (s.phase === "lobby") updateLobby(s);
  const c = s.clue;
  setFlood(s.phase === "over" ? [...s.teams].sort((a, b) => b.score - a.score)[0].id
    : c && (["dd", "answer"].includes(s.phase) || (s.phase === "read" && c.dd)) ? c.buzz : s.phase === "reveal" && c.right ? c.right : null);
  $("field").classList.toggle("on", ["open", "answer", "wrong", "reveal", "fread", "fanswer"].includes(s.phase) || !!(c && c.dd && s.phase === "read"));
  $("paused").hidden = !s.paused || s.code;
  $("code").hidden = !s.code;
  if (s.code) {
    $("code").querySelector("img").src = joinCode();
    $("code").querySelector("p + p").replaceChildren("Or open ", el("b", null, site()), " and enter ", el("b", null, spaced(room.code)));
  }
  document.querySelector("[data-do=code] span").textContent = s.code ? "Hide QR code" : "Show QR code";
  for (const b of document.querySelectorAll("[data-game]")) b.hidden = ["lobby", "over"].includes(s.phase);
  if (moved && previous) announce(s, previous);
  if (previous && s.final && ["fwager", "fanswer"].includes(s.phase) && previous.seq === s.seq && previous.final.locked.length < s.final.locked.length) Sound.play("lock");
  if (previous && previous.paused !== s.paused && s.paused) { Voice.stop(); Sound.stopMusic(); }
  if (previous && previous.paused && !s.paused && s.phase === "fanswer") Sound.startMusic();
}
function rememberCell(c) {
  const cell = screen_.querySelector(`[data-cell="${c.c}-${c.r}"]`);
  if (!cell) { lastCell = null; return; }
  const box = $("stage").getBoundingClientRect(), r = cell.getBoundingClientRect(), px = (n) => Math.max(0, n) + "px";
  const bottom = box.bottom - box.height * 10 / 56.25;
  lastCell = { "--t": px(r.top - box.top), "--l": px(r.left - box.left), "--r": px(box.right - r.right), "--b": px(bottom - r.bottom) };
}

function readAloud(s, text) {
  Voice.say(text, () => send({ t: "read", seq: s.seq }));
}
function announce(s, previous) {
  const c = s.clue, f = s.final;
  if (previous.phase === "fanswer") Sound.stopMusic();
  if (previous.phase === "over") endParty();
  switch (s.phase) {
    case "lobby": Voice.stop(); break;
    case "intro":
      Voice.say("Welcome to the Big Buzz! Here are your categories.");
      for (let i = 0; i < s.board.length; i++) setTimeout(() => { if (state.seq === s.seq) Sound.play("category", i); }, 850 + i * 750);
      break;
    case "read": if (!c.dd) Sound.play("pick"); setTimeout(() => { if (state.seq === s.seq) readAloud(s, c.q); }, 450); break;
    case "dd": Sound.play("bet"); setTimeout(() => { if (state.seq === s.seq) Voice.say("Double down! How much will you bet?"); }, 700); break;
    case "open": Sound.play("open"); break;
    case "answer": if (!c.dd) { Voice.stop(); Sound.play("buzz", colorOf(c.buzz)); setTimeout(() => { if (state.seq === s.seq) Voice.say((teamOf(c.buzz) || {}).name || ""); }, 380); } break;
    case "wrong": Sound.play("wrong"); setTimeout(() => { if (state.seq === s.seq) Voice.say(c.said === null ? "Time's up." : pickOne(["No, sorry.", "Not quite.", "Nope.", "That's not it."])); }, 550); break;
    case "reveal":
      Sound.play(c.right ? "right" : "missed");
      setTimeout(() => { if (state.seq === s.seq) Voice.say(c.right ? pickOne(["Yes! ", "Correct! ", "That's it! ", "You got it! "]) + c.a : "The answer is " + c.a); }, 500);
      break;
    case "fwager": Sound.play("bet"); setTimeout(() => { if (state.seq === s.seq) Voice.say(`It's the final round. The category is ${f.cat}. Place your bets.`); }, 800); break;
    case "fread": setTimeout(() => { if (state.seq === s.seq) readAloud(s, f.q); }, 300); break;
    case "fanswer": Sound.startMusic(); break;
    case "freveal": {
      const r = f.results[f.results.length - 1];
      setTimeout(() => { if (state.seq === s.seq) Sound.play(r.right ? "right" : "wrong"); }, 1500);
      break;
    }
    case "over": {
      const best = Math.max(...s.teams.map((t) => t.score)), top = s.teams.filter((t) => t.score === best);
      Sound.play("win");
      const css = getComputedStyle(document.documentElement);
      confetti([0, 1, 2, 3, 4, 5, 6, 7].map((i) => css.getPropertyValue("--c" + i).trim()));
      setTimeout(() => { if (state.seq === s.seq) Voice.say(top.length > 1 ? "It's a tie!" : `${top[0].name} wins! Thanks for playing.`); }, 1500);
    }
  }
}

// ---------- controls ----------
const send = (m) => { if (room) room.act(m); };
const site = () => Net.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
let joinImage = null;
const joinCode = () => joinImage = joinImage || QR.image(Net.url + "play.html#" + room.code);

async function unlock() {
  await Sound.unlock();
  $("unlock").hidden = true;
  Voice.report();
  label();
}
function label() {
  document.querySelector("[data-do=sound] span").textContent = !Sound.ready ? "Turn on sound" : Sound.on ? "Sound on" : "Sound off";
  document.querySelector("[data-do=voice] span").textContent = "Host voice " + (Voice.on ? "on" : "off");
}
const actions = {
  full: () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}),
  sound: () => { Sound.on = !Sound.on; if (!Sound.on) Voice.stop(); Voice.report(); },
  voice: () => { Voice.on = !Voice.on; },
  pause: () => send({ t: "host", cmd: "pause" }),
  skip: () => send({ t: "host", cmd: "skip" }),
  code: () => send({ t: "host", cmd: "code" }),
};
function act(name) {
  const silent = !Sound.ready;
  unlock();
  if (name !== "sound" || !silent) actions[name](); // the first press of Sound just switches it on
  label();
}
label();
$("unlock").onclick = () => { unlock(); if (!document.fullscreenElement) actions.full(); };
$("controls").onclick = (e) => { const b = e.target.closest("[data-do]"); if (b) { act(b.dataset.do); b.blur(); } };
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const name = { f: "full", m: "sound", v: "voice", p: "pause", n: "skip", q: "code" }[e.key.toLowerCase()];
  if (name) act(name);
  else if (e.key === "Enter" && state && state.phase === "lobby" && document.activeElement === document.body) { unlock(); send({ t: "host", cmd: "start" }); }
});
document.addEventListener("click", (e) => { if (!e.target.closest("button")) unlock(); });
// Keep the computer awake while the game is on the TV.
let awake = null;
async function stayAwake() {
  if (awake || !navigator.wakeLock || document.visibilityState !== "visible") return;
  try { awake = await navigator.wakeLock.request("screen"); awake.onrelease = () => { awake = null; }; } catch (e) { awake = null; }
}
document.addEventListener("visibilitychange", stayAwake);
document.addEventListener("click", stayAwake);

let still;
document.addEventListener("mousemove", () => {
  document.body.classList.add("mouse");
  clearTimeout(still);
  still = setTimeout(() => document.body.classList.remove("mouse"), 2500);
});

// ---------- start ----------
const trouble = (big, small, button) => { $("trouble").hidden = false; $("trouble").replaceChildren(el("h1", null, big), el("p", null, small), button && el("button", { onclick: () => location.reload() }, button)); };
let lostTimer;
(async () => {
  const packed = (/[#&]played=([a-f0-9]+)/.exec(location.hash) || [])[1] || "";
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  if (!await Net.detect()) return trouble("Almost there", "Open the game from its web address, or start it with Play at Home.");
  let text;
  try { const r = await fetch("questions.txt?v=" + BUILD); if (!r.ok) throw 0; text = await r.text(); } catch (e) { return trouble("The questions didn't load", "Check the internet connection.", "Try again"); }
  try {
    room = await Host.open(text, {
      onState: (s) => render(s),
      onLink: (up) => { clearTimeout(lostTimer); if (up) $("lost").hidden = true; else lostTimer = setTimeout(() => { $("lost").hidden = false; }, 2500); },
      onTaken: () => { room = null; Voice.stop(); Sound.stopMusic(); trouble("Open in another window", "The game moved to the window you opened last.", "Play it here instead"); },
    }, packed || Net.played || "");
  } catch (e) { console.error(e); return trouble("Something is wrong with questions.txt", e.message); }
  room.changed();
  Voice.report();
  stayAwake();
})();
