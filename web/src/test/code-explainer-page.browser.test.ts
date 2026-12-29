import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CodeExplainerSpec } from "@keating/learner-contracts";
import { compileExplainer, explainerCaptions, explainerChapters, explainerPage, planTiming } from "../../../shared/code-explainer/index.js";
import { silence } from "./silence";

const spec: CodeExplainerSpec = await Bun.file(resolve(import.meta.dir, "../../../video/code-explainer/open-work-change/spec.json")).json();
/** The film cut to a recording that says something for three seconds in every scene. */
const timing = planTiming(spec, Object.fromEntries(spec.scenes.map((scene) => [scene.id, 3])));
const chapters = explainerChapters(spec, timing);

// Playwright belongs to another package of this repository, so its types are out of reach here.
let browser: any;
let folder: string;

beforeAll(async () => {
	folder = await mkdtemp(join(tmpdir(), "keating-film-"));
	await Bun.write(join(folder, "player.html"), explainerPage(spec, timing, { audio: "narration.wav" }));
	await Bun.write(join(folder, "narration.wav"), silence(timing.total));
	await Bun.write(join(folder, "lost.html"), explainerPage(spec, timing, { audio: "lost.wav" }));
	const { chromium } = createRequire(resolve(import.meta.dir, "../../../spikes/flue-host/package.json"))("playwright");
	browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
}, 60_000);

afterAll(async () => {
	await browser?.close();
	await rm(folder, { recursive: true, force: true });
});

/** Opens a page the way a double click on the file does: from disk, with no server anywhere. */
async function open(file: string, options: object = {}) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options });
	page.setDefaultTimeout(10_000);
	const problems: string[] = [];
	page.on("pageerror", (error: Error) => problems.push(error.message));
	page.on("console", (message: any) => { if (message.type() === "error") problems.push(message.text()); });
	page.on("request", (request: any) => { if (!/^(?:file|data):/.test(request.url())) problems.push(`asked for ${request.url()}`); });
	await page.goto(pathToFileURL(join(folder, file)).href);
	const picture = (): Promise<number> => page.evaluate(() => (window as any).__timelines["code-explainer"].time());
	const until = (from: number, to: number) => page.waitForFunction(([from, to]: [number, number]) => { const time = (window as any).__timelines["code-explainer"].time(); return time >= from && time < to; }, [from, to]);
	return { page, picture, until, problems, play: page.getByRole("button", { name: "Play", exact: true }), pause: page.getByRole("button", { name: "Pause", exact: true }) };
}

test("a film saved as a page plays from disk, with its sound, its keys and its chapters", async () => {
	const { page, picture, until, problems, play, pause } = await open("player.html");
	const heard = (): Promise<number> => page.locator("audio").evaluate((audio: HTMLAudioElement) => audio.currentTime);
	await play.click();
	await until(1, 20);
	expect(Math.abs(await heard() - await picture())).toBeLessThan(0.3);
	await pause.click();
	const rest = await picture();
	await page.waitForTimeout(300);
	expect(await picture()).toBe(rest);

	await page.keyboard.press("n");
	await until(chapters[1]!.start - 0.01, chapters[1]!.start + 0.01);
	const slider = page.getByRole("slider", { name: "Position in the film" });
	expect(await slider.getAttribute("aria-valuetext")).toEndWith(`, ${chapters[1]!.title}`);
	expect(await page.locator("#pg-chapters [aria-current=step]").innerText()).toContain(chapters[1]!.title);
	// Space presses the button that has the focus, or scrolls the page when none has. The film does not take it.
	await page.evaluate(() => (document.activeElement as HTMLElement).blur());
	await page.keyboard.press("Space");
	expect(await play.isVisible()).toBe(true);
	expect(await picture()).toBeCloseTo(chapters[1]!.start, 1);

	const target = chapters.findIndex((chapter) => chapter.path);
	const button = page.locator("#pg-chapters button").nth(target);
	expect(await button.innerText()).toContain(`${chapters[target]!.path}, lines ${chapters[target]!.startLine} to ${chapters[target]!.endLine}`);
	await button.click();
	await until(chapters[target]!.start + 0.3, chapters[target]!.start + 5);
	expect(Math.abs(await heard() - await picture())).toBeLessThan(0.3);
	await page.getByRole("button", { name: "Narration", exact: true }).click();
	expect(await page.locator("audio").evaluate((audio: HTMLAudioElement) => [audio.muted, audio.paused])).toEqual([true, false]);
	await page.keyboard.press("k");
	await play.waitFor();
	expect(problems).toEqual([]);
	await page.close();
}, 60_000);

test("on a small screen its captions move under the picture, where they can be read", async () => {
	const { page, problems } = await open("player.html", { viewport: { width: 390, height: 780 } });
	const caption = explainerCaptions(spec, timing)[2]!;
	await page.locator("#pg-seek").evaluate((node: HTMLInputElement, value: number) => { node.value = String(value); node.dispatchEvent(new Event("input", { bubbles: true })); }, (caption.start + caption.end) / 2);
	expect(await page.locator("#pg-caption").innerText()).toBe(caption.lines.join(" "));
	expect(await page.evaluate(() => document.documentElement.dataset.captions)).toBe("off");
	await page.getByRole("button", { name: "Captions", exact: true }).click();
	expect(await page.locator("#pg-caption").isVisible()).toBe(false);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	expect(problems).toEqual([]);
	await page.close();
}, 60_000);

test("without its recording it says so, and plays on in silence", async () => {
	const { page, until, play } = await open("lost.html");
	await play.click();
	await until(0.5, 20);
	expect(await page.getByRole("status").innerText()).toBe("The narration could not be played. The captions have all of its words.");
	expect(await page.getByRole("button", { name: "Narration", exact: true }).count()).toBe(0);
	await page.close();
}, 60_000);

test("nothing travels for someone who asked for less motion", async () => {
	/** How far through its entrance the second scene is, a moment after it starts. */
	const entrance = async (options: object) => {
		const { page } = await open("player.html", options);
		const y = await page.evaluate((at: number) => { const film = (window as any).__timelines["code-explainer"]; film.time(at); return new DOMMatrix(getComputedStyle(document.getElementById("s1i")!).transform).m42; }, chapters[1]!.start + 0.05);
		await page.close();
		return y;
	};
	expect(await entrance({})).toBeGreaterThan(5);
	expect(await entrance({ reducedMotion: "reduce" })).toBe(0);
}, 60_000);

test("a browser compiles the very document the terminal does", async () => {
	const entry = resolve(import.meta.dir, "code-explainer-compile-fixture.ts");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser", format: "iife",
		files: { [entry]: `
			import { compileExplainer, explainerPage, planTiming } from "../../../shared/code-explainer/index.js";
			window.compile = (spec) => { const timing = planTiming(spec); return [compileExplainer(spec, timing), explainerPage(spec, timing)]; };
		` },
	});
	if (!built.success) throw new AggregateError(built.logs, "The compiler did not build for the browser");
	const page = await browser.newPage();
	await page.addScriptTag({ content: await built.outputs[0]!.text() });
	const made: string[] = await page.evaluate((spec: CodeExplainerSpec) => (window as any).compile(spec), spec);
	const silent = planTiming(spec);
	expect(made[0] === compileExplainer(spec, silent)).toBe(true);
	expect(made[1] === explainerPage(spec, silent)).toBe(true);
	await page.close();
}, 60_000);
