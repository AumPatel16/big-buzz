"use strict";
// Every sound is synthesized, so there are no audio files to load.
const Sound = (() => {
  let ctx, out, music, on = true;
  const note = (n) => 440 * 2 ** ((n - 69) / 12); // MIDI number to Hz

  function unlock() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const limiter = ctx.createDynamicsCompressor();
      out = ctx.createGain();
      out.gain.value = on ? .5 : 0;
      out.connect(limiter).connect(ctx.destination);
    }
    return ctx.resume();
  }
  function tone(freq, at, length, { type = "triangle", gain = .3, to, bus } = {}) {
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime + at, osc = ctx.createOscillator(), amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + length);
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(gain, t + .008);
    amp.gain.exponentialRampToValueAtTime(.0008, t + length);
    osc.connect(amp).connect(bus || out);
    osc.start(t);
    osc.stop(t + length + .02);
  }
  const run = (notes, step, length, options) => notes.forEach((n, i) => tone(note(n), i * step, length, options));

  const effects = {
    join: (seat) => run([60 + seat * 2, 67 + seat * 2], .09, .3),
    category: (i) => tone(note(55 + i * 2), 0, .35, { gain: .35 }),
    pick: () => { tone(300, 0, .22, { to: 900, gain: .2 }); tone(note(72), .16, .3); },
    open: () => tone(note(84), 0, .16, { type: "sine", gain: .35 }),
    buzz: (seat) => { // each team has its own buzzer pitch
      tone(note(50 + seat * 2), 0, .5, { type: "square", gain: .16 });
      tone(note(57 + seat * 2), 0, .5, { type: "square", gain: .12 });
    },
    right: () => run([67, 71, 74, 79], .075, .45),
    wrong: () => { tone(196, 0, .3, { type: "sawtooth", gain: .14 }); tone(147, .2, .55, { type: "sawtooth", gain: .16 }); },
    missed: () => run([55, 55, 51], .16, .3, { type: "square", gain: .1 }),
    bet: () => { run([60, 64, 67, 72, 76, 79, 84, 88], .06, .5); tone(note(48), .5, 1.1, { gain: .4 }); },
    tick: () => tone(note(88), 0, .05, { type: "sine", gain: .22 }),
    lock: () => run([72, 79], .07, .2),
    win: () => {
      run([60, 64, 67, 72, 67, 72, 76, 79], .12, .5, { gain: .32 });
      for (const n of [60, 64, 67, 72, 76]) tone(note(n), 1.05, 2.2, { gain: .2 });
    },
  };

  // Final round thinking music: an original little tiptoe tune.
  const melody = [64, 0, 67, 0, 71, 69, 67, 0, 62, 0, 65, 0, 69, 67, 65, 0, 60, 0, 64, 0, 67, 65, 64, 0, 59, 62, 65, 68, 67, 0, 0, 0];
  const bass = [40, 47, 38, 45, 36, 43, 35, 43];
  function startMusic() {
    stopMusic();
    if (!ctx) return;
    const bus = ctx.createGain();
    bus.gain.value = .6;
    bus.connect(out);
    let i = 0;
    const beat = () => {
      const n = melody[i % 32];
      if (n) tone(note(n + 12), 0, .32, { gain: .22, bus });
      if (i % 4 === 0) tone(note(bass[(i / 4) % 8]), 0, .5, { gain: .35, bus });
      if (i % 2 === 1) tone(6000, 0, .025, { type: "square", gain: .02, bus });
      i++;
    };
    beat();
    music = { bus, timer: setInterval(beat, 230) };
  }
  function stopMusic() {
    if (!music) return;
    clearInterval(music.timer);
    music.bus.gain.setTargetAtTime(0, ctx.currentTime, .08);
    music = null;
  }
  return {
    unlock, startMusic, stopMusic,
    play: (name, arg) => { if (ctx) effects[name](arg); },
    get ready() { return !!ctx && ctx.state === "running"; },
    get on() { return on; },
    set on(value) { on = value; if (out) out.gain.value = on ? .5 : 0; },
  };
})();
