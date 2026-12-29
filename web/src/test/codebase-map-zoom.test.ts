import { describe, expect, test } from "bun:test";
import { PLATE_SPACE, type PlacedBox } from "../../../shared/codebase/index.js";
import { boxTowards, fit, pictureIn, zoomFrames } from "../components/codebase/atlas/zoom";
import { codebaseMap } from "../keating/codebase/map";
import { INDEX } from "./fixtures/codebase";

const read = (frame: Keyframe) => {
	const [, x, y, scale] = /translate\((\S+)px, (\S+)px\) scale\((\S+)\)/.exec(String(frame.transform))!.map(Number);
	return { x: x!, y: y!, scale: scale! };
};

describe("zooming between levels", () => {
	const picture = { x: 210, y: 96, scale: 0.22 };

	test("the inner level lies exactly on its picture at every moment, in and out, scrolled or not", () => {
		for (const direction of ["in", "out"] as const) for (const scrolled of [0, -180, 60]) {
			const { outer, inner } = zoomFrames(picture, direction, scrolled);
			outer.forEach((frame, step) => {
				const [around, within] = [read(frame), read(inner[step]!)];
				expect(around.x + picture.x * around.scale).toBeCloseTo(within.x, 6);
				expect(around.y + picture.y * around.scale).toBeCloseTo(within.y, 6);
				expect(picture.scale * around.scale).toBeCloseTo(within.scale, 6);
			});
		}
	});

	test("the level that stays ends at rest, and the one that leaves starts where it stood", () => {
		const into = zoomFrames(picture, "in", -180);
		expect(read(into.outer[0]!)).toEqual({ x: 0, y: -180, scale: 1 });
		expect(read(into.inner.at(-1)!)).toEqual({ x: 0, y: 0, scale: 1 });
		const back = zoomFrames(picture, "out", 90);
		expect(read(back.inner[0]!)).toEqual({ x: 0, y: 90, scale: 1 });
		expect(read(back.outer.at(-1)!)).toMatchObject({ scale: 1 });
		expect(back.outer.at(-1)!.opacity).toBe(1);
	});

	test("a box is found through every level around it", () => {
		const map = codebaseMap(INDEX);
		const [box] = map.layout("", PLATE_SPACE).boxes;
		expect(pictureIn(map, "", box!.id, PLATE_SPACE)).toEqual(fit(box!.inner, map.layout(box!.id, PLATE_SPACE)));
		expect(pictureIn(map, "", "", PLATE_SPACE)).toEqual({ x: 0, y: 0, scale: 1 });
		expect(pictureIn(map, box!.id, "", PLATE_SPACE)).toBeUndefined();
		expect(pictureIn(map, "", "nowhere", PLATE_SPACE)).toBeUndefined();
	});
});

describe("moving between boxes with the arrow keys", () => {
	const part = { x: 0, y: 0, width: 1, height: 1 };
	const at = (id: string, x: number, y: number): PlacedBox => ({ id, x, y, width: 100, height: 60, words: part, inner: part, beside: false });
	const boxes = [at("a", 0, 0), at("b", 120, 0), at("c", 10, 100), at("d", 240, 100)];
	test("leads to the closest box that way, and nowhere past the edge", () => {
		expect(boxTowards(boxes, "a", "ArrowRight")).toBe("b");
		expect(boxTowards(boxes, "a", "ArrowDown")).toBe("c");
		expect(boxTowards(boxes, "c", "ArrowRight")).toBe("d");
		expect(boxTowards(boxes, "d", "ArrowUp")).toBe("b");
		expect(boxTowards(boxes, "a", "ArrowLeft")).toBeUndefined();
		expect(boxTowards(boxes, "a", "Enter")).toBeUndefined();
		expect([boxTowards(boxes, "c", "Home"), boxTowards(boxes, "c", "End")]).toEqual(["a", "d"]);
	});
});
