import { describe, expect, test } from "bun:test";
import { RecessAudio } from "../components/recess/engine/audio.js";
import { Recess } from "../components/recess/engine/core.js";
import { packs } from "../components/recess/engine/packs.js";
import { RecessPatterns } from "../components/recess/engine/patterns.js";
import type { RecessPack, RecessQuestion, RecessResult, RecessWind } from "../components/recess/types";

/* How a question is asked in flight: when it comes, how long it stays readable, what crossing it means,
 * what happens to a miss, and what stands still when the learner looks away. */

interface World {
  state: string; W: number; H: number; T: number; RT: number; score: number; mult: number;
  P: { x: number; y: number; inv: number; hearts: number; bombs: number; shotT: number };
  inp: { tx: number; ty: number };
  gates: { y: number; hold: number; st: number; t: number; pick: number; a: { t: string; ok: boolean }[]; first?: object } | null;
  res: { gates: { q: string; ok: boolean; picked: string | null; again?: boolean }[] };
  startGates(index: number): void;
  askAgain(): boolean;
  hitPlayer(): void;
  on(event: string, listener: (detail: Record<string, unknown>) => void): void;
}
interface Flight {
  G: World;
  game: ReturnType<typeof Recess.create>;
  /** Let the game run for this many seconds, 20 ms at a time. */
  fly(seconds: number): void;
  until(done: () => unknown): void;
  asks: ({ question: string; again?: boolean } | null)[];
  answered: { ok: boolean; right: string }[];
  paused: boolean[];
  winds: (RecessWind | null)[];
  result(): RecessResult | undefined;
}

const LANES: RecessQuestion[] = [
  { id: "a", q: "Which one splits the cell?", a: ["cytokinesis", "osmosis", "diffusion"] },
  { id: "b", q: "Which one copies the DNA?", a: ["replication", "translation", "mutation"] },
];

/** `script: false` leaves the sky empty, so nothing but the test decides what happens. */
function flight(options: { gates?: RecessQuestion[]; revive?: RecessQuestion[]; read?: number; calm?: boolean; script?: boolean }, body: (flight: Flight) => void) {
  const width = 640, height = 600, noop = () => {};
  const box = { left: 0, top: 0, width, height, right: width, bottom: height };
  const context = new Proxy({ measureText: (text: string) => ({ width: text.length * 6 }), createRadialGradient: () => ({ addColorStop: noop }) } as Record<string, unknown>,
    { get: (known, key: string) => known[key] ?? noop, set: () => true });
  const canvas = () => ({ width, height, hidden: false, getContext: () => context });
  let now = 0, frame: ((time: number) => void) | null = null;
  const platform: Record<string, unknown> = {
    document: { hidden: false, createElement: canvas }, window: new EventTarget(), performance: { now: () => now },
    requestAnimationFrame: (next: (time: number) => void) => { frame = next; return 1; }, cancelAnimationFrame: () => { frame = null; },
  };
  const arena = Object.assign(new EventTarget(), { getBoundingClientRect: () => box, querySelector: () => null, querySelectorAll: () => [], focus: noop }) as unknown as HTMLElement;
  const dock = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ ...box, top: height - 50, height: 50 }) }) as unknown as HTMLElement;
  const original = Object.getOwnPropertyDescriptors(globalThis), script = RecessPatterns.script;
  let G!: World, result: RecessResult | undefined, game: ReturnType<typeof Recess.create> | undefined;
  const asks: Flight["asks"] = [], answered: Flight["answered"] = [], paused: boolean[] = [], winds: Flight["winds"] = [];
  const pack: RecessPack = { ...packs.biology, gates: options.gates ?? LANES, revive: options.revive ?? [] };
  const tick = () => { G.P.shotT = 999; now += 20; frame?.(now); };
  try {
    for (const [key, value] of Object.entries(platform)) Object.defineProperty(globalThis, key, { configurable: true, value });
    RecessPatterns.script = (world: World, scene: string) => { G = world; return options.script ? script(world, scene) : { step() {} }; };
    game = Recess.create({
      arena, thread: arena, dock, bot: dock, view: canvas() as unknown as HTMLCanvasElement, shader: null, pack, theme: "paper", control: "follow",
      calm: options.calm ?? false, sound: RecessAudio.create(), sheet: {} as HTMLImageElement, rows: {}, hasJetpack: true, flip: null, toy: null,
      equipment: {}, keycapBoots: false, hud: noop, phase: noop, readSeconds: () => options.read ?? 0,
      ask: value => asks.push(value), answered: value => answered.push(value), paused: value => paused.push(value),
      revive: value => winds.push(value), end: value => { result = value; },
    });
    expect(game.start("start")).toBe(true);
    if (!options.script) { G.state = "play"; G.P.x = G.inp.tx = width / 2; G.P.y = G.inp.ty = 500; }
    body({
      G, game, asks, answered, paused, winds, result: () => result,
      fly: seconds => { for (let step = Math.round(seconds / 0.02); step > 0; step--) tick(); },
      until: done => { for (let step = 0; step < 9000 && !done(); step++) tick(); expect(Boolean(done())).toBe(true); },
    });
  } finally {
    game?.dispose();
    RecessPatterns.script = script;
    for (const key of Object.keys(platform)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

const lane = (G: World, ok: boolean) => G.gates!.a.findIndex(answer => answer.ok === ok);

describe("Reading a question in flight", () => {
  test("the answers hang where the page puts them for as long as they take to read, then fall", () => {
    flight({ read: 8 }, ({ G, game, fly }) => {
      G.startGates(0);
      expect(G.gates!.y).toBeLessThan(0);
      game.placeGate(150);
      expect(G.gates!.y).toBe(150);
      const hold = G.gates!.hold;
      expect(hold).toBeGreaterThan(3); // the fall itself is reading time too, so the wait is shorter than eight seconds
      fly(hold - 0.1);
      expect(G.gates).toMatchObject({ y: 150, st: 0 });
      fly(1);
      expect(G.gates!.y).toBeGreaterThan(190);
      const placed = G.gates!.y;
      game.placeGate(60); // a late measurement never pulls falling answers back up
      expect(G.gates!.y).toBe(placed);
    });
  });

  test("a short question barely waits, and the page can never put its answers off the field", () => {
    flight({ read: 1 }, ({ G, game }) => {
      G.startGates(0);
      game.placeGate(5000);
      expect(G.gates!.hold).toBeCloseTo(0.6);
      expect(G.gates!.y).toBeLessThanOrEqual(G.H * 0.6);
    });
  });

  test("he can fly up into an answer while the others are still being read", () => {
    flight({ read: 30 }, ({ G, game, fly, answered }) => {
      G.startGates(0);
      game.placeGate(150);
      fly(1);
      const right = lane(G, true);
      G.P.x = G.inp.tx = (right + 0.5) * G.W / 3;
      fly(0.2);
      expect(G.gates!.st).toBe(0);
      G.inp.ty = 60;
      fly(1.5);
      expect(G.gates).toMatchObject({ st: 1, pick: right });
      expect(answered).toEqual([{ ok: true, right: "cytokinesis" }]);
    });
  });

  test("a question that opens on top of him is not an answer until he leaves it or the wait is over", () => {
    flight({ read: 12 }, ({ G, game, fly }) => {
      G.P.y = G.inp.ty = 150;
      G.startGates(0);
      game.placeGate(150);
      fly(4);
      expect(G.gates!.st).toBe(0);
      G.inp.ty = 60; // out through the top, then back down through a lane
      fly(1);
      expect(G.gates!.st).toBe(0);
      G.inp.ty = 400;
      fly(1);
      expect(G.gates!.st).toBe(1);
    });
  });

  test("a page that takes a moment to place the answers does not answer for him", () => {
    flight({ read: 12 }, ({ G, game, fly }) => {
      G.P.y = G.inp.ty = 280;
      G.startGates(0);
      fly(0.1);
      game.placeGate(330);
      fly(1);
      expect(G.gates!.st).toBe(0);
      G.inp.ty = 450;
      fly(1);
      expect(G.gates!.st).toBe(1);
    });
  });

  test("a floating target question lasts long enough to read it and still aim", () => {
    const odd: RecessQuestion = { kind: "oddone", q: "Which one does not belong?", a: ["odd", "b", "c", "d"] };
    flight({ gates: [odd], read: 11 }, ({ G, fly }) => {
      G.startGates(0);
      fly(14.8);
      expect(G.gates!.st).toBe(0);
      fly(0.4);
      expect(G.gates!.st).toBe(1);
    });
  });
});

describe("After an answer", () => {
  test("a right answer clears quickly, and a miss stays up until the right one has been read", () => {
    for (const [ok, shown] of [[true, 1.25], [false, 2.8]] as const) flight({}, ({ G, game, fly, asks, answered }) => {
      G.startGates(0);
      game.placeGate(150);
      expect(game.answerGate(lane(G, ok))).toBe(true);
      expect(answered).toEqual([{ ok, right: "cytokinesis" }]);
      fly(shown - 0.1);
      expect(G.gates).not.toBeNull();
      fly(0.2);
      expect(G.gates).toBeNull();
      expect(asks.at(-1)).toBeNull();
    });
  });

  test("the first miss comes back once for half the points, and its first answer stays on the record", () => {
    flight({}, ({ G, game, fly, asks }) => {
      for (const index of [0, 1]) {
        G.startGates(index);
        game.answerGate(lane(G, false));
        fly(3);
      }
      expect(G.askAgain()).toBe(true);
      expect(asks.at(-1)).toMatchObject({ question: LANES[0].q, again: true });
      G.mult = 1;
      const before = G.score;
      game.answerGate(lane(G, true));
      expect(G.score - before).toBe(500);
      fly(3);
      expect(G.res.gates).toHaveLength(2);
      expect(G.res.gates[0]).toMatchObject({ q: LANES[0].q, ok: false, again: true });
      // The second miss has not been asked again, so it still can be. Then there is nothing left to ask.
      expect(G.askAgain()).toBe(true);
      game.answerGate(lane(G, false));
      fly(3);
      expect(G.res.gates[1]).toMatchObject({ q: LANES[1].q, ok: false, again: false });
      expect(G.askAgain()).toBe(false);
    });
  });

  test("a whole run asks early, keeps asking, and brings the miss back before the boss", () => {
    flight({ script: true, gates: [...LANES, { id: "c", q: "Third?", a: ["yes", "no", "maybe"] }] }, ({ G, game, until, asks, result }) => {
      const events: [string, number][] = [];
      for (const name of ["gateStart", "minibossSpawn", "bossSpawn"]) G.on(name, () => events.push([name, G.T]));
      G.on("gateStart", () => { G.P.inv = Infinity; });
      G.P.inv = Infinity;
      for (const ok of [false, true, true, true]) {
        until(() => G.gates?.st === 0);
        game.answerGate(lane(G, ok));
        until(() => !G.gates);
      }
      until(() => events.some(([name]) => name === "bossSpawn"));
      expect(events.map(([name]) => name)).toEqual(["gateStart", "minibossSpawn", "gateStart", "gateStart", "gateStart", "bossSpawn"]);
      expect(events[0][1]).toBeLessThan(14);
      expect(asks.filter(Boolean).map(ask => [ask!.question, ask!.again])).toEqual([[LANES[0].q, false], [LANES[1].q, false], ["Third?", false], [LANES[0].q, true]]);
      expect(G.res.gates).toHaveLength(3);
      expect(result()).toBeUndefined();
    });
  });
});

describe("Pausing", () => {
  test("a pause stands everything still, and he comes back with a moment to find his feet", () => {
    flight({}, ({ G, game, fly, paused }) => {
      fly(1);
      const at = G.T, effectsAt = G.RT;
      game.pause();
      expect(paused).toEqual([true]);
      fly(5);
      expect(G).toMatchObject({ state: "pause", T: at, RT: effectsAt });
      game.pause(); // a second press changes nothing
      game.resume();
      expect(paused).toEqual([true, false]);
      expect(G.state).toBe("play");
      expect(G.P.inv).toBeGreaterThanOrEqual(1.2);
      fly(0.5);
      expect(G.T).toBeCloseTo(at + 0.5, 1);
    });
  });

  test("looking away during the entrance pauses as soon as play begins, unless the learner is back by then", () => {
    for (const back of [false, true]) flight({ script: true }, ({ G, game, fly, paused }) => {
      expect(G.state).toBe("intro");
      game.pause();
      expect(G.state).toBe("intro");
      if (back) game.resume();
      fly(4);
      expect(G.state).toBe(back ? "play" : "pause");
      expect(paused).toEqual(back ? [] : [true]);
    });
  });

  test("landing from a pause ends the run once", () => {
    flight({}, ({ game, until, result }) => {
      game.pause();
      game.stop();
      until(result);
      expect(result()).toMatchObject({ quit: true, won: false });
    });
  });
});

test("a Second Wind question allows its reading time and eight seconds to think, and never hurries a calm run", () => {
  const revive: RecessQuestion[] = [{ id: "w", q: "A long one", a: ["right", "wrong", "other"] }];
  for (const [read, calm, seconds] of [[2, false, 15], [14, false, 22], [14, true, 0]] as const) flight({ revive, read, calm }, ({ G, winds }) => {
    Object.assign(G.P, { hearts: 1, bombs: 0, inv: 0 });
    G.hitPlayer();
    expect(G.state).toBe("down");
    expect(winds.at(-1)).toMatchObject({ q: "A long one", seconds });
  });
});
