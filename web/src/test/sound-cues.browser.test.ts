import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { SoundFixture } from "./fixtures/sound-cues";

/** What every cue is levelled to before its category's place in the mix (`Cue.level` in the catalogue). */
const LEVELLED_TO = -25;
const inPage = <T>(run: (sound: SoundFixture) => T) => run((window as unknown as { sound: SoundFixture }).sound);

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

async function open() {
	const page = await browser.newPage(), errors: string[] = [];
	page.on("pageerror", (error: Error) => errors.push(error.message));
	await page.goto(server.url.href);
	await page.waitForFunction(() => "sound" in window);
	return { page, errors };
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
		expect(errors).toEqual([]);
	}, 60_000);
	test("a pile-up at full volume does not clip", async () => {
		const { page } = await open();
		const { peak } = await page.evaluate(`(${inPage})((sound) => sound.measurePileUp())`) as Awaited<ReturnType<SoundFixture["measurePileUp"]>>;
		expect(peak).toBeLessThan(0);
	}, 30_000);
});

test("the installed player waits for a touch, obeys mute and goes quiet with the tab and during a call", async () => {
	const { page, errors } = await open();
	const ask = (script: string): Promise<number> => page.evaluate(`(${inPage})((sound) => ${script})`);
	// Both are over within the half second that is listened to. The first is a recording, the second is synthesized.
	const RECORDED = "flashcard.grade.easy", SYNTHESIZED = "chat.reply.complete", SILENT = -80, AUDIBLE = -35;
	await ask("void sound.install()");
	// The player arrives by itself after a moment, and still says nothing.
	await page.waitForTimeout(1800);
	expect(await ask(`sound.play("${RECORDED}")`)).toBeLessThan(SILENT);
	expect(await ask("sound.contexts()")).toBe(0);

	await page.getByRole("button", { name: "Study" }).click();
	expect(await ask(`sound.play("${RECORDED}")`)).toBeGreaterThan(AUDIBLE);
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
