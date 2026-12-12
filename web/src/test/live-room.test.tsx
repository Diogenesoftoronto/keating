import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import LiveRoom, { LIVE_ROOM_CLOSE_MS, liveRoomReach } from "../components/live/LiveRoom";
import { LIVE_MOMENT_MS } from "../keating/live-character";

describe("the room the live call opens in", () => {
	test("opens exactly as far as the farthest corner from the button", () => {
		// A button near the bottom right of a 1280 × 800 window: the far corner is the top left.
		expect(liveRoomReach({ x: 1180, y: 760 }, 1280, 800)).toBe(Math.ceil(Math.hypot(1180, 760)));
		// From the middle, every corner is the same distance.
		expect(liveRoomReach({ x: 640, y: 400 }, 1280, 800)).toBe(Math.ceil(Math.hypot(640, 400)));
		// A point outside the window still covers it.
		expect(liveRoomReach({ x: -40, y: 900 }, 390, 800)).toBe(Math.ceil(Math.hypot(430, 900)));
	});

	test("the reach always covers every corner of the window", () => {
		for (const [x, y, width, height] of [[10, 10, 390, 844], [380, 830, 390, 844], [700, 20, 1440, 900], [0, 450, 1440, 900]]) {
			const reach = liveRoomReach({ x, y }, width, height);
			for (const [cornerX, cornerY] of [[0, 0], [width, 0], [0, height], [width, height]]) {
				expect(reach).toBeGreaterThanOrEqual(Math.hypot(cornerX - x, cornerY - y));
			}
		}
	});

	test("is a labelled modal dialog that can take the keyboard", () => {
		const html = renderToStaticMarkup(<LiveRoom ended={false} onClosed={() => {}}><p>call</p></LiveRoom>);
		expect(html).toContain('role="dialog"');
		expect(html).toContain('aria-modal="true"');
		expect(html).toContain('aria-label="Live voice conversation"');
		expect(html).toContain('tabindex="-1"');
		expect(html).toContain("<p>call</p>");
		expect(html).not.toContain("data-closing");
	});

	test("the closing fits inside the goodbye, leaving the bot time to wave first", () => {
		expect(LIVE_ROOM_CLOSE_MS).toBeLessThan(LIVE_MOMENT_MS.leaving);
		expect(LIVE_MOMENT_MS.leaving - LIVE_ROOM_CLOSE_MS).toBeGreaterThanOrEqual(400);
	});
});
