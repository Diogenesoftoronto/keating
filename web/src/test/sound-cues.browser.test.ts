import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { SoundFixture } from "./fixtures/sound-cues";

/** What every cue is levelled to before its category's place in the mix (`Cue.level` in the catalogue). */
const LEVELLED_TO = -25;
const inPage = <T>(run: (sound: SoundFixture) => T) => run((window as unknown as { sound: SoundFixture }).sound);
// Both are over within the half second that is listened to. The first is a recording, the second is synthesized.
const RECORDED = "flashcard.grade.easy", SYNTHESIZED = "chat.reply.complete";
/** Cues that answer the learner's own hand. The limiter holds everything back by 6 ms. */
const PRESSED = [
	"chat.send", "flashcard.flip", "flashcard.grade.again", "flashcard.grade.good", "quiz.wrong", "kit.equip", "kit.unequip", "kit.unlock", "kit.crate.open",
	"arcade.select", "arcade.trace.wire", "arcade.trace.fuse", "arcade.misprint.correct", "arcade.misprint.wrong", "arcade.bookmoth.select", "arcade.bookmoth.move", "arcade.bookmoth.correct", "arcade.bookmoth.lamp",
];
/** Peaks, in dBFS. */
const SILENT = -80, AUDIBLE = -35;

let server: ReturnType<typeof Bun.serve>;
let browser: { newPage(): Promise<any>; close(): Promise<void> };
beforeAll(async () => {
	const built = await Bun.build({ entrypoints: [resolve(import.meta.dir, "fixtures/sound-cues.ts")], target: "browser", define: { "process.env.NODE_ENV": '"production"' } });
	if (!built.success) throw new AggregateError(built.logs, "Sound fixture build failed");
	server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(request) {
			const { pathname } = new URL(request.url);
			if (pathname.startsWith("/sounds/")) return new Response(Bun.file(resolve(import.meta.dir, "../../public", pathname.slice(1))));
			if (pathname === "/fixture.js") return new Response(built.outputs[0], { headers: { "Content-Type": "text/javascript" } });
			return new Response('<button>Study</button><script type="module" src="/fixture.js"></script>', { headers: { "Content-Type": "text/html" } });
		},
	});
	const { chromium } = createRequire(resolve(import.meta.dir, "../../../spikes/flue-host/package.json"))("playwright");
	browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
}, 30_000);
afterAll(async () => {
	await browser?.close();
	server?.stop(true);
});

async function open(search = "") {
	const page = await browser.newPage(), errors: string[] = [], said: string[] = [];
	page.on("pageerror", (error: Error) => errors.push(error.message));
	page.on("console", (message: { text(): string }) => said.push(message.text()));
	await page.goto(server.url.href + search);
	const ask = (script: string): Promise<number> => page.evaluate(`(${inPage})((sound) => ${script})`);
	/** The peak of a cue once it is heard. The first of a category only asks for its recordings if they are slow to arrive. */
	const heard = async (id: string) => {
		let peak = SILENT;
		for (let tries = 0; tries < 10 && peak <= AUDIBLE; tries++) peak = await ask(`sound.play("${id}")`);
		return peak;
	};
	return { page, errors, said, ask, heard };
}

describe("what reaches the speakers", () => {
	test("every cue is as loud as its category asks, and none startles", async () => {
		const { page, errors } = await open();
		const cues = await page.evaluate(`(${inPage})((sound) => sound.measureCues())`) as Awaited<ReturnType<SoundFixture["measureCues"]>>;
		const wrong = cues.filter(({ loudness, peak, mix }) => Math.abs(loudness - (LEVELLED_TO + mix)) > 4.5 || peak > -9);
		expect(wrong).toEqual([]);
		// How an answer went stands out over every click, and nothing is louder than it.
		const of = (category: string) => cues.filter((cue) => cue.category === category).map((cue) => cue.loudness);
		expect(Math.min(...of("learning"))).toBeGreaterThan(Math.max(...of("interface")));
		expect(Math.max(...of("learning"))).toBeGreaterThanOrEqual(Math.max(...cues.map((cue) => cue.loudness)));
		// What answers a press is heard while the finger is still on it, though a flicked card rustles for a quarter of a second first.
		const pressed = cues.filter(({ id }) => PRESSED.includes(id));
		expect(new Set(pressed.map(({ id }) => id)).size).toBe(PRESSED.length);
		expect(pressed.filter(({ begins }) => begins > 25 || begins < 0).map(({ id, take, begins }) => ({ id, take, begins }))).toEqual([]);
		expect(errors).toEqual([]);
	}, 60_000);
	test("a pile-up at full volume does not clip", async () => {
		const { page } = await open();
		const { peak } = await page.evaluate(`(${inPage})((sound) => sound.measurePileUp())`) as Awaited<ReturnType<SoundFixture["measurePileUp"]>>;
		expect(peak).toBeLessThan(0);
	}, 30_000);
});

test("a page nobody has touched stays silent, and its first touch is enough", async () => {
	const { page, said, ask, heard } = await open("?alone");
	while (!said.length) await Bun.sleep(100);
	const { touched, contexts, peak } = JSON.parse(said[0]);
	expect({ touched, contexts }).toEqual({ touched: false, contexts: 0 });
	expect(peak).toBeLessThan(SILENT);
	await page.getByRole("button", { name: "Study" }).click();
	expect(await heard(RECORDED)).toBeGreaterThan(AUDIBLE);
	expect(await ask("sound.contexts()")).toBe(1);
}, 30_000);

test("a touch from before the player arrived is enough too", async () => {
	const { page, ask, heard } = await open("?alone");
	// A key press is one gesture and no more, so nothing after it can wake the player.
	await page.keyboard.press("a");
	expect(await heard(SYNTHESIZED)).toBeGreaterThan(AUDIBLE);
	expect(await ask("sound.contexts()")).toBe(1);
}, 30_000);

test("the installed player obeys mute and goes quiet with the tab and during a call", async () => {
	const { page, errors, ask, heard } = await open();
	await ask("void sound.install()");
	await page.getByRole("button", { name: "Study" }).click();
	expect(await heard(RECORDED)).toBeGreaterThan(AUDIBLE);
	expect(await ask("sound.contexts()")).toBe(1);

	await ask("sound.hide(true)");
	expect(await ask(`sound.play("${SYNTHESIZED}")`)).toBeLessThan(SILENT);
	await ask("sound.hide(false)");
	expect(await ask(`sound.play("${SYNTHESIZED}")`)).toBeGreaterThan(AUDIBLE);

	// A tab that comes back into view does not end the call.
	await ask("sound.call(true)");
	await ask("sound.hide(true)");
	await ask("sound.hide(false)");
	expect(await ask(`sound.play("${RECORDED}")`)).toBeLessThan(SILENT);
	await ask("sound.call(false)");
	expect(await ask(`sound.play("${RECORDED}")`)).toBeGreaterThan(AUDIBLE);

	await ask("sound.set({ essentialOnly: true })");
	expect(await ask(`sound.play("chat.send")`)).toBeLessThan(SILENT);
	expect(await ask(`sound.preview("chat.send")`)).toBeGreaterThan(AUDIBLE);
	expect(await ask(`sound.play("${RECORDED}")`)).toBeGreaterThan(AUDIBLE);

	await ask("sound.set({ muted: true })");
	expect(await ask(`sound.play("${RECORDED}")`)).toBeLessThan(SILENT);
	expect(await ask(`sound.preview("${RECORDED}")`)).toBeLessThan(SILENT);
	expect(errors).toEqual([]);
}, 30_000);
