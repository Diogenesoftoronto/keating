import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { planTiming, sentenceAt, type SpokenSentence } from "../../../shared/code-explainer/index.js";
import { Film, Recording } from "../components/code-explainer/film";
import { chooseVoice, Reader } from "../components/code-explainer/reader";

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
	return { film, frame, run, clock: () => now };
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

class Utterance {
	voice: unknown; lang = ""; rate = 1;
	onstart: null | (() => void) = null; onend: null | (() => void) = null; onerror: null | ((event: { error: string }) => void) = null;
	constructor(readonly text: string) {}
}

/** The browser's synthesiser. It talks at its own speed, and what it reports arrives a moment late. */
function synthesiser({ wordsPerMinute = 150, begins = true, ends = true, tells = true } = {}) {
	const late: Array<() => void> = [];
	const queue: Array<{ utterance: Utterance; wait: number; left: number }> = [];
	const speech = {
		begun: [] as string[], ended: [] as string[], cancels: 0,
		get speaking() { return queue.length > 0 && begins; },
		get pending() { return queue.length > (begins ? 1 : 0); },
		speak(utterance: Utterance) { queue.push({ utterance, wait: 120, left: utterance.text.split(" ").length * 60_000 / wordsPerMinute }); },
		cancel() {
			speech.cancels++;
			for (const { utterance } of queue.splice(0)) late.push(() => utterance.onerror?.({ error: "interrupted" }));
		},
		/** Another part of the page reads something, as a quiz or a reply in the chat does. */
		interrupt(text: string) { speech.cancel(); speech.speak(new Utterance(text)); },
		tick(ms: number) {
			for (const tell of late.splice(0)) tell();
			const [first] = queue;
			if (!first || !begins) return;
			const { utterance } = first;
			if (first.wait > 0) {
				first.wait -= ms;
				if (first.wait > 0) return;
				speech.begun.push(utterance.text);
				if (tells) late.push(() => utterance.onstart?.());
			} else if ((first.left -= ms) <= 0 && ends) {
				queue.shift();
				speech.ended.push(utterance.text);
				if (tells) late.push(() => utterance.onend?.());
			}
		},
	};
	return speech;
}

const SCRIPT = [
	"The flag decides where the server may read. It starts in `main.ts`, as one more setting. Nothing else knows about it.",
	"Every path is checked twice. First as text, and then again at its real location on the disk.",
	"So a link that leads outside is refused. Can you say why?",
];

function readAloud(faults: Parameters<typeof synthesiser>[0] = {}) {
	const timing = planTiming({ scenes: SCRIPT.map((narration, index) => ({ id: `s${index}`, title: "One", narration, layout: { type: "title" } })) });
	const parts = filmed(timing.total);
	const speech = synthesiser(faults);
	const events: string[] = [];
	const sentences: SpokenSentence[] = [];
	for (let next = sentenceAt(timing, 0); next; next = sentenceAt(timing, next.end)) sentences.push(next);
	parts.film.speakWith(new Reader(timing, { lang: "en-US" } as SpeechSynthesisVoice, {
		stopped: () => { events.push("stopped"); parts.film.pause(); }, failed: () => events.push("failed"),
	}, speech as unknown as SpeechSynthesis, parts.clock));
	const run = (ms: number, tick?: () => void) => parts.run(ms, (step) => { speech.tick(step); tick?.(); });
	return { ...parts, timing, speech, events, sentences, run };
}

const SPOKEN = [
	"The flag decides where the server may read.", "It starts in main dot T S, as one more setting.", "Nothing else knows about it.",
	"Every path is checked twice.", "First as text, and then again at its real location on the disk.",
	"So a link that leads outside is refused.", "Can you say why?",
];

describe("a film the browser reads aloud", () => {
	beforeAll(() => { Object.defineProperty(globalThis, "SpeechSynthesisUtterance", { configurable: true, value: Utterance }); });
	afterAll(() => { Reflect.deleteProperty(globalThis, "SpeechSynthesisUtterance"); });

	for (const [voice, wordsPerMinute] of [["a voice in a hurry", 260], ["a voice as fast as planned", 150], ["a slow voice", 90]] as const) {
		test(`${voice} says every sentence once, each while the film shows it`, () => {
			const { film, speech, sentences, timing, events, run } = readAloud({ wordsPerMinute });
			film.play();
			const begun: number[] = [], ended: number[] = [];
			run(150_000, () => {
				if (speech.begun.length > begun.length) begun.push(film.snapshot().at);
				if (speech.ended.length > ended.length) ended.push(film.snapshot().at);
			});
			expect(speech.begun).toEqual(SPOKEN);
			expect(speech.ended).toEqual(SPOKEN);
			sentences.forEach(({ start, until }, index) => {
				// The first one is handed over inside the click, as some browsers demand.
				expect(Math.abs(begun[index]! - (index ? start : 0))).toBeLessThan(0.15);
				expect(ended[index]).toBeLessThan(until + 0.1);
			});
			expect(film.snapshot()).toEqual({ at: timing.total, playing: false });
			expect({ cancels: speech.cancels, events }).toEqual({ cancels: 0, events: [] });
		});
	}

	test("the picture holds still for a voice that is not done, and moves on when it is", () => {
		const { film, frame, speech, sentences, run } = readAloud({ wordsPerMinute: 60 });
		film.play();
		run(6_000);
		expect(speech.ended).toEqual([]);
		expect(frame.moving).toBe(false);
		expect(film.snapshot().playing).toBe(true);
		expect(film.snapshot().at).toBeGreaterThan(sentences[0]!.end);
		expect(film.snapshot().at).toBeLessThan(sentences[1]!.start);
		run(3_500);
		expect(speech.begun).toEqual(SPOKEN.slice(0, 2));
		expect(frame.moving).toBe(true);
	});

	test("a pause silences it at once, and it goes on with the words that were left", () => {
		const { film, speech, run } = readAloud();
		film.play();
		run(2_000);
		film.pause();
		expect(speech.speaking).toBe(false);
		run(2_000);
		expect(speech.begun).toHaveLength(1);
		film.play();
		run(300);
		expect(speech.begun).toHaveLength(2);
		expect(SPOKEN[0]!.endsWith(speech.begun[1]!)).toBe(true);
		expect(speech.begun[1]!.length).toBeLessThan(SPOKEN[0]!.length);
		run(6_000);
		expect(speech.begun[2]).toBe(SPOKEN[1]!);
	});

	test("a jump cuts it short, and it reads on from the new place", () => {
		const { film, speech, sentences, run } = readAloud();
		film.seek(sentences[3]!.start);
		run(1_000);
		expect(speech.begun).toEqual([]);
		film.play();
		run(500);
		expect(speech.begun).toEqual([SPOKEN[3]!]);
		film.seek(sentences[5]!.start - 0.4);
		expect(speech.speaking).toBe(false);
		run(1_000);
		expect(speech.begun).toEqual([SPOKEN[3]!, SPOKEN[5]!]);
	});

	test("gets through the film in a browser that never says when a voice begins or ends", () => {
		const { film, speech, events, timing, run } = readAloud({ tells: false });
		film.play();
		run(60_000);
		expect(speech.begun).toEqual(SPOKEN);
		expect(film.snapshot().at).toBe(timing.total);
		expect(events).toEqual([]);
	});

	for (const [trouble, faults] of [["never begins", { begins: false }], ["never ends", { ends: false }]] as const) {
		test(`carries on without a voice that ${trouble}, and says so once`, () => {
			const { film, speech, events, timing, run } = readAloud(faults);
			film.play();
			run(60_000);
			expect(events).toEqual(["failed"]);
			expect(speech.speaking || speech.pending).toBe(false);
			expect(film.snapshot()).toEqual({ at: timing.total, playing: false });
			film.play();
			run(5_000);
			expect(events).toEqual(["failed"]);
			expect(film.snapshot().at).toBeGreaterThan(4.5);
		});
	}

	test("carries on in silence when the browser refuses to speak", () => {
		const { film, speech, events, run } = readAloud();
		const refused: Utterance[] = [];
		speech.speak = (utterance) => { refused.push(utterance); };
		film.play();
		refused[0]!.onerror!({ error: "not-allowed" });
		run(3_000);
		expect({ events, refused: refused.length }).toEqual({ events: ["failed"], refused: 1 });
		expect(film.snapshot().at).toBeGreaterThan(2.5);
	});

	test("pauses when another part of the page takes the voice, and leaves that one alone", () => {
		const { film, speech, events, run } = readAloud();
		film.play();
		run(2_000);
		speech.interrupt("The next question.");
		run(5_000);
		expect(events).toEqual(["stopped"]);
		expect(film.snapshot().playing).toBe(false);
		expect(speech.ended).toEqual(["The next question."]);
		film.play();
		run(300);
		expect(SPOKEN[0]!.endsWith(speech.begun.at(-1)!)).toBe(true);
	});

	test("waits for its turn when something else began to speak between two sentences", () => {
		const { film, frame, speech, events, sentences, run } = readAloud({ wordsPerMinute: 260 });
		film.play();
		while (!speech.ended.length) run(20);
		speech.speak(new Utterance(Array.from({ length: 30 }, () => "word").join(" ")));
		run(6_000);
		expect(frame.moving).toBe(false);
		expect(film.snapshot().at).toBeLessThan(sentences[1]!.start + 0.2);
		run(3_000);
		expect(speech.begun.at(-1)).toBe(SPOKEN[1]!);
		expect(events).toEqual([]);
	});
});

describe("the voice a film is read in", () => {
	const voice = (name: string, lang: string, rest: Partial<SpeechSynthesisVoice> = {}) => ({ name, lang, localService: true, default: false, voiceURI: name, ...rest }) as SpeechSynthesisVoice;

	test("speaks the film's language, and is one of the device's own", () => {
		const voices = [voice("Thomas", "fr-FR"), voice("Online", "en-US", { localService: false, default: true }), voice("Daniel", "en-GB"), voice("Samantha", "en-US")];
		expect(chooseVoice(voices, "en", "en-US")?.name).toBe("Samantha");
		expect(chooseVoice(voices, "en-GB", "en-US")?.name).toBe("Daniel");
		expect(chooseVoice(voices, "fr", "en-US")?.name).toBe("Thomas");
		expect(chooseVoice(voices, "de", "en-US")).toBeUndefined();
		expect(chooseVoice([voices[1]!], "en", "en-US")).toBeUndefined();
		// Firefox on Linux.
		expect(chooseVoice([voice("Quiet", "en-US", { localService: false, voiceURI: "urn:moz-tts:speechd:Quiet?en-US" })], "en", "en-US")?.name).toBe("Quiet");
	});

	test("is not one of the joke voices when there is another, and is found however the tag is written", () => {
		expect(chooseVoice([voice("Albert", "en-US"), voice("Zarvox", "en-US"), voice("Karen", "en-AU")], "en", "en-US")?.name).toBe("Karen");
		expect(chooseVoice([voice("Android", "pt_BR")], "pt-BR", "en-US")?.name).toBe("Android");
		expect(chooseVoice([voice("Filipino", "fil-PH")], "fi", "en-US")).toBeUndefined();
	});
});
