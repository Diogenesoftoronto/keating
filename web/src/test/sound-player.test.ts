import { describe, expect, test } from "bun:test";
import { recordingsOf, takesOf } from "../keating/sound/catalogue";
import { onsetOf } from "../keating/sound/onset";
import { createSoundPlayer, MIX } from "../keating/sound/player";
import { DEFAULT_SOUND_SETTINGS, type SoundCategory, type SoundSettings } from "../keating/sound/settings";

/** A parameter that remembers where it was last told to go. */
class Param {
	value: number;
	moves: { to: number; at: number }[] = [];
	constructor(value = 0) { this.value = value; }
	setValueAtTime(to: number, at: number) { this.value = to; this.moves.push({ to, at }); return this; }
	linearRampToValueAtTime(to: number, at: number) { return this.setValueAtTime(to, at); }
	exponentialRampToValueAtTime(to: number, at: number) { return this.setValueAtTime(to, at); }
	setTargetAtTime(to: number, at: number) { return this.setValueAtTime(to, at); }
	cancelScheduledValues(at: number) { this.moves = this.moves.filter((move) => move.at < at); return this; }
}
class Node {
	into: Node[] = [];
	gain = new Param(1); frequency = new Param(); playbackRate = new Param(1); pan = new Param(); Q = new Param();
	threshold = new Param(); knee = new Param(); ratio = new Param(); attack = new Param(); release = new Param();
	buffer: { file?: string } | null = null;
	constructor(private started?: Node[]) {}
	connect(node: Node) { this.into.push(node); return node; }
	disconnect() { this.into = []; }
	start() { this.started?.push(this); }
	stop() {}
	/** The gain between this node and the speakers, all of them multiplied. */
	get loudness(): number { return this.gain.value * (this.into[0]?.loudness ?? 1); }
}

/** A player on a clock the test moves, with a context that only counts. */
function rig(settings: Partial<SoundSettings> = {}, { missing = () => false, allowed = () => true, random = 0.5 }: { missing?: (file: string) => boolean; allowed?: () => boolean; random?: number } = {}) {
	const contexts: ReturnType<typeof createContext>[] = [], loaded: string[] = [], started: Node[] = [];
	let now = 0, timers: { at: number; run: () => void }[] = [];
	function createContext() {
		const node = () => new Node();
		const buffer = (file?: string) => ({ file, duration: 1, sampleRate: 1000, getChannelData: () => new Float32Array(1000).fill(0.5) });
		const context = {
			currentTime: 0, sampleRate: 1000, state: "suspended", destination: new Node(),
			// Safari only starts a context from inside a gesture, and until then leaves the promise pending.
			resume: () => allowed() ? Promise.resolve().then(() => { context.state = "running"; }) : new Promise<void>(() => {}),
			suspend: async () => { context.state = "suspended"; },
			close: async () => { context.state = "closed"; },
			createGain: node, createBiquadFilter: node, createDynamicsCompressor: node, createStereoPanner: node,
			createOscillator: () => new Node(started), createBufferSource: () => new Node(started),
			createBuffer: () => buffer(), decodeAudioData: async (data: { file: string }) => buffer(data.file),
		};
		return context;
	}
	const player = createSoundPlayer({
		createContext: () => {
			const context = createContext();
			contexts.push(context);
			return context as unknown as AudioContext;
		},
		load: async (file) => {
			loaded.push(file);
			if (missing(file)) throw new Error("offline");
			return { file } as unknown as ArrayBuffer;
		},
		now: () => now,
		random: () => random,
		later: (run, ms) => {
			const timer = { at: now + ms, run };
			timers.push(timer);
			return () => { timers = timers.filter((other) => other !== timer); };
		},
	}, { ...DEFAULT_SOUND_SETTINGS, ...settings });
	/** Lets downloads and resumes finish, without moving the clock. */
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
	async function advance(ms: number) {
		now += ms;
		if (contexts[0]?.state === "running") contexts[0].currentTime += ms / 1000;
		for (const due of timers.filter((timer) => timer.at <= now)) { timers = timers.filter((timer) => timer !== due); due.run(); }
		await settle();
	}
	/** Plays a cue and says how many sources it started. */
	async function hear(play: () => void): Promise<number> {
		const before = started.length;
		play();
		await settle();
		return started.length - before;
	}
	return { player, contexts, loaded, started, settle, advance, hear };
}
/** A player that has been touched and has downloaded a category, so its cues start at once. */
async function ready(category: SoundCategory = "learning", settings: Partial<SoundSettings> = {}, options = {}) {
	const r = rig(settings, options);
	r.player.unlock();
	const first = { interface: "chat.send", learning: "quiz.complete", companion: "kit.paint", games: "arcade.tick", music: "arcade.win" }[category];
	r.player.play(first);
	await r.settle();
	await r.advance(5000);
	r.started.length = 0;
	return r;
}

describe("where a recording begins", () => {
	const begins = (samples: number[]) => onsetOf({ sampleRate: 1000, getChannelData: () => Float32Array.from(samples) });
	const quiet = (length: number, level: number) => Array<number>(length).fill(level);
	test("a run-up too soft to hear is skipped, and one that can be heard is kept", () => {
		expect(begins([...quiet(240, 0.03), ...quiet(40, 0.9)])).toBeCloseTo(0.237, 3);
		expect(begins([...quiet(240, 0.2), ...quiet(40, 0.9)])).toBe(0);
		expect(begins([...quiet(20, 0), ...quiet(40, 0.4)])).toBeCloseTo(0.017, 3);
	});
	test("silence and a file with next to nothing in it start at the start", () => {
		expect(begins(quiet(50, 0))).toBe(0);
		expect(begins([0.5])).toBe(0);
	});
});

describe("before a gesture", () => {
	test("a cue makes no context and downloads nothing", async () => {
		const { player, contexts, loaded, hear } = rig();
		expect(await hear(() => player.play("quiz.correct"))).toBe(0);
		expect(contexts).toHaveLength(0);
		expect(loaded).toEqual([]);
	});
	test("the first gesture makes the one context, and a cue then plays", async () => {
		const { player, contexts, hear } = rig();
		player.unlock();
		player.unlock();
		expect(await hear(() => player.play("quiz.correct"))).toBeGreaterThan(0);
		expect(contexts).toHaveLength(1);
	});
	test("a context made outside a gesture is started by the next one, however late that comes", async () => {
		let touching = false;
		const { player, contexts, settle, advance, hear } = rig({}, { allowed: () => touching });
		player.unlock();
		await advance(30_000);
		expect(contexts[0].state).toBe("suspended");
		touching = true;
		player.unlock();
		touching = false;
		await settle();
		expect(await hear(() => player.play("quiz.correct"))).toBeGreaterThan(0);
	});
	test("a gesture that brings no cue does not keep audio awake", async () => {
		let touching = false;
		const { player, contexts, settle, advance } = rig({}, { allowed: () => touching });
		player.unlock();
		await advance(30_000);
		touching = true;
		player.unlock();
		touching = false;
		await settle();
		expect(contexts[0].state).toBe("running");
		await advance(30_000);
		expect(contexts[0].state).toBe("suspended");
	});
	test("a muted learner never gets a context", () => {
		const { player, contexts } = rig({ muted: true });
		player.unlock();
		player.preview("quiz.correct");
		expect(contexts).toHaveLength(0);
	});
});

describe("downloads", () => {
	test("the count warms just this game and its shared cues", async () => {
		const { player, loaded, settle } = rig();
		player.unlock();
		player.play("arcade.trace.tick");
		await settle();
		expect(loaded).toContain("brass-1.mp3");
		expect(loaded).toContain("glass.mp3");
		expect(loaded).not.toContain("roller-1.mp3");
		expect(loaded).not.toContain("flutter-1.mp3");
		player.play("arcade.bookmoth.tick");
		await settle();
		expect(loaded).toContain("flutter-1.mp3");
		expect(loaded).not.toContain("roller-1.mp3");
	});
	test("a category comes with its first cue, and answers follow whatever played first", async () => {
		const { player, loaded, settle, advance } = rig();
		player.unlock();
		player.play("chat.send");
		await settle();
		const wanted = (category: SoundCategory) => recordingsOf(category).flatMap(takesOf);
		expect([...loaded].sort()).toEqual(wanted("interface").sort());
		await advance(2000);
		expect(new Set(loaded)).toEqual(new Set([...wanted("interface"), ...wanted("learning")]));
		player.play("chat.send");
		await settle();
		expect(loaded).toHaveLength(new Set(loaded).size);
	});
	test("a cue whose recording arrives too late stays silent", async () => {
		const r = rig();
		r.player.unlock();
		r.player.play("quiz.correct");
		await r.advance(600);
		expect(r.started).toHaveLength(0);
	});
	test("a missing file silences its cue only, and is asked for again after a minute", async () => {
		let offline = true;
		const r = await ready("interface", {}, { missing: () => offline });
		expect(await r.hear(() => r.player.play("chat.send"))).toBe(0);
		expect(await r.hear(() => r.player.play("chat.tool.complete"))).toBeGreaterThan(0);
		offline = false;
		await r.advance(61_000);
		expect(await r.hear(() => r.player.play("chat.send"))).toBe(1);
	});
});

describe("choosing what plays", () => {
	test("essential only keeps answers, finished replies and errors", async () => {
		const r = await ready("learning", { essentialOnly: true });
		for (const id of ["quiz.correct", "quiz.wrong", "chat.reply.complete", "chat.error"]) expect(await r.hear(() => r.player.play(id))).toBeGreaterThan(0);
		for (const id of ["chat.send", "flashcard.flip", "companion.happy", "arcade.move"]) expect(await r.hear(() => r.player.play(id))).toBe(0);
	});
	test("a preview plays whatever the filter and the cooldown say, but not over mute", async () => {
		const r = await ready("companion", { essentialOnly: true });
		expect(await r.hear(() => r.player.preview("companion.happy"))).toBeGreaterThan(0);
		expect(await r.hear(() => r.player.preview("companion.happy"))).toBeGreaterThan(0);
		r.player.configure({ ...DEFAULT_SOUND_SETTINGS, muted: true });
		expect(await r.hear(() => r.player.preview("companion.happy"))).toBe(0);
	});
	test("an id nobody planned for is silent", async () => {
		const r = await ready();
		expect(await r.hear(() => r.player.play("weather.rain"))).toBe(0);
	});
	test("a cue repeats only after its cooldown, whatever name it was asked for by", async () => {
		const r = await ready("games");
		expect(await r.hear(() => r.player.play("arcade.trace.move"))).toBeGreaterThan(0);
		await r.advance(40);
		expect(await r.hear(() => r.player.play("arcade.sort.move"))).toBe(0);
		await r.advance(10);
		expect(await r.hear(() => r.player.play("arcade.sort.move"))).toBeGreaterThan(0);
	});
	test("repeats alternate between the takes of a recording", async () => {
		const r = await ready("interface");
		const files: (string | undefined)[] = [];
		for (let i = 0; i < 6; i++) {
			r.player.play("flashcard.flip");
			files.push(r.started.at(-1)!.buffer?.file);
			await r.advance(1000);
		}
		expect(files.every((file, i) => i === 0 || file !== files[i - 1])).toBe(true);
	});
});

describe("voices", () => {
	test("a cue that is already sounding as often as it may gives up its oldest voice", async () => {
		const r = await ready("games");
		for (let i = 0; i < 4; i++) { r.player.play("arcade.combo", { pitch: i }); await r.advance(60); }
		const outs = r.started.map((source) => source.into[0].into[0]);
		expect(outs.map((out) => out.gain.value > 0)).toEqual([true, true, true, true]);
		r.player.play("arcade.combo", { pitch: 4 });
		expect(outs.map((out) => out.gain.value > 0)).toEqual([false, true, true, true]);
	});
	test("sixteen voices are the most there ever are", async () => {
		const r = await ready("learning");
		const ids = ["quiz.correct", "quiz.partial", "quiz.wrong", "flashcard.grade.again", "flashcard.grade.hard", "flashcard.grade.good", "flashcard.grade.easy"];
		const outs = new Set<Node>();
		for (let round = 0; round < 3; round++) for (const id of ids) {
			r.started.length = 0;
			r.player.play(id);
			for (const source of r.started) outs.add(source.into[0].into[0]);
			await r.advance(31);
		}
		expect(outs.size).toBe(21);
		expect([...outs].filter((out) => out.gain.value > 0)).toHaveLength(16);
	});
});

describe("pitch, place and level", () => {
	const heard = async (id: string, options: Parameters<ReturnType<typeof rig>["player"]["play"]>[1], category: SoundCategory = "games") => {
		const r = await ready(category);
		r.player.play(id, options);
		return r.started;
	};
	test("a note moves by the semitones asked for, and stops at the top of its range", async () => {
		const rate = async (pitch: number) => (await heard("arcade.combo", { pitch }))[0].playbackRate.value;
		expect(await rate(0)).toBeCloseTo(1, 5);
		expect(await rate(12)).toBeCloseTo(2, 5);
		expect(await rate(40)).toBeCloseTo(2 ** (19 / 12), 5);
	});
	test("the noise under a note stays where it is, and the note lands on the nearest one in key", async () => {
		const [chalk, first] = await heard("arcade.correct", { pitch: 4 });
		expect(chalk.playbackRate.value).toBeCloseTo(1, 5);
		expect(first.playbackRate.value).toBeCloseTo(2, 5);
	});
	test("intensity scales the cue and silence plays nothing", async () => {
		const full = (await heard("arcade.combo", {}))[0].loudness;
		expect((await heard("arcade.combo", { intensity: 0.5 }))[0].loudness).toBeCloseTo(full / 2, 5);
		expect(await heard("arcade.combo", { intensity: 0 })).toEqual([]);
	});
	test("pan is kept between the speakers", async () => {
		const [source] = await heard("arcade.combo", { pan: 3 });
		expect(source.into[0].into[0].into[0].pan.value).toBe(1);
	});
	test("each category has its own volume under the overall one, and the defaults change nothing", async () => {
		const loudness = async (settings: Partial<SoundSettings>) => {
			const r = await ready("games", settings);
			r.player.play("arcade.combo");
			return r.started[0].loudness;
		};
		const levels = DEFAULT_SOUND_SETTINGS.levels, normal = await loudness({});
		expect(await loudness({ levels: { ...levels, games: 40 } })).toBeCloseTo(normal / 4, 5);
		expect(await loudness({ levels: { ...levels, learning: 0, music: 0 } })).toBeCloseTo(normal, 5);
		expect(await loudness({ volume: 35 })).toBeCloseTo(normal / 4, 5);
		expect(await loudness({ levels: { ...levels, games: 0 } })).toBe(0);
	});
	test("the interface sits below everything a learner has to hear", () => {
		const { interface: quietest, ...rest } = MIX;
		for (const level of Object.values(rest)) expect(level).toBeGreaterThan(quietest);
		expect(Math.max(...Object.values(MIX))).toBe(MIX.learning);
	});
	test("an answer ducks the interface while it sounds, and lets it back up", async () => {
		const r = await ready("interface");
		await r.advance(2000);
		r.player.play("chat.send");
		const duck = r.started[0].into[0].into[0].into[0].into[0].gain;
		expect(duck.value).toBe(1);
		r.player.play("quiz.correct");
		const [down, up] = duck.moves.slice(-2);
		expect(down.to).toBeCloseTo(10 ** (-10 / 20), 5);
		expect(up.to).toBe(1);
		expect(up.at).toBeGreaterThan(down.at + 0.2);
	});
});

describe("going quiet", () => {
	test("mute stops what is sounding, sends the context to sleep and drops what follows", async () => {
		const r = await ready();
		r.player.play("quiz.complete");
		const out = r.started[0].into[0].into[0];
		r.player.configure({ ...DEFAULT_SOUND_SETTINGS, muted: true });
		expect(out.gain.value).toBe(0);
		expect(await r.hear(() => r.player.play("quiz.correct"))).toBe(0);
		await r.advance(200);
		expect(r.contexts[0].state).toBe("suspended");
	});
	test("sound comes back at the next cue, without another gesture", async () => {
		const r = await ready();
		r.player.configure({ ...DEFAULT_SOUND_SETTINGS, muted: true });
		await r.advance(200);
		r.player.configure(DEFAULT_SOUND_SETTINGS);
		expect(await r.hear(() => r.player.play("quiz.correct"))).toBeGreaterThan(0);
		expect(r.contexts).toHaveLength(1);
		expect(r.contexts[0].state).toBe("running");
	});
	test("sound that is off for a moment does not fall asleep under a cue that is still downloading", async () => {
		const r = rig();
		r.player.unlock();
		await r.settle();
		r.player.configure({ ...DEFAULT_SOUND_SETTINGS, muted: true });
		r.player.configure(DEFAULT_SOUND_SETTINGS);
		r.player.play("quiz.correct");
		await r.advance(200);
		expect(r.started.length).toBeGreaterThan(0);
		expect(r.contexts[0].state).toBe("running");
	});
	test("a hidden page hears nothing, and what happened meanwhile is not played later", async () => {
		const r = await ready();
		r.player.hold(true);
		expect(await r.hear(() => r.player.play("quiz.correct"))).toBe(0);
		await r.advance(200);
		expect(r.contexts[0].state).toBe("suspended");
		expect(await r.hear(() => r.player.hold(false))).toBe(0);
		await r.advance(1000);
		expect(await r.hear(() => r.player.play("quiz.correct"))).toBeGreaterThan(0);
	});
	test("an idle page lets its context sleep, and a cue wakes it", async () => {
		const r = await ready();
		await r.advance(21_000);
		expect(r.contexts[0].state).toBe("suspended");
		expect(await r.hear(() => r.player.play("quiz.correct"))).toBeGreaterThan(0);
		expect(r.contexts[0].state).toBe("running");
	});
	test("disposing closes the context", async () => {
		const r = await ready();
		r.player.dispose();
		expect(r.contexts[0].state).toBe("closed");
		expect(await r.hear(() => r.player.play("quiz.correct"))).toBe(0);
	});
});
