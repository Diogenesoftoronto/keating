import { afterEach, beforeEach, expect, test } from "bun:test";
import { dressedInTime } from "../components/companion/sprites";
import { STANDARD_BOT_LOOK, STANDARD_KIT, STANDARD_LOOK, currentBotLook, isStockLook, publishBotLook, subscribeBotLook } from "../keating/habits/bot-look";

const MIRROR = "keating.bot-look.v1";
const names = ["window", "localStorage"] as const;
let previous: Array<PropertyDescriptor | undefined>;
let saved: Map<string, string>;
let page: EventTarget;

beforeEach(() => {
  previous = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  saved = new Map();
  page = new EventTarget();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: page });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
});
afterEach(() => {
  publishBotLook(STANDARD_LOOK, STANDARD_KIT);
  names.forEach((name, index) => {
    const descriptor = previous[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name);
  });
});

/** What the browser tells this tab after another tab has written the mirror. */
function anotherTab(value: string | null) {
  if (value === null) saved.delete(MIRROR); else saved.set(MIRROR, value);
  page.dispatchEvent(Object.assign(new Event("storage"), { key: MIRROR }));
}

test("a published look is current at once, tells its subscribers once and survives in the mirror", () => {
  let calls = 0;
  const stop = subscribeBotLook(() => { calls++; });
  expect(currentBotLook()).toBe(STANDARD_BOT_LOOK);
  publishBotLook({ ...STANDARD_LOOK, name: "Ada", paint: "paint:copper" }, { ...STANDARD_KIT, topper: "crown" });
  const look = currentBotLook();
  expect(look).toMatchObject({ name: "Ada", paint: "paint:copper", trim: "trim:green", kit: { topper: "crown", pack: "jetpack" } });
  expect(JSON.parse(saved.get(MIRROR)!)).toEqual(look);
  publishBotLook({ ...STANDARD_LOOK, name: "Ada", paint: "paint:copper" }, { ...STANDARD_KIT, topper: "crown" });
  expect(calls).toBe(1);
  expect(currentBotLook()).toBe(look);

  // Back in standard issue, there is nothing for the next page to look up.
  publishBotLook(STANDARD_LOOK, STANDARD_KIT);
  expect([calls, saved.has(MIRROR)]).toEqual([2, false]);
  stop();
  publishBotLook({ ...STANDARD_LOOK, name: "Ada" }, STANDARD_KIT);
  expect(calls).toBe(2);
});

test("another tab's look arrives, and a mirror nobody can read is standard issue", () => {
  const seen: string[] = [];
  const stop = subscribeBotLook(() => { seen.push(currentBotLook().paint); });
  anotherTab(JSON.stringify({ ...STANDARD_LOOK, paint: "paint:slate", temperament: "furious", kit: { topper: "quill", pack: 4 } }));
  expect(currentBotLook()).toEqual({ ...STANDARD_LOOK, paint: "paint:slate", kit: { ...STANDARD_KIT, topper: "quill" } });
  anotherTab("{");
  anotherTab(null);
  expect(seen).toEqual(["paint:slate", "paint:cream", "paint:cream"]);
  expect(currentBotLook()).toBe(STANDARD_BOT_LOOK);
  stop();
});

test("blocked storage still shows the look for the rest of the visit", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
  publishBotLook({ ...STANDARD_LOOK, paint: "paint:copper" }, STANDARD_KIT);
  expect(currentBotLook().paint).toBe("paint:copper");
});

test("only what shows at the desk needs a repaint", () => {
  expect(isStockLook(STANDARD_BOT_LOOK)).toBe(true);
  expect(isStockLook({ ...STANDARD_BOT_LOOK, kit: { pack: "calc", blaster: "gavel", helper: "aegis" } })).toBe(true);
  expect(isStockLook({ ...STANDARD_BOT_LOOK, screen: "screen:p3" })).toBe(false);
  expect(isStockLook({ ...STANDARD_BOT_LOOK, kit: { ...STANDARD_KIT, antenna: "moon" } })).toBe(false);
});

test("a game that will not wait for his clothes still gets them when they are ready", async () => {
  const worn: string[] = [], wear = (picture: string) => { worn.push(picture); };
  await dressedInTime(() => { throw new Error("Standard issue needs no dressing."); }, wear);
  publishBotLook({ ...STANDARD_LOOK, paint: "paint:copper" }, STANDARD_KIT);

  let finish!: (picture: string) => void;
  const slow = new Promise<string>(resolve => { finish = resolve; });
  await dressedInTime(() => slow, wear, 5);
  expect(worn).toEqual([]);
  finish("late");
  await slow;
  expect(worn).toEqual(["late"]);

  // Ready in time, he has them on before the game goes ahead. Paint that never comes holds nothing up.
  await dressedInTime(async () => "in time", wear, 60_000);
  await dressedInTime(() => Promise.reject<string>(new Error("No paint.")), wear, 60_000);
  expect(worn).toEqual(["late", "in time"]);
});
