import { expect, test } from "bun:test";
import { reactToLesson, seat, type LessonEvent } from "../components/companion/reactions";
import type { Temperament } from "../keating/habits/bot-look";
import { TEMPERAMENTS } from "../keating/habits/look-catalog";
import { readMode, saveMode, preferenceKey } from "../components/companion/CompanionSetting";
import { faceRectangle } from "../components/companion/PixelScreen";
import metadata from "../../../docs/design/2026-11-19-review-chat-mockups/src/assets/bots.json";

test("each event replaces the last and duplicate deliveries do not advance the cheers", () => {
	let current = seat;
	for (const [i, sprite] of (
		["celebrating", "clapping", "thumbs-up", "nodding", "celebrating"] as const
	).entries()) {
		current = reactToLesson(current, "right", "grade" + i, "lively", false, false);
		expect(current.reaction?.sprite).toBe(sprite);
		expect(reactToLesson(current, "right", "grade" + i, "lively", false, false)).toBe(current);
	}
	const wrong = reactToLesson(current, "wrong", "wrong", "lively", false, true);
	expect(wrong.reaction).toMatchObject({ sprite: "head-shake", next: "hint", animate: false });
	expect(reactToLesson(wrong, "material", "new", "lively", false, false).reaction?.sprite).toBe("carrying");
});
test("each manner takes the same grade in its own way, and only the grade", () => {
	const takes = (temperament: Temperament, events: readonly LessonEvent[]) => {
		let current = seat;
		return events.map((event, i) => {
			current = reactToLesson(current, event, `grade${i}`, "lively", false, false, temperament);
			return [current.reaction?.sprite, current.reaction?.next].filter(Boolean).join(" then ");
		});
	};
	const grades = ["right", "partial", "wrong", "right", "right"] as const;
	expect(takes("spirited", grades)).toEqual(["celebrating", "shrug", "head-shake then hint", "clapping", "thumbs-up"]);
	expect(takes("gentle", grades)).toEqual(["nodding", "hint", "hint", "nodding", "nodding"]);
	expect(takes("theatrical", grades)).toEqual(["trophy", "shrug", "dizzy then hint", "dancing", "trophy"]);
	const everythingElse = ["sent", "thinking", "typing", "reply", "failure", "material", "idle", "return", "offline", "break"] as const;
	expect(takes("gentle", everythingElse)).toEqual(takes("spirited", everythingElse));
	expect(takes("theatrical", everythingElse)).toEqual(takes("spirited", everythingElse));
	// What the workshop promises about each manner is what he does.
	expect(TEMPERAMENTS.map(({ id }) => id)).toEqual(["spirited", "gentle", "theatrical"]);
});
test("typing, Calm and Off suppress reactions; Calm still reflects live work", () => {
	expect(reactToLesson(seat, "reply", "1", "lively", true, false).reaction).toBeNull();
	expect(reactToLesson(seat, "idle", "2", "calm", false, false).reaction).toBeNull();
	expect(reactToLesson(seat, "typing", "3", "calm", false, true).reaction).toMatchObject({
		sprite: "typing",
		animate: false,
	});
	expect(reactToLesson(seat, "thinking", "4", "off", false, false).reaction).toBeNull();
});
test("the setting round trips and falls back if storage is unavailable or corrupt", () => {
	const map = new Map<string, string>();
	const store = {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => {
			map.set(k, v);
		},
	};
	for (const mode of ["off", "calm", "lively"] as const) {
		saveMode(mode, store);
		expect(readMode(store)).toBe(mode);
	}
	map.set(preferenceKey, "broken");
	expect(readMode(store)).toBe("lively");
	expect(
		readMode({
			getItem() {
				throw Error();
			},
		}),
	).toBe("lively");
});
test("all sixteen screen overlays track the authored frame including its 5px bleed", () => {
	for (const state of ["blank-sitting", "blank-idle"] as const)
		metadata.screens[state].forEach(([x, y, w, h], i) => {
			expect(faceRectangle(state, i, 128)).toEqual({
				left: (x - 5) / 2,
				top: (y - 5) / 2,
				width: (w + 10) / 2,
				height: (h + 10) / 2,
			});
		});
});
