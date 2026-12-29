import { expect, test } from "bun:test";
import { install } from "../components/recess/engine/audio.js";
import { bossRoster } from "../components/recess/engine/boss-roster.js";
import { machines } from "../components/recess/engine/foley";
import { minibossRoster } from "../components/recess/engine/miniboss-roster.js";

function flight() {
  const calls = [], events = {}, hooks = {};
  const game = {
    W: 400, state: "play", P: { x: 100, thrust: 0 }, pack: { id: "biology" },
    on(name, callback) { events[name] = callback; },
    hook(name, callback) { hooks[name] = callback; },
    later() {},
    snd: {
      prepare(name) { calls.push(["prepare", name]); },
      play(...args) { calls.push(args); },
      music() {}, section() {},
    },
  };
  install(game);
  return { game, calls, events, hooks };
}

test("the first tell readies the machine and the strike sounds where it is drawn", () => {
  expect([...machines].sort()).toEqual(Object.keys({ ...bossRoster, ...minibossRoster }).sort());
  const { events, calls } = flight();
  for (const bossId of machines) {
    calls.length = 0;
    if (bossId === "wall") {
      const e = { k: "wall", x: 300 };
      events.bossSpawn({ e });
      events.attack({ e, kind: "slam" });
      expect(calls.at(-1)).toEqual(["slam", "slam", 0.5]);
    } else {
      const e = { bossId, x: 300 };
      events.telegraph({ e });
      events.attack({ e, kind: bossId });
      expect(calls.at(-1)).toEqual(["whoosh", bossId, 0.5]);
    }
    expect(calls[0]).toEqual(["prepare", bossId]);
  }
});

test("a miss resets the next gate's sound", () => {
  const { events, calls } = flight();
  for (const ok of [true, true, false, true]) events.gateResolve({ ok, x: 200 });
  expect(calls).toEqual([["right", 1, 0], ["right", 2, 0], ["wrong", 0, 0], ["right", 1, 0]]);
});

test("thrust follows the leading edge of a burst, without chattering around its threshold", () => {
  const { game, hooks, calls } = flight();
  for (const force of [0.4, 0.8, 1, 0.7, 0.85, 0.45, 0.85]) {
    game.P.thrust = force;
    hooks.update();
  }
  expect(calls).toEqual([["thrust", 0, -0.5], ["thrust", 0, -0.5]]);
});
