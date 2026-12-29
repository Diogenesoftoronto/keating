import { expect, mock, test } from "bun:test";
import { spotlight, wear } from "../components/recess/engine/spotlight.js";

test("the unpainted entrance and damage leave the ink drawings alone", () => {
  const G = { o: {} };
  const boss = { hp: 30, max: 100 };
  spotlight({}, G, boss);
  wear({}, G, boss);
  expect(boss.hp).toBe(30);
});

test("damage stays visible without moving steam and follows both halves of a machine", () => {
  const parts = { complete: true, naturalWidth: 512, naturalHeight: 512 };
  const G = { o: { parts }, calm: true, T: 0, TAU: Math.PI * 2 };
  const c = { save() {}, restore() {}, drawImage: mock(), arc: mock(), beginPath() {}, fill() {} };
  const boss = { max: 100, w: 120, h: 90, bossLobes: [{ x: 100, y: 60 }, { x: 300, y: 80 }] };
  const damage = hp => {
    c.drawImage.mockClear();
    wear(c, G, { ...boss, hp });
    return c.drawImage.mock.calls.map(([, , , , , x, , width]) => x + width / 2);
  };
  expect(damage(100)).toEqual([]);
  const worn = damage(50), critical = damage(25);
  expect(worn.length).toBeGreaterThan(0);
  expect(worn.every(x => x < 100)).toBe(true);
  expect(critical.some(x => x > 300)).toBe(true);
  expect(damage(0)).toEqual([]);
  G.T += 1;
  expect(damage(25)).toEqual(critical);
  expect(c.arc).not.toHaveBeenCalled();
  G.calm = false;
  damage(25);
  expect(c.arc).toHaveBeenCalled();
});
