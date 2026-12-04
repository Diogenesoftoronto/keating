import { describe, expect, it } from "bun:test";
import { createReplyWatch, type ReplyWatchTimers } from "../components/live/reply-watch";
import { liveStage, type LiveStageInput } from "../components/live/stage-state";

function fakeTimers() {
	let time = 0;
	let next = 1;
	const pending = new Map<number, { at: number; callback: () => void }>();
	const timers: ReplyWatchTimers = {
		now: () => time,
		setTimeout: (callback, ms) => { const id = next++; pending.set(id, { at: time + ms, callback }); return id; },
		clearTimeout: (handle) => { pending.delete(handle as number); },
	};
	return {
		timers,
		advance(ms: number) {
			const target = time + ms;
			for (;;) {
				const due = [...pending.entries()].filter(([, entry]) => entry.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
				if (!due) break;
				pending.delete(due[0]);
				time = due[1].at;
				due[1].callback();
			}
			time = target;
		},
	};
}

describe("reply watch", () => {
	it("says a reply is awaited once the learner goes quiet, and stops when Keating answers", () => {
		const clock = fakeTimers();
		const seen: boolean[] = [];
		const watch = createReplyWatch((waiting) => seen.push(waiting), {}, clock.timers);
		watch.learnerSpoke();
		clock.advance(300);
		expect(seen).toEqual([]);
		watch.learnerSpoke(); // still talking: the quiet window restarts
		clock.advance(600);
		expect(seen).toEqual([]);
		clock.advance(200);
		expect(seen).toEqual([true]);
		watch.keatingResponded();
		expect(seen).toEqual([true, false]);
	});

	it("never leaves the surface thinking forever", () => {
		const clock = fakeTimers();
		const seen: boolean[] = [];
		const watch = createReplyWatch((waiting) => seen.push(waiting), { quietMs: 100, ceilingMs: 5000 }, clock.timers);
		watch.learnerSpoke();
		clock.advance(100);
		expect(seen).toEqual([true]);
		clock.advance(5000);
		expect(seen).toEqual([true, false]);
	});

	it("ignores a learner transcript that lags behind Keating's own words", () => {
		const clock = fakeTimers();
		const seen: boolean[] = [];
		const watch = createReplyWatch((waiting) => seen.push(waiting), { quietMs: 100 }, clock.timers);
		watch.keatingResponded();
		clock.advance(400);
		watch.learnerSpoke();
		clock.advance(2000);
		expect(seen).toEqual([]);
		// A real follow-up after the lag window is a new question.
		watch.learnerSpoke();
		clock.advance(100);
		expect(seen).toEqual([true]);
	});

	it("reset drops a pending wait", () => {
		const clock = fakeTimers();
		const seen: boolean[] = [];
		const watch = createReplyWatch((waiting) => seen.push(waiting), { quietMs: 100 }, clock.timers);
		watch.learnerSpoke();
		watch.reset();
		clock.advance(1000);
		expect(seen).toEqual([]);
	});
});

const base: LiveStageInput = {
	phase: "live", speechState: "listening", muted: false, toolRunning: false, awaitingReply: false, audioBlocked: false,
};

describe("live stage", () => {
	it("makes listening, thinking and speaking three different pictures and labels", () => {
		const listening = liveStage(base);
		const thinking = liveStage({ ...base, awaitingReply: true });
		const speaking = liveStage({ ...base, speechState: "speaking" });
		expect(new Set([listening.visual, thinking.visual, speaking.visual]).size).toBe(3);
		expect(new Set([listening.label, thinking.label, speaking.label]).size).toBe(3);
	});

	it("shows thinking without a tool, which is the only case GPT Live ever has", () => {
		expect(liveStage({ ...base, awaitingReply: true, toolRunning: false }).visual).toBe("thinking");
		expect(liveStage({ ...base, toolRunning: true }).visual).toBe("working");
	});

	it("never shows speaking while the browser blocks sound", () => {
		const stage = liveStage({ ...base, speechState: "speaking", audioBlocked: true });
		expect(stage.visual).not.toBe("speaking");
		expect(stage.label).toBe("sound is off");
	});

	it("says sound is off even when the provider never reports speaking", () => {
		// GPT Live only reports speaking once audio can actually play.
		expect(liveStage({ ...base, audioBlocked: true }).label).toBe("sound is off");
		expect(liveStage({ ...base, audioBlocked: true, awaitingReply: true }).label).toBe("sound is off");
	});

	// A session the provider has closed, while the learner has not pressed End:
	//
	//   | provider side             | stage         | header       | clock | mic      | transcript | End   |
	//   | ends the session normally | not connected | Disconnected | stops | disabled | kept       | saves |
	//   | ends it with an error     | the same, plus the error card as before                        |
	//   | the network drops         | the same as with an error                                      |
	//   | learner is mid-sentence   | the same; the unfinished caption stays and is saved            |
	it("never shows listening, thinking or speaking once the session has closed", () => {
		const closed = { ...base, speechState: "closed" as const };
		for (const extra of [{}, { awaitingReply: true }, { toolRunning: true }, { muted: true }, { audioBlocked: true }]) {
			expect(liveStage({ ...closed, ...extra })).toEqual({ visual: "idle", label: "not connected" });
		}
	});

	it("keeps connection and mute states readable", () => {
		expect(liveStage({ ...base, phase: "connecting" })).toEqual({ visual: "connecting", label: "connecting" });
		// Handed over, but the provider cannot hear the learner yet.
		expect(liveStage({ ...base, speechState: "connecting" })).toEqual({ visual: "connecting", label: "connecting" });
		expect(liveStage({ ...base, phase: "failed" }).label).toBe("not connected");
		expect(liveStage({ ...base, phase: "ended" }).label).toBe("ended");
		expect(liveStage({ ...base, muted: true })).toEqual({ visual: "idle", label: "microphone muted" });
	});
});
