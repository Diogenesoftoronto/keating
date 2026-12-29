import { describe, expect, test } from "bun:test";
import { Film, Recording } from "../components/code-explainer/film";

/** A frame that keeps its own time and answers a moment late, as the real one does. */
function filmed(total = 100) {
	let now = 0;
	const frame = { at: 0, moving: false, shown: [] as Array<{ at: number; moving: boolean }> };
	const replies: Array<{ due: number; report: { at: number; moving: boolean; answers?: number } }> = [];
	const inbox: Array<{ due: number; id: number; at: number; moving: boolean }> = [];
	const film = new Film(total, { show: (id, at, moving) => { frame.shown.push({ at, moving }); inbox.push({ due: now + 20, id, at, moving }); } }, () => now);
	/** Runs the frame, its messages and anything else that keeps time. */
	const run = (ms: number, tick?: (ms: number) => void) => {
		for (let spent = 0; spent < ms; spent += 20) {
			now += 20;
			tick?.(20);
			if (frame.moving) frame.at = Math.min(total, frame.at + 0.02);
			while (inbox[0] && inbox[0].due <= now) {
				const { id, at, moving } = inbox.shift()!;
				Object.assign(frame, { at, moving });
				replies.push({ due: now + 20, report: { at, moving, answers: id } });
			}
			if (now % 80 === 0) replies.push({ due: now + 20, report: { at: frame.at, moving: frame.moving } });
			while (replies[0] && replies[0].due <= now) film.report(replies.shift()!.report);
		}
	};
	return { film, frame, run };
}

/** An audio element that plays in the time it is given. */
function player(duration = 100) {
	const audio = {
		HAVE_FUTURE_DATA: 3, currentTime: 0, duration, paused: true, ended: false, seeking: false, readyState: 4, error: null as unknown, plays: 0,
		blocked: undefined as Error | undefined,
		onpause: null as null | (() => void), onplay: null as null | (() => void), onerror: null as null | (() => void),
		play() {
			audio.plays++;
			if (audio.blocked) return Promise.reject(audio.blocked);
			audio.paused = false; audio.ended = false;
			return Promise.resolve();
		},
		pause() { audio.paused = true; },
		tick(ms: number) {
			if (audio.paused || audio.readyState < 3) return;
			audio.currentTime = Math.min(audio.duration, audio.currentTime + ms / 1000);
			if (audio.currentTime >= audio.duration) { audio.ended = true; audio.paused = true; }
		},
	};
	return audio;
}

function narrated(total = 100, duration = total) {
	const parts = filmed(total);
	const audio = player(duration);
	const events: string[] = [];
	parts.film.speakWith(new Recording(audio as unknown as HTMLAudioElement, {
		stopped: () => { events.push("stopped"); parts.film.pause(); }, started: () => { events.push("started"); parts.film.play(); }, failed: () => events.push("failed"),
	}));
	return { ...parts, audio, events, run: (ms: number) => parts.run(ms, audio.tick) };
}

describe("a silent film", () => {
	test("plays, pauses where it is and goes on from there", () => {
		const { film, frame, run } = filmed();
		film.play();
		run(2_000);
		expect(film.snapshot().at).toBeGreaterThan(1.7);
		film.pause();
		const { at } = film.snapshot();
		run(1_000);
		expect(film.snapshot()).toEqual({ at, playing: false });
		expect(frame).toMatchObject({ at, moving: false });
		film.play();
		run(1_000);
		expect(film.snapshot().at).toBeGreaterThan(at + 0.7);
	});

	test("a jump while it plays carries on from the new place, and one while it stands still stays still", () => {
		const { film, frame, run } = filmed();
		film.seek(40);
		run(400);
		expect(frame).toMatchObject({ at: 40, moving: false });
		film.play();
		run(400);
		film.seek(70);
		run(1_000);
		expect(film.snapshot().playing).toBe(true);
		expect(film.snapshot().at).toBeGreaterThan(70.4);
		expect(film.snapshot().at).toBeLessThan(71);
	});

	test("dragging holds the picture still until the pointer rests", () => {
		const { film, frame, run } = filmed();
		film.play();
		run(400);
		for (let at = 10; at < 20; at++) { film.seek(at); run(60); expect(frame.moving).toBe(false); }
		run(600);
		expect(frame.moving).toBe(true);
		expect(film.snapshot().at).toBeGreaterThan(19);
	});

	test("ends once, stays on its last frame, and starts over when played again", () => {
		const { film, frame, run } = filmed(3);
		film.play();
		run(4_000);
		expect(film.snapshot()).toEqual({ at: 3, playing: false });
		expect(frame).toMatchObject({ at: 3, moving: false });
		film.play();
		run(500);
		expect(film.snapshot().at).toBeLessThan(1);
		expect(film.snapshot().playing).toBe(true);
	});

	test("a frame that loads again, for another theme, comes back to the same moment", () => {
		const { film, frame, run } = filmed();
		film.play();
		run(3_000);
		const before = film.snapshot().at;
		Object.assign(frame, { at: 0, moving: false });
		run(500);
		expect(film.snapshot().at).toBeGreaterThan(before - 0.1);
		expect(frame.moving).toBe(true);
		film.pause();
		run(100);
		Object.assign(frame, { at: 0, moving: false });
		run(300);
		expect(frame.at).toBeCloseTo(film.snapshot().at, 5);
	});

	test("starting one film pauses the one that was playing", () => {
		const [first, second] = [filmed(), filmed()];
		first.film.play();
		second.film.play();
		expect(first.film.snapshot().playing).toBe(false);
		expect(second.film.snapshot().playing).toBe(true);
	});

	test("sends one command for each change, however slowly the frame answers", () => {
		const { film, frame, run } = filmed();
		film.play();
		run(5_000);
		film.pause();
		run(1_000);
		expect(frame.shown.map((command) => command.moving)).toEqual([true, false]);
	});
});

describe("a film with a recording", () => {
	test("starts, pauses and jumps together with its sound", () => {
		const { film, audio, run } = narrated();
		film.play();
		run(2_000);
		expect(Math.abs(film.snapshot().at - audio.currentTime)).toBeLessThan(0.3);
		film.pause();
		expect(audio.paused).toBe(true);
		film.seek(50);
		run(300);
		expect(audio.paused).toBe(true);
		film.play();
		run(1_000);
		expect(audio.currentTime).toBeGreaterThan(50.8);
		film.seek(20);
		expect(audio.paused).toBe(true);
		run(1_000);
		expect(audio.paused).toBe(false);
		expect(audio.currentTime).toBeGreaterThan(20.5);
		expect(Math.abs(film.snapshot().at - audio.currentTime)).toBeLessThan(0.3);
	});

	test("moves the picture, never the sound, when the two drift apart", () => {
		const { film, frame, audio, run } = narrated();
		film.play();
		run(1_000);
		frame.at -= 0.6; // The page was busy and dropped frames.
		const heard = audio.currentTime;
		run(300);
		expect(audio.currentTime).toBeCloseTo(heard + 0.3, 1);
		expect(audio.plays).toBe(1);
		expect(Math.abs(frame.at - audio.currentTime)).toBeLessThan(0.25);
	});

	test("does not touch a picture that is only a little off", () => {
		const { film, frame, run } = narrated();
		film.play();
		run(1_000);
		const commands = frame.shown.length;
		frame.at -= 0.15;
		run(2_000);
		expect(frame.shown).toHaveLength(commands);
	});

	test("waits for a recording that is still loading, or runs dry on the way", () => {
		const { film, frame, audio, run } = narrated();
		audio.readyState = 1;
		film.play();
		run(1_000);
		expect(frame.moving).toBe(false);
		expect(film.snapshot()).toEqual({ at: 0, playing: true });
		audio.readyState = 4;
		run(1_000);
		expect(frame.moving).toBe(true);
		audio.readyState = 2;
		run(1_000);
		const held = film.snapshot().at;
		expect(frame.moving).toBe(false);
		audio.readyState = 4;
		run(500);
		expect(film.snapshot().at).toBeGreaterThan(held + 0.2);
	});

	test("carries on without sound when the recording cannot be played, and says so once", async () => {
		const { film, audio, events, run } = narrated();
		audio.blocked = new DOMException("Playing was not allowed", "NotAllowedError");
		film.play();
		await Promise.resolve();
		run(1_000);
		expect(events).toEqual(["failed"]);
		expect(film.snapshot().at).toBeGreaterThan(0.7);
		film.pause();
		film.play();
		run(500);
		expect(events).toEqual(["failed"]);
	});

	test("does not take a quick pause for a failure", async () => {
		const { film, audio, events } = narrated();
		audio.blocked = new DOMException("The play() request was interrupted", "AbortError");
		film.play();
		film.pause();
		await Promise.resolve();
		expect(events).toEqual([]);
	});

	test("follows a media key, and ignores events that arrive after it has moved on", () => {
		const { film, audio, events, run } = narrated();
		film.play();
		run(500);
		audio.paused = true;
		audio.onpause!();
		expect(film.snapshot().playing).toBe(false);
		audio.paused = false;
		audio.onplay!();
		expect(film.snapshot().playing).toBe(true);
		film.pause();
		audio.onplay!(); // The event of the earlier start, late.
		expect(film.snapshot().playing).toBe(false);
		film.play();
		audio.onpause!(); // And that of the pause.
		expect(film.snapshot().playing).toBe(true);
		expect(events).toEqual(["stopped", "started"]);
	});

	test("finishes on its own when the recording is shorter than the picture", () => {
		const { film, frame, audio, run } = narrated(5, 4);
		film.play();
		run(6_000);
		expect(film.snapshot()).toEqual({ at: 5, playing: false });
		expect(frame.moving).toBe(false);
		// A place past the end of the sound must not start it again from the beginning.
		film.seek(4.5);
		film.play();
		run(200);
		expect(audio.currentTime).toBe(4);
		expect(film.snapshot().playing).toBe(true);
	});

	test("catches up with sound that went on while the page was hidden", () => {
		const { film, audio, run } = narrated();
		film.play();
		run(1_000);
		for (let ms = 0; ms < 20_000; ms += 20) audio.tick(20);
		run(400);
		expect(Math.abs(film.snapshot().at - audio.currentTime)).toBeLessThan(0.3);
		expect(film.snapshot().at).toBeGreaterThan(21);
	});
});
