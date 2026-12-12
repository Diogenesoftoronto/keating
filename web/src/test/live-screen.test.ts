import { expect, test } from "bun:test";
import { screenPose } from "../components/live/bot-face";
import { surpriseFrame } from "../components/live/bot-surprises";
import { liveFace } from "../keating/live-character";

test("the CRT expression eases into a grin and closes its mouth during silence", () => {
	const levels = { input: 0, output: 0 };
	const silent = liveFace("speaking", "learner", 1, levels, true);
	const neutral = screenPose(silent, "speaking", undefined, 0);
	expect(neutral.mouthOpen).toBe(0);
	const grin = liveFace("celebrating", "learner", 1, levels, true);
	const transition = screenPose(grin, "celebrating", neutral, 1 / 60);
	expect(transition.arc).toBeGreaterThan(0);
	expect(transition.arc).toBeLessThan(1);
	expect(screenPose(grin, "celebrating", neutral, 0).arc).toBe(1);
	expect(screenPose(silent, "speaking", transition, 0.2).mouthOpen).toBeLessThan(0.01);
});

test("chest keys release, reduced motion stays still, and both effects expire", () => {
	for (const name of ["Disco", "Aquarium"] as const) {
		const active = { name, start: 2000 };
		expect(surpriseFrame(active, 2001, true)?.pressed).toBe(true);
		expect(surpriseFrame(active, 2300, true)?.pressed).toBe(false);
		expect(surpriseFrame(active, 2300, false)).toEqual(surpriseFrame(active, 5700, false));
		expect(surpriseFrame(active, 6000, true)).toBeUndefined();
	}
	expect(surpriseFrame({name:"Disco", start:0}, 625, true)?.beat).toBeCloseTo(1);
	expect(surpriseFrame({name:"Aquarium", start:0}, 625, true)?.beat).toBe(0);
});
