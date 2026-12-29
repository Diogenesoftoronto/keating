import { describe, expect, test } from "bun:test";
import { between, columnsFor, fromBattery, lanesBetween, toLamp, track, wirePath, type Box, type Point } from "../components/arcade/trace/wiring";

/** A grid of cards the way the board lays them out: even columns, rows as tall as their tallest card. */
function grid(columns: number, rows: number, gap = 34, rowGap = gap): { boxes: Box[]; field: { w: number; h: number } } {
  const boxes = Array.from({ length: columns * rows }, (_, index) => ({ x: gap + (index % columns) * (120 + gap), y: 90 + Math.floor(index / columns) * (60 + rowGap), w: 120, h: 60 }));
  return { boxes, field: { w: columns * (120 + gap) + gap, h: 90 + rows * (60 + rowGap) + 80 } };
}

/** Whether any stretch of the route runs through the inside of a card. */
function crosses(route: readonly Point[], box: Box): boolean {
  return route.slice(1).some((to, index) => {
    const from = route[index];
    const [left, right] = [Math.min(from.x, to.x), Math.max(from.x, to.x)], [top, bottom] = [Math.min(from.y, to.y), Math.max(from.y, to.y)];
    return right > box.x + 1 && left < box.x + box.w - 1 && bottom > box.y + 1 && top < box.y + box.h - 1;
  });
}
const squared = (route: readonly Point[]) => route.slice(1).every((to, index) => Math.abs(to.x - route[index].x) < 0.5 || Math.abs(to.y - route[index].y) < 0.5);

describe("Trace wiring", () => {
  test("lanes run between the cards and round the outside", () => {
    const { boxes, field } = grid(3, 2);
    const { xs, ys } = lanesBetween(boxes, field);
    expect(xs).toHaveLength(4);
    expect(ys).toHaveLength(3);
    for (const box of boxes) {
      expect(xs.some(x => x > box.x && x < box.x + box.w)).toBe(false);
      expect(ys.some(y => y > box.y && y < box.y + box.h)).toBe(false);
    }
  });

  test("wire keeps to the lanes from any card to any other, on every track", () => {
    for (const [columns, rows, rowGap] of [[1, 3], [2, 2], [2, 2, 96], [2, 4], [3, 2], [4, 2]]) {
      const { boxes, field } = grid(columns, rows, 34, rowGap), lanes = lanesBetween(boxes, field), hops = boxes.length + 1;
      for (const from of boxes) for (const to of boxes) if (from !== to) for (const hop of [0, 3, hops - 1]) {
        const route = between(from, to, lanes, track(Math.min(hop, hops - 1), hops, lanes.reach));
        expect(route[0]).toEqual({ x: from.x + from.w, y: from.y + from.h / 2 });
        expect(route.at(-1)).toEqual({ x: to.x, y: to.y + to.h / 2 });
        expect(squared(route)).toBe(true);
        expect(boxes.filter(box => crosses(route, box))).toEqual([]);
      }
    }
  });

  test("the battery reaches every first card and every last card reaches the lamp", () => {
    const { boxes, field } = grid(3, 3), lanes = lanesBetween(boxes, field);
    const battery = { x: 40, y: 40 }, lamp = { x: field.w - 40, y: field.h - 60 };
    for (const box of boxes) {
      const out = fromBattery(battery, box, lanes, { x: -10, y: -10 }), home = toLamp(box, lamp, lanes, { x: 10, y: 10 });
      expect(out[0]).toEqual(battery);
      expect(home.at(-1)).toEqual(lamp);
      for (const route of [out, home]) {
        expect(squared(route)).toBe(true);
        expect(boxes.filter(other => crosses(route, other))).toEqual([]);
      }
    }
  });

  test("every hop has a track of its own that stays inside its lane", () => {
    const { boxes, field } = grid(4, 2), { reach } = lanesBetween(boxes, field), hops = 9;
    const tracks = Array.from({ length: hops }, (_, hop) => track(hop, hops, reach));
    for (const axis of ["x", "y"] as const) {
      expect(new Set(tracks.map(at => at[axis])).size).toBe(hops);
      expect(Math.max(...tracks.map(at => Math.abs(at[axis])))).toBeLessThanOrEqual(reach[axis]);
    }
    expect(track(0, 1, reach)).toEqual({ x: 0, y: 0 });
  });

  test("rows set far apart give the wires more room, and the outer lanes stay by the cards", () => {
    const near = lanesBetween(grid(2, 2).boxes, grid(2, 2).field), far = lanesBetween(grid(2, 2, 34, 96).boxes, grid(2, 2, 34, 96).field);
    const apart = (lanes: typeof near) => track(1, 5, lanes.reach).y - track(0, 5, lanes.reach).y;
    expect(apart(far)).toBeGreaterThan(apart(near));
    expect(grid(2, 2, 34, 96).boxes[0].y - far.ys[0]).toBeLessThanOrEqual(28);
  });

  test("corners are rounded and the ends stay where the pins are", () => {
    expect(wirePath([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }], 8)).toBe("M0 0L42 0Q50 0 50 8L50 40");
    // A short jog never bends past its own middle.
    expect(wirePath([{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 40 }], 8)).toBe("M0 0L3 0Q6 0 6 3L6 40");
    expect(wirePath([{ x: 3, y: 3 }])).toBe("");
  });

  test("a wide board never leaves one card alone on a row when it can help it", () => {
    for (let count = 3; count <= 8; count++) {
      const columns = columnsFor(count, 860, 40);
      expect(count % columns === 1).toBe(false);
      expect(columnsFor(count, 360, 40)).toBe(2);
    }
    expect(columnsFor(6, 320, 110)).toBe(1);
  });
});
