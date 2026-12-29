import { expect, test } from "bun:test";
import { gateArm } from "../components/recess/engine/rails.js";

test("barriers give nothing away until the answer is locked", () => {
  const gate = { a: [{ ok: false }, { ok: true }, { ok: false }], st: 0, pick: -1, t: 2 };
  const arms = calm => gate.a.map((_, i) => gateArm(gate, i, calm));
  for (const calm of [true, false]) expect(arms(calm)).toEqual([0, 0, 0]);
  Object.assign(gate, { st: 1, pick: 0, t: .1 });
  expect(arms(false)[0]).toBeLessThan(0);
  expect(arms(false)[1]).toBeGreaterThan(0);
  expect(arms(false)[2]).toBe(0);
  expect(arms(true)).toEqual([0, 1, 0]);
  gate.t = .4;
  expect(arms(false)).toEqual([0, 1, 0]);
  gate.pick = 1;
  expect(arms(false)).toEqual([0, 1, 0]);
});
