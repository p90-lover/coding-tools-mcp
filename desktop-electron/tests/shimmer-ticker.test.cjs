const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function setup() {
  const timers = new Map();
  let next = 0;
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, "../src/features/shimmer-ticker.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports,
    setInterval: (fn, ms) => { timers.set(++next, { fn, ms }); return next; },
    clearInterval: (id) => timers.delete(id) });
  const listeners = new Map();
  const doc = { hidden: false, timeline: { currentTime: 1000 },
    // Walking the whole document is what the ticker must not do.
    getAnimations() { throw new Error("document.getAnimations walks every element"); },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => listeners.get(type) === fn && listeners.delete(type) };
  // Like Chromium: an element's own getAnimations() leaves out its ::before/::after animations;
  // { subtree: true } adds them, and its descendants' too.
  const element = () => ({ isConnected: true, animations: [], children: [],
    getAnimations(options) {
      return options?.subtree
        ? [...this.animations, ...this.children.flatMap((child) => child.getAnimations(options))]
        : this.animations.filter((created) => !created.effect.pseudoElement);
    } });
  const animation = (animationName, target, pseudoElement = null) => {
    const created = { animationName, playState: "running", currentTime: 0, effect: { target, pseudoElement },
      pause() { this.playState = "paused"; } };
    target.animations.push(created);
    return created;
  };
  const start = (animationName, target, pseudoElement = "") =>
    listeners.get("animationstart")?.({ animationName, target, pseudoElement });
  return { install: exports.installShimmerTicker, doc, timers, listeners, element, animation, start };
}

test("shimmer ticker pauses shimmers and steps them on one 30 Hz clock", () => {
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const first = element();
  const second = element();
  const shimmers = [animation("cx-shimmer", first), animation("cx-shimmer", second)];
  const fade = animation("cx-fade-in", first);
  start("cx-fade-in", first);
  assert.equal(timers.size, 0, "a one-off animation never starts the ticker");
  start("cx-shimmer", first);
  assert.equal(timers.size, 1);
  assert.ok(Math.abs([...timers.values()][0].ms - 1000 / 30) < 0.01);
  assert.deepEqual([shimmers[0].playState, shimmers[0].currentTime], ["paused", 1000]);
  assert.equal(fade.playState, "running", "and is left alone");
  start("cx-shimmer", second);
  assert.equal(timers.size, 1, "a second shimmer reuses the running ticker");
  assert.deepEqual([shimmers[1].playState, shimmers[1].currentTime], ["paused", 1000]);
  doc.timeline.currentTime = 1033;
  [...timers.values()][0].fn();
  assert.deepEqual(shimmers.map((shimmer) => shimmer.currentTime), [1033, 1033]);
});

test("pulsing dots and spinners are stepped 10 times a second on the same clock, also while a shimmer runs it at 30", () => {
  // Live 2026-11-13: ~90 running pulses and spinners kept the GPU process at a core on a 157 Hz screen
  // (99% of a core with them running, 33% paused), while the window was shown.
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const host = element();
  const pulse = animation("cx-pulse", host), spin = animation("cx-spin", host);
  start("cx-pulse", host);
  assert.equal(timers.size, 1);
  assert.ok(Math.abs([...timers.values()][0].ms - 100) < 0.01, "marks alone: 10 steps a second");
  assert.deepEqual([pulse.playState, pulse.currentTime, spin.playState, spin.currentTime], ["paused", 1000, "paused", 1000],
    "every mark on the element, paused and in phase");
  for (const name of ["cdx-spin", "cx-rplan-spin", "cx-scroll-dot-wave", "cx-receipt-sending", "ao-spin"]) {
    const mark = element(), looping = animation(name, mark);
    start(name, mark);
    assert.equal(looping.playState, "paused", `${name} is stepped too`);
  }
  const shimmerHost = element();
  const shimmer = animation("cx-shimmer", shimmerHost);
  start("cx-shimmer", shimmerHost);
  assert.equal(timers.size, 1, "one clock");
  assert.ok(Math.abs([...timers.values()][0].ms - 1000 / 30) < 0.01, "a shimmer needs 30");
  // Live 2026-12-24: the marks moved with every shimmer step, three times too often.
  const moves = [];
  for (let step = 1; step <= 6; step += 1) {
    doc.timeline.currentTime = 1000 + step * 33;
    [...timers.values()][0].fn();
    moves.push([shimmer.currentTime, pulse.currentTime, spin.currentTime]);
  }
  assert.deepEqual(moves, [[1033, 1000, 1000], [1066, 1000, 1000], [1099, 1099, 1099],
    [1132, 1099, 1099], [1165, 1099, 1099], [1198, 1198, 1198]]);
  const late = element(), lateMark = animation("cx-pulse", late);
  doc.timeline.currentTime = 1210;
  start("cx-pulse", late);
  assert.deepEqual([lateMark.playState, lateMark.currentTime, pulse.currentTime], ["paused", 1210, 1210], "a new mark joins in phase");
  shimmerHost.isConnected = false;
  [...timers.values()][0].fn();
  assert.equal(timers.size, 1);
  assert.ok(Math.abs([...timers.values()][0].ms - 100) < 0.01, "back to 10 once the shimmer is gone");
  doc.hidden = true;
  doc.timeline.currentTime = 9000;
  [...timers.values()][0].fn();
  assert.equal(pulse.currentTime, 1210, "a hidden window does not step its marks");
});

test("the napping pet's z's and chimney smoke are stepped like the status marks, not left at the screen's refresh", () => {
  // Live 2026-11-19 on 0.8.138: the pet asleep in its cottage ran three cx-pet-z loops, which held the window
  // at 93 frames a second; the renderer sent the GPU process 1,345 MB a minute, 438 MB with them paused.
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const cottage = element();
  const zs = [animation("cx-pet-z", cottage), animation("cx-pet-z", cottage), animation("cx-pet-z", cottage)];
  start("cx-pet-z", cottage);
  assert.equal(timers.size, 1);
  assert.ok(Math.abs([...timers.values()][0].ms - 100) < 0.01, "10 steps a second, like the other marks");
  assert.deepEqual(zs.map((z) => z.playState), ["paused", "paused", "paused"]);
  const chimney = element(), smoke = animation("cx-pet-smoke", chimney);
  start("cx-pet-smoke", chimney);
  assert.equal(smoke.playState, "paused", "the smoke is stepped too");
  doc.timeline.currentTime = 1100;
  [...timers.values()][0].fn();
  assert.deepEqual([...zs, smoke].map((looping) => looping.currentTime), [1100, 1100, 1100, 1100], "one clock");
});

test("pulsing dots drawn by ::before/::after are stepped too; their element's getAnimations() leaves them out", () => {
  // Live 2026-11-16 on 0.8.121: 6 of 24 status marks still ran freely, every one a span::before
  // (.cx-turn-stats, .cx-reply-status, .cx-ctx-state), so the compositor still drew every refresh.
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const host = element(), child = element();
  host.children.push(child);
  const before = animation("cx-pulse", host, "::before");
  const after = animation("cx-spin", host, "::after");
  const own = animation("cx-fade-in", host);
  const inner = animation("cx-pulse", child);
  start("cx-pulse", host, "::before");
  assert.equal(timers.size, 1);
  assert.deepEqual([before.playState, before.currentTime], ["paused", 1000], "the ::before dot is paused and in phase");
  assert.equal(after.playState, "running", "::after fires its own animationstart");
  assert.equal(own.playState, "running", "the element's own one-off animation is left alone");
  assert.equal(inner.playState, "running", "a descendant's mark is collected from its own event, not this one");
  start("cx-spin", host, "::after");
  start("cx-pulse", child);
  assert.deepEqual([after.playState, inner.playState], ["paused", "paused"]);
  doc.timeline.currentTime = 1100;
  [...timers.values()][0].fn();
  assert.deepEqual([before.currentTime, after.currentTime, inner.currentTime], [1100, 1100, 1100], "one clock");
  host.isConnected = false;
  [...timers.values()][0].fn();
  doc.timeline.currentTime = 1200;
  [...timers.values()][0].fn();
  assert.deepEqual([before.currentTime, inner.currentTime], [1100, 1200], "a removed element's pseudo marks are dropped");
});

test("shimmer ticker skips hidden windows and stops when no shimmer is left", () => {
  const { install, doc, timers, listeners, element, animation, start } = setup();
  const uninstall = install(doc);
  const host = element();
  const shimmer = animation("cx-shimmer", host);
  start("cx-shimmer", host);
  const tick = [...timers.values()][0].fn;
  doc.hidden = true;
  doc.timeline.currentTime = 5000;
  tick();
  assert.equal(shimmer.currentTime, 1000, "a hidden window does not step");
  assert.equal(timers.size, 1);
  doc.hidden = false;
  shimmer.playState = "idle";
  tick();
  assert.equal(timers.size, 0, "the ticker stops once its shimmer is cancelled");
  start("cx-shimmer", element());
  assert.equal(timers.size, 0, "it restarts only while a shimmer exists");
  const next = element();
  animation("cx-shimmer", next);
  start("cx-shimmer", next);
  assert.equal(timers.size, 1);
  uninstall();
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
});

test("shimmer ticker drops shimmers whose element left the page", () => {
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const kept = element();
  const removed = element();
  const stays = animation("cx-shimmer", kept);
  const gone = animation("cx-shimmer", removed);
  start("cx-shimmer", kept);
  start("cx-shimmer", removed);
  removed.isConnected = false;
  doc.timeline.currentTime = 2000;
  [...timers.values()][0].fn();
  assert.equal(stays.currentTime, 2000);
  assert.equal(gone.currentTime, 1000, "a detached shimmer is no longer stepped");
  kept.isConnected = false;
  [...timers.values()][0].fn();
  assert.equal(timers.size, 0, "the ticker stops when the last shimmer leaves");
});

test("shimmer ticker also steps the deep-dive transcript shimmer", () => {
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const host = element();
  const deep = animation("dsh-shimmer", host);
  start("dsh-shimmer", host);
  assert.equal(timers.size, 1);
  assert.deepEqual([deep.playState, deep.currentTime], ["paused", 1000]);
});

test("shimmer ticker rests while the preload marks a minimized window away", () => {
  const { install, doc, timers, element, animation, start } = setup();
  const away = new Set(["data-window-away"]);
  doc.documentElement = { hasAttribute: (name) => away.has(name) };
  install(doc);
  const host = element();
  const shimmer = animation("cx-shimmer", host);
  start("cx-shimmer", host);
  doc.timeline.currentTime = 4000;
  [...timers.values()][0].fn();
  assert.equal(shimmer.currentTime, 0, "a minimized window still reads visible, but is not stepped");
  assert.equal(shimmer.playState, "paused", "a shimmer started while minimized cannot keep repainting");
  away.clear();
  [...timers.values()][0].fn();
  assert.equal(shimmer.currentTime, 4000, "shown again, it steps");
  away.add("data-window-away");
  host.isConnected = false;
  [...timers.values()][0].fn();
  assert.equal(timers.size, 0, "a removed shimmer stops its timer even while away");
});

test("shimmer ticker pauses an animation started in a hidden document without advancing its clock", () => {
  const { install, doc, timers, element, animation, start } = setup();
  doc.hidden = true;
  install(doc);
  const host = element(), shimmer = animation("cx-shimmer", host);
  start("cx-shimmer", host);
  doc.timeline.currentTime = 5000;
  [...timers.values()][0].fn();
  assert.equal(shimmer.playState, "paused");
  assert.equal(shimmer.currentTime, 0);
  doc.hidden = false;
  [...timers.values()][0].fn();
  assert.equal(shimmer.currentTime, 5000);
});

test("shimmer ticker reads every animation before pausing or retiming any of them", () => {
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const tracked = Array.from({ length: 12 }, () => {
    const host = element();
    const shimmer = animation("cx-shimmer", host);
    start("cx-shimmer", host);
    return shimmer;
  });
  const operations = [];
  for (const [index, shimmer] of tracked.entries()) {
    Object.defineProperty(shimmer, "playState", { get() { operations.push(`read-${index}`); return "running"; } });
    shimmer.pause = () => operations.push(`pause-${index}`);
    Object.defineProperty(shimmer, "currentTime", { set() { operations.push(`write-${index}`); } });
  }
  doc.timeline.currentTime = 2000;
  [...timers.values()][0].fn();
  assert.equal(operations.filter(op => op.startsWith("read-")).length, 12, "one state read per animation");
  const lastRead = operations.map(op => op.startsWith("read-")).lastIndexOf(true);
  const firstWrite = operations.findIndex(op => !op.startsWith("read-"));
  assert.ok(firstWrite > lastRead, `no animation write may precede a later state read: ${operations.join(", ")}`);
  assert.equal(operations.filter(op => op.startsWith("pause-")).length, 12);
  assert.equal(operations.filter(op => op.startsWith("write-")).length, 12);
});

test("shimmer ticker flushes pending style at most once per step, not once per shimmer", () => {
  const { install, doc, timers, element, animation, start } = setup();
  install(doc);
  const tracked = Array.from({ length: 12 }, () => {
    const host = element();
    const shimmer = animation("dsh-shimmer", host);
    start("dsh-shimmer", host);
    return shimmer;
  });
  let dirty = true, flushes = 0;
  const times = [];
  for (const shimmer of tracked) {
    Object.defineProperty(shimmer, "playState", { get() { if (dirty) { flushes++; dirty = false; } return "paused"; } });
    Object.defineProperty(shimmer, "currentTime", { set(value) { dirty = true; times.push(value); } });
  }
  doc.timeline.currentTime = 2500;
  [...timers.values()][0].fn();
  assert.equal(flushes, 1, "reading playState after retiming an earlier shimmer forces another style flush");
  assert.deepEqual(times, Array(12).fill(2500), "every shimmer keeps the same clock and frame");
});
