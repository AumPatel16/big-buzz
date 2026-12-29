"use strict";
const main = $("main"), sheet = $("sheet");
let state = null, key = "", end = null, guardEnd = 0, online = false, confirming = "", draft = null;

let send = () => false; // replaced once the game code is known, see the end of this file
const now_ = (m) => ({ ...m, seq: state.seq }); // only counts if the game is still at this moment when it arrives
const host = (cmd, extra) => send({ t: "host", cmd, ...extra });
const buzzMotor = (ms) => { if (navigator.vibrate) navigator.vibrate(ms); };

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3200);
}

// ---------- keep the screen on ----------
// The normal wake lock needs https, which the home version can't have, so there a tiny silent video does the job.
let awake = false;
async function stayAwake() {
  if (awake || !state || !state.me) return;
  awake = true;
  try {
    if (navigator.wakeLock) { (await navigator.wakeLock.request("screen")).addEventListener("release", () => { awake = false; }); return; }
  } catch (e) { /* fall through to the video */ }
  const video = $("awake");
  video.ontimeupdate = () => { if (video.currentTime > 3) video.currentTime = .2 + Math.random() * .3; };
  video.onpause = video.onended = () => { awake = false; };
  video.play().catch(() => { awake = false; });
}
document.addEventListener("click", stayAwake);

// ---------- pieces ----------
const btn = (text, onclick, cls = "", more = {}) => el("button", { type: "button", class: "btn " + cls, onclick, ...more }, text);
const page = (cls, ...kids) => el("div", { class: "page " + cls }, ...kids);
const mine = () => state.teams.find((t) => t.id === state.me.team);
const teamName = (id) => (state.teams.find((t) => t.id === id) || { name: "A team" }).name;
const timeBar = () => el("div", { class: "time" }, el("i"));
const message = (big, small, ...more) => page("middle", el("h1", null, big), small && el("p", null, small), ...more);
const scores = () => el("ul", { class: "scores" }, [...state.teams].sort((a, b) => b.score - a.score)
  .map((t) => el("li", { "data-color": t.color }, el("i"), el("b", null, t.name), money(t.score))));

// ---------- screens ----------
function joinScreen(s) {
  const solo = s.format === "solo", playing = s.phase !== "lobby",
    open = s.teams.filter((t) => solo ? playing && !t.online : t.online < s.limit), spots = s.seats.length - s.teams.length;
  const join = (e) => {
    e.preventDefault();
    const input = $("name");
    if (!input.value.trim()) { toast(solo ? "Type your name first." : "Type a team name first."); input.focus(); return; }
    send({ t: "join", name: input.value });
    input.blur();
  };
  const teams = open.map((t) => btn([el("span", null, (solo ? "I'm " : "Join ") + t.name), el("small", null, !t.online ? "disconnected" : t.online === 1 ? "1 phone in" : t.online + " phones in")],
    () => send({ t: "join", team: t.id }), "team", { "data-color": t.color }));
  return page("", el("div", { class: "stripes", "aria-hidden": "true" }, s.seats.map((c) => el("i", { "data-color": c }))),
    el("h1", { style: { "margin-top": "14px" } }, "The Big Buzz"),
    teams.length > 0 && el("h2", null, solo ? "Coming back?" : "Is your team already here?"), teams,
    spots > 0 ? el("form", { onsubmit: join, style: { "margin-top": teams.length ? "12px" : "4px" } },
      el("label", { for: "name" }, solo ? (teams.length ? "Or join as someone new" : "Your name") : teams.length ? "Or start a new team" : "Name your team"),
      el("input", { id: "name", type: "text", maxlength: 18, autocomplete: "off", autocapitalize: "words", enterkeyhint: "go", placeholder: solo ? "Name" : "Team name" }),
      el("button", { class: "btn big next", "data-color": s.seats.find((c) => !s.teams.some((t) => t.color === c)) }, solo ? "Join the game" : "Start this team"),
      !solo && el("p", { class: "soft" }, "Use one phone for the whole team, or have teammates scan the same code and join you here."))
      : !teams.length && el("p", null, "Every spot is taken. You can still watch on the TV."));
}

function lobbyScreen(s) {
  const me = mine(), solo = s.format === "solo";
  const rename = () => { const name = prompt(solo ? "Your name" : "Team name", me.name); if (name) send({ t: "rename", name }); };
  return page("", el("p", null, "You're in! Look for your color on the TV."), el("h1", null, me.name),
    !solo && el("p", null, me.phones > 1 ? me.phones + " phones on this team." : "Teammates can scan the same code to add their phone, or share this one."),
    s.me.host ? setup(s) : el("p", { style: { "font-weight": 700 } }, s.choosing ? "Time to pick categories! They're all on the TV. Call out the ones you want." : "The host will start the game when everyone's in."),
    el("div", { class: "two" }, btn("Change name", rename, "line"), btn("Leave", () => send({ t: "leave" }), "line")));
}
function segment(label, name, current, choices) {
  return el("div", null, el("h2", null, label), el("div", { class: "seg", role: "group", "aria-label": label }, choices.map(([value, text, note, off]) =>
    el("button", { type: "button", "aria-pressed": String(value === current), onclick: () => off ? toast(off) : host("set", { key: name, value }) }, text, el("small", null, note)))));
}
function setup(s) {
  const crowded = s.teams.length > 4 ? "Too many teams for that. 4 is the limit." : null;
  const shared = s.teams.some((t) => t.phones > 1) ? "Some teams have more than one phone, so solo won't fit." : null;
  return el("div", { class: "setup" },
    el("h2", { style: { "font-size": "19px" } }, "You're the host"),
    segment("Who's playing", "format", s.format, [["teams", "Teams", "up to 4", crowded], ["solo", "Solo", "up to 8 players", shared]]),
    segment("End with a final bet?", "final", s.me.final, [[true, "Yes", "one last clue"], [false, "No", "end after the board"]]),
    btn("Pick categories", () => host("start"), "big"),
    el("p", { class: "soft" }, `When everyone's in, choose ${s.columns} categories together. Then you can start.`),
    s.teams.length > 1 && el("button", { type: "button", class: "link", onclick: openSheet }, "Remove a team"));
}
function categoryScreen(s) {
  const limit = s.columns, picks = s.picks, left = limit - picks.length;
  const toggle = (name) => {
    if (!picks.includes(name) && !left) { toast(`That's all ${limit}. Tap one to drop it first.`); return; }
    host("set", { key: "picks", value: picks.includes(name) ? picks.filter((p) => p !== name) : [...picks, name] });
  };
  return page("", el("button", { type: "button", class: "link back", onclick: () => host("set", { key: "choosing", value: false }) }, "Back"),
    el("h1", null, `Pick ${limit} categories`), el("p", null, "The list is on the TV too, so everyone can call theirs out."),
    el("div", { class: "chips" }, (s.wall || []).map((name) => el("button", { type: "button", "aria-pressed": String(picks.includes(name)), onclick: () => toggle(name) }, name))),
    el("div", { class: "two pickbar" },
      left ? btn(picks.length ? "Fill the rest" : "Surprise us", () => host("fill"), "dark") : btn("Clear", () => host("set", { key: "picks", value: [] }), "dark"),
      btn(left ? `Pick ${left} more` : "Start game", () => host("start"), "", { disabled: left > 0 })));
}

function pickScreen(s) {
  return page("", el("h1", { style: { "font-size": "27px" } }, s.control === s.me.team ? "Your pick" : "Anyone can pick"),
    el("div", { class: "picker" }, s.board.map((col, c) => el("section", null, el("h3", null, col.name),
      el("div", null, col.cells.map((v, r) => el("button", { type: "button", disabled: !v, "aria-label": v ? `${col.name} for ${v}` : "used", onclick: () => send(now_({ t: "pick", c, r })) }, v ? "$" + v : "")))))));
}

// ---------- the buzzer ----------
// Everyone's button lights at the same agreed moment, and each phone times its own player from then.
// The game compares those times, so a slow connection never costs you the clue.
// Every tap gets an answer: the phone keeps offering a buzz until the game says it heard it.
const FALSE_START = 100, EARLY = 1000, EARLY_MORE = 500, EARLY_MAX = 3000;
let buzzer = null;
function buzzScreen(s) {
  const button = el("button", { id: "buzz", type: "button" });
  const steal = s.phase !== "wrong" ? "" : (s.clue.said === null ? "They ran out of time. " : `Not \u201c${s.clue.said}\u201d. `) + "Get ready to steal!";
  const wrap = el("div", { class: "buzzer wait" }, el("p", null, el("span", null, steal && el("em", null, steal), s.clue.q)), button);
  if (!buzzer || buzzer.turn !== s.turn) buzzer = { turn: s.turn, lit: null, since: null, lock: 0, tap: null, tapped: 0, tried: 0, heard: false, flash: 0 };
  Object.assign(buzzer, { button, wrap, painted: false });
  button.addEventListener("pointerdown", pressBuzz);
  button.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) pressBuzz(e); });
  paintBuzzer();
  return wrap;
}
const buzzerLive = () => !!buzzer && buzzer.turn === state.turn && buzzer.lit !== null && performance.now() - buzzer.lit >= buzzer.lock;
function pressBuzz(e) {
  e.preventDefault();
  const b = buzzer, now = performance.now();
  if (!b || b.tap !== null || state.paused || (!online && b.lit === null)) return;
  const at = e.timeStamp > now - 1000 && e.timeStamp <= now ? e.timeStamp : now, ms = b.lit === null ? -1 : at - b.lit;
  if (ms < FALSE_START) {
    b.lock = b.lock ? Math.min(EARLY_MAX, b.lock + EARLY_MORE) : EARLY;
    b.flash = now + 350;
    buzzMotor([30, 40, 30]);
    send.buzz(b.turn, null);
  } else if (ms >= b.lock) {
    Object.assign(b, { tap: Math.round(ms), tapped: now, heard: false });
    buzzMotor(40);
    offerBuzz();
  } else b.flash = now + 150;
  paintBuzzer();
}
function offerBuzz() {
  buzzer.tried = performance.now();
  send.buzz(buzzer.turn, buzzer.tap);
}
function buzzHeard(m) {
  const b = buzzer;
  if (!b || m.turn !== b.turn) return;
  if (m.ok) b.heard = true;
  else {
    b.lock = Math.max(b.lock, m.lock);
    if (m.ms !== null && m.ms === b.tap) b.tap = null; // turned down (a teammate tapped too soon), so let them try again
  }
}
function paintBuzzer() {
  const b = buzzer;
  if (!b || !b.button.isConnected && b.painted) return;
  const now = performance.now(), locked = b.lit === null ? 0 : b.lock - (now - b.lit), buzzed = b.tap !== null;
  const live = b.lit !== null && locked <= 0 && (online || buzzed);
  const text = buzzed ? (b.heard || now - b.tapped < 700 ? "Buzzed!" : "Sending\u2026") : !online ? "Reconnecting\u2026" : live ? "BUZZ"
    : b.lit !== null ? `Locked ${(Math.ceil(locked / 100) / 10).toFixed(1)}` : b.lock ? `Too soon! ${b.lock / 1000}s penalty` : "Wait for it\u2026";
  const look = "buzzer " + (live ? "live" : "wait") + (buzzed ? " sent" : "") + (b.lit === null && b.lock ? " early" : "") + (b.flash > now ? " flash" : "");
  if (b.button.textContent !== text) b.button.textContent = text;
  if (b.wrap.className !== look) b.wrap.className = look;
  document.body.classList.toggle("team", live);
  document.body.classList.toggle("dark", !live);
  b.painted = true;
}
// Runs every frame, so the button lights within one screen refresh of the agreed moment.
(function frame() {
  requestAnimationFrame(frame);
  const b = buzzer, s = state;
  if (!b || !s || !s.me || s.me.act !== "buzz" || s.turn !== b.turn || !b.button.isConnected || s.paused) return;
  const now = performance.now(), due = send.local(s.opens);
  // The opening was called off or moved, by a pause for example. Go dark and wait for the new one.
  if (b.lit !== null && s.phase !== "open" && (s.opens === null || (due !== null && due > now + 50))) Object.assign(b, { lit: null, tap: null, heard: false });
  if (b.lit === null && s.opens !== null) {
    if (b.since === null && s.phase === "open") b.since = now;
    if (due !== null ? now >= due - 4 : b.since !== null && now - b.since > 700) {
      // If this phone was cut off and is catching up, don't hand it a head start on people already thinking.
      b.lit = due === null ? now : Math.min(now, due + 400);
      buzzMotor(60);
    }
  }
  b.lock = Math.max(b.lock, s.locks[s.me.team] || 0); // a teammate's early tap counts for both phones
  if (b.tap !== null && !b.heard && now - b.tried > 250) offerBuzz();
  paintBuzzer();
})();

function answerBox(label, onsend) {
  const seq = state.seq, submit = (e) => {
    e.preventDefault();
    const text = $("typed").value.trim();
    if (!text) { $("typed").focus(); return; }
    // Sending stays locked for a moment after a buzz. Anything sent sooner just waits its turn.
    (function go() { if (performance.now() < guardEnd + 40) setTimeout(go, 60); else if (state.seq === seq) onsend(text); })();
  };
  return el("form", { class: "typing", onsubmit: submit }, el("label", { for: "typed" }, "Type your answer"),
    el("input", { id: "typed", type: "text", maxlength: 60, autocomplete: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "send", placeholder: "Close spelling counts" }),
    el("button", { class: "btn big dark guarded" }, label));
}
function paintGuard() {
  const on = performance.now() < guardEnd, node = main.querySelector(".typing button");
  if (node) { node.classList.toggle("guarded", on); node.inert = on; }
}

function answerScreen(s) {
  if (s.me.act === "help") return message("Your teammate buzzed", "Tell them the answer! They're typing it in.", el("p", { class: "ask" }, s.clue.q));
  return page("", timeBar(), el("h2", null, s.clue.dd ? "Your answer" : "You got it!"), el("p", { class: "ask" }, s.clue.q),
    answerBox(`Send for ${money(s.clue.value)}`, (text) => { buzzMotor(20); send(now_({ t: "answer", text })); }));
}

function betScreen(s) {
  const final = s.phase === "fwager", max = s.me.max, low = final ? 0 : 100;
  if (draft === null) draft = s.me.wager ?? Math.min(max, final ? Math.round(max / 200) * 100 : s.clue.value);
  const show = el("div", { class: "bet" }, money(draft)), go = btn("", () => { buzzMotor(20); send(now_(final ? { t: "fwager", amount: draft, lock: true } : { t: "wager", amount: draft })); }, "big dark");
  const slider = el("input", { id: "bet", type: "range", min: low, max: Math.ceil(max / 100) * 100, step: 100, "aria-label": "Your bet" });
  let waiting;
  const set = (value) => {
    draft = Math.max(low, Math.min(max, Math.round(value)));
    show.textContent = money(draft);
    go.textContent = "Bet " + money(draft);
    slider.value = draft;
    if (final) { clearTimeout(waiting); waiting = setTimeout(() => { if (state.phase === "fwager" && !state.me.locked) send(now_({ t: "fwager", amount: draft })); }, 150); }
  };
  slider.addEventListener("input", () => { const v = +slider.value; draft = Math.min(max, v); show.textContent = money(draft); go.textContent = "Bet " + money(draft); });
  slider.addEventListener("change", () => set(+slider.value));
  set(draft);
  return page("", timeBar(), el("div", null, el("h2", null, final ? "Final round: " + s.final.cat : "Double Down: " + s.clue.cat),
    el("p", null, `${final ? "" : "This one will be tough. "}Get it right and you win your bet. Miss it and you lose it. You can bet up to ${money(max)}.`)),
    el("div", { style: { flex: 1, display: "flex", "flex-direction": "column", "justify-content": "center", gap: "18px" } }, show, slider,
      el("div", { class: "quick" }, btn(final ? "Nothing" : money(100), () => set(low), "line"), btn("Half", () => set(Math.round(max / 200) * 100), "line"), btn("All in", () => set(max), "line"))), go);
}

function finalAnswer(s) {
  return page("", timeBar(), el("p", { class: "ask" }, s.final.q),
    answerBox("Lock it in", (text) => { buzzMotor(20); send(now_({ t: "fanswer", lock: true, text })); }));
}

function resultScreen(s) {
  const c = s.clue, me = s.me.team;
  if (s.phase === "wrong") {
    if (c.buzz === me) return message(signed(c.gain), c.said === null ? "Time ran out." : `It's not \u201c${c.said}\u201d.`);
    return message("Not it", `${teamName(c.buzz)} missed.`);
  }
  if (c.right === me) return message(signed(c.gain), `${c.a} is right!`);
  return message(c.a, c.right ? `${teamName(c.right)} got it.` : "Nobody got that one.");
}

function overScreen(s) {
  const ranked = [...s.teams].sort((a, b) => b.score - a.score), place = ranked.filter((t) => t.score > mine().score).length;
  const tie = ranked.filter((t) => t.score === mine().score).length > 1;
  const title = s.teams.length === 1 ? "Nice game!" : place === 0 ? (tie ? "Tied for first!" : "You win!") : ["", "Second place", "Third place", "Fourth place"][place] || `${place + 1}th place`;
  return page("", el("h1", null, title), scores(), s.me.host ? [btn("Play again", () => host("restart"), "big dark"), btn("Change teams or settings", () => host("lobby"), "line")] : el("p", null, "The host can start another game."));
}

function choose(s) {
  if (!s.me) return ["bare dark", joinScreen, [s.teams, s.format, s.phase === "lobby"]];
  const act = s.me.act, ph = s.phase, c = s.clue;
  if (ph === "lobby") return s.choosing && s.me.host ? ["bare team", categoryScreen, [s.picks]]
    : ["bare team", lobbyScreen, [s.teams, s.me.host, s.format, s.me.final, s.choosing]];
  if (ph === "over") return ["team", overScreen, [s.teams, s.me.host]];
  if (s.paused) return ["dark", () => message("Paused", s.code ? "The code is on the TV for anyone who needs to join again." + (s.me.host ? " Tap Host to hide it." : "") : s.me.host ? "Tap Host to resume when everyone's ready." : "The host will resume the game."), [s.me.host, s.code]];
  if (ph === "intro") return ["team", () => message("Here we go!", "Check out the categories on the TV."), []];
  if (act === "pick") return ["team", pickScreen, [s.board, s.control]];
  if (ph === "board") return ["dark", () => page("middle", el("h1", null, teamName(s.control) + " picks next"), scores()), [s.control, s.teams]];
  if (act === "wager" || (act === "fwager" && !s.me.locked)) return ["team", betScreen, [s.me.max]];
  if (ph === "dd") return ["dark", () => act === "help" ? message("Double Down!", "You found it. Help your teammate choose a bet.") : message("Double Down", teamName(c.buzz) + " is choosing a bet."), [act]];
  if (act === "buzz") return [buzzerLive() ? "team" : "dark", buzzScreen, []];
  if (act === "answer" || (act === "help" && ph === "answer")) return ["team", answerScreen, [act]];
  if (ph === "read" && c.dd) return ["dark", () => message(c.buzz === s.me.team ? "This one's yours" : teamName(c.buzz) + " is playing for " + money(c.value), c.q), []];
  if (ph === "read" || ph === "open") return ["dark", () => message("You're out for this one", "You'll be back in on the next clue."), []];
  if (ph === "answer") return ["dark", () => c.dd
    ? message(teamName(c.buzz) + " is answering", "Nobody else can buzz on this one.")
    : message(teamName(c.buzz) + " buzzed in", c.out.includes(s.me.team) ? "" : beaten(s)), [c.buzz]];
  if (ph === "wrong" || ph === "reveal") return [(c.right || (ph === "wrong" && c.buzz)) === s.me.team ? "team" : "dark", resultScreen, []];
  if (act === "fanswer" && !s.me.locked) return ["team", finalAnswer, []];
  if (ph === "fwager" || ph === "fanswer") return ["dark", () => message("Locked in", ph === "fwager" ? "Waiting for the other bets." : "Waiting for the other answers."), []];
  if (ph === "fread") return ["dark", () => message("Final clue", s.final.q), []];
  const r = s.final.results.find((x) => x.team === s.me.team);
  return ["team", () => r ? message(signed(r.gain), r.right ? `${r.said} is right!` : r.said ? `You said ${r.said}.` : "No answer from you.", scores()) : message("Eyes on the TV", "Your result is coming up."), [!!r, r && r.right]];
}

function beaten(s) {
  const us = s.race.find((r) => r.team === s.me.team);
  if (!us) return "Stay ready in case they miss.";
  const by = (us.ms - s.race[0].ms) / 1000;
  return by > 0 ? `They were ${by.toFixed(by < .01 ? 3 : 2)}s quicker than you. Stay ready in case they miss.` : "It was a dead heat, and it goes to the team with fewer points.";
}

function render(force) {
  const s = state;
  if (!s) return;
  const me = s.me && mine();
  if (s.me && !me) return;
  const [look, draw, bits] = choose(s), next = JSON.stringify(s.me && s.me.act === "buzz" && !s.paused ? ["buzz" + s.turn] : [s.seq, look, s.me && s.me.act, s.paused, draw.name, bits]);
  const phaseKey = s.seq + (s.me ? s.me.act : "");
  if (render.phase !== phaseKey) { render.phase = phaseKey; draft = null; }
  document.body.className = look;
  document.body.dataset.color = me ? me.color : "";
  $("top").hidden = !me || s.phase === "lobby";
  if (me) {
    $("top").querySelector("b").textContent = me.name;
    $("top").querySelector("span").textContent = money(me.score);
    $("menu").hidden = !s.me.host;
  }
  document.querySelector("meta[name=theme-color]").content = getComputedStyle(document.body).getPropertyValue(look.includes("team") ? "--team" : "--ink").trim();
  if (next !== key || force === true) {
    const typed = document.activeElement && document.activeElement.type === "text" ? document.activeElement : main.querySelector("input[type=text]");
    const kept = typed && { id: typed.id, value: typed.value, focus: typed === document.activeElement }, scroll = main.scrollTop, samePlace = key.split(",")[0] === next.split(",")[0] && render.screen === draw.name;
    render.screen = draw.name;
    key = next;
    main.replaceChildren(draw(s));
    main.scrollTop = samePlace ? scroll : 0;
    const again = kept && $(kept.id);
    if (again && samePlace) { again.value = kept.value; if (kept.focus) again.focus(); }
    else if ($("typed")) $("typed").focus();
  }
  if (sheet.open) s.me && s.me.host ? fillSheet() : sheet.close();
}

setInterval(() => {
  const bar = main.querySelector(".time i");
  if (bar && state && state.total && !state.paused) bar.style.transform = `scaleX(${Math.max(0, end === null ? 0 : (end - performance.now()) / state.total)})`;
  paintGuard();
  sendUnsent();
}, 50);
// Time's nearly up and there's something in the box that nobody sent, so it goes in as it is.
let rescued = null;
function sendUnsent() {
  const s = state, box = $("typed");
  if (!s || !s.me || !box || s.paused || end === null || rescued === s.seq || end - performance.now() > 600 + 2 * (send.trip() || 0)) return;
  const text = box.value.trim();
  if (!text || !["answer", "fanswer"].includes(s.phase)) return;
  rescued = s.seq;
  send(now_({ t: s.phase, text }));
}

// ---------- host controls ----------
function openSheet() { confirming = ""; fillSheet(); if (!sheet.open) sheet.showModal(); }
function fillSheet() {
  const s = state, playing = !["lobby", "over"].includes(s.phase);
  const done = (cmd) => () => { host(cmd); sheet.close(); };
  const sure = (id, text, ask, run) => btn(confirming === id ? ask : text, () => { if (confirming === id) { confirming = ""; run(); } else { confirming = id; fillSheet(); } }, confirming === id ? "" : "line");
  const adjust = (t) => el("div", { class: "adjust" }, el("b", null, t.name), el("span", null, money(t.score)),
    el("button", { type: "button", "aria-label": `Take 100 from ${t.name}`, onclick: () => host("adjust", { team: t.id, delta: -100 }) }, "\u2212100"),
    el("button", { type: "button", "aria-label": `Give ${t.name} 100`, onclick: () => host("adjust", { team: t.id, delta: 100 }) }, "+100"));
  sheet.replaceChildren(el("div", { class: "stack" },
    playing && el("div", { class: "two" }, btn(s.paused ? "Resume" : "Pause", done("pause")), btn("Skip ahead", done("skip"), "", { disabled: s.phase === "board" })),
    playing && btn(s.code ? "Hide QR code and resume" : "Show QR code on TV", done("code"), "line"),
    s.me.appeals.length > 0 && [el("h2", null, "Judge was wrong?"), s.me.appeals.map((a, i) => btn(`Count \u201c${a.text}\u201d for ${a.name}`, () => host("credit", { i }), "line"))],
    playing && [el("h2", null, "Fix a score"), s.teams.map(adjust)],
    s.teams.length > 1 && [el("h2", null, "Remove a team"), s.teams.filter((t) => t.id !== s.me.team).map((t) => sure("rm" + t.id, t.name, `Tap again to remove ${t.name}`, () => host("remove", { team: t.id })))],
    playing && [el("h2", null, "Wrap up"), !s.final && sure("final", "Go to the final round now", "Tap again to skip to the final", done("final")), sure("restart", "Restart and pick categories", "Tap again to restart from zero", done("restart")), sure("quit", "End this game", "Tap again to end it for everyone", done("lobby"))],
    btn("Close", () => sheet.close(), "dark")));
}
$("menu").onclick = openSheet;
sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });
document.addEventListener("contextmenu", (e) => e.preventDefault());

// ---------- finding the game ----------
// The link in the QR code ends in the game code. Without one, ask for it.
function codeScreen(note) {
  document.body.className = "bare dark";
  const go = (e) => { e.preventDefault(); const code = tidyCode($("codebox").value); if (code) { location.hash = code; } else toast("That code isn't right. It's 8 letters, on the TV."); };
  main.replaceChildren(page("", el("h1", { style: { "margin-top": "14px" } }, "The Big Buzz"), note && el("p", null, note),
    el("form", { onsubmit: go }, el("label", { for: "codebox" }, "Type the code from the TV"),
      el("input", { id: "codebox", type: "text", maxlength: 12, autocomplete: "off", autocapitalize: "characters", autocorrect: "off", spellcheck: "false", enterkeyhint: "go", placeholder: "8 letters" }),
      el("button", { class: "btn big next", "data-color": 2 }, "Find the game")), el("p", { class: "soft" }, "Or scan the QR code on the TV with your camera.")));
}
addEventListener("hashchange", () => location.reload());
(async () => {
  const code = tidyCode(location.hash);
  if (!code) return codeScreen();
  main.replaceChildren(message("Finding your game\u2026", "Keep the game open on the TV."));
  document.body.className = "bare dark";
  if (!await Net.detect()) return codeScreen("Open the game by scanning the code on the TV.");
  setTimeout(() => { if (!state) codeScreen("Can't find that game. Is it still open on the TV? If the TV shows a new code, use that one."); }, 15000);
  send = dial(code, {
    onState(m) {
      state = m;
      end = m.left === null ? null : performance.now() + m.left;
      guardEnd = m.clue && m.clue.guard ? performance.now() + m.clue.guard : 0;
      render();
    },
    onBuzz: buzzHeard, onError: toast,
    onStatus(ok) { online = ok; $("lost").hidden = ok; },
  });
})();
