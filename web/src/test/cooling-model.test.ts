import { expect, it } from "bun:test";
import { addPenPoint, comparePrediction, cooling, drawnCurve, modelTemperature, penPoint, presetCurve, temperatureAt } from "../components/cooling-model";

it("fits both given temperatures and halves the excess above the room every ten minutes", () => {
  expect(modelTemperature(0)).toBe(80);
  expect(modelTemperature(20)).toBe(35);
  for (const t of [0, 2.5, 7, 10]) {
    expect(modelTemperature(t + 10) - cooling.room).toBeCloseTo((modelTemperature(t) - cooling.room) / 2, 10);
  }
});

it("compares the chosen shape using the learner's own temperatures", () => {
  for (const [shape, middle] of [["Early", 46.25], ["Evenly", 57.5], ["Late", 68.75]] as const) {
    const curve = presetCurve(shape);
    expect(temperatureAt(curve, 0)).toBe(80);
    expect(temperatureAt(curve, 10)).toBe(middle);
    expect(temperatureAt(curve, 20)).toBe(35);
    expect(comparePrediction(curve).finding).toContain(`${Math.round(middle * 10) / 10}°C`);
  }
});

it("accepts single taps and freehand backtracking while holding the endpoints fixed", () => {
  const points = new Map<number, number>();
  const middle = penPoint(.5,.5), earlier = penPoint(.25,0);
  addPenPoint(points,middle);
  expect(temperatureAt(drawnCurve(points),10)).toBe(50);
  addPenPoint(points,earlier,middle);
  expect(temperatureAt(drawnCurve(points),7.5)).toBe(65);
  addPenPoint(points,penPoint(1,-1),earlier);
  addPenPoint(points,penPoint(-1,2));
  const curve = drawnCurve(points);
  expect(curve[0]).toBe(80);
  expect(curve.at(-1)).toBe(35);
  expect(curve.every(t => t >= 20 && t <= 80)).toBe(true);
});
